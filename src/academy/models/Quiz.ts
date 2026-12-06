import mongoose, { Schema, Document, Types } from 'mongoose';

export interface IQuiz extends Document {
  lessonId: Types.ObjectId;
  courseId: Types.ObjectId;
  passMarkPct: number;
  /** correctIndex is server-only: every learner-facing query must exclude it. */
  questions: { prompt: string; options: string[]; correctIndex: number; why?: string }[];
}

const QuizSchema = new Schema<IQuiz>({
  lessonId: { type: Schema.Types.ObjectId, ref: 'AcademyLesson', required: true, unique: true },
  courseId: { type: Schema.Types.ObjectId, ref: 'AcademyCourse', required: true, index: true },
  passMarkPct: { type: Number, default: 70, min: 1, max: 100 },
  questions: {
    type: [
      {
        _id: false,
        prompt: { type: String, required: true },
        options: { type: [String], required: true },
        correctIndex: { type: Number, required: true, min: 0 },
        why: { type: String, maxlength: 1000 }, // shown with the right answer after an attempt
      },
    ],
    default: [],
  },
});

export const Quiz = mongoose.model<IQuiz>('AcademyQuiz', QuizSchema);

export interface IQuizAttempt extends Document {
  userId: Types.ObjectId;
  quizId: Types.ObjectId;
  answers: number[];
  scorePct: number;
  passed: boolean;
  createdAt: Date;
}

const QuizAttemptSchema = new Schema<IQuizAttempt>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    quizId: { type: Schema.Types.ObjectId, ref: 'AcademyQuiz', required: true },
    answers: { type: [Number], required: true },
    scorePct: { type: Number, required: true },
    passed: { type: Boolean, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
QuizAttemptSchema.index({ userId: 1, quizId: 1, createdAt: -1 });

export const QuizAttempt = mongoose.model<IQuizAttempt>('AcademyQuizAttempt', QuizAttemptSchema);
