import mongoose, { Schema, Document, Types } from 'mongoose';

export interface ISubmission extends Document {
  userId: Types.ObjectId;
  courseId: Types.ObjectId;
  lessonId: Types.ObjectId;
  text: string;
  status: 'submitted' | 'reviewed';
  feedback?: string;
  reviewedAt?: Date;
  updatedAt: Date;
}

/** One assignment answer per learner per lesson; a resubmission replaces the text and re-opens review. */
const SubmissionSchema = new Schema<ISubmission>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    courseId: { type: Schema.Types.ObjectId, ref: 'AcademyCourse', required: true, index: true },
    lessonId: { type: Schema.Types.ObjectId, ref: 'AcademyLesson', required: true },
    text: { type: String, required: true, maxlength: 10_000 },
    status: { type: String, enum: ['submitted', 'reviewed'], default: 'submitted', index: true },
    feedback: { type: String, maxlength: 5_000 },
    reviewedAt: { type: Date },
  },
  { timestamps: { createdAt: false, updatedAt: true } },
);
SubmissionSchema.index({ userId: 1, lessonId: 1 }, { unique: true });

export const Submission = mongoose.model<ISubmission>('AcademySubmission', SubmissionSchema);
