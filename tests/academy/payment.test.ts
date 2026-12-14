import { startEnv, Env, TestUser } from './helpers'; // must stay first
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import path from 'path';
import { Types } from 'mongoose';
import { stripe } from '../../src/services/stripeService';
import { User } from '../../src/models/User';
import { Course } from '../../src/academy/models/Course';
import { Book } from '../../src/academy/models/Book';
import { Order } from '../../src/academy/models/Order';
import { Enrollment } from '../../src/academy/models/Enrollment';
import { MediaAsset } from '../../src/academy/models/MediaAsset';
import { storage } from '../../src/academy/storage';

/* eslint-disable @typescript-eslint/no-explicit-any */
let env: Env;
let buyer: TestUser;
let other: TestUser;
let courseId: Types.ObjectId;
let bookId: Types.ObjectId;
let created: any[] = [];
let sessionStatus: any = {};
const PDF = Buffer.from('%PDF-1.7 hello-book-bytes');

(stripe.checkout.sessions as any).create = (params: any) => {
  created.push(params);
  return Promise.resolve({ id: `cs_test_${created.length}`, url: `https://pay.test/${created.length}` });
};
(stripe.checkout.sessions as any).retrieve = (id: string) => Promise.resolve({ id, ...sessionStatus });

const event = (type: string, object: unknown) => ({ id: `evt_${Math.random()}`, object: 'event', type, data: { object } });
function webhook(ev: unknown) {
  const payload = JSON.stringify(ev);
  const sig = stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_test_secret' });
  return env.call('POST', '/api/stripe/webhook', { raw: payload, headers: { 'stripe-signature': sig, 'content-type': 'application/json' } });
}
const paidSession = (order: any, over: Record<string, unknown> = {}) => ({
  id: order.providerRef, mode: 'payment', payment_status: 'paid', status: 'complete', amount_subtotal: order.amountCents, amount_total: order.amountCents,
  currency: order.currency, payment_intent: `pi_${order.id}`, metadata: { academyOrderId: order.id }, ...over,
});

let ipCounter = 0;
async function checkout(user: TestUser, kind: string, itemId: unknown, acceptedTerms = true) {
  // Each simulated buyer gets their own IP, like real users; one shared IP would trip the 10/min checkout limiter.
  ipCounter += 1;
  const r = await env.call('POST', '/api/academy/checkout', { token: user.token, body: { kind, itemId: String(itemId), acceptedTerms }, headers: { 'X-Forwarded-For': `10.9.${Math.floor(ipCounter / 250)}.${ipCounter % 250}` } });
  const order = r.status === 201 ? await Order.findById(r.json.orderId) : null;
  return { r, order };
}

before(async () => {
  env = await startEnv();
  [buyer, other] = await Promise.all([env.makeUser('user'), env.makeUser('user')]);
  courseId = (await Course.create({ slug: 'paid-course', title: 'Paid Course', priceCents: 12900, status: 'published' }))._id;
  bookId = (await Book.create({ slug: 'the-book', title: 'The Book', priceCents: 2900, status: 'published' }))._id;
  await Course.create({ slug: 'drafty', title: 'Drafty', priceCents: 5000, status: 'draft' });
});
after(() => env.stop());

test('checkout: needs login, hides drafts, uses the DB price and tags the order', async () => {
  assert.equal((await env.call('POST', '/api/academy/checkout', { body: { kind: 'course', itemId: String(courseId) } })).status, 401);
  const draft = await Course.findOne({ slug: 'drafty' });
  assert.equal((await checkout(buyer, 'course', draft?._id)).r.status, 404);
  assert.equal((await checkout(buyer, 'course', 'nope')).r.status, 404);

  const { r, order } = await checkout(buyer, 'course', courseId);
  assert.equal(r.status, 201);
  assert.equal(r.json.url, 'https://pay.test/' + created.length);
  const p = created[created.length - 1];
  assert.equal(p.mode, 'payment');
  assert.equal(p.line_items[0].price_data.unit_amount, 12900);
  assert.equal(p.metadata.academyOrderId, order?.id);
  assert.equal(order?.status, 'pending');
  assert.equal(order?.providerRef, `cs_test_${created.length}`);
});

