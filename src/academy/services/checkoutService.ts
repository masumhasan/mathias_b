import type { Types } from 'mongoose';
import { stripe } from '../../services/stripeService';
import { User } from '../../models/User';
import { createError } from '../../middleware/errorHandler';
import { Course } from '../models/Course';
import { Book } from '../models/Book';
import { Order } from '../models/Order';
import type { IOrder, ItemKind } from '../models/Order';
import { hasEnrollment } from './accessService';
import { grantEnrollment } from './enrollmentService';
import { expireSession, fulfillSession } from './fulfillmentService';
import { FRONTEND_URL, TERMS_VERSION } from '../config';
import logger from '../../utils/logger';

const STRIPE_MIN_CENTS = 50; // Stripe cannot charge less than 0.50
const SESSION_MINUTES = 31; // Stripe's minimum is 30; an abandoned checkout then closes quickly
const MINUTE = 60_000;

async function loadSellable(kind: ItemKind, id: Types.ObjectId) {
  const filter = { _id: id, status: 'published' };
  const item = kind === 'course' ? await Course.findOne(filter).lean() : await Book.findOne(filter).lean();
  if (!item) throw createError('This item is not available.', 404);
  if (item.priceCents !== 0 && item.priceCents < STRIPE_MIN_CENTS) throw createError('This item is not available for purchase.', 422);
  return item;
}

/**
 * Ask Stripe about one pending order and finish or close it. Idempotent and best-effort:
 * a Stripe outage leaves the order pending for the next attempt.
 */
async function syncOrder(order: { providerRef?: string }): Promise<void> {
  if (!order.providerRef) return;
  try {
    const session = await stripe.checkout.sessions.retrieve(order.providerRef);
    if (session.status === 'complete') await fulfillSession(session);
    else if (session.status === 'expired') await expireSession(session);
  } catch (err) {
    logger.warn('Academy order sync failed; leaving it pending', { error: (err as Error).message });
  }
}

/**
 * Safety net for "paid but no access": runs when the learner opens My Learning, so a missed
 * webhook (wrong secret, outage) heals itself without the buyer returning to the success page.
 */
export async function syncPendingOrders(userId: string): Promise<void> {
  const pending = await Order.find({
    userId,
    status: 'pending',
    providerRef: { $exists: true },
    createdAt: { $gte: new Date(Date.now() - 24 * 60 * MINUTE) },
  })
    .select('providerRef')
    .limit(5)
    .lean();
  await Promise.all(pending.map(syncOrder));
}

/** A second Buy click (or a second tab) must not open a second payable session for the same item. */
async function reopenSession(userId: string, kind: ItemKind, itemId: Types.ObjectId) {
  const recent = await Order.findOne({
    userId,
    status: 'pending',
    providerRef: { $exists: true },
    items: { $elemMatch: { kind, itemId } },
    createdAt: { $gte: new Date(Date.now() - SESSION_MINUTES * MINUTE) },
  })
    .sort({ createdAt: -1 })
    .lean();
  if (!recent?.providerRef) return null;
  try {
    const session = await stripe.checkout.sessions.retrieve(recent.providerRef);
    if (session.status === 'open' && session.url) return { url: session.url, orderId: String(recent._id) };
  } catch {
    // Stripe unreachable or session gone: fall through and create a fresh one.
  }
  return null;
}

/**
 * Creates a pending Order and a Stripe Checkout session for one course or book.
 * The price is read from our database here; the client only says WHAT to buy.
 */
