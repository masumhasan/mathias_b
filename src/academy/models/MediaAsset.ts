import mongoose, { Schema, Document, Types } from 'mongoose';

export type AssetKind = 'video' | 'pdf' | 'image' | 'audio';
export type AssetStatus = 'uploaded' | 'ready' | 'published';

export interface IMediaAsset extends Document {
  storageKey: string; // generated name, never the client's filename
  originalName: string; // display only
  mime: string; // from our own signature sniffing, not the client header
  size: number;
  kind: AssetKind;
  status: AssetStatus;
  ownerId: Types.ObjectId;
  createdAt: Date;
}

const MediaAssetSchema = new Schema<IMediaAsset>(
  {
    storageKey: { type: String, required: true, unique: true },
    originalName: { type: String, required: true, maxlength: 255 },
    mime: { type: String, required: true },
    size: { type: Number, required: true, min: 0 },
    kind: { type: String, enum: ['video', 'pdf', 'image', 'audio'], required: true, index: true },
    status: { type: String, enum: ['uploaded', 'ready', 'published'], default: 'uploaded' },
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export const MediaAsset = mongoose.model<IMediaAsset>('AcademyMediaAsset', MediaAssetSchema);
