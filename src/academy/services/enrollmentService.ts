import type { Types } from 'mongoose';
import { Enrollment } from '../models/Enrollment';
import type { ItemKind } from '../models/Order';

interface GrantOptions {
  orderId?: Types.ObjectId;
  source: 'purchase' | 'admin' | 'free';
}

/**
 * Idempotent: the unique (user, kind, item) index means a webhook replay, a
 * double click, or a re-grant after a refund all converge on one row.
 */
export async function grantEnrollment(
  userId: Types.ObjectId | string,
  kind: ItemKind,
  itemId: Types.ObjectId,
  { orderId, source }: GrantOptions,
): Promise<void> {
  const set: Record<string, unknown> = { source };
  if (orderId) set.orderId = orderId;
  try {
    await Enrollment.updateOne(
      { userId, kind, itemId },
      { $set: set, $setOnInsert: { grantedAt: new Date() }, $unset: { revokedAt: 1 } },
      { upsert: true },
    );
  } catch (err) {
    // Two concurrent upserts can race on the unique index; the loser's work is already done.
    if ((err as { code?: number }).code !== 11000) throw err;
  }
}

export async function revokeOrderEnrollments(orderId: Types.ObjectId): Promise<void> {
  await Enrollment.updateMany({ orderId, revokedAt: null }, { revokedAt: new Date() });
}
