import type { Types, UpdateQuery } from 'mongoose';
import { createError } from '../../middleware/errorHandler';
import { Course } from '../models/Course';
import { CourseModule } from '../models/Module';
import { Lesson, ILesson } from '../models/Lesson';
import { Quiz, QuizAttempt } from '../models/Quiz';
import { Submission } from '../models/Submission';
import { MediaAsset } from '../models/MediaAsset';
import { LessonProgress, ILessonProgress } from '../models/LessonProgress';
import { canAccessCourse, canViewLesson } from './accessService';
import { signedMediaUrl } from './mediaService';
import { percent, progressByCourse } from './learnService';

/** "Module 00": the studio-set label, else the position. */
const moduleLabel = (m: { number?: string; order: number }): string => m.number || String(m.order).padStart(2, '0');

/** Modules in order, each with its lessons in order. The single source of "what comes next". */
async function orderedCurriculum(courseId: Types.ObjectId) {
  const [modules, lessons] = await Promise.all([
    CourseModule.find({ courseId }).sort({ order: 1 }).lean(),
    Lesson.find({ courseId }).sort({ order: 1 }).select('moduleId kind title order freePreview durationSec').lean(),
  ]);
  const byModule = new Map<string, typeof lessons>();
  for (const l of lessons) byModule.set(String(l.moduleId), [...(byModule.get(String(l.moduleId)) ?? []), l]);
  const modulesWithLessons = modules.map((m) => ({ ...m, lessons: byModule.get(String(m._id)) ?? [] }));
  return { modules: modulesWithLessons, flat: modulesWithLessons.flatMap((m) => m.lessons) };
}

/** Course player sidebar: full curriculum with this learner's progress. Enrolled (or admin) only. */
export async function getLearnCurriculum(userId: string, slug: string) {
  const course = await Course.findOne({ slug }).select('slug title landing').lean();
  if (!course) throw createError('Course not found.', 404);
  if (!(await canAccessCourse(userId, course._id))) throw createError('Enrol in this course to start learning.', 403);

  const [{ modules, flat }, rows, summary, quizzes] = await Promise.all([
    orderedCurriculum(course._id),
    LessonProgress.find({ userId, courseId: course._id }).lean(),
    progressByCourse(userId, [course._id]),
    Quiz.aggregate<{ lessonId: Types.ObjectId; n: number }>([
      { $match: { courseId: course._id } },
      { $project: { lessonId: 1, n: { $size: '$questions' } } },
    ]),
  ]);
  const questionCount = new Map(quizzes.map((q) => [String(q.lessonId), q.n]));
  const byLesson = new Map(rows.map((r) => [String(r.lessonId), r]));
  const done = summary.get(String(course._id));

  return {
    course: {
      id: course._id,
      slug: course.slug,
      title: course.title,
      lessonCount: flat.length,
      completedCount: done?.done ?? 0,
      progressPct: percent(done?.done ?? 0, flat.length),
      resumeLessonId: done?.resumeLessonId ?? flat[0]?._id ?? null,
      legalNotice: course.landing?.legalNotice ?? null,
    },
    modules: modules.map((m) => ({
      id: m._id,
      number: moduleLabel(m),
      title: m.title,
      promise: m.promise ?? null,
      order: m.order,
      // The module check is not a "lesson" in the course's own wording; minutes are summed from lesson durations.
      lessonCount: m.lessons.filter((l) => l.kind !== 'quiz').length,
      minutes: Math.round(m.lessons.reduce((n, l) => n + l.durationSec, 0) / 60),
      lessons: m.lessons.map((l) => ({
        questionCount: l.kind === 'quiz' ? (questionCount.get(String(l._id)) ?? 0) : null,
        id: l._id,
        kind: l.kind,
        title: l.title,
        order: l.order,
        durationSec: l.durationSec,
        freePreview: l.freePreview,
        completed: byLesson.get(String(l._id))?.completed ?? false,
        positionSec: byLesson.get(String(l._id))?.positionSec ?? 0,
      })),
    })),
  };
}

