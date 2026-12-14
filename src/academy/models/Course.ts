import mongoose, { Schema, Document, Types } from 'mongoose';

export type CourseFormat = 'video' | 'ebook';
export type PublishStatus = 'draft' | 'published';

/** Landing-page copy. Shape is validated by zod on write (schemas.ts), stored as-is. */
export interface CourseLanding {
  overline?: string;
  subtitle?: string;
  lead?: string;
  language?: string;
  specs?: string[];
  outcomes?: { title: string; text: string }[];
  prerequisites?: { label: string; text: string }[];
  faqs?: { question: string; answer: string }[];
  instructor?: { name: string; title?: string; location?: string; bio?: string };
  legalNotice?: string;
}

export interface ICourse extends Document {
  slug: string;
  title: string;
  categories: string[];
  format: CourseFormat;
  priceCents: number;
  listPriceCents?: number;
  currency: string;
  status: PublishStatus;
  featured: boolean;
  coverAssetId?: Types.ObjectId;
  landing: CourseLanding;
  createdAt: Date;
  updatedAt: Date;
}

const CourseSchema = new Schema<ICourse>(
  {
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    title: { type: String, required: true, trim: true },
    categories: { type: [String], default: [], index: true },
    format: { type: String, enum: ['video', 'ebook'], default: 'video' },
    priceCents: { type: Number, required: true, min: 0 },
    listPriceCents: { type: Number, min: 0 },
    currency: { type: String, default: 'eur', lowercase: true },
    status: { type: String, enum: ['draft', 'published'], default: 'draft', index: true },
    featured: { type: Boolean, default: false },
    coverAssetId: { type: Schema.Types.ObjectId, ref: 'AcademyMediaAsset' },
    landing: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true },
);

export const Course = mongoose.model<ICourse>('AcademyCourse', CourseSchema);