test('checkout: paid items need the terms box ticked, and the order records what was accepted', async () => {
  const user = await env.makeUser('user');
  const sessionsBefore = created.length;
  const refused = await checkout(user, 'course', courseId, false);
  assert.equal(refused.r.status, 422);
  assert.equal(refused.r.json.code, 'TERMS_REQUIRED');
  assert.equal(await Order.countDocuments({ userId: user.id }), 0); // nothing created, no Stripe session opened
  assert.equal(created.length, sessionsBefore);

  const { r, order } = await checkout(user, 'course', courseId);
  assert.equal(r.status, 201);
  assert.ok(order?.termsAcceptedAt instanceof Date);
  assert.match(order?.termsVersion ?? '', /^\d{4}-\d{2}$/);
  assert.match(created[created.length - 1].custom_text.submit.message, /withdrawal/);
});

test('webhook: bad signature is rejected', async () => {
  const r = await env.call('POST', '/api/stripe/webhook', { raw: '{}', headers: { 'stripe-signature': 't=1,v1=bad' } });
  assert.equal(r.status, 400);
});

test('webhook: paid session grants access once, replays are harmless', async () => {
  const { order } = await checkout(buyer, 'course', courseId);
  const ev = event('checkout.session.completed', paidSession(order));
  assert.equal((await webhook(ev)).status, 200);
  assert.equal((await webhook(ev)).status, 200); // Stripe retry
  await Promise.all([webhook(ev), webhook(ev)]); // concurrent delivery

  assert.equal(await Enrollment.countDocuments({ userId: buyer.id, itemId: courseId }), 1);
  const paid = await Order.findById(order?._id);
  assert.equal(paid?.status, 'paid');
  assert.equal(paid?.paymentRef, `pi_${order?.id}`);

  assert.equal((await checkout(buyer, 'course', courseId)).r.status, 409); // already owned
});

test('webhook: amount mismatch or foreign session never grants access', async () => {
  const { order } = await checkout(other, 'course', courseId);
  await webhook(event('checkout.session.completed', paidSession(order, { amount_subtotal: 100, amount_total: 100 })));
  await webhook(event('checkout.session.completed', paidSession(order, { id: 'cs_attacker' })));
  await webhook(event('checkout.session.completed', paidSession(order, { payment_status: 'unpaid' })));
  assert.equal(await Enrollment.countDocuments({ userId: other.id }), 0);
  assert.equal((await Order.findById(order?._id))?.status, 'pending');
});

test('order pull-through finishes fulfilment when the webhook never arrives', async () => {
  const { order } = await checkout(other, 'book', bookId);
  sessionStatus = paidSession(order);
  const r = await env.call('GET', `/api/academy/me/orders/${order?.id}`, { token: other.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.order.status, 'paid');
  assert.equal(await Enrollment.countDocuments({ userId: other.id, kind: 'book' }), 1);

  assert.equal((await env.call('GET', `/api/academy/me/orders/${order?.id}`, { token: buyer.token })).status, 404);
  sessionStatus = {};
});

test('my enrollments lists owned items, books carry a signed download URL', async () => {
  const key = `pdf/${new Types.ObjectId()}.pdf`;
  const tmp = path.join(process.env.ACADEMY_UPLOAD_DIR as string, 'tmp-pdf');
  await fs.writeFile(tmp, PDF);
  await storage.adopt(tmp, key);
  const asset = await MediaAsset.create({ storageKey: key, originalName: 'book.pdf', mime: 'application/pdf', size: PDF.length, kind: 'pdf', status: 'published', ownerId: buyer.id });
  await Book.updateOne({ _id: bookId }, { pdfAssetId: asset._id });

  const mine = await env.call('GET', '/api/academy/me/enrollments', { token: other.token });
  assert.equal(mine.json.courses.length, 0);
  assert.equal(mine.json.books.length, 1);
  const dl = await env.call('GET', mine.json.books[0].downloadUrl);
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get('content-disposition') ?? '', /^attachment/);
  assert.deepEqual(dl.body, PDF);

  const buyers = await env.call('GET', '/api/academy/me/enrollments', { token: buyer.token });
  assert.equal(buyers.json.courses[0].slug, 'paid-course');
  assert.equal(buyers.json.courses[0].progressPct, 0);

  assert.equal((await env.call('GET', '/api/academy/books/the-book/download', { token: other.token })).status, 200);
  assert.equal((await env.call('GET', '/api/academy/books/the-book/download', { token: buyer.token })).status, 403);
});

