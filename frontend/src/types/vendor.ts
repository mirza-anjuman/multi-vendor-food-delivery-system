/**
 * Vendor-specific TypeScript type definitions.
 */
import type { MenuCategory, MenuItem } from '@/types/menu';

// ── Vendor Profile ─────────────────────────────────────────────

export interface VendorNotificationSettings {
  emailOnNewOrder: boolean;
  lowStockAlerts: boolean;
  reviewAlerts: boolean;
  promotionPerformance: boolean;
}

export interface VendorProfile {
  _id: string;
  userId: string;
  restaurantIds: VendorRestaurant[] | string[];
  businessName: string;
  businessLicense: string;
  taxId: string;
  bankDetails: Record<string, unknown>;
  commissionRate: number;
  isVerified: boolean;
  verificationDocuments: Record<string, unknown>[];
  autoAcceptOrders: boolean;
  notificationSettings: VendorNotificationSettings;
  createdAt: string;
  updatedAt: string;
}

export interface VendorUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  phoneNumber: string;
  profileImage?: string;
}

export interface VendorProfileData {
  user: VendorUser;
  vendorProfile: VendorProfile;
  businessName?: string;
  businessAddress?: string;
  businessPhone?: string;
  businessEmail?: string;
  bio?: string;
}

// ── Restaurant (Vendor view with all details) ──────────────────

export interface RestaurantAddress {
  street: string;
  area: string;
  district: string;
  coordinates?: { lat: number; lng: number };
}

export interface RestaurantContactInfo {
  phone: string;
  email: string;
  website?: string;
}

export interface RestaurantImages {
  logo: string;
  coverPhoto: string;
  gallery: string[];
}

export interface OperatingHoursEntry {
  day: string;
  openTime: string;
  closeTime: string;
  isOpen: boolean;
}

export interface RestaurantRating {
  average: number;
  count: number;
}

export interface VendorRestaurant {
  _id: string;
  name: string;
  description: string;
  address: RestaurantAddress;
  contactInfo: RestaurantContactInfo;
  cuisineType: string[];
  images: RestaurantImages;
  operatingHours: OperatingHoursEntry[];
  isActive: boolean;
  isTemporarilyClosed: boolean;
  closureReason?: string;
  approvalStatus: 'pending' | 'approved' | 'rejected';
  rejectionReason?: string;
  rating: RestaurantRating;
  deliveryTime: { min: number; max: number };
  deliveryFee: number;
  minimumOrder: number;
  createdAt: string;
  updatedAt: string;
  // Convenience / derived fields the API may include
  isOpen?: boolean;
  coverImage?: string;
  averageRating?: number;
  phone?: string;
  email?: string;
  locationVerified?: boolean;
  location?: {
    type: string;
    coordinates: [number, number];
  };
  estimatedDeliveryTime?: number;
  openingHours?: OperatingHoursEntry[];
}

// ── Dashboard Stats ────────────────────────────────────────────

export interface VendorDashboardStats {
  totalRevenue: number;
  totalOrders: number;
  avgOrderValue: number;
  todayRevenue: number;
  todayOrders: number;
  pendingOrders: number;
  averageRating: number;
  ordersByStatus: { status: string; count: number }[];
  recentOrders: VendorOrder[];
  popularItems: PopularItem[];
}

export interface PopularItem {
  _id: string;
  name: string;
  totalOrdered: number;
  totalRevenue: number;
  orderCount?: number;
}

// ── Analytics ──────────────────────────────────────────────────

export interface RevenueDataPoint {
  date: string;
  revenue: number;
  orders: number;
}

export interface TopSellingItem {
  _id: string;
  name: string;
  quantity: number;
  revenue: number;
}

export interface PeakHour {
  hour: number;
  orders: number;
}

export interface VendorAnalytics {
  period: string;
  revenueOverTime: RevenueDataPoint[];
  topSellingItems: TopSellingItem[];
  peakHours: PeakHour[];
  completionRate: number;
  totalOrders: number;
  totalRevenue: number;
  averageOrderValue: number;
  deliveredOrders: number;
  cancelledOrders: number;
  // Convenience aliases for pages
  revenueByDay: { date: string; revenue: number }[];
  ordersByDay: { date: string; count: number }[];
  topItems: { name: string; orderCount: number; revenue: number }[];
}

