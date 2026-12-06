import mongoose, { Schema, Document, Types } from 'mongoose';

export type ItemKind = 'course' | 'book';
/** 'disputed' = the card holder opened a chargeback; access is suspended until Stripe closes it. */
export type OrderStatus = 'pending' | 'paid' | 'refunded' | 'failed' | 'disputed';

export interface IOrder extends Document {
  userId: Types.ObjectId;
  /** Title and price are snapshots: later catalog edits never rewrite history. */
  items: { kind: ItemKind; itemId: Types.ObjectId; title: string; priceCents: number }[];
  /** List price at checkout; replaced by the amount actually charged once paid. */
  amountCents: number;
  /** List price minus amount charged (promo codes). 0 when there was no discount. */
  discountCents: number;
  currency: string;
  provider: 'stripe';
  providerRef?: string; // Stripe checkout session id; unique => fulfilment is idempotent
  paymentRef?: string; // Stripe payment_intent id, used to match refunds
  invoiceRef?: string; // Stripe invoice id (created at checkout), for the buyer's PDF invoice
  status: OrderStatus;
  paidAt?: Date;
  /** When the buyer accepted the terms and the loss of the withdrawal right, and which wording. */
  termsAcceptedAt?: Date;
  termsVersion?: string;
  createdAt: Date;
}

const OrderSchema = new Schema<IOrder>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    items: {
      type: [
        {
          _id: false,
          kind: { type: String, enum: ['course', 'book'], required: true },
          itemId: { type: Schema.Types.ObjectId, required: true },
          title: { type: String, required: true },
          priceCents: { type: Number, required: true },
        },
      ],
      validate: (v: unknown[]) => v.length > 0,
    },
    amountCents: { type: Number, required: true, min: 0 },
    discountCents: { type: Number, default: 0, min: 0 },
    currency: { type: String, required: true, lowercase: true },
    provider: { type: String, enum: ['stripe'], default: 'stripe' },
    providerRef: { type: String, unique: true, sparse: true },
    paymentRef: { type: String, index: true, sparse: true },
    invoiceRef: { type: String },
    status: { type: String, enum: ['pending', 'paid', 'refunded', 'failed', 'disputed'], default: 'pending', index: true },
    paidAt: { type: Date },
    termsAcceptedAt: { type: Date },
    termsVersion: { type: String },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export const Order = mongoose.model<IOrder>('AcademyOrder', OrderSchema);