test('refund: full refund revokes access, partial refund keeps it', async () => {
  const order = await Order.findOne({ userId: buyer.id, status: 'paid' });
  await webhook(event('charge.refunded', { id: 'ch_1', refunded: false, payment_intent: order?.paymentRef }));
  assert.equal((await Order.findById(order?._id))?.status, 'paid');

  await webhook(event('charge.refunded', { id: 'ch_1', refunded: true, payment_intent: order?.paymentRef }));
  assert.equal((await Order.findById(order?._id))?.status, 'refunded');
  const e = await Enrollment.findOne({ userId: buyer.id, itemId: courseId });
  assert.ok(e?.revokedAt);
  const list = await env.call('GET', '/api/academy/me/enrollments', { token: buyer.token });
  assert.equal(list.json.courses.length, 0);

  // a later repurchase restores access
  const again = await checkout(buyer, 'course', courseId);
  await webhook(event('checkout.session.completed', paidSession(again.order)));
  assert.equal((await Enrollment.findOne({ userId: buyer.id, itemId: courseId }))?.revokedAt, undefined);
});

test('abandoned checkout marks only pending orders failed', async () => {
  const { order } = await checkout(other, 'course', courseId);
  await webhook(event('checkout.session.expired', { id: order?.providerRef, metadata: { academyOrderId: order?.id } }));
  assert.equal((await Order.findById(order?._id))?.status, 'failed');
});

test('existing subscription webhook flow is untouched', async () => {
  const user = await User.create({ email: 'sub@test.local', passwordHash: 'x', firstName: 'S', lastName: 'U', emailVerified: true });
  (stripe.subscriptions as any).retrieve = () =>
    Promise.resolve({ status: 'active', cancel_at_period_end: false, current_period_end: 1900000000, items: { data: [{ price: { id: 'price_x' } }] } });

  const r = await webhook(event('checkout.session.completed', {
    id: 'cs_sub', mode: 'subscription', subscription: 'sub_1', metadata: { userId: user.id, tier: 'gold' },
  }));
  assert.equal(r.status, 200);
  const after = await User.findById(user._id);
  assert.equal(after?.subscriptionPlan, 'gold');
  assert.equal(after?.subscriptionStatus, 'active');
  assert.equal(await Enrollment.countDocuments({ userId: user._id }), 0); // subscriptions give no academy access
});

test('checkout session settings: card only, promo codes, receipt email, 31 min expiry, cancel notice', async () => {
  const user = await env.makeUser('user');
  await checkout(user, 'course', courseId);
  const p = created[created.length - 1];
  assert.deepEqual(p.payment_method_types, ['card']);
  assert.equal(p.allow_promotion_codes, true);
  assert.equal(p.payment_intent_data.receipt_email, user.email);
  assert.match(p.cancel_url, /\/courses\/paid-course\?checkout=cancelled$/);
  const minutes = (p.expires_at * 1000 - Date.now()) / 60000;
  assert.ok(minutes > 30 && minutes <= 31.1, `expires in ${minutes} min`);
  assert.equal((await checkout(user, 'book', bookId)).r.status, 201);
  assert.match(created[created.length - 1].cancel_url, /\/courses\?checkout=cancelled$/);
});

test('a second Buy click reuses the open Stripe session instead of creating another order', async () => {
  const user = await env.makeUser('user');
  const first = await checkout(user, 'course', courseId);
  const sessionsBefore = created.length;
  sessionStatus = { status: 'open', url: 'https://pay.test/reused' };
  const second = await checkout(user, 'course', courseId);
  sessionStatus = {};
  assert.equal(second.r.status, 201);
  assert.equal(second.r.json.url, 'https://pay.test/reused');
  assert.equal(second.r.json.orderId, first.order?.id);
  assert.equal(created.length, sessionsBefore, 'no second Stripe session');
  assert.equal(await Order.countDocuments({ userId: user.id }), 1);
  // once the first session is no longer open, a new one is created
  const third = await checkout(user, 'course', courseId);
  assert.notEqual(third.r.json.orderId, first.order?.id);
});

test('promo codes: discounted charge still grants access and revenue shows what was paid', async () => {
  const user = await env.makeUser('user');
  const { order } = await checkout(user, 'course', courseId);
  const res = await webhook(event('checkout.session.completed', paidSession(order, { amount_total: 9900 }))); // 12900 list
  assert.equal(res.status, 200);
  const paid = await Order.findById(order?._id);
  assert.equal(paid?.status, 'paid');
  assert.equal(paid?.amountCents, 9900);
  assert.equal(paid?.discountCents, 3000);
  assert.equal(await Enrollment.countDocuments({ userId: user.id, itemId: courseId }), 1);
  const view = await env.call('GET', `/api/academy/me/orders/${order?.id}`, { token: user.token });
  assert.equal(view.json.order.discountCents, 3000);
});

