import mongoose, { Schema, Document, Types } from 'mongoose';
import type { PublishStatus } from './Course';

export interface IBook extends Document {
  slug: string;
  title: string;
  description: string;
  chapters: { title: string; summary?: string }[];
  exhibits: { title: string }[];
  priceCents: number;
  currency: string;
  status: PublishStatus;
  coverAssetId?: Types.ObjectId;
  pdfAssetId?: Types.ObjectId; // protected: only served to buyers
  createdAt: Date;
  updatedAt: Date;
}

const BookSchema = new Schema<IBook>(
  {
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, default: '', maxlength: 5000 },
    chapters: { type: [{ _id: false, title: String, summary: String }], default: [] },
    exhibits: { type: [{ _id: false, title: String }], default: [] },
    priceCents: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'eur', lowercase: true },
    status: { type: String, enum: ['draft', 'published'], default: 'draft', index: true },
    coverAssetId: { type: Schema.Types.ObjectId, ref: 'AcademyMediaAsset' },
    pdfAssetId: { type: Schema.Types.ObjectId, ref: 'AcademyMediaAsset', index: true, sparse: true },
  },
  { timestamps: true },
);

export const Book = mongoose.model<IBook>('AcademyBook', BookSchema);
