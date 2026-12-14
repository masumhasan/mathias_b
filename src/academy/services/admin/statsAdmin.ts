import { Course } from '../../models/Course';
import { Enrollment } from '../../models/Enrollment';
import { Order } from '../../models/Order';
import { User } from '../../../models/User';

const DAY = 24 * 60 * 60 * 1000;
const MONTHS = 6;

const monthKey = (d: Date): string => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

/**
 * Studio dashboard numbers, all computed from live orders and enrolments.
 * shortcut: revenue is reported in the currency with the largest paid total (one currency in practice);
 * split per currency if the academy ever sells in more than one.
 */
export async function getDashboard(): Promise<Record<string, unknown>> {
  const since = new Date(Date.now() - 30 * DAY);
  const firstMonth = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - (MONTHS - 1), 1));

  const [byCurrency, last30, monthly, statusRows, students, courseRows, topRows, recent] = await Promise.all([
    Order.aggregate<{ _id: string; cents: number }>([
      { $match: { status: 'paid' } },
      { $group: { _id: '$currency', cents: { $sum: '$amountCents' } } },
      { $sort: { cents: -1 } },
    ]),
    Order.aggregate<{ _id: null; cents: number }>([
      { $match: { status: 'paid', paidAt: { $gte: since } } },
      { $group: { _id: null, cents: { $sum: '$amountCents' } } },
    ]),
    Order.aggregate<{ _id: string; cents: number }>([
      { $match: { status: 'paid', paidAt: { $gte: firstMonth } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$paidAt' } }, cents: { $sum: '$amountCents' } } },
    ]),
    Order.aggregate<{ _id: string; n: number }>([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    Enrollment.aggregate<{ n: number }>([{ $match: { revokedAt: null } }, { $group: { _id: '$userId' } }, { $count: 'n' }]),
    Course.aggregate<{ _id: string; n: number }>([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    Enrollment.aggregate<{ _id: string; students: number }>([
      { $match: { kind: 'course', revokedAt: null } },
      { $group: { _id: '$itemId', students: { $sum: 1 } } },
      { $sort: { students: -1 } },
      { $limit: 5 },
    ]),
    Order.find({ status: { $ne: 'pending' } }).sort({ createdAt: -1 }).limit(10).lean(),
  ]);

  const revenueByMonth = new Map(monthly.map((m) => [m._id, m.cents]));
  const series = Array.from({ length: MONTHS }, (_, i) => {
    const month = monthKey(new Date(Date.UTC(firstMonth.getUTCFullYear(), firstMonth.getUTCMonth() + i, 1)));
    return { month, cents: revenueByMonth.get(month) ?? 0 };
  });

  const count = (rows: { _id: string; n: number }[], key: string): number => rows.find((r) => r._id === key)?.n ?? 0;
  const [titles, buyers] = await Promise.all([
    Course.find({ _id: { $in: topRows.map((t) => t._id) } }).select('title slug priceCents').lean(),
    User.find({ _id: { $in: recent.map((o) => o.userId) } }).select('email firstName lastName').lean(),
  ]);
  const titleById = new Map(titles.map((c) => [String(c._id), c]));
  const buyerById = new Map(buyers.map((u) => [String(u._id), u]));

  return {
    currency: byCurrency[0]?._id ?? 'eur',
    revenue: { totalCents: byCurrency[0]?.cents ?? 0, last30DaysCents: last30[0]?.cents ?? 0, monthly: series },
    orders: { paid: count(statusRows, 'paid'), pending: count(statusRows, 'pending'), refunded: count(statusRows, 'refunded'), failed: count(statusRows, 'failed') },
    students: { active: students[0]?.n ?? 0 },
    courses: { published: count(courseRows, 'published'), draft: count(courseRows, 'draft') },
    topCourses: topRows.map((t) => ({
      id: t._id,
      title: titleById.get(String(t._id))?.title ?? '(deleted)',
      slug: titleById.get(String(t._id))?.slug ?? null,
      students: t.students,
    })),
    recentOrders: recent.map((o) => {
      const u = buyerById.get(String(o.userId));
      return {
        id: o._id,
        status: o.status,
        title: o.items.map((i) => i.title).join(', '),
        amountCents: o.amountCents,
        currency: o.currency,
        customerEmail: u?.email ?? null,
        customerName: u ? `${u.firstName} ${u.lastName}`.trim() : null,
        createdAt: o.createdAt,
      };
    }),
  };
}
