import type { Types } from 'mongoose';
import { User } from '../../../models/User';
import { Course } from '../../models/Course';
import { Book } from '../../models/Book';
import { Enrollment } from '../../models/Enrollment';
import { Order, ItemKind } from '../../models/Order';
import { grantEnrollment } from '../enrollmentService';
import { lessonStats } from '../catalogService';
import { percent, progressByCourse } from '../learnService';
import { createError } from '../../../middleware/errorHandler';
import { escapeRegex } from '../../lib/http';
import type { Page } from '../../lib/http';
import logger from '../../../utils/logger';

/** Only these user fields ever leave the server: never passwordHash, OTPs or Stripe ids. */
const SAFE_USER = 'email firstName lastName country createdAt banned';

/** Users who hold at least one active enrolment, newest activity first. Optional email/name search. */
export async function listStudents(q: string | undefined, { skip, limit }: Page): Promise<{ total: number; items: unknown[] }> {
  const match: Record<string, unknown> = { revokedAt: null };
  if (q) {
    const rx = { $regex: escapeRegex(q), $options: 'i' };
    const users = await User.find({ $or: [{ email: rx }, { firstName: rx }, { lastName: rx }] }).select('_id').limit(500).lean();
    match.userId = { $in: users.map((u) => u._id) };
  }

  const [res] = await Enrollment.aggregate<{ rows: { _id: Types.ObjectId; enrollments: number; lastGrantedAt: Date }[]; total: { n: number }[] }>([
    { $match: match },
    { $group: { _id: '$userId', enrollments: { $sum: 1 }, lastGrantedAt: { $max: '$grantedAt' } } },
    { $sort: { lastGrantedAt: -1 } },
    { $facet: { rows: [{ $skip: skip }, { $limit: limit }], total: [{ $count: 'n' }] } },
  ]);

  const users = await User.find({ _id: { $in: res.rows.map((r) => r._id) } }).select(SAFE_USER).lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  return {
    total: res.total[0]?.n ?? 0,
    items: res.rows.map((r) => ({ ...byId.get(String(r._id)), enrollments: r.enrollments, lastGrantedAt: r.lastGrantedAt })),
  };
}

export async function getStudent(userId: Types.ObjectId) {
  const user = await User.findById(userId).select(SAFE_USER).lean();
  if (!user) throw createError('Student not found.', 404);

  const [enrollments, orders] = await Promise.all([
    Enrollment.find({ userId }).sort({ grantedAt: -1 }).lean(),
    Order.find({ userId }).sort({ createdAt: -1 }).limit(100).lean(),
  ]);
  const courseIds = enrollments.filter((e) => e.kind === 'course').map((e) => e.itemId);
  const bookIds = enrollments.filter((e) => e.kind === 'book').map((e) => e.itemId);
  const [courses, books, stats, progress] = await Promise.all([
    Course.find({ _id: { $in: courseIds } }).select('title slug').lean(),
    Book.find({ _id: { $in: bookIds } }).select('title slug').lean(),
    lessonStats(courseIds),
    progressByCourse(String(userId), courseIds),
  ]);
  const titles = new Map([...courses, ...books].map((i) => [String(i._id), i.title]));

  return {
    user,
    enrollments: enrollments.map((e) => ({
      id: e._id,
      kind: e.kind,
      itemId: e.itemId,
      title: titles.get(String(e.itemId)) ?? '(deleted)',
      source: e.source,
      grantedAt: e.grantedAt,
      revokedAt: e.revokedAt ?? null,
      progressPct: e.kind === 'course' ? percent(progress.get(String(e.itemId))?.done ?? 0, stats.get(String(e.itemId))?.lessons ?? 0) : null,
    })),
    orders,
  };
}

export async function listOrders(status: string | undefined, { skip, limit }: Page): Promise<{ total: number; items: unknown[] }> {
  const filter = status ? { status } : {};
  const [orders, total] = await Promise.all([
    Order.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Order.countDocuments(filter),
  ]);
  const users = await User.find({ _id: { $in: orders.map((o) => o.userId) } }).select('email firstName lastName').lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  return { total, items: orders.map((o) => ({ ...o, customer: byId.get(String(o.userId)) ?? null })) };
}

/** Comp access (support, partners, testing). Recorded as source 'admin', with no order. */
export async function grantAccess(adminId: string, email: string, kind: ItemKind, itemId: Types.ObjectId) {
  const [user, item] = await Promise.all([
    User.findOne({ email }).select('_id').lean(),
    (kind === 'course' ? Course : Book).exists({ _id: itemId }),
  ]);
  if (!user) throw createError('No user with that email.', 404);
  if (!item) throw createError('Item not found.', 404);

  await grantEnrollment(user._id, kind, itemId, { source: 'admin' });
  logger.info('Academy access granted by admin', { adminId, userId: String(user._id), kind, itemId: String(itemId) });
}

export async function revokeEnrollment(adminId: string, enrollmentId: Types.ObjectId): Promise<void> {
  const e = await Enrollment.findOneAndUpdate({ _id: enrollmentId, revokedAt: null }, { revokedAt: new Date() });
  if (!e && !(await Enrollment.exists({ _id: enrollmentId }))) throw createError('Enrollment not found.', 404);
  logger.info('Academy access revoked by admin', { adminId, enrollmentId: String(enrollmentId) });
}

/** Suspend or restore a student. requireAuth re-reads `banned` on every request, so it bites immediately. */
export async function setBanned(adminId: string, userId: Types.ObjectId, banned: boolean): Promise<void> {
  if (String(userId) === adminId) throw createError('You cannot suspend your own account.', 400);
  const user = await User.findById(userId).select('role');
  if (!user) throw createError('Student not found.', 404);
  if (user.role === 'admin') throw createError('Administrators cannot be suspended here.', 400);
  await User.updateOne({ _id: userId }, { banned });
  logger.info('Academy student ban changed', { adminId, userId: String(userId), banned });
}