export async function createCheckout(userId: string, kind: ItemKind, itemId: Types.ObjectId, acceptedTerms: boolean) {
  const item = await loadSellable(kind, itemId);
  if (await hasEnrollment(userId, kind, itemId)) throw createError('You already own this item.', 409, 'ALREADY_OWNED');

  // Free item: no Stripe, no order. Enrol now and send the browser to the library (same shape as a Stripe redirect).
  if (item.priceCents === 0) {
    await grantEnrollment(userId, kind, itemId, { source: 'free' });
    return { url: `${FRONTEND_URL}/my-learning`, orderId: null, free: true };
  }

  // EU digital content: the buyer must expressly agree to immediate access and the loss of the withdrawal right.
  if (!acceptedTerms) throw createError('Please accept the terms to continue.', 422, 'TERMS_REQUIRED');

  const open = await reopenSession(userId, kind, itemId);
  if (open) return open;

  const user = await User.findById(userId).select('email');
  if (!user) throw createError('User not found.', 404);

  const order = await Order.create({
    userId,
    items: [{ kind, itemId, title: item.title, priceCents: item.priceCents }],
    amountCents: item.priceCents,
    currency: item.currency,
    provider: 'stripe',
    termsAcceptedAt: new Date(),
    termsVersion: TERMS_VERSION,
  });

  try {
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      // shortcut: cards only (Apple/Google Pay included). Delayed methods (SEPA debit, bank transfer)
      // complete later via async_payment_* events that are not handled; add those handlers before enabling them.
      payment_method_types: ['card'],
      allow_promotion_codes: true,
      invoice_creation: { enabled: true }, // gives the buyer a downloadable PDF invoice
      custom_text: { submit: { message: 'By paying you confirm immediate access to this digital content and that your right of withdrawal ends once access begins.' } },
      expires_at: Math.floor(Date.now() / 1000) + SESSION_MINUTES * 60,
      line_items: [
        {
          quantity: 1,
          price_data: { currency: item.currency, unit_amount: item.priceCents, product_data: { name: item.title } },
        },
      ],
      payment_intent_data: { receipt_email: user.email },
      // Deliberately NOT reusing User.stripeCustomerId: it may belong to another Stripe mode or account
      // (live vs test), and Stripe would reject the whole session with 'No such customer'.
      customer_email: user.email,
      client_reference_id: order.id as string,
      metadata: { academyOrderId: order.id as string, userId },
      success_url: `${FRONTEND_URL}/payment/success?order=${order.id as string}`,
      cancel_url: `${FRONTEND_URL}${kind === 'course' ? `/courses/${item.slug}` : '/courses'}?checkout=cancelled`,
    });
    order.providerRef = session.id;
    await order.save();
    return { url: session.url, orderId: order.id as string };
  } catch (err) {
    order.status = 'failed';
    await order.save();
    logger.error('Academy checkout: Stripe session failed', { error: (err as Error).message });
    throw createError('Could not start checkout. Please try again.', 502);
  }
}

/**
 * Receipt for the success page. If the webhook has not arrived yet (or the
 * webhook secret is out of sync), this asks Stripe directly and runs the same
 * idempotent fulfilment, so the buyer is never stuck on "pending".
 */
const orderDto = (order: IOrder) => ({
  id: order.id as string,
  status: order.status,
  amountCents: order.amountCents,
  discountCents: order.discountCents ?? 0,
  currency: order.currency,
  items: order.items.map((i) => ({ kind: i.kind, itemId: i.itemId, title: i.title, priceCents: i.priceCents })),
  paidAt: order.paidAt ?? null,
  createdAt: order.createdAt,
  hasInvoice: !!order.invoiceRef,
});

export async function getOrderForUser(userId: string, orderId: Types.ObjectId) {
  let order = await Order.findOne({ _id: orderId, userId }); // someone else's order looks like a 404
  if (!order) throw createError('Order not found.', 404);

  if (order.status === 'pending') {
    await syncOrder(order);
    order = (await Order.findById(orderId)) ?? order;
  }

  return orderDto(order);
}

/** The buyer's purchase history. Abandoned checkouts (pending/failed) are noise, so only paid and refunded show. */
export async function listOrdersForUser(userId: string) {
  const orders = await Order.find({ userId, status: { $in: ['paid', 'refunded'] } }).sort({ createdAt: -1 }).limit(100);
  return orders.map(orderDto);
}

/** Link to the Stripe-hosted PDF invoice of one of the buyer's own orders. */
export async function getInvoiceUrl(userId: string, orderId: Types.ObjectId): Promise<string> {
  const order = await Order.findOne({ _id: orderId, userId });
  if (!order?.invoiceRef) throw createError('No invoice for this order.', 404);
  try {
    const invoice = await stripe.invoices.retrieve(order.invoiceRef);
    const url = invoice.invoice_pdf ?? invoice.hosted_invoice_url;
    if (url) return url;
  } catch (err) {
    logger.warn('Academy invoice lookup failed', { error: (err as Error).message });
  }
  throw createError('The invoice is not ready yet. Try again in a minute.', 502);
}