// ── Orders (Vendor view) ───────────────────────────────────────

export interface VendorOrderCustomer {
  _id: string;
  firstName: string;
  lastName: string;
  phoneNumber?: string;
  email?: string;
}

export interface VendorOrderRestaurant {
  _id: string;
  name: string;
  images?: { logo?: string };
  contactInfo?: { phone?: string; email?: string };
}

export interface VendorOrderItem {
  menuItemId: string;
  menuItem?: { name: string; image?: string };
  name: string;
  image?: string;
  price: number;
  quantity: number;
  variants?: { name: string; price: number }[];
  addons?: { name: string; price: number }[];
  specialInstructions?: string;
  itemTotal: number;
  addedBy?: {
    userId: string;
    name: string;
    avatar?: string;
  };
}

export type VendorOrderStatus =
  | 'pending'
  | 'confirmed'
  | 'preparing'
  | 'ready'
  | 'picked_up'
  | 'delivered'
  | 'cancelled';

export interface VendorOrder {
  _id: string;
  orderNumber: string;
  groupCartId?: string;
  groupInviteCode?: string;
  groupPaymentMode?: 'host_pays' | 'split_bill';
  customerId: VendorOrderCustomer | string;
  restaurantId: VendorOrderRestaurant | string;
  items: VendorOrderItem[];
  deliveryAddress: {
    street: string;
    apartment?: string;
    area: string;
    district: string;
    coordinates: { latitude: number; longitude: number };
    instructions?: string;
  };
  status: VendorOrderStatus;
  deliveryStage?: import('@/types/order').DeliveryStage;
  driverId?: string;
  etaMinutes?: number;
  statusHistory: { status: string; timestamp: string; note?: string }[];
  paymentMethod: string;
  paymentStatus: string;
  subtotal: number;
  tax: number;
  deliveryFee: number;
  deliveryFeeOriginal?: number;
  deliveryFeeDiscount?: number;
  deliveryCampaignSnapshot?: { campaignId?: string; name: string; label?: string; waivedAmount?: number };
  deliveryDistanceKm?: number;
  deliveryDurationMin?: number;
  deliveryRouteProvider?: string;
  deliveryIsEstimate?: boolean;
  discount: number;
  total: number;
  couponCode?: string;
  specialInstructions?: string;
  scheduledFor?: string;
  isScheduled?: boolean;
  scheduledReleaseAt?: string;
  scheduledReleaseStatus?: 'awaiting_release' | 'released' | 'cancelled_before_release';
  cancelReason?: string;
  createdAt: string;
  updatedAt: string;
  // Populated convenience fields
  customer?: { name: string; phone?: string; email?: string };
}

// ── Coupons ────────────────────────────────────────────────────

