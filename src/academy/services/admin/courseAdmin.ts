import type { Types } from 'mongoose';
import type { z } from 'zod';
import { Course, ICourse } from '../../models/Course';
import { CourseModule } from '../../models/Module';
import { Lesson } from '../../models/Lesson';
import { Quiz, QuizAttempt } from '../../models/Quiz';
import { LessonProgress } from '../../models/LessonProgress';
import { Submission } from '../../models/Submission';
import { Enrollment } from '../../models/Enrollment';
import { Order } from '../../models/Order';
import type { CourseCreateSchema, CourseUpdateSchema } from '../../schemas';
import { assertAsset, markPublished } from './uploadAdmin';
import { lessonStats } from '../catalogService';
import { createError } from '../../../middleware/errorHandler';
import { buildUpdate, orConflict, Page, slugify } from '../../lib/http';

const MIN_PRICE_CENTS = 50; // Stripe's floor; 0 means free (instant enrolment), 1-49 could never be bought

type CreateInput = z.infer<typeof CourseCreateSchema>;
type UpdateInput = z.infer<typeof CourseUpdateSchema>;

export async function createCourse(input: CreateInput): Promise<ICourse> {
  const slug = input.slug ?? slugify(input.title);
  if (!slug) throw createError('Could not build a slug from that title. Provide one.', 400);
  const cover = input.coverAssetId ? await assertAsset(input.coverAssetId, ['image']) : undefined;

  const course = await orConflict(
    Course.create({ ...input, slug, coverAssetId: cover, listPriceCents: input.listPriceCents ?? undefined }),
    'A course with this slug already exists.',
  );
  await markPublished([cover]);
  return course;
}

export async function updateCourse(id: Types.ObjectId, input: UpdateInput): Promise<ICourse> {
  const course = await Course.findById(id);
  if (!course) throw createError('Course not found.', 404);

  const { listPriceCents, coverAssetId, ...plain } = input;
  const set: Record<string, unknown> = { ...plain };
  const unset: Record<string, 1> = {};
  if (listPriceCents === null) unset.listPriceCents = 1;
  else if (listPriceCents !== undefined) set.listPriceCents = listPriceCents;
  if (coverAssetId === null) unset.coverAssetId = 1;
  else if (coverAssetId) set.coverAssetId = await assertAsset(coverAssetId, ['image']);

  // A course that is (or is becoming) public must be buyable and have something to learn.
  if ((input.status ?? course.status) === 'published') {
    const price = input.priceCents ?? course.priceCents;
    if (price !== 0 && price < MIN_PRICE_CENTS) {
      throw createError('Set the price to 0 (free) or at least 0.50 before publishing.', 422, 'NOT_PUBLISHABLE');
    }
    if (!(await Lesson.exists({ courseId: id }))) throw createError('Add at least one lesson before publishing.', 422, 'NOT_PUBLISHABLE');
  }

  const saved = await orConflict(Course.findByIdAndUpdate(id, buildUpdate(set, unset), { new: true }), 'A course with this slug already exists.');
  await markPublished([saved?.coverAssetId]);
  return saved as ICourse;
}

/** Studio list: every status, with lesson and active-student counts from two aggregates. */
export async function listCoursesAdmin({ skip, limit }: Page) {
  const [courses, total] = await Promise.all([
    Course.find().sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Course.countDocuments(),
  ]);
  const ids = courses.map((c) => c._id);
  const [stats, students] = await Promise.all([
    lessonStats(ids),
    Enrollment.aggregate<{ _id: Types.ObjectId; n: number }>([
      { $match: { kind: 'course', itemId: { $in: ids }, revokedAt: null } },
      { $group: { _id: '$itemId', n: { $sum: 1 } } },
    ]),
  ]);
  const studentMap = new Map(students.map((s) => [String(s._id), s.n]));

  return {
    total,
    items: courses.map((c) => ({
      id: c._id,
      slug: c.slug,
      title: c.title,
      status: c.status,
      format: c.format,
      priceCents: c.priceCents,
      currency: c.currency,
      lessonCount: stats.get(String(c._id))?.lessons ?? 0,
      studentCount: studentMap.get(String(c._id)) ?? 0,
      updatedAt: c.updatedAt,
    })),
  };
}

/** Full editor payload: lesson bodies and asset ids included, plus which lessons already have a quiz. */
export async function getCourseAdmin(id: Types.ObjectId): Promise<{ course: unknown; modules: unknown[] }> {
  const course = await Course.findById(id).lean();
  if (!course) throw createError('Course not found.', 404);
  const [modules, lessons, quizzes] = await Promise.all([
    CourseModule.find({ courseId: id }).sort({ order: 1 }).lean(),
    Lesson.find({ courseId: id }).sort({ order: 1 }).lean(),
    Quiz.find({ courseId: id }).select('lessonId').lean(),
  ]);
  const hasQuiz = new Set(quizzes.map((q) => String(q.lessonId)));
  return {
    course,
    modules: modules.map((m) => ({
      ...m,
      lessons: lessons.filter((l) => String(l.moduleId) === String(m._id)).map((l) => ({ ...l, hasQuiz: hasQuiz.has(String(l._id)) })),
    })),
  };
}

/** Remove a course and everything under it. Refused once anyone has bought or been granted it. */
export async function deleteCourse(id: Types.ObjectId): Promise<void> {
  if (!(await Course.exists({ _id: id }))) throw createError('Course not found.', 404);
  const [enrolled, ordered] = await Promise.all([
    Enrollment.exists({ kind: 'course', itemId: id }),
    Order.exists({ 'items.itemId': id }),
  ]);
  if (enrolled || ordered) {
    throw createError('This course has students or orders. Unpublish it instead of deleting.', 409, 'HAS_STUDENTS');
  }

  const lessonIds = (await Lesson.find({ courseId: id }).select('_id').lean()).map((l) => l._id);
  const quizIds = (await Quiz.find({ courseId: id }).select('_id').lean()).map((q) => q._id);
  await Promise.all([
    QuizAttempt.deleteMany({ quizId: { $in: quizIds } }),
    Quiz.deleteMany({ courseId: id }),
    LessonProgress.deleteMany({ lessonId: { $in: lessonIds } }),
    Submission.deleteMany({ courseId: id }),
    Lesson.deleteMany({ courseId: id }),
    CourseModule.deleteMany({ courseId: id }),
  ]);
  await Course.deleteOne({ _id: id });
}
