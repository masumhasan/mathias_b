import type { Types } from 'mongoose';
import type { z } from 'zod';
import { Course } from '../../models/Course';
import { CourseModule } from '../../models/Module';
import { Lesson, ILesson } from '../../models/Lesson';
import { Quiz, QuizAttempt } from '../../models/Quiz';
import { LessonProgress } from '../../models/LessonProgress';
import { Enrollment } from '../../models/Enrollment';
import { Submission } from '../../models/Submission';
import type { LessonCreateSchema, LessonUpdateSchema, ModuleSchema, ModuleUpdateSchema, QuizSchema } from '../../schemas';
import { assertAsset, markPublished } from './uploadAdmin';
import { createError } from '../../../middleware/errorHandler';
import { buildUpdate, oid } from '../../lib/http';

/** The submitted ids must be exactly the current set, otherwise a reorder could silently drop items. */
function validatedOrder(existing: Types.ObjectId[], ids: string[]): Types.ObjectId[] {
  const want = new Set(existing.map(String));
  if (ids.length !== want.size || new Set(ids).size !== ids.length || !ids.every((i) => want.has(i))) {
    throw createError('ids must list every item exactly once.', 400);
  }
  return ids.map((i) => oid(i));
}

const nextOrder = async (model: typeof CourseModule | typeof Lesson, filter: Record<string, unknown>): Promise<number> => {
  const last = await (model as typeof Lesson).findOne(filter).sort({ order: -1 }).select('order').lean();
  return (last?.order ?? 0) + 1;
};

// ── modules ──────────────────────────────────────────────────────────────────
export async function createModule(courseId: Types.ObjectId, input: z.infer<typeof ModuleSchema>) {
  if (!(await Course.exists({ _id: courseId }))) throw createError('Course not found.', 404);
  return CourseModule.create({ ...input, courseId, order: await nextOrder(CourseModule, { courseId }) });
}

export async function updateModule(id: Types.ObjectId, input: z.infer<typeof ModuleUpdateSchema>) {
  const m = await CourseModule.findByIdAndUpdate(id, { $set: input }, { new: true });
  if (!m) throw createError('Module not found.', 404);
  return m;
}

export async function reorderModules(courseId: Types.ObjectId, ids: string[]): Promise<void> {
  const existing = (await CourseModule.find({ courseId }).select('_id').lean()).map((m) => m._id);
  const ordered = validatedOrder(existing, ids);
  await CourseModule.bulkWrite(ordered.map((_id, i) => ({ updateOne: { filter: { _id }, update: { $set: { order: i + 1 } } } })));
}

/** Deleting content wipes every student's progress and quiz attempts for it, so it needs an explicit confirm once students exist. */
async function assertConfirmedIfStudents(courseId: Types.ObjectId, confirmed: boolean): Promise<void> {
  if (confirmed) return;
  const students = await Enrollment.countDocuments({ kind: 'course', itemId: courseId, revokedAt: null });
  if (students) {
    throw createError(`${students} student(s) are enrolled; their progress on this content will be erased.`, 409, 'HAS_STUDENTS');
  }
}

export async function deleteModule(id: Types.ObjectId, confirmed = false): Promise<void> {
  const mod = await CourseModule.findById(id).select('courseId').lean();
  if (!mod) throw createError('Module not found.', 404);
  await assertConfirmedIfStudents(mod.courseId, confirmed);
  const lessons = await Lesson.find({ moduleId: id }).select('_id').lean();
  await Promise.all(lessons.map((l) => removeLessonData(l._id)));
  await Lesson.deleteMany({ moduleId: id });
  await CourseModule.deleteOne({ _id: id });
}

// ── lessons ──────────────────────────────────────────────────────────────────
/** Every download must be a finished PDF upload; quizzes take none. */
async function checkedDownloads(kind: string, list: { title: string; assetId: string }[]) {
  if (list.length && kind === 'quiz') throw createError('Quiz lessons take no downloads.', 400);
  return Promise.all(list.map(async (d) => ({ title: d.title, assetId: await assertAsset(d.assetId, ['pdf']) })));
}

