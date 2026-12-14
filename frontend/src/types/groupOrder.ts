/**
 * Types for "Order Together" (Group Cart + Split-Bill / Host-Pays-All Checkout).
 * Mirrors backend serializers in backend/src/services/group-order/group-cart.service.ts.
 */

export type GroupCartStatus =
  | "OPEN"
  | "LOCKED"
  | "AWAITING_PAYMENT"
  | "PLACED"
  | "CANCELLED"
  | "EXPIRED";

export type GroupPaymentMode = "host_pays" | "split_bill";

export type GroupShareStatus =
  | "UNPAID"
  | "PROCESSING"
  | "PAID"
  | "WAIVED"
  | "REFUNDED";

export interface GroupDeliveryAddressFull {
  street: string;
  apartment?: string;
  area: string;
  district: string;
  coordinates: {
    latitude: number;
    longitude: number;
  };
}

export interface GroupDeliveryAddressRedacted {
  area: string;
  district: string;
}

export type GroupDeliveryAddressView =
  | GroupDeliveryAddressFull
  | GroupDeliveryAddressRedacted;

export interface GroupItemOption {
  optionId?: string;
  name: string;
  pricePaisa: number;
  price: number;
}

export interface GroupCartItem {
  _id: string;
  addedByUserId: string;
  addedByName: string;
  addedByAvatar?: string;
  menuItemId: string;
  name: string;
  image?: string;
  unitPricePaisa: number;
  unitPrice: number;
  quantity: number;
  variants: GroupItemOption[];
  addons: GroupItemOption[];
  lineTotalPaisa: number;
  lineTotal: number;
  specialInstructions?: string;
  addedAt: string;
}

export interface GroupParticipant {
  userId: string;
  name: string;
  avatar?: string;
  isHost: boolean;
  isReady: boolean;
  joinedAt: string;
  itemsSubtotalPaisa: number;
  itemsSubtotal: number;
}

export interface GroupPricingView {
  subtotalPaisa: number;
  subtotal: number;
  couponDiscountPaisa: number;
  couponDiscount: number;
  campaignDiscountPaisa: number;
  campaignDiscount: number;
  totalDiscountPaisa: number;
  totalDiscount: number;
  taxPaisa: number;
  tax: number;
  deliveryFeeOriginalPaisa: number;
  deliveryFeeOriginal: number;
  deliveryFeeDiscountPaisa: number;
  deliveryFeeDiscount: number;
  deliveryFeeChargedPaisa: number;
  deliveryFeeCharged: number;
  tipPaisa: number;
  tip: number;
  grandTotalPaisa: number;
  grandTotal: number;
  deliveryDistanceKm: number;
  deliveryDurationMin: number;
  deliveryRouteProvider: string;
  deliveryIsEstimate: boolean;
  deliveryCampaignSnapshot?: {
    campaignId?: string;
    name?: string;
    waivedAmount?: number;
  };
}

export interface GroupParticipantBreakdown {
  participantUserId: string;
  participantName: string;
  participantAvatar?: string;
  itemsSubtotalPaisa: number;
  itemsSubtotal: number;
  discountPaisa: number;
  discount: number;
  taxPaisa: number;
  tax: number;
  deliveryFeePaisa: number;
  deliveryFee: number;
  tipPaisa: number;
  tip: number;
  totalPaisa: number;
  total: number;
  isWaived: boolean;
}

export interface GroupPaymentShareView {
  _id: string;
  participantUserId: string;
  participantName: string;
  participantAvatar?: string;
  itemsSubtotalPaisa: number;
  itemsSubtotal: number;
  discountPaisa: number;
  discount: number;
  taxPaisa: number;
  tax: number;
  deliveryFeePaisa: number;
  deliveryFee: number;
  tipPaisa: number;
  tip: number;
  totalPaisa: number;
  total: number;
  status: GroupShareStatus;
  paidByUserId?: string;
  paidByName?: string;
  paidAt?: string;
  refundedAt?: string;
  refundReason?: string;
  paymentMethod?: string;
  transactionId?: string;
  canPay: boolean;
}

