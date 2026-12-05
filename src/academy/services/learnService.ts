import { Types } from 'mongoose';
import { createError } from '../../middleware/errorHandler';
import { User } from '../../models/User';
import { Lesson } from '../models/Lesson';
import { Enrollment } from '../models/Enrollment';
import { Course } from '../models/Course';
import { Book } from '../models/Book';
import { LessonProgress } from '../models/LessonProgress';
import { lessonStats } from './catalogService';
import { mediaPath, signedMediaUrl } from './mediaService';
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
        coverUrl: c.coverAssetId ? mediaPath(c.coverAssetId) : null,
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
      coverUrl: b.coverAssetId ? mediaPath(b.coverAssetId) : null,
      downloadUrl: b.pdfAssetId ? `${signedMediaUrl(userId, b.pdfAssetId)}&download=1` : null,
      enrolledAt: grantedAt.get(String(b._id)),
    })),
  };
}

/**
 * Certificate data for a finished course. Needs a real enrolment (an admin preview earns nothing)
 * and every lesson completed; quizzes only complete by passing, so this also proves the passes.
 */
export async function getCertificate(userId: string, slug: string) {
  const course = await Course.findOne({ slug }).select('title').lean();
  if (!course) throw createError('Course not found.', 404);
  const enrollment = await Enrollment.findOne({ userId, kind: 'course', itemId: course._id, revokedAt: null }).select('_id').lean();
  if (!enrollment) throw createError('Enrol in this course to earn its certificate.', 403);

  const [total, done, last, user] = await Promise.all([
    Lesson.countDocuments({ courseId: course._id }),
    LessonProgress.countDocuments({ userId, courseId: course._id, completed: true }),
    LessonProgress.findOne({ userId, courseId: course._id, completed: true }).sort({ completedAt: -1 }).select('completedAt').lean(),
    User.findById(userId).select('firstName lastName').lean(),
  ]);
  if (total === 0 || done < total) throw createError('Finish every lesson to receive your certificate.', 409, 'NOT_COMPLETE');

  return {
    certificateId: String(enrollment._id),
    studentName: user ? `${user.firstName} ${user.lastName}`.trim() : '',
    courseTitle: course.title,
    completedAt: last?.completedAt ?? null,
  };
}
