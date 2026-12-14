/**
 * GroupPaymentShare Mongoose model – per-participant frozen payment share
 * for "Order Together" checkouts (Host Pays All or Split Bill).
 */
import mongoose, { Model, Schema, Types } from "mongoose";

export enum GroupShareStatus {
  UNPAID = "unpaid",
  PROCESSING = "processing",
  PAID = "paid",
  REFUNDED = "refunded",
  WAIVED = "waived",
}

export interface IGroupPaymentShare {
  groupCartId: Types.ObjectId;
  participantUserId: Types.ObjectId;
  participantName: string;
  participantAvatar?: string;

  // Frozen exact paisa breakdown (itemsSubtotalPaisa - discountPaisa + taxPaisa + deliveryFeePaisa + tipPaisa === totalPaisa)
  itemsSubtotalPaisa: number;
  discountPaisa: number;
  taxPaisa: number;
  deliveryFeePaisa: number;
  tipPaisa: number;
  totalPaisa: number;

  status: GroupShareStatus;
  paidByUserId?: Types.ObjectId;
  paidByName?: string;
  paymentMethod?: string;
  activeSessionId?: string;
  activeSessionLockUntil?: Date;
  activePayerUserId?: Types.ObjectId;
  transactionId?: string;
  paidAt?: Date;

  refundAttempts: number;
  lastRefundError?: string;
  refundedAt?: Date;
  refundReason?: string;

  createdAt: Date;
  updatedAt: Date;
}

export type GroupPaymentShareDocument = mongoose.HydratedDocument<IGroupPaymentShare>;

const groupPaymentShareSchema = new Schema<IGroupPaymentShare>(
  {
    groupCartId: {
      type: Schema.Types.ObjectId,
      ref: "GroupCart",
      required: true,
      index: true,
    },
    participantUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    participantName: { type: String, required: true, trim: true, maxlength: 120 },
    participantAvatar: { type: String, trim: true },

    itemsSubtotalPaisa: { type: Number, required: true, min: 0 },
    discountPaisa: { type: Number, required: true, default: 0, min: 0 },
    taxPaisa: { type: Number, required: true, default: 0, min: 0 },
    deliveryFeePaisa: { type: Number, required: true, default: 0, min: 0 },
    tipPaisa: { type: Number, required: true, default: 0, min: 0 },
    totalPaisa: { type: Number, required: true, min: 0 },

    status: {
      type: String,
      enum: Object.values(GroupShareStatus),
      default: GroupShareStatus.UNPAID,
      index: true,
    },
    paidByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    paidByName: { type: String, trim: true },
    paymentMethod: { type: String, trim: true },
    activeSessionId: { type: String, trim: true },
    activeSessionLockUntil: { type: Date },
    activePayerUserId: { type: Schema.Types.ObjectId, ref: "User" },
    transactionId: { type: String, trim: true },
    paidAt: { type: Date },

    refundAttempts: { type: Number, default: 0, min: 0 },
    lastRefundError: { type: String, trim: true, maxlength: 500 },
    refundedAt: { type: Date },
    refundReason: { type: String, trim: true, maxlength: 300 },
  },
  { timestamps: true },
);

// Strictly one share per participant per group cart
groupPaymentShareSchema.index(
  { groupCartId: 1, participantUserId: 1 },
  { unique: true, name: "unique_share_per_participant" },
);

// Prevent duplicate payment transaction binding to shares
groupPaymentShareSchema.index(
  { transactionId: 1 },
  { unique: true, sparse: true, name: "unique_share_transaction" },
);

groupPaymentShareSchema.index({ groupCartId: 1, status: 1 });

const GroupPaymentShare: Model<IGroupPaymentShare> = mongoose.model<IGroupPaymentShare>(
  "GroupPaymentShare",
  groupPaymentShareSchema,
);

export default GroupPaymentShare;