export interface GroupCartData {
  _id: string;
  inviteCode: string;
  hostId: string;
  restaurantId: string;
  restaurantName: string;
  restaurantLogo?: string;
  status: GroupCartStatus;
  version: number;
  maxParticipants: number;
  perPersonCapPaisa?: number;
  perPersonCap?: number;
  deadlineAt?: string;
  lockedAt?: string;
  lockedBy?: "host" | "deadline";
  paymentMode?: GroupPaymentMode;
  paymentWindowSeconds: number;
  paymentStartedAt?: string;
  paymentDeadlineAt?: string;
  couponCode?: string;
  specialInstructions?: string;
  deliveryAddress?: GroupDeliveryAddressView;
  frozenPricing?: GroupPricingView;
  orderId?: string;
  cancelReason?: string;
  cancelledAt?: string;
  expiredAt?: string;
  placedAt?: string;
  createdAt: string;
  participants: GroupParticipant[];
  items: GroupCartItem[];
}

export interface GroupCartMySummary {
  userId: string;
  isHost: boolean;
  isReady: boolean;
  itemsSubtotalPaisa: number;
  itemsSubtotal: number;
  capRemainingPaisa?: number;
  capRemaining?: number;
  myShare: GroupPaymentShareView | null;
}

export interface GroupCartView {
  serverNow: string;
  groupCart: GroupCartData;
  shares: GroupPaymentShareView[];
  participantBreakdowns: GroupParticipantBreakdown[];
  mySummary: GroupCartMySummary;
}

export interface GroupPublicPreview {
  inviteCode: string;
  restaurantId: string;
  restaurantName: string;
  restaurantLogo?: string;
  hostFirstName: string;
  status: GroupCartStatus;
  participantCount: number;
  maxParticipants: number;
  deadlineAt?: string;
  perPersonCap?: number;
  serverNow: string;
}

export interface GroupCartListItem {
  _id: string;
  inviteCode: string;
  restaurantId: string;
  restaurantName: string;
  restaurantLogo?: string;
  status: GroupCartStatus;
  isHost: boolean;
  participantCount: number;
  maxParticipants: number;
  itemCount: number;
  subtotal: number;
  grandTotal?: number;
  paymentMode?: GroupPaymentMode;
  deadlineAt?: string;
  paymentDeadlineAt?: string;
  orderId?: string;
  createdAt: string;
}

export interface GroupCheckoutQuote {
  pricing: GroupPricingView;
  breakdowns: GroupParticipantBreakdown[];
  quoteSignature: string;
}

export interface GroupCartSocketEvent {
  inviteCode: string;
  version: number;
  status: GroupCartStatus;
  eventType: string;
  actorId?: string;
  orderId?: string;
  reason?: string;
}

/** Payloads for mutations */
export interface CreateGroupCartPayload {
  restaurantId: string;
  deadlineAt?: string;
  perPersonCap?: number;
  maxParticipants?: number;
  copyFromPersonalCart?: boolean;
}

export interface UpdateGroupSettingsPayload {
  deadlineAt?: string | null;
  perPersonCap?: number | null;
  maxParticipants?: number;
}

export interface AddGroupItemPayload {
  menuItemId: string;
  quantity: number;
  variants?: Array<{ optionId?: string; variantId?: string; name?: string }>;
  addons?: Array<{ optionId?: string; addonId?: string; name?: string }>;
  specialInstructions?: string;
}

export interface UpdateGroupItemPayload {
  quantity?: number;
  specialInstructions?: string | null;
}

export interface QuoteGroupCheckoutPayload {
  deliveryAddress: GroupDeliveryAddressFull;
  couponCode?: string;
  tipAmount?: number;
}

export interface StartGroupCheckoutPayload {
  deliveryAddress: GroupDeliveryAddressFull;
  paymentMode: GroupPaymentMode;
  hostPaymentMethod?:
    | "card"
    | "bkash"
    | "nagad"
    | "rocket"
    | "upay"
    | "cash_on_delivery";
  couponCode?: string;
  tipAmount?: number;
  specialInstructions?: string;
  quoteSignature?: string;
  expectedChargedFee?: number;
}

export interface StartGroupCheckoutResponse extends GroupCartView {
  order?: { _id: string; orderNumber: string } | null;
  cancelled?: boolean;
  reason?: string;
}
