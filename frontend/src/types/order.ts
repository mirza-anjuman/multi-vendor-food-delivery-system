// Order types

export interface OrderItem {
  menuItemId: string;
  name: string;
  price: number;
  quantity: number;
  image?: string;
  variants?: { variantId?: string; name: string; price: number }[];
  addons?: { addonId?: string; name: string; price: number }[];
  specialInstructions?: string;
  itemTotal: number;
  addedBy?: {
    userId: string;
    name: string;
    avatar?: string;
  };
}

export interface DeliveryAddress {
  street: string;
  apartment?: string;
  area: string;
  district: string;
  coordinates: { latitude: number; longitude: number };
}

export type OrderStatus =
  | 'pending'
  | 'confirmed'
  | 'preparing'
  | 'ready'
  | 'picked_up'
  | 'delivered'
  | 'cancelled';

export type PaymentStatusType = 'pending' | 'paid' | 'failed' | 'refunded';

/** Fine-grained courier progress within the delivery leg (mirrors backend). */
export type DeliveryStage =
  | 'heading_to_store'
  | 'at_store'
  | 'picked_up'
  | 'heading_to_customer'
  | 'arrived';

/** The two order-scoped chat channels. */
export type MessageChannel = 'customer_driver' | 'customer_vendor';

export interface OrderMessage {
  _id: string;
  orderId: string;
  channel: MessageChannel;
  text: string;
  attachments: string[];
  senderRole: string;
  sender: {
    _id: string;
    firstName: string;
    lastName: string;
    role: string;
  };
  readBy: string[];
  createdAt: string;
  /** Client-only flag for optimistic messages awaiting server confirmation. */
  pending?: boolean;
}

export interface StatusHistoryEntry {
  status: OrderStatus;
  timestamp: string;
  actorId?: string;
  actorRole?: string;
  note?: string;
}

export interface OrderRestaurant {
  _id: string;
  name: string;
  images?: { logo?: string };
  contactInfo?: { phone?: string; email?: string };
  address?: {
    street?: string;
    area?: string;
    district?: string;
    coordinates?: { lat?: number; lng?: number };
  };
  location?: { type?: string; coordinates?: [number, number] };
}

/** Assigned rider details surfaced on the live tracking page. */
export interface OrderLiveDriver {
  _id: string;
  firstName: string;
  lastName: string;
  phoneNumber?: string;
}

export interface OrderLiveDriverProfile {
  vehicleType?: string;
  vehicleNumber?: string;
  rating?: { average: number; count: number };
  currentLocation?: { latitude: number; longitude: number };
}

export interface Order {
  _id: string;
  orderNumber: string;
  customerId: string;
  restaurantId: string | OrderRestaurant;
  groupOrderId?: string;
  groupCartId?: string;
  groupInviteCode?: string;
  groupPaymentMode?: 'host_pays' | 'split_bill';
  participantIds?: string[];
  groupParticipants?: Array<{
    userId: string;
    name: string;
    avatar?: string;
  }>;
  driverId?: string;
  items: OrderItem[];
  deliveryAddress: DeliveryAddress;
  status: OrderStatus;
  deliveryStage?: DeliveryStage;
  statusHistory: StatusHistoryEntry[];
  paymentMethod: string;
  paymentStatus: PaymentStatusType;
  transactionId?: string;
  codCollected?: boolean;
  subtotal: number;
  tax: number;
  deliveryFee: number;
  deliveryFeeOriginal?: number;
  deliveryFeeDiscount?: number;
  deliveryFeeCharged?: number;
  deliveryCampaignSnapshot?: {
    campaignId?: string;
    name?: string;
    label?: string;
    waivedAmount?: number;
  };
  deliveryDistanceKm?: number;
  deliveryDurationMin?: number;
  deliveryRouteProvider?: string;
  deliveryIsEstimate?: boolean;
  deliveryCoordinates?: {
    latitude: number;
    longitude: number;
  };
  tipAmount?: number;
  discount: number;
  total: number;
  couponCode?: string;
  specialInstructions?: string;
  estimatedDeliveryTime?: string;
  actualDeliveryTime?: string;
  scheduledFor?: string;
  isScheduled?: boolean;
  scheduledReleaseAt?: string;
  scheduledReleaseStatus?: 'awaiting_release' | 'released' | 'cancelled_before_release';
  releasedToKitchenAt?: string;
  refundPending?: boolean;
  etaMinutes?: number;
  etaUpdatedAt?: string;
  cancelReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateOrderFromCartResponse {
  orders: Order[];
  groupOrderId: string;
}

export interface OrderReview {
  _id: string;
  customerId: string;
  restaurantId: string;
  orderId: string;
  rating: number;
  title?: string;
  comment: string;
  images: string[];
  helpfulVotes: number;
  unhelpfulVotes: number;
  reply?: { text: string; repliedAt: string };
  createdAt: string;
  updatedAt: string;
}

export interface OrderDriverRating {
  _id: string;
  driverId: string;
  customerId: string;
  orderId: string;
  rating: number;
  comment?: string;
  createdAt: string;
  updatedAt: string;
}

export interface GroupOrderParticipantBreakdown {
  participantUserId: string;
  participantName: string;
  participantAvatar?: string;
  itemsSubtotal: number;
  discount: number;
  tax: number;
  deliveryFee: number;
  tip: number;
  total: number;
  isWaived?: boolean;
}

export interface GroupOrderShareSummary {
  _id: string;
  participantUserId: string;
  participantName: string;
  participantAvatar?: string;
  itemsSubtotal: number;
  discount: number;
  tax: number;
  deliveryFee: number;
  tip: number;
  total: number;
  status: string;
  paidByName?: string;
  paidAt?: string;
  refundedAt?: string;
  paymentMethod?: string;
  transactionId?: string;
}

export interface GroupOrderMyReceipt {
  itemsSubtotal: number;
  discount: number;
  tax: number;
  deliveryFee: number;
  tip: number;
  total: number;
  status: string;
  paidByName?: string;
  paidAt?: string;
  refundedAt?: string;
  paymentMethod?: string;
  transactionId?: string;
}

export interface GroupOrderDetailView {
  isHost: boolean;
  inviteCode?: string;
  paymentMode?: 'host_pays' | 'split_bill';
  participantBreakdowns?: GroupOrderParticipantBreakdown[];
  shares?: GroupOrderShareSummary[];
  myItems?: OrderItem[];
  myReceipt?: GroupOrderMyReceipt | null;
}

export interface CreateOrderPayload {
  restaurantId: string;
  items: {
    menuItemId: string;
    quantity: number;
    variants?: { optionId?: string; name?: string }[];
    addons?: { optionId?: string; name?: string }[];
    specialInstructions?: string;
  }[];
  deliveryAddress: DeliveryAddress;
  paymentMethod: string;
  couponCode?: string;
  specialInstructions?: string;
  tipAmount?: number;
  quoteSignature?: string;
  expectedChargedFee?: number;
}