/** One lesson. Enrolled, admin, or a free preview. Quiz answers never leave the server. */
export async function getLesson(userId: string, lesson: ILesson) {
  if (!(await canViewLesson(userId, lesson))) throw createError('Enrol in this course to view this lesson.', 403);

  const [quiz, progress, { flat, modules }, submission] = await Promise.all([
    lesson.kind === 'quiz' ? Quiz.findOne({ lessonId: lesson._id }).lean() : null,
    LessonProgress.findOne({ userId, lessonId: lesson._id }).lean(),
    orderedCurriculum(lesson.courseId),
    lesson.kind === 'assignment' ? Submission.findOne({ userId, lessonId: lesson._id }).lean() : null,
  ]);
  const attempts = quiz
    ? await QuizAttempt.find({ userId, quizId: quiz._id }).sort({ createdAt: -1 }).limit(5).select('scorePct passed createdAt').lean()
    : [];
  const files = lesson.downloads?.length ? await MediaAsset.find({ _id: { $in: lesson.downloads.map((d) => d.assetId) } }).select('size').lean() : [];
  const sizes = new Map(files.map((f) => [String(f._id), f.size]));
  const at = flat.findIndex((l) => String(l._id) === String(lesson._id));
  const mod = modules.find((m) => String(m._id) === String(lesson.moduleId));
  const teaching = mod?.lessons.filter((l) => l.kind !== 'quiz') ?? [];

  return {
    id: lesson._id,
    courseId: lesson.courseId,
    moduleId: lesson.moduleId,
    kind: lesson.kind,
    title: lesson.title,
    freePreview: lesson.freePreview,
    durationSec: lesson.durationSec,
    body: lesson.body ?? null,
    hook: lesson.hook ?? null,
    points: lesson.points ?? [],
    mistake: lesson.mistake ?? null,
    checklist: lesson.checklist ?? [],
    sources: lesson.sources ?? [],
    video: lesson.assetId ? { url: signedMediaUrl(userId, lesson.assetId) } : null,
    audio: lesson.audioAssetId ? { url: signedMediaUrl(userId, lesson.audioAssetId) } : null,
    downloads: (lesson.downloads ?? []).map((d) => ({
      title: d.title,
      size: sizes.get(String(d.assetId)) ?? 0,
      url: `${signedMediaUrl(userId, d.assetId)}&download=1`, // saved to disk, not opened inline
    })),
    module: mod
      ? {
          number: moduleLabel(mod),
          title: mod.title,
          // "Lesson 2 of 3" counts teaching lessons only; the module check has no position.
          position: lesson.kind === 'quiz' ? null : teaching.findIndex((l) => String(l._id) === String(lesson._id)) + 1,
          lessonCount: teaching.length,
        }
      : null,
    quiz: quiz
      ? {
          id: quiz._id,
          passMarkPct: quiz.passMarkPct,
          // correctIndex is deliberately not copied
          questions: quiz.questions.map((q) => ({ prompt: q.prompt, options: q.options })),
          attempts: attempts.map((a) => ({ scorePct: a.scorePct, passed: a.passed, createdAt: a.createdAt })),
        }
      : null,
    submission: submission
      ? { text: submission.text, status: submission.status, feedback: submission.feedback ?? null, updatedAt: submission.updatedAt }
      : null,
    progress: { completed: progress?.completed ?? false, positionSec: progress?.positionSec ?? 0, checks: progress?.checks ?? [] },
    prevLessonId: at > 0 ? flat[at - 1]._id : null,
    nextLessonId: at >= 0 && at < flat.length - 1 ? flat[at + 1]._id : null,
    nextLessonKind: at >= 0 && at < flat.length - 1 ? flat[at + 1].kind : null,
  };
}

export interface ProgressInput {
  completed?: boolean;
  positionSec?: number;
  checks?: number[];
}

/** Upsert one lesson's progress. Needs real enrolment: a free preview does not track progress. */
export async function recordProgress(userId: string, lesson: ILesson, input: ProgressInput) {
  if (!(await canAccessCourse(userId, lesson.courseId))) throw createError('Enrol in this course to track progress.', 403);

  const set: Partial<ILessonProgress> = { courseId: lesson.courseId };
  const update: UpdateQuery<ILessonProgress> = { $set: set };
  if (input.positionSec !== undefined) set.positionSec = input.positionSec;
  if (input.checks !== undefined) set.checks = [...new Set(input.checks)].sort((a, b) => a - b);
  if (input.completed !== undefined) set.completed = input.completed;
  if (input.completed === false) update.$unset = { completedAt: 1 };

  await LessonProgress.updateOne({ userId, lessonId: lesson._id }, update, { upsert: true });
  if (input.completed) await LessonProgress.updateOne({ userId, lessonId: lesson._id, completedAt: null }, { completedAt: new Date() });

  // Position pings (every 10 s per viewer) ignore the totals, so skip the two summary queries for them.
  if (input.completed === undefined) return null;

  const [summary, lessonCount] = await Promise.all([
    progressByCourse(userId, [lesson.courseId]),
    Lesson.countDocuments({ courseId: lesson.courseId }),
  ]);
  const done = summary.get(String(lesson.courseId))?.done ?? 0;
  return { completedCount: done, lessonCount, progressPct: percent(done, lessonCount) };
}
