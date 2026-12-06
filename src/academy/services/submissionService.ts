import { createError } from '../../middleware/errorHandler';
import type { ILesson } from '../models/Lesson';
import { Submission } from '../models/Submission';
import { canAccessCourse } from './accessService';
import { recordProgress } from './lessonService';

/** Save (or replace) the learner's answer to an assignment lesson. Submitting counts as completing it. */
export async function submitAssignment(userId: string, lesson: ILesson, text: string) {
  if (lesson.kind !== 'assignment') throw createError('This lesson does not take a submission.', 400);
  if (!(await canAccessCourse(userId, lesson.courseId))) throw createError('Enrol in this course to submit work.', 403);

  const saved = await Submission.findOneAndUpdate(
    { userId, lessonId: lesson._id },
    { $set: { text, courseId: lesson.courseId, status: 'submitted' }, $unset: { reviewedAt: 1 } },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  );
  await recordProgress(userId, lesson, { completed: true });
  return { text: saved.text, status: saved.status, feedback: saved.feedback ?? null, updatedAt: saved.updatedAt };
}
