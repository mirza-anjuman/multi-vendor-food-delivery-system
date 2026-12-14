/**
 * GroupCart Mongoose model – collaborative "Order Together" cart bound to one restaurant.
 *
 * Strictly separate from single-user `Cart` and multi-vendor `Order.groupOrderId`.
 */
import mongoose, { Model, Schema, Types } from "mongoose";

export enum GroupCartStatus {
  OPEN = "OPEN",
  LOCKED = "LOCKED",
  AWAITING_PAYMENT = "AWAITING_PAYMENT",
  PLACED = "PLACED",
  CANCELLED = "CANCELLED",
  EXPIRED = "EXPIRED",
}

export type GroupPaymentMode = "host_pays" | "split_bill";

export interface IGroupParticipant {
  userId: Types.ObjectId;
  name: string;
  avatar?: string;
  isHost: boolean;
  isReady: boolean;
  joinedAt: Date;
}

export interface IGroupCartItemOption {
  optionId?: Types.ObjectId;
  name: string;
  pricePaisa: number;
}

export interface IGroupCartItem {
  _id: Types.ObjectId;
  addedByUserId: Types.ObjectId;
  addedByName: string;
  addedByAvatar?: string;
  menuItemId: Types.ObjectId;
  name: string;
  image?: string;
  unitPricePaisa: number;
  quantity: number;
  variants: IGroupCartItemOption[];
  addons: IGroupCartItemOption[];
  lineTotalPaisa: number;
  specialInstructions?: string;
  addedAt: Date;
}

export interface IGroupDeliveryAddress {
  street: string;
  apartment?: string;
  area: string;
  district: string;
  coordinates: {
    latitude: number;
    longitude: number;
  };
}

export interface IFrozenCampaignBreakdown {
  campaignId: Types.ObjectId;
  discountPaisa: number;
}

export interface IGroupFrozenPricing {
  subtotalPaisa: number;
  couponDiscountPaisa: number;
  campaignDiscountPaisa: number;
  totalDiscountPaisa: number;
  taxPaisa: number;
  deliveryFeeOriginalPaisa: number;
  deliveryFeeDiscountPaisa: number;
  deliveryFeeChargedPaisa: number;
  tipPaisa: number;
  grandTotalPaisa: number;
  deliveryDistanceKm: number;
  deliveryDurationMin: number;
  deliveryRouteProvider: string;
  deliveryIsEstimate: boolean;
  deliveryCampaignSnapshot?: {
    campaignId?: Types.ObjectId;
    name?: string;
    label?: string;
    waivedAmount?: number;
  };
  appliedCouponId?: Types.ObjectId;
  appliedCampaigns?: IFrozenCampaignBreakdown[];
}

export interface IGroupCart {
  inviteCode: string;
  hostId: Types.ObjectId;
  restaurantId: Types.ObjectId;
  restaurantName: string;
  restaurantLogo?: string;
  status: GroupCartStatus;
  version: number;
  maxParticipants: number;
  perPersonCapPaisa?: number;
  deadlineAt?: Date;
  lockedAt?: Date;
  lockedBy?: "host" | "deadline";

  participants: IGroupParticipant[];
  items: IGroupCartItem[];

  paymentMode?: GroupPaymentMode;
  paymentWindowSeconds: number;
  paymentStartedAt?: Date;
  paymentDeadlineAt?: Date;
  couponCode?: string;
  specialInstructions?: string;
  deliveryAddress?: IGroupDeliveryAddress;
  frozenPricing?: IGroupFrozenPricing;

  orderId?: Types.ObjectId;
  finalizingLockAt?: Date;
  couponConsumed: boolean;
  couponReleased: boolean;
  campaignsConsumed: boolean;
  campaignsReleased: boolean;

