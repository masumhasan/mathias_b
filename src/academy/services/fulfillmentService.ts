import mongoose from 'mongoose';
import type Stripe from 'stripe';
import { Order } from '../models/Order';
import { grantEnrollment, revokeOrderEnrollments } from './enrollmentService';
import { User } from '../../models/User';
import { createError } from '../../middleware/errorHandler';
import { getOtpTransporter, OTP_MAIL_FROM } from '../../config/mailer';
import { stripe } from '../../services/stripeService';
import { FRONTEND_URL } from '../config';
import logger from '../../utils/logger';

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Best-effort "you're enrolled" email. A mail outage must never undo a paid order. */
async function sendEnrolledEmail(userId: mongoose.Types.ObjectId, titles: string[]): Promise<void> {
  try {
    const user = await User.findById(userId).select('email firstName');
    if (!user) return;
    const list = titles.join(', ');
    await getOtpTransporter().sendMail({
      from: OTP_MAIL_FROM,
      to: user.email,
      subject: 'You are enrolled: EUVisaAdvice Academy',
      text: `Hi ${user.firstName}, your purchase is confirmed: ${list}. Start learning: ${FRONTEND_URL}/my-learning`,
      html: `<p>Hi ${esc(user.firstName)},</p><p>Your purchase is confirmed: <strong>${esc(list)}</strong>.</p><p><a href="${FRONTEND_URL}/my-learning">Start learning</a></p>`,
    });
  } catch (err) {
    logger.warn('Academy enrolment email not sent', { error: (err as Error).message });
  }
}

const paymentIntentId = (pi: string | { id: string } | null): string | undefined =>
  typeof pi === 'string' ? pi : pi?.id;

async function orderFor(session: Stripe.Checkout.Session) {
  const id = session.metadata?.academyOrderId;
  if (!id || !mongoose.isValidObjectId(id)) return null;
  const order = await Order.findById(id);
  // The session must be the one we created for this order.
  if (!order || order.providerRef !== session.id) {
    logger.warn('Academy webhook: session does not match an order', { sessionId: session.id, orderId: id });
    return null;
  }
  return order;
}

/**
 * Called by the Stripe webhook and by the order-status pull-through, so it must
 * be safe to run any number of times, in any order, concurrently.
 * Enrollments are written first and the order is marked paid last: a crash in
 * between leaves a pending order whose retry simply finishes the job.
 */
export async function fulfillSession(session: Stripe.Checkout.Session) {
  const order = await orderFor(session);
  // Only a pending order can be fulfilled: a replayed event must not re-open a refunded or disputed one.
  if (!order || order.status !== 'pending') return order;
  // 'no_payment_required' is a 100% promo code: nothing to pay, access is still due.
  if (session.payment_status !== 'paid' && session.payment_status !== 'no_payment_required') return order;

  // The list price (subtotal, before any promo code) must be the one we set at checkout, and the
  // amount charged can only be lower, never higher. Otherwise refuse to grant.
  const total = session.amount_total ?? -1;
  if (
    session.amount_subtotal !== order.amountCents ||
    total < 0 ||
    total > order.amountCents ||
    session.currency?.toLowerCase() !== order.currency
  ) {
    logger.error('Academy fulfilment: amount mismatch, access NOT granted', {
      orderId: order.id as string,
      expected: order.amountCents,
      subtotal: session.amount_subtotal,
      total: session.amount_total,
    });
    return order;
  }

  for (const item of order.items) {
    await grantEnrollment(order.userId, item.kind, item.itemId, { orderId: order._id, source: 'purchase' });
  }
  const paid = await Order.updateOne(
    { _id: order._id, status: 'pending' },
    {
      status: 'paid',
      paidAt: new Date(),
      paymentRef: paymentIntentId(session.payment_intent),
      invoiceRef: typeof session.invoice === 'string' ? session.invoice : session.invoice?.id,
      amountCents: total, // revenue and receipts show what was really charged
      discountCents: order.amountCents - total,
    },
  );
  // Only the run that flipped pending -> paid sends the email, so webhook replays stay silent.
  if (paid.modifiedCount === 1) void sendEnrolledEmail(order.userId, order.items.map((i) => i.title));
  return Order.findById(order._id);
}

/** Checkout window closed without payment. Only a still-pending order can fail. */
export async function expireSession(session: Stripe.Checkout.Session): Promise<void> {
  const order = await orderFor(session);
  if (order) await Order.updateOne({ _id: order._id, status: 'pending' }, { status: 'failed' });
}

/**
 * Refunds are issued by hand in Stripe. A full refund revokes access.
 * A partial refund keeps access: that is a human decision, not an automatic one.
 */
export async function handleRefund(charge: Stripe.Charge): Promise<void> {
  const pi = paymentIntentId(charge.payment_intent);
  if (!charge.refunded || !pi) return;

  const order = await Order.findOneAndUpdate({ paymentRef: pi, status: 'paid' }, { status: 'refunded' });
  if (order) await revokeOrderEnrollments(order._id);
}

/**
 * A chargeback was opened (or escalated from an inquiry): suspend access until Stripe closes it.
 * Early-warning inquiries (status warning_*) are only logged: no money has moved yet.
 */
export async function handleDisputeOpened(dispute: Stripe.Dispute): Promise<void> {
  const pi = paymentIntentId(dispute.payment_intent);
  if (!pi) return;
  if (dispute.status !== 'needs_response' && dispute.status !== 'under_review') {
    logger.info('Academy dispute inquiry noted, access unchanged', { paymentIntent: pi, status: dispute.status });
    return;
  }
  const order = await Order.findOneAndUpdate({ paymentRef: pi, status: 'paid' }, { status: 'disputed' });
  if (order) {
    await revokeOrderEnrollments(order._id);
    logger.warn('Academy order disputed, access suspended', { orderId: order.id as string });
  }
}

/** Dispute closed: won (or inquiry closed) restores access; lost keeps it revoked and counts as a refund. */
export async function handleDisputeClosed(dispute: Stripe.Dispute): Promise<void> {
  const pi = paymentIntentId(dispute.payment_intent);
  if (!pi) return;
  if (dispute.status === 'lost') {
    await Order.updateOne({ paymentRef: pi, status: 'disputed' }, { status: 'refunded' });
    return;
  }
  const order = await Order.findOneAndUpdate({ paymentRef: pi, status: 'disputed' }, { status: 'paid' });
  if (!order) return;
  for (const item of order.items) {
    await grantEnrollment(order.userId, item.kind, item.itemId, { orderId: order._id, source: 'purchase' });
  }
  logger.info('Academy dispute won, access restored', { orderId: order.id as string });
}

/**
 * Studio refund: refunds the whole payment in Stripe, then revokes access straight away.
 * The charge.refunded webhook repeats the same update later and finds nothing left to do.
 */
export async function refundOrder(adminId: string, orderId: mongoose.Types.ObjectId): Promise<void> {
  const order = await Order.findById(orderId);
  if (!order) throw createError('Order not found.', 404);
  if (order.status !== 'paid') throw createError('Only a paid order can be refunded.', 409);
  if (!order.paymentRef) throw createError('This order has no card payment to refund (free or 100% discount).', 422);

  await stripe.refunds.create({ payment_intent: order.paymentRef });
  await Order.updateOne({ _id: order._id, status: 'paid' }, { status: 'refunded' });
  await revokeOrderEnrollments(order._id);
  logger.info('Academy order refunded by admin', { adminId, orderId: order.id as string });
}
