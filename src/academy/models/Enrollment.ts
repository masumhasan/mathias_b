import mongoose, { Schema, Document, Types } from 'mongoose';
import type { ItemKind } from './Order';

export interface IEnrollment extends Document {
  userId: Types.ObjectId;
  kind: ItemKind;
  itemId: Types.ObjectId;
  orderId?: Types.ObjectId; // absent for admin grants
  source: 'purchase' | 'admin' | 'free';
  grantedAt: Date;
  revokedAt?: Date; // kept (not deleted) so refunds leave an audit trail
}

const EnrollmentSchema = new Schema<IEnrollment>({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  kind: { type: String, enum: ['course', 'book'], required: true },
  itemId: { type: Schema.Types.ObjectId, required: true },
  orderId: { type: Schema.Types.ObjectId, ref: 'AcademyOrder', index: true, sparse: true },
  source: { type: String, enum: ['purchase', 'admin', 'free'], default: 'purchase' },
  grantedAt: { type: Date, default: Date.now },
  revokedAt: { type: Date },
});
// One row per user+item: makes grants idempotent under webhook replays.
EnrollmentSchema.index({ userId: 1, kind: 1, itemId: 1 }, { unique: true });
EnrollmentSchema.index({ itemId: 1, kind: 1 });

export const Enrollment = mongoose.model<IEnrollment>('AcademyEnrollment', EnrollmentSchema);