export interface VendorCoupon {
  _id: string;
  code: string;
  type: 'percentage' | 'fixed';
  value: number;
  minOrderAmount: number;
  minimumOrderAmount?: number;
  maxDiscount?: number;
  validFrom: string;
  validTo: string;
  startDate?: string;
  endDate?: string;
  usageLimit: number;
  perUserLimit: number;
  usedCount: number;
  maxUses?: number;
  currentUses?: number;
  applicableRestaurants: string[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CouponStats {
  coupon: VendorCoupon;
  totalUses?: number;
  totalRevenue?: number;
  totalDiscount?: number;
  stats: {
    usedCount: number;
    usageLimit: number;
    totalOrders: number;
    totalDiscount: number;
    totalRevenue: number;
  };
}

// ── Reviews (Vendor view) ──────────────────────────────────────

export interface VendorReview {
  _id: string;
  customerId:
    | {
        _id: string;
        firstName: string;
        lastName: string;
        profileImage?: string;
      }
    | string;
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

// ── Payload types ──────────────────────────────────────────────

export interface CreateRestaurantPayload {
  name: string;
  description: string;
  cuisineType: string[];
  phone: string;
  email: string;
  website?: string;
  address: {
    street: string;
    area: string;
    district: string;
  };
  openingHours?: {
    day: string;
    open: string;
    close: string;
    isClosed: boolean;
  }[];
  minimumOrder?: number;
  deliveryFee?: number;
  estimatedDeliveryTime?: number;
  // Nested API formats (alternative)
  contactInfo?: RestaurantContactInfo;
  images?: RestaurantImages;
  operatingHours?: OperatingHoursEntry[];
  deliveryTime?: { min: number; max: number };
}

export interface UpdateRestaurantPayload extends Partial<CreateRestaurantPayload> {
  isActive?: boolean;
  isTemporarilyClosed?: boolean;
  closureReason?: string;
}

export interface CreateMenuItemPayload {
  categoryId?: string;
  name: string;
  description: string;
  price: number;
  image?: string;
  dietaryTags?: string[];
  variants?: { name: string; price: number }[];
  addons?: { name: string; price: number }[];
  isAvailable?: boolean;
  stockStatus?: 'available' | 'out_of_stock' | 'hidden';
  preparationTime?: number;
  servingSize?: string;
  nutritionInfo?: {
    servingSize?: string;
    calories?: number;
    protein?: number;
    carbs?: number;
    fat?: number;
    fiber?: number;
    sodium?: number;
  } | null;
}

export interface UpdateMenuItemPayload extends Omit<
  Partial<CreateMenuItemPayload>,
  'categoryId'
> {
  categoryId?: string | null;
}

export interface CreateMenuCategoryPayload {
  name: string;
  description?: string;
  displayOrder?: number;
}

export interface UpdateMenuCategoryPayload extends Partial<CreateMenuCategoryPayload> {
  isActive?: boolean;
}

export interface CreateCouponPayload {
  code: string;
  type: 'percentage' | 'fixed';
  value: number;
  minOrderAmount?: number;
  minimumOrderAmount?: number;
  maxDiscount?: number;
  validFrom?: string;
  validTo?: string;
  startDate?: string;
  endDate?: string;
  usageLimit?: number;
  maxUses?: number;
  applicableRestaurants?: string[];
  isActive?: boolean;
}

export interface UpdateCouponPayload extends Partial<CreateCouponPayload> {}

export interface VendorOrdersParams {
  page?: number;
  limit?: number;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  restaurantId?: string;
  sortBy?: string;
}

// ── Earnings & Payouts ─────────────────────────────────────────

export interface VendorEarningsSeriesPoint {
  date: string;
  gross: number;
  net: number;
  orders: number;
}

export interface VendorEarnings {
  period: string;
  commissionRate: number;
  availableBalance: number;
  pendingPayout: number;
  totalEarnings: number;
  lifetimeGross: number;
  lifetimeNet: number;
  lifetimeOrders: number;
  periodGross: number;
  periodNet: number;
  periodOrders: number;
  totalRefunded: number;
  series: VendorEarningsSeriesPoint[];
}

export type VendorPayoutStatus =
  | 'pending'
  | 'processing'
  | 'completed'
  | 'failed';

export interface VendorPayout {
  _id: string;
  amount: number;
  periodStart: string;
  periodEnd: string;
  status: VendorPayoutStatus;
  method: string;
  orderCount: number;
  commissionTotal: number;
  transactionRef?: string;
  processedAt?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface VendorPayoutsParams {
  page?: number;
  limit?: number;
  status?: string;
}

// ── Customers (insights) ───────────────────────────────────────

export type VendorCustomerSegment = 'new' | 'returning' | 'vip';

export interface VendorCustomer {
  _id: string;
  name: string;
  email?: string;
  phone?: string;
  orders: number;
  totalSpent: number;
  lastOrder: string;
  firstOrder: string;
  segment: VendorCustomerSegment;
}

export interface VendorCustomersSummary {
  totalCustomers: number;
  newCustomers: number;
  repeatRate: number;
  avgOrdersPerCustomer: number;
}

export interface VendorCustomersParams {
  page?: number;
  limit?: number;
  search?: string;
}

// Re-export menu types for convenience
export type { MenuCategory, MenuItem };
