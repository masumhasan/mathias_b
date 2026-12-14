import type { Types } from 'mongoose';
import { User } from '../../../models/User';
import { Course } from '../../models/Course';
import { Lesson } from '../../models/Lesson';
import { Submission } from '../../models/Submission';
import { createError } from '../../../middleware/errorHandler';
import type { Page } from '../../lib/http';

/** Studio review queue, newest activity first. Names are looked up in three batched queries, not one per row. */
export async function listSubmissions(status: 'submitted' | 'reviewed' | undefined, { skip, limit }: Page) {
  const filter = status ? { status } : {};
  const [rows, total] = await Promise.all([
    Submission.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(limit).lean(),
    Submission.countDocuments(filter),
  ]);
  const [users, lessons, courses] = await Promise.all([
    User.find({ _id: { $in: rows.map((r) => r.userId) } }).select('email firstName lastName').lean(),
    Lesson.find({ _id: { $in: rows.map((r) => r.lessonId) } }).select('title').lean(),
    Course.find({ _id: { $in: rows.map((r) => r.courseId) } }).select('title').lean(),
  ]);
  const by = <T extends { _id: Types.ObjectId }>(list: T[]) => new Map(list.map((x) => [String(x._id), x]));
  const [u, l, c] = [by(users), by(lessons), by(courses)];

  return {
    total,
    items: rows.map((r) => {
      const user = u.get(String(r.userId));
      return {
        id: r._id,
        text: r.text,
        status: r.status,
        feedback: r.feedback ?? null,
        updatedAt: r.updatedAt,
        studentEmail: user?.email ?? null,
        studentName: user ? `${user.firstName} ${user.lastName}`.trim() : null,
        lessonTitle: l.get(String(r.lessonId))?.title ?? '(deleted)',
        courseTitle: c.get(String(r.courseId))?.title ?? '(deleted)',
      };
    }),
  };
}

export async function reviewSubmission(id: Types.ObjectId, feedback: string) {
  const s = await Submission.findByIdAndUpdate(id, { $set: { feedback, status: 'reviewed', reviewedAt: new Date() } }, { new: true });
  if (!s) throw createError('Submission not found.', 404);
  return { id: s._id, status: s.status, feedback: s.feedback };
}