test('promo codes: 100% off needs no payment but still enrols; a charge above list price never does', async () => {
  const free = await env.makeUser('user');
  const a = await checkout(free, 'course', courseId);
  await webhook(event('checkout.session.completed', paidSession(a.order, { payment_status: 'no_payment_required', amount_total: 0, payment_intent: null })));
  assert.equal((await Order.findById(a.order?._id))?.status, 'paid');
  assert.equal((await Order.findById(a.order?._id))?.discountCents, 12900);
  assert.equal(await Enrollment.countDocuments({ userId: free.id }), 1);

  const tamper = await env.makeUser('user');
  const b = await checkout(tamper, 'course', courseId);
  await webhook(event('checkout.session.completed', paidSession(b.order, { amount_total: 99999 })));
  assert.equal(await Enrollment.countDocuments({ userId: tamper.id }), 0);
  assert.equal((await Order.findById(b.order?._id))?.status, 'pending');
});

test('opening My Learning heals a paid order whose webhook never arrived', async () => {
  const user = await env.makeUser('user');
  const { order } = await checkout(user, 'course', courseId);
  sessionStatus = paidSession(order);
  const list = await env.call('GET', '/api/academy/me/enrollments', { token: user.token });
  sessionStatus = {};
  assert.equal(list.json.courses.length, 1);
  assert.equal(list.json.courses[0].slug, 'paid-course');
  assert.equal((await Order.findById(order?._id))?.status, 'paid');
});

test('opening My Learning closes an abandoned checkout and survives a Stripe outage', async () => {
  const user = await env.makeUser('user');
  const { order } = await checkout(user, 'course', courseId);
  sessionStatus = { status: 'expired', metadata: { academyOrderId: order?.id } };
  await env.call('GET', '/api/academy/me/enrollments', { token: user.token });
  assert.equal((await Order.findById(order?._id))?.status, 'failed');

  const other2 = await env.makeUser('user');
  const pending = await checkout(other2, 'course', courseId);
  const realRetrieve = (stripe.checkout.sessions as any).retrieve;
  (stripe.checkout.sessions as any).retrieve = () => Promise.reject(new Error('stripe down'));
  const res = await env.call('GET', '/api/academy/me/enrollments', { token: other2.token });
  (stripe.checkout.sessions as any).retrieve = realRetrieve;
  sessionStatus = {};
  assert.equal(res.status, 200, 'page still loads');
  assert.equal((await Order.findById(pending.order?._id))?.status, 'pending');
});

test('disputes: a chargeback suspends access, winning restores it, losing keeps it revoked', async () => {
  const user = await env.makeUser('user');
  const { order } = await checkout(user, 'course', courseId);
  await webhook(event('checkout.session.completed', paidSession(order)));
  const pi = `pi_${order?.id}`;
  const dispute = (status: string) => ({ id: 'dp_1', status, payment_intent: pi });
  const owns = async () => (await env.call('GET', '/api/academy/me/enrollments', { token: user.token })).json.courses.length;
  const statusNow = async () => (await Order.findById(order?._id))?.status;
  assert.equal(await owns(), 1);

  // an early-warning inquiry moves no money: access stays
  await webhook(event('charge.dispute.created', dispute('warning_needs_response')));
  assert.equal(await statusNow(), 'paid');
  assert.equal(await owns(), 1);

  // a real chargeback suspends access at once; replays are harmless
  await webhook(event('charge.dispute.created', dispute('needs_response')));
  await webhook(event('charge.dispute.updated', dispute('under_review')));
  assert.equal(await statusNow(), 'disputed');
  assert.equal(await owns(), 0);
  await webhook(event('checkout.session.completed', paidSession(order))); // late replay must not re-open access
  assert.equal(await statusNow(), 'disputed');
  assert.equal(await owns(), 0);
  assert.equal((await env.call('POST', `/api/academy/admin/orders/${order?.id}/refund`, { token: (await env.makeUser('admin')).token })).status, 409, 'a disputed order cannot be refunded by hand');

  // won: back to paid with access
  await webhook(event('charge.dispute.closed', dispute('won')));
  assert.equal(await statusNow(), 'paid');
  assert.equal(await owns(), 1);

  // a second dispute that is lost: stays revoked and counts as refunded
  await webhook(event('charge.dispute.created', dispute('needs_response')));
  await webhook(event('charge.dispute.closed', dispute('lost')));
  assert.equal(await statusNow(), 'refunded');
  assert.equal(await owns(), 0);
});
