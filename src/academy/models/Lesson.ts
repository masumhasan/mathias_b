import mongoose, { Schema, Document, Types } from 'mongoose';

export type LessonKind = 'video' | 'article' | 'quiz' | 'assignment';

export interface ILesson extends Document {
  courseId: Types.ObjectId; // denormalised so access checks need no module lookup
  moduleId: Types.ObjectId;
  kind: LessonKind;
  title: string;
  order: number;
  freePreview: boolean;
  durationSec: number;
  body?: string; // article / assignment text
  assetId?: Types.ObjectId; // video file
  audioAssetId?: Types.ObjectId; // optional narration for any non-quiz lesson
  /** Structured teaching content (the "playbook" lesson layout). All optional; `body` still works on its own. */
  hook?: string;
  points: string[]; // inline Markdown, one bullet each
  mistake?: string; // "the mistake that costs people months" callout
  checklist: string[]; // "do this before you move on"
  sources: { title: string; url: string }[];
  downloads: { title: string; assetId: Types.ObjectId }[]; // PDF files learners can save (any non-quiz lesson)
}

const LessonSchema = new Schema<ILesson>({
  courseId: { type: Schema.Types.ObjectId, ref: 'AcademyCourse', required: true, index: true },
  moduleId: { type: Schema.Types.ObjectId, ref: 'AcademyModule', required: true, index: true },
  kind: { type: String, enum: ['video', 'article', 'quiz', 'assignment'], required: true },
  title: { type: String, required: true, trim: true },
  order: { type: Number, required: true, default: 0 },
  freePreview: { type: Boolean, default: false },
  durationSec: { type: Number, default: 0, min: 0 },
  body: { type: String, maxlength: 60_000 },
  assetId: { type: Schema.Types.ObjectId, ref: 'AcademyMediaAsset', index: true, sparse: true },
  audioAssetId: { type: Schema.Types.ObjectId, ref: 'AcademyMediaAsset', index: true, sparse: true },
  hook: { type: String, maxlength: 2000 },
  points: { type: [String], default: [] },
  mistake: { type: String, maxlength: 2000 },
  checklist: { type: [String], default: [] },
  sources: { type: [{ _id: false, title: { type: String, required: true }, url: { type: String, required: true } }], default: [] },
  downloads: { type: [{ _id: false, title: { type: String, required: true }, assetId: { type: Schema.Types.ObjectId, ref: 'AcademyMediaAsset', required: true } }], default: [] },
});
LessonSchema.index({ 'downloads.assetId': 1 }, { sparse: true });

export const Lesson = mongoose.model<ILesson>('AcademyLesson', LessonSchema);
