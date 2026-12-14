import mongoose, { Schema, Document, Types } from 'mongoose';

export interface ILessonProgress extends Document {
  userId: Types.ObjectId;
  courseId: Types.ObjectId;
  lessonId: Types.ObjectId;
  completed: boolean;
  completedAt?: Date;
  positionSec: number;
  checks: number[]; // ticked checklist items (indexes)
}

const LessonProgressSchema = new Schema<ILessonProgress>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    courseId: { type: Schema.Types.ObjectId, ref: 'AcademyCourse', required: true },
    lessonId: { type: Schema.Types.ObjectId, ref: 'AcademyLesson', required: true },
    completed: { type: Boolean, default: false },
    completedAt: { type: Date },
    positionSec: { type: Number, default: 0, min: 0 },
    checks: { type: [Number], default: [] },
  },
  { timestamps: { createdAt: false, updatedAt: true } }, // updatedAt picks the "continue learning" lesson
);
LessonProgressSchema.index({ userId: 1, lessonId: 1 }, { unique: true });
LessonProgressSchema.index({ userId: 1, courseId: 1 });

export const LessonProgress = mongoose.model<ILessonProgress>('AcademyLessonProgress', LessonProgressSchema);