async function removeLessonData(lessonId: Types.ObjectId): Promise<void> {
  const quiz = await Quiz.findOne({ lessonId }).select('_id').lean();
  await Promise.all([
    quiz ? QuizAttempt.deleteMany({ quizId: quiz._id }) : null,
    Quiz.deleteMany({ lessonId }),
    LessonProgress.deleteMany({ lessonId }),
    Submission.deleteMany({ lessonId }),
  ]);
}

export async function createLesson(moduleId: Types.ObjectId, input: z.infer<typeof LessonCreateSchema>) {
  const mod = await CourseModule.findById(moduleId).select('courseId').lean();
  if (!mod) throw createError('Module not found.', 404);
  if (input.assetId && input.kind !== 'video') throw createError('Only video lessons take a file.', 400);
  if (input.audioAssetId && input.kind === 'quiz') throw createError('Quiz lessons take no narration.', 400);

  const assetId = input.assetId ? await assertAsset(input.assetId, ['video']) : undefined;
  const audioAssetId = input.audioAssetId ? await assertAsset(input.audioAssetId, ['audio']) : undefined;
  const downloads = await checkedDownloads(input.kind, input.downloads ?? []);
  const lesson = await Lesson.create({
    ...input,
    assetId,
    audioAssetId,
    downloads,
    courseId: mod.courseId,
    moduleId,
    order: await nextOrder(Lesson, { moduleId }),
  });
  await markPublished([assetId, audioAssetId, ...downloads.map((d) => d.assetId)]);
  return lesson;
}

export async function updateLesson(id: Types.ObjectId, input: z.infer<typeof LessonUpdateSchema>) {
  const lesson = await Lesson.findById(id).select('kind').lean();
  if (!lesson) throw createError('Lesson not found.', 404);

  const { assetId, audioAssetId, downloads, ...plain } = input;
  const set: Record<string, unknown> = { ...plain };
  if (downloads) set.downloads = await checkedDownloads(lesson.kind, downloads);
  const unset: Record<string, 1> = {};
  if (assetId !== undefined && lesson.kind !== 'video') throw createError('Only video lessons take a file.', 400);
  if (assetId === null) unset.assetId = 1;
  else if (assetId) set.assetId = await assertAsset(assetId, ['video']);
  if (audioAssetId !== undefined && lesson.kind === 'quiz') throw createError('Quiz lessons take no narration.', 400);
  if (audioAssetId === null) unset.audioAssetId = 1;
  else if (audioAssetId) set.audioAssetId = await assertAsset(audioAssetId, ['audio']);

  const saved = await Lesson.findByIdAndUpdate(id, buildUpdate(set, unset), { new: true });
  await markPublished([saved?.assetId, saved?.audioAssetId, ...(saved?.downloads ?? []).map((d) => d.assetId)]);
  return saved as ILesson;
}

export async function reorderLessons(moduleId: Types.ObjectId, ids: string[]): Promise<void> {
  const existing = (await Lesson.find({ moduleId }).select('_id').lean()).map((l) => l._id);
  const ordered = validatedOrder(existing, ids);
  await Lesson.bulkWrite(ordered.map((_id, i) => ({ updateOne: { filter: { _id }, update: { $set: { order: i + 1 } } } })));
}

export async function deleteLesson(id: Types.ObjectId, confirmed = false): Promise<void> {
  const lesson = await Lesson.findById(id).select('courseId').lean();
  if (!lesson) throw createError('Lesson not found.', 404);
  await assertConfirmedIfStudents(lesson.courseId, confirmed);
  await removeLessonData(id);
  await Lesson.deleteOne({ _id: id });
}

// ── quiz (studio view includes the answer key) ───────────────────────────────
export async function getQuizAdmin(lessonId: Types.ObjectId) {
  const quiz = await Quiz.findOne({ lessonId }).lean();
  if (!quiz) throw createError('This lesson has no quiz yet.', 404);
  return quiz;
}

export async function upsertQuiz(lessonId: Types.ObjectId, input: z.infer<typeof QuizSchema>) {
  const lesson = await Lesson.findById(lessonId).select('kind courseId').lean();
  if (!lesson) throw createError('Lesson not found.', 404);
  if (lesson.kind !== 'quiz') throw createError('Quizzes can only be attached to quiz lessons.', 400);
  return Quiz.findOneAndUpdate(
    { lessonId },
    { $set: { ...input, courseId: lesson.courseId } },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  );
}
