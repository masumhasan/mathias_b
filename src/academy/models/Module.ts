import mongoose, { Schema, Document, Types } from 'mongoose';

export interface IModule extends Document {
  courseId: Types.ObjectId;
  title: string;
  order: number;
  freePreview: boolean;
  number?: string; // label shown as "Module 00"; falls back to the position when empty
  promise?: string; // one-sentence outcome shown on the module card
}

const ModuleSchema = new Schema<IModule>({
  courseId: { type: Schema.Types.ObjectId, ref: 'AcademyCourse', required: true, index: true },
  title: { type: String, required: true, trim: true },
  order: { type: Number, required: true, default: 0 },
  freePreview: { type: Boolean, default: false },
  number: { type: String, trim: true, maxlength: 10 },
  promise: { type: String, trim: true, maxlength: 500 },
});

export const CourseModule = mongoose.model<IModule>('AcademyModule', ModuleSchema);
