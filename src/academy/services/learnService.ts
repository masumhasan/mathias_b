import { Types } from 'mongoose';
import { Enrollment } from '../models/Enrollment';
import { Course } from '../models/Course';
import { Book } from '../models/Book';
import { LessonProgress } from '../models/LessonProgress';
import { lessonStats } from './catalogService';
import { coverUrls, signedMediaUrl } from './mediaService';
import { syncPendingOrders } from './checkoutService';

interface ProgressRow {
  _id: Types.ObjectId;
  done: number;
  resumeLessonId: Types.ObjectId;
}

/** Completed-lesson count and the most recently touched lesson, per course, in one aggregate. */
export async function progressByCourse(userId: string, courseIds: Types.ObjectId[]) {
  const rows = await LessonProgress.aggregate<ProgressRow>([
    { $match: { userId: new Types.ObjectId(userId), courseId: { $in: courseIds } } }, // aggregate does not auto-cast
    { $sort: { updatedAt: -1 } },
    {
      $group: {
        _id: '$courseId',
        done: { $sum: { $cond: ['$completed', 1, 0] } },
        resumeLessonId: { $first: '$lessonId' },
      },
    },
  ]);
  return new Map(rows.map((r) => [String(r._id), r]));
}

export const percent = (done: number, total: number): number => (total ? Math.min(100, Math.round((done / total) * 100)) : 0);

/**
 * Everything the learner owns, for /my-learning. Enrolment decides what shows,
 * not publish status: a course unpublished later stays with people who bought it.
 */
export async function listMyEnrollments(userId: string) {
  await syncPendingOrders(userId); // heals a paid order whose webhook never arrived
  const enrollments = await Enrollment.find({ userId, revokedAt: null }).sort({ grantedAt: -1 }).lean();
  const courseIds = enrollments.filter((e) => e.kind === 'course').map((e) => e.itemId);
  const bookIds = enrollments.filter((e) => e.kind === 'book').map((e) => e.itemId);

  const [courses, books, stats, progress] = await Promise.all([
    Course.find({ _id: { $in: courseIds } }).select('slug title categories format coverAssetId').lean(),
    Book.find({ _id: { $in: bookIds } }).select('slug title coverAssetId pdfAssetId').lean(),
    lessonStats(courseIds),
    progressByCourse(userId, courseIds),
  ]);
  const grantedAt = new Map(enrollments.map((e) => [String(e.itemId), e.grantedAt]));
  const cover = await coverUrls([...courses, ...books].map((x) => x.coverAssetId));

  return {
    courses: courses.map((c) => {
      const total = stats.get(String(c._id))?.lessons ?? 0;
      const p = progress.get(String(c._id));
      return {
        id: c._id,
        slug: c.slug,
        title: c.title,
        categories: c.categories,
        format: c.format,
        coverUrl: cover(c.coverAssetId),
        lessonCount: total,
        completedCount: p?.done ?? 0,
        progressPct: percent(p?.done ?? 0, total),
        resumeLessonId: p?.resumeLessonId ?? null,
        enrolledAt: grantedAt.get(String(c._id)),
      };
    }),
    books: books.map((b) => ({
      id: b._id,
      slug: b.slug,
      title: b.title,
      coverUrl: cover(b.coverAssetId),
      downloadUrl: b.pdfAssetId ? `${signedMediaUrl(userId, b.pdfAssetId)}&download=1` : null,
      enrolledAt: grantedAt.get(String(b._id)),
    })),
  };
}