  cancelReason?: string;
  cancelledBy?: Types.ObjectId;
  cancelledAt?: Date;
  expiredAt?: Date;
  placedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type GroupCartDocument = mongoose.HydratedDocument<IGroupCart>;

const groupParticipantSchema = new Schema<IGroupParticipant>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    avatar: { type: String, trim: true },
    isHost: { type: Boolean, default: false },
    isReady: { type: Boolean, default: false },
    joinedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const groupCartItemOptionSchema = new Schema<IGroupCartItemOption>(
  {
    optionId: { type: Schema.Types.ObjectId },
    name: { type: String, required: true, trim: true },
    pricePaisa: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const groupCartItemSchema = new Schema<IGroupCartItem>(
  {
    addedByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    addedByName: { type: String, required: true, trim: true, maxlength: 120 },
    addedByAvatar: { type: String, trim: true },
    menuItemId: { type: Schema.Types.ObjectId, ref: "MenuItem", required: true },
    name: { type: String, required: true, trim: true },
    image: { type: String },
    unitPricePaisa: { type: Number, required: true, min: 0 },
    quantity: { type: Number, required: true, min: 1 },
    variants: { type: [groupCartItemOptionSchema], default: [] },
    addons: { type: [groupCartItemOptionSchema], default: [] },
    lineTotalPaisa: { type: Number, required: true, min: 0 },
    specialInstructions: { type: String, trim: true, maxlength: 300 },
    addedAt: { type: Date, default: Date.now },
  },
  { _id: true },
);

const groupDeliveryAddressSchema = new Schema<IGroupDeliveryAddress>(
  {
    street: { type: String, required: true, trim: true },
    apartment: { type: String, trim: true },
    area: { type: String, required: true, trim: true },
    district: { type: String, required: true, trim: true },
    coordinates: {
      latitude: { type: Number, required: true },
      longitude: { type: Number, required: true },
    },
  },
  { _id: false },
);

const frozenPricingSchema = new Schema<IGroupFrozenPricing>(
  {
    subtotalPaisa: { type: Number, required: true, min: 0 },
    couponDiscountPaisa: { type: Number, default: 0, min: 0 },
    campaignDiscountPaisa: { type: Number, default: 0, min: 0 },
    totalDiscountPaisa: { type: Number, default: 0, min: 0 },
    taxPaisa: { type: Number, required: true, min: 0 },
    deliveryFeeOriginalPaisa: { type: Number, required: true, min: 0 },
    deliveryFeeDiscountPaisa: { type: Number, default: 0, min: 0 },
    deliveryFeeChargedPaisa: { type: Number, required: true, min: 0 },
    tipPaisa: { type: Number, default: 0, min: 0 },
    grandTotalPaisa: { type: Number, required: true, min: 0 },
    deliveryDistanceKm: { type: Number, default: 0, min: 0 },
    deliveryDurationMin: { type: Number, default: 0, min: 0 },
    deliveryRouteProvider: { type: String, default: "osrm" },
    deliveryIsEstimate: { type: Boolean, default: false },
    deliveryCampaignSnapshot: {
      campaignId: { type: Schema.Types.ObjectId, ref: "DeliveryCampaign" },
      name: { type: String, trim: true },
      label: { type: String, trim: true },
      waivedAmount: { type: Number, min: 0 },
    },
    appliedCouponId: { type: Schema.Types.ObjectId, ref: "Coupon" },
    appliedCampaigns: {
      type: [
        {
          campaignId: { type: Schema.Types.ObjectId, ref: "Campaign", required: true },
          discountPaisa: { type: Number, required: true, min: 0 },
        },
      ],
      default: [],
      _id: false,
    },
  },
  { _id: false },
);

const groupCartSchema = new Schema<IGroupCart>(
  {
    inviteCode: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
      minlength: 6,
      maxlength: 6,
    },
    hostId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    restaurantId: {
      type: Schema.Types.ObjectId,
      ref: "Restaurant",
      required: true,
      index: true,
    },
    restaurantName: { type: String, required: true, trim: true },
    restaurantLogo: { type: String, trim: true },
    status: {
      type: String,
      enum: Object.values(GroupCartStatus),
      default: GroupCartStatus.OPEN,
      index: true,
    },
    version: { type: Number, default: 1, min: 1 },
    maxParticipants: { type: Number, default: 12, min: 2, max: 20 },
    perPersonCapPaisa: { type: Number, min: 100 },
    deadlineAt: { type: Date },
    lockedAt: { type: Date },
    lockedBy: { type: String, enum: ["host", "deadline"] },

    participants: { type: [groupParticipantSchema], default: [] },
    items: { type: [groupCartItemSchema], default: [] },

    paymentMode: { type: String, enum: ["host_pays", "split_bill"] },
    paymentWindowSeconds: { type: Number, default: 900, min: 1 },
    paymentStartedAt: { type: Date },
    paymentDeadlineAt: { type: Date },
    couponCode: { type: String, uppercase: true, trim: true },
    specialInstructions: { type: String, trim: true, maxlength: 500 },
    deliveryAddress: { type: groupDeliveryAddressSchema },
    frozenPricing: { type: frozenPricingSchema },

    orderId: { type: Schema.Types.ObjectId, ref: "Order", sparse: true },
    finalizingLockAt: { type: Date },
    couponConsumed: { type: Boolean, default: false },
    couponReleased: { type: Boolean, default: false },
    campaignsConsumed: { type: Boolean, default: false },
    campaignsReleased: { type: Boolean, default: false },

    cancelReason: { type: String, trim: true, maxlength: 300 },
    cancelledBy: { type: Schema.Types.ObjectId, ref: "User" },
    cancelledAt: { type: Date },
    expiredAt: { type: Date },
    placedAt: { type: Date },
  },
  { timestamps: true },
);

// Unique inviteCode among all active groups (OPEN, LOCKED, AWAITING_PAYMENT)
groupCartSchema.index(
  { inviteCode: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: {
        $in: [
          GroupCartStatus.OPEN,
          GroupCartStatus.LOCKED,
          GroupCartStatus.AWAITING_PAYMENT,
        ],
      },
    },
    name: "unique_active_invite_code",
  },
);

// Fast lookup by inviteCode for historical/terminal views too
groupCartSchema.index({ inviteCode: 1, createdAt: -1 });
groupCartSchema.index({ "participants.userId": 1, createdAt: -1 });
groupCartSchema.index({ status: 1, deadlineAt: 1 });
groupCartSchema.index({ status: 1, paymentDeadlineAt: 1 });

const GroupCart: Model<IGroupCart> = mongoose.model<IGroupCart>(
  "GroupCart",
  groupCartSchema,
);

export default GroupCart;
