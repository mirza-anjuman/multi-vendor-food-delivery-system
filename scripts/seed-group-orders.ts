/**
 * Idempotent Seed Script for "Order Together" (Group Ordering + Split-Bill Checkout).
 *
 * Seeds:
 *  - Host + 3 customer participants (verified, onboarded, with Sylhet delivery addresses)
 *  - Dedicated vendor + 2 restaurants open 24/7 with menu items suited to cap testing
 *  - Active promo coupon (GROUP10)
 *  - Sample GroupCarts in all 6 lifecycle states:
 *      GRP234 (OPEN), GRP345 (LOCKED), GRP456 (AWAITING_PAYMENT),
 *      GRP567 (PLACED + canonical Order), GRP678 (CANCELLED + refunded share),
 *      GRP789 (EXPIRED + refunded share)
 *
 * Safe to run repeatedly: uses upserts and cleans/rebuilds only its own deterministic
 * seed invite codes without duplicating records or touching unrelated data.
 *
 * Usage:
 *   cd /home/usign/.temp/mvfds/backend && npm run db:seed:group
 */
import path from "node:path";
import { createRequire } from "node:module";
import type { Types } from "mongoose";

const backendRequire = createRequire(
  path.resolve(__dirname, "../backend/package.json"),
);
backendRequire("dotenv/config");
const mongoose = backendRequire("mongoose") as typeof import("mongoose");

import { AddressType, UserRole } from "../backend/src/config/constants";
import type { IUserDocument } from "../backend/src/types";
import Coupon from "../backend/src/models/Coupon";
import CustomerProfile from "../backend/src/models/CustomerProfile";
import GroupCart, {
  GroupCartStatus,
  IGroupCartItem,
  IGroupDeliveryAddress,
  IGroupParticipant,
} from "../backend/src/models/GroupCart";
import GroupPaymentShare, {
  GroupShareStatus,
} from "../backend/src/models/GroupPaymentShare";
import MenuCategory from "../backend/src/models/MenuCategory";
import MenuItem from "../backend/src/models/MenuItem";
import Order, { OrderStatus, PaymentStatus } from "../backend/src/models/Order";
import PaymentTransaction from "../backend/src/models/PaymentTransaction";
import Restaurant from "../backend/src/models/Restaurant";
import User from "../backend/src/models/User";
import VendorProfile from "../backend/src/models/VendorProfile";
import {
  evaluateGroupPricing,
  fromPaisa,
  toPaisa,
} from "../backend/src/services/group-order/group-pricing.service";

export const SEED_GROUP_CODES = [
  "GRP234",
  "GRP345",
  "GRP456",
  "GRP567",
  "GRP678",
  "GRP789",
] as const;

export const GROUP_SEED_ACCOUNTS = {
  host: {
    email: "host.group@seed.com",
    password: "Host@123456",
    firstName: "Amina",
    lastName: "Host",
    phoneNumber: "+8801711100001",
    role: UserRole.CUSTOMER,
  },
  guest1: {
    email: "guest1.group@seed.com",
    password: "Guest@123456",
    firstName: "Bilal",
    lastName: "Guest",
    phoneNumber: "+8801711100002",
    role: UserRole.CUSTOMER,
  },
  guest2: {
    email: "guest2.group@seed.com",
    password: "Guest@123456",
    firstName: "Chitra",
    lastName: "Guest",
    phoneNumber: "+8801711100003",
    role: UserRole.CUSTOMER,
  },
  guest3: {
    email: "guest3.group@seed.com",
    password: "Guest@123456",
    firstName: "Danish",
    lastName: "Guest",
    phoneNumber: "+8801711100004",
    role: UserRole.CUSTOMER,
  },
  vendor: {
    email: "vendor.group@seed.com",
    password: "Vendor@123456",
    firstName: "Karim",
    lastName: "Kitchen",
    phoneNumber: "+8801711100099",
    role: UserRole.VENDOR,
  },
} as const;

const DAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

const ALWAYS_OPEN_HOURS = DAYS.map((day) => ({
  day,
  openTime: "00:00",
  closeTime: "23:59",
  isOpen: true,
}));

const HOST_ADDRESS: IGroupDeliveryAddress = {
  street: "House 24, Road 5, Zinda Bazar",
  apartment: "Apt 4B",
  area: "Zinda Bazar",
  district: "Sylhet",
  coordinates: { latitude: 24.8994, longitude: 91.8687 },
};

export function assertSafeLocalOrTestUri(uri: string): void {
  const isLocal =
    /^mongodb(\+srv)?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(uri) ||
    /test|verify|dev|local/i.test(uri);
  if (!isLocal) {
    throw new Error(
      "ABORT: MONGODB_URI does not look like a local or test database.",
    );
  }
}

async function upsertSeedUser(
  spec: (typeof GROUP_SEED_ACCOUNTS)[keyof typeof GROUP_SEED_ACCOUNTS],
  withAddress: boolean,
): Promise<IUserDocument> {
  let user = await User.findOne({ email: spec.email }).select("+password");
  if (!user) {
    user = await User.create({
      email: spec.email,
      password: spec.password,
      firstName: spec.firstName,
      lastName: spec.lastName,
      phoneNumber: spec.phoneNumber,
      role: spec.role,
      isEmailVerified: true,
      isPhoneVerified: true,
      isActive: true,
      onboardingCompleted: true,
      addresses: withAddress
        ? [
            {
              type: AddressType.HOME,
              street: HOST_ADDRESS.street,
              apartment: HOST_ADDRESS.apartment,
              area: HOST_ADDRESS.area,
              district: HOST_ADDRESS.district,
              coordinates: {
                latitude: HOST_ADDRESS.coordinates.latitude,
                longitude: HOST_ADDRESS.coordinates.longitude,
              },
              isDefault: true,
            },
          ]
        : [],
    });
  } else {
    user.firstName = spec.firstName;
    user.lastName = spec.lastName;
    user.phoneNumber = spec.phoneNumber;
    user.role = spec.role;
    user.isEmailVerified = true;
    user.isPhoneVerified = true;
    user.isActive = true;
    user.onboardingCompleted = true;
    if (withAddress && (!user.addresses || user.addresses.length === 0)) {
      user.addresses.push({
        type: AddressType.HOME,
        street: HOST_ADDRESS.street,
        apartment: HOST_ADDRESS.apartment,
        area: HOST_ADDRESS.area,
        district: HOST_ADDRESS.district,
        coordinates: {
          latitude: HOST_ADDRESS.coordinates.latitude,
          longitude: HOST_ADDRESS.coordinates.longitude,
        },
        isDefault: true,
      } as never);
    }
    await user.save();
  }

  if (spec.role === UserRole.CUSTOMER) {
    await CustomerProfile.findOneAndUpdate(
      { userId: user._id },
      { $setOnInsert: { userId: user._id } },
      { upsert: true, new: true },
    );
  }

  return user;
}

async function upsertSeedRestaurant(params: {
  name: string;
  description: string;
  street: string;
  area: string;
  lat: number;
  lng: number;
  cuisineType: string[];
  logo: string;
  coverPhoto: string;
}) {
  const existing = await Restaurant.findOne({ name: params.name });
  if (existing) {
    existing.isActive = true;
    existing.isTemporarilyClosed = false;
    existing.approvalStatus = "approved";
    existing.operatingHours = ALWAYS_OPEN_HOURS;
    existing.images = {
      logo: params.logo,
      coverPhoto: params.coverPhoto,
      gallery: existing.images?.gallery || [],
    };
    existing.location = { type: "Point", coordinates: [params.lng, params.lat] };
    existing.address = {
      street: params.street,
      area: params.area,
      district: "Sylhet",
      coordinates: { lat: params.lat, lng: params.lng },
    };
    await existing.save();
    return existing;
  }

  return Restaurant.create({
    name: params.name,
    description: params.description,
    cuisineType: params.cuisineType,
    images: {
      logo: params.logo,
      coverPhoto: params.coverPhoto,
      gallery: [],
    },
    address: {
      street: params.street,
      area: params.area,
      district: "Sylhet",
      coordinates: { lat: params.lat, lng: params.lng },
    },
    location: { type: "Point", coordinates: [params.lng, params.lat] },
    contactInfo: {
      phone: "+8801711100099",
      email: "vendor.group@seed.com",
    },
    operatingHours: ALWAYS_OPEN_HOURS,
    deliveryFee: 35,
    minimumOrder: 50,
    deliveryTime: { min: 20, max: 35 },
    isActive: true,
    isTemporarilyClosed: false,
    approvalStatus: "approved",
    rating: { average: 4.8, count: 42 },
  });
}

async function upsertMenuItem(params: {
  restaurantId: Types.ObjectId;
  categoryId: Types.ObjectId;
  name: string;
  description: string;
  price: number;
  variants?: Array<{ name: string; price: number }>;
  addons?: Array<{ name: string; price: number }>;
  dietaryTags?: string[];
  isPopular?: boolean;
}) {
  const existing = await MenuItem.findOne({
    restaurantId: params.restaurantId,
    name: params.name,
  });
  if (existing) {
    existing.categoryId = params.categoryId;
    existing.description = params.description;
    existing.price = params.price;
    existing.isAvailable = true;
    existing.stockStatus = "available";
    existing.deletedAt = undefined;
    existing.isPopular = Boolean(params.isPopular);
    if (params.variants) existing.variants = params.variants as never;
    if (params.addons) existing.addons = params.addons as never;
    if (params.dietaryTags) existing.dietaryTags = params.dietaryTags;
    await existing.save();
    return existing;
  }
  return MenuItem.create({
    restaurantId: params.restaurantId,
    categoryId: params.categoryId,
    name: params.name,
    description: params.description,
    price: params.price,
    variants: params.variants || [],
    addons: params.addons || [],
    dietaryTags: params.dietaryTags || [],
    isAvailable: true,
    stockStatus: "available",
    preparationTime: 15,
    isPopular: Boolean(params.isPopular),
  });
}

function makeParticipant(
  u: IUserDocument,
  opts: { isHost?: boolean; isReady?: boolean; joinedMinutesAgo?: number } = {},
): IGroupParticipant {
  return {
    userId: u._id,
    name: `${u.firstName} ${u.lastName}`.trim(),
    avatar: u.profileImage,
    isHost: Boolean(opts.isHost),
    isReady: Boolean(opts.isReady),
    joinedAt: new Date(Date.now() - (opts.joinedMinutesAgo ?? 20) * 60_000),
  };
}

function makeItem(params: {
  user: IUserDocument;
  menuItem: { _id: Types.ObjectId; name: string; price: number; image?: string };
  quantity: number;
  specialInstructions?: string;
}): IGroupCartItem {
  const unitPricePaisa = toPaisa(params.menuItem.price);
  return {
    _id: new mongoose.Types.ObjectId(),
    addedByUserId: params.user._id,
    addedByName: `${params.user.firstName} ${params.user.lastName}`.trim(),
    addedByAvatar: params.user.profileImage,
    menuItemId: params.menuItem._id,
    name: params.menuItem.name,
    image: params.menuItem.image,
    unitPricePaisa,
    quantity: params.quantity,
    variants: [],
    addons: [],
    lineTotalPaisa: unitPricePaisa * params.quantity,
    specialInstructions: params.specialInstructions,
    addedAt: new Date(),
  };
}

export async function seedGroupOrders(): Promise<{
  users: number;
  restaurants: number;
  menuItems: number;
  groups: number;
  shares: number;
  orders: number;
}> {
  // 1. Upsert users (host + 3 guests + vendor)
  const [host, guest1, guest2, guest3, vendor] = await Promise.all([
    upsertSeedUser(GROUP_SEED_ACCOUNTS.host, true),
    upsertSeedUser(GROUP_SEED_ACCOUNTS.guest1, true),
    upsertSeedUser(GROUP_SEED_ACCOUNTS.guest2, true),
    upsertSeedUser(GROUP_SEED_ACCOUNTS.guest3, true),
    upsertSeedUser(GROUP_SEED_ACCOUNTS.vendor, false),
  ]);

  // 2. Upsert 2 always-open Sylhet test restaurants + VendorProfile
  const primaryRestaurant = await upsertSeedRestaurant({
    name: "Order Together Test Kitchen",
    description:
      "Dedicated Sylhet kitchen for group ordering, split-bill checkout, and per-person cap testing.",
    street: "Plot 8, Amberkhana Main Road",
    area: "Amberkhana",
    lat: 24.9045,
    lng: 91.8702,
    cuisineType: ["bengali", "kebab", "fast-food"],
    logo: "/uploads/restaurants/logo/ahle.jpg",
    coverPhoto: "/uploads/restaurants/hero/ahle.jpg",
  });

  const secondaryRestaurant = await upsertSeedRestaurant({
    name: "Order Together Dessert Bar",
    description:
      "Fresh desserts and shakes for multi-vendor checkout regression checks.",
    street: "House 14, Kumarpara Road",
    area: "Kumarpara",
    lat: 24.8962,
    lng: 91.8764,
    cuisineType: ["desserts", "beverages"],
    logo: "/uploads/restaurants/logo/bamg.jpg",
    coverPhoto: "/uploads/restaurants/hero/a7rm.jpg",
  });

  await VendorProfile.findOneAndUpdate(
    { userId: vendor._id },
    {
      $set: {
        businessName: "Order Together Kitchen Group",
        businessLicense: "SYL-GRP-2026-001",
        taxId: "TIN-GRP-998877",
        isVerified: true,
        restaurantIds: [primaryRestaurant._id, secondaryRestaurant._id],
      },
    },
    { upsert: true, new: true },
  );

  // 3. Upsert categories & cap-testing menu items
  const primaryCat = await MenuCategory.findOneAndUpdate(
    { restaurantId: primaryRestaurant._id, name: "Group Signatures" },
    {
      $set: {
        description: "Sized cleanly for per-person cap and split-bill testing",
        displayOrder: 1,
        isActive: true,
      },
    },
    { upsert: true, new: true },
  );

  const secondaryCat = await MenuCategory.findOneAndUpdate(
    { restaurantId: secondaryRestaurant._id, name: "Sweet Treats" },
    {
      $set: {
        description: "Desserts & drinks",
        displayOrder: 1,
        isActive: true,
      },
    },
    { upsert: true, new: true },
  );

  const [shawarma, fries, kacchi, feastBox, lemonade, brownie, lassi] =
    await Promise.all([
      upsertMenuItem({
        restaurantId: primaryRestaurant._id,
        categoryId: primaryCat._id,
        name: "Classic Chicken Shawarma",
        description: "Grilled chicken wrap with garlic sauce — ৳150 (exact half of ৳300 cap).",
        price: 150,
        isPopular: true,
        dietaryTags: ["halal"],
      }),
      upsertMenuItem({
        restaurantId: primaryRestaurant._id,
        categoryId: primaryCat._id,
        name: "Crispy Masala Fries",
        description: "Spiced golden fries — ৳100 for easy cap combinations.",
        price: 100,
        dietaryTags: ["vegetarian"],
      }),
      upsertMenuItem({
        restaurantId: primaryRestaurant._id,
        categoryId: primaryCat._id,
        name: "Beef Kacchi Platter",
        description: "Aromatic basmati kacchi biryani — ৳320 (exceeds ৳300 cap by ৳20).",
        price: 320,
        isPopular: true,
        dietaryTags: ["halal"],
      }),
      upsertMenuItem({
        restaurantId: primaryRestaurant._id,
        categoryId: primaryCat._id,
        name: "Signature Family Feast Box",
        description: "Kebab, rice & naan platter — ৳550 (exceeds ৳500 cap).",
        price: 550,
        variants: [
          { name: "Regular Spice", price: 0 },
          { name: "Extra Spicy", price: 20 },
        ],
        addons: [{ name: "Extra Garlic Naan", price: 45 }],
        dietaryTags: ["halal"],
      }),
      upsertMenuItem({
        restaurantId: primaryRestaurant._id,
        categoryId: primaryCat._id,
        name: "Mint Lemonade",
        description: "Chilled fresh lime and mint cooler — ৳60.",
        price: 60,
        variants: [
          { name: "Regular", price: 0 },
          { name: "Large", price: 30 },
        ],
        addons: [{ name: "Extra Mint", price: 10 }],
        dietaryTags: ["vegetarian", "vegan"],
      }),
      upsertMenuItem({
        restaurantId: secondaryRestaurant._id,
        categoryId: secondaryCat._id,
        name: "Warm Chocolate Brownie",
        description: "Rich dark chocolate brownie — ৳180.",
        price: 180,
        dietaryTags: ["vegetarian"],
      }),
      upsertMenuItem({
        restaurantId: secondaryRestaurant._id,
        categoryId: secondaryCat._id,
        name: "Mango Lassi",
        description: "Creamy Alphonso mango yogurt drink — ৳90.",
        price: 90,
        dietaryTags: ["vegetarian"],
      }),
    ]);

  // 4. Upsert promo coupon GROUP10
  const now = new Date();
  await Coupon.findOneAndUpdate(
    { code: "GROUP10" },
    {
      $set: {
        description: "10% off group orders (up to ৳100)",
        discountType: "percentage",
        discountValue: 10,
        minOrderAmount: 200,
        maxDiscount: 100,
        validFrom: new Date(now.getTime() - 24 * 60 * 60 * 1000),
        validUntil: new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000),
        usageLimit: 500,
        isActive: true,
        applicableRestaurants: [primaryRestaurant._id],
      },
    },
    { upsert: true, new: true },
  );

  // 5. Clean any prior deterministic seed groups (and their linked shares, orders, txns)
  const existingSeedGroups = await GroupCart.find({
    inviteCode: { $in: [...SEED_GROUP_CODES] },
  }).select("_id");
  const existingGroupIds = existingSeedGroups.map((g) => g._id);

  if (existingGroupIds.length > 0) {
    await Promise.all([
      PaymentTransaction.deleteMany({ groupCartId: { $in: existingGroupIds } }),
      GroupPaymentShare.deleteMany({ groupCartId: { $in: existingGroupIds } }),
      Order.deleteMany({
        $or: [
          { groupCartId: { $in: existingGroupIds } },
          { orderNumber: "ORD-GRP-SEED-567" },
        ],
      }),
      GroupCart.deleteMany({ _id: { $in: existingGroupIds } }),
    ]);
  } else {
    await Order.deleteMany({ orderNumber: "ORD-GRP-SEED-567" });
  }

  // Ensure indexes exist before inserting
  await Promise.all([
    GroupCart.syncIndexes(),
    GroupPaymentShare.syncIndexes(),
    Order.syncIndexes(),
  ]);

  let createdSharesCount = 0;
  let createdOrdersCount = 0;

  // ── Sample 1: GRP234 (OPEN) ────────────────────────────────────
  const openParticipants = [
    makeParticipant(host, { isHost: true, isReady: true, joinedMinutesAgo: 25 }),
    makeParticipant(guest1, { isReady: false, joinedMinutesAgo: 20 }),
    makeParticipant(guest2, { isReady: true, joinedMinutesAgo: 15 }),
    makeParticipant(guest3, { isReady: false, joinedMinutesAgo: 10 }),
  ];
  const openItems = [
    makeItem({ user: host, menuItem: shawarma, quantity: 1 }),
    makeItem({ user: guest1, menuItem: fries, quantity: 1 }),
    makeItem({ user: guest2, menuItem: lemonade, quantity: 1 }),
  ];
  await GroupCart.create({
    inviteCode: "GRP234",
    hostId: host._id,
    restaurantId: primaryRestaurant._id,
    restaurantName: primaryRestaurant.name,
    restaurantLogo: primaryRestaurant.images?.logo,
    status: GroupCartStatus.OPEN,
    version: 4,
    maxParticipants: 12,
    perPersonCapPaisa: toPaisa(300),
    deadlineAt: new Date(now.getTime() + 12 * 60 * 60 * 1000),
    participants: openParticipants,
    items: openItems,
  });

  // ── Sample 2: GRP345 (LOCKED) ──────────────────────────────────
  const lockedParticipants = [
    makeParticipant(host, { isHost: true, isReady: true, joinedMinutesAgo: 40 }),
    makeParticipant(guest1, { isReady: true, joinedMinutesAgo: 35 }),
    makeParticipant(guest2, { isReady: true, joinedMinutesAgo: 30 }),
  ];
  const lockedItems = [
    makeItem({ user: host, menuItem: shawarma, quantity: 1 }),
    makeItem({ user: guest1, menuItem: fries, quantity: 1 }),
    makeItem({ user: guest1, menuItem: lemonade, quantity: 1 }),
    makeItem({ user: guest2, menuItem: fries, quantity: 1 }),
  ];
  await GroupCart.create({
    inviteCode: "GRP345",
    hostId: host._id,
    restaurantId: primaryRestaurant._id,
    restaurantName: primaryRestaurant.name,
    restaurantLogo: primaryRestaurant.images?.logo,
    status: GroupCartStatus.LOCKED,
    version: 6,
    maxParticipants: 12,
    perPersonCapPaisa: toPaisa(300),
    lockedAt: new Date(now.getTime() - 5 * 60_000),
    lockedBy: "host",
    participants: lockedParticipants,
    items: lockedItems,
  });

  // ── Sample 3: GRP456 (AWAITING_PAYMENT — Split Bill, 1 paid / 2 unpaid / 1 waived) ──
  const awaitingParticipants = [
    makeParticipant(host, { isHost: true, isReady: true, joinedMinutesAgo: 50 }),
    makeParticipant(guest1, { isReady: true, joinedMinutesAgo: 45 }),
    makeParticipant(guest2, { isReady: true, joinedMinutesAgo: 40 }),
    makeParticipant(guest3, { isReady: true, joinedMinutesAgo: 35 }),
  ];
  const awaitingItems = [
    makeItem({ user: host, menuItem: shawarma, quantity: 2 }), // ৳300
    makeItem({ user: guest1, menuItem: shawarma, quantity: 1 }), // ৳150
    makeItem({ user: guest2, menuItem: fries, quantity: 1 }), // ৳100
    // guest3 intentionally has 0 items -> WAIVED share (৳0)
  ];
  const awaitingEval = await evaluateGroupPricing({
    restaurantId: primaryRestaurant._id,
    hostId: host._id,
    participants: awaitingParticipants,
    items: awaitingItems,
    deliveryAddress: HOST_ADDRESS,
    paymentMode: "split_bill",
  });
  const awaitingGroup = await GroupCart.create({
    inviteCode: "GRP456",
    hostId: host._id,
    restaurantId: primaryRestaurant._id,
    restaurantName: primaryRestaurant.name,
    restaurantLogo: primaryRestaurant.images?.logo,
    status: GroupCartStatus.AWAITING_PAYMENT,
    version: 8,
    maxParticipants: 12,
    perPersonCapPaisa: toPaisa(400),
    lockedAt: new Date(now.getTime() - 10 * 60_000),
    lockedBy: "host",
    paymentMode: "split_bill",
    paymentWindowSeconds: 12 * 3600,
    paymentStartedAt: new Date(now.getTime() - 5 * 60_000),
    paymentDeadlineAt: new Date(now.getTime() + 12 * 60 * 60 * 1000),
    deliveryAddress: HOST_ADDRESS,
    frozenPricing: awaitingEval.frozenPricing,
    participants: awaitingParticipants,
    items: awaitingItems,
  });

  for (const b of awaitingEval.breakdowns) {
    const isHostShare = b.participantUserId === host._id.toString();
    const isWaived = b.totalPaisa === 0;
    const txnId = isHostShare ? "TXN-SEED-GRP456-HOST" : undefined;

    const share = await GroupPaymentShare.create({
      groupCartId: awaitingGroup._id,
      participantUserId: new mongoose.Types.ObjectId(b.participantUserId),
      participantName: b.participantName,
      itemsSubtotalPaisa: b.itemsSubtotalPaisa,
      discountPaisa: b.discountPaisa,
      taxPaisa: b.taxPaisa,
      deliveryFeePaisa: b.deliveryFeePaisa,
      tipPaisa: b.tipPaisa,
      totalPaisa: b.totalPaisa,
      status: isWaived
        ? GroupShareStatus.WAIVED
        : isHostShare
          ? GroupShareStatus.PAID
          : GroupShareStatus.UNPAID,
      ...(isHostShare
        ? {
            paidByUserId: host._id,
            paidByName: `${host.firstName} ${host.lastName}`,
            paymentMethod: "bkash",
            transactionId: txnId,
            paidAt: new Date(now.getTime() - 3 * 60_000),
          }
        : {}),
    });
    createdSharesCount++;

    if (isHostShare && txnId) {
      await PaymentTransaction.create({
        transactionId: txnId,
        purpose: "group_order_payment",
        groupCartId: awaitingGroup._id,
        groupShareId: share._id,
        payerId: host._id,
        payerRole: "customer",
        amount: fromPaisa(b.totalPaisa),
        currency: "BDT",
        paymentMethod: "bkash",
        status: "success",
        gatewayRef: `GW-${txnId}`,
        last4: "0001",
      });
    }
  }

  // ── Sample 4: GRP567 (PLACED — Split Bill fully paid + canonical Order) ──
  const placedParticipants = [
    makeParticipant(host, { isHost: true, isReady: true, joinedMinutesAgo: 90 }),
    makeParticipant(guest1, { isReady: true, joinedMinutesAgo: 85 }),
    makeParticipant(guest2, { isReady: true, joinedMinutesAgo: 80 }),
    makeParticipant(guest3, { isReady: true, joinedMinutesAgo: 75 }),
  ];
  const placedItems = [
    makeItem({ user: host, menuItem: shawarma, quantity: 2, specialInstructions: "Extra garlic sauce" }),
    makeItem({ user: guest1, menuItem: kacchi, quantity: 1 }),
    makeItem({ user: guest2, menuItem: fries, quantity: 1 }),
    makeItem({ user: guest2, menuItem: lemonade, quantity: 1 }),
  ];
  const placedEval = await evaluateGroupPricing({
    restaurantId: primaryRestaurant._id,
    hostId: host._id,
    participants: placedParticipants,
    items: placedItems,
    deliveryAddress: HOST_ADDRESS,
    paymentMode: "split_bill",
  });
  const placedGroup = await GroupCart.create({
    inviteCode: "GRP567",
    hostId: host._id,
    restaurantId: primaryRestaurant._id,
    restaurantName: primaryRestaurant.name,
    restaurantLogo: primaryRestaurant.images?.logo,
    status: GroupCartStatus.PLACED,
    version: 12,
    maxParticipants: 12,
    lockedAt: new Date(now.getTime() - 40 * 60_000),
    lockedBy: "host",
    paymentMode: "split_bill",
    paymentWindowSeconds: 900,
    paymentStartedAt: new Date(now.getTime() - 35 * 60_000),
    paymentDeadlineAt: new Date(now.getTime() - 20 * 60_000),
    placedAt: new Date(now.getTime() - 30 * 60_000),
    deliveryAddress: HOST_ADDRESS,
    frozenPricing: placedEval.frozenPricing,
    participants: placedParticipants,
    items: placedItems,
  });

  const placedTxnIds: string[] = [];
  for (let idx = 0; idx < placedEval.breakdowns.length; idx++) {
    const b = placedEval.breakdowns[idx];
    const isWaived = b.totalPaisa === 0;
    const txnId = isWaived ? undefined : `TXN-SEED-GRP567-${idx + 1}`;
    if (txnId) placedTxnIds.push(txnId);

    const share = await GroupPaymentShare.create({
      groupCartId: placedGroup._id,
      participantUserId: new mongoose.Types.ObjectId(b.participantUserId),
      participantName: b.participantName,
      itemsSubtotalPaisa: b.itemsSubtotalPaisa,
      discountPaisa: b.discountPaisa,
      taxPaisa: b.taxPaisa,
      deliveryFeePaisa: b.deliveryFeePaisa,
      tipPaisa: b.tipPaisa,
      totalPaisa: b.totalPaisa,
      status: isWaived ? GroupShareStatus.WAIVED : GroupShareStatus.PAID,
      ...(!isWaived
        ? {
            paidByUserId: new mongoose.Types.ObjectId(b.participantUserId),
            paidByName: b.participantName,
            paymentMethod: "bkash",
            transactionId: txnId,
            paidAt: new Date(now.getTime() - 31 * 60_000),
          }
        : {}),
    });
    createdSharesCount++;

    if (!isWaived && txnId) {
      await PaymentTransaction.create({
        transactionId: txnId,
        purpose: "group_order_payment",
        groupCartId: placedGroup._id,
        groupShareId: share._id,
        payerId: new mongoose.Types.ObjectId(b.participantUserId),
        payerRole: "customer",
        amount: fromPaisa(b.totalPaisa),
        currency: "BDT",
        paymentMethod: "bkash",
        status: "success",
        gatewayRef: `GW-${txnId}`,
        last4: "0001",
      });
    }
  }

  const placedPricing = placedEval.frozenPricing;
  const placedOrder = await Order.create({
    orderNumber: "ORD-GRP-SEED-567",
    customerId: host._id,
    restaurantId: primaryRestaurant._id,
    groupCartId: placedGroup._id,
    groupInviteCode: placedGroup.inviteCode,
    groupPaymentMode: "split_bill",
    participantIds: placedParticipants.map((p) => p.userId),
    groupParticipants: placedParticipants.map((p) => ({
      userId: p.userId,
      name: p.name,
      avatar: p.avatar,
    })),
    items: placedItems.map((it) => ({
      menuItemId: it.menuItemId,
      name: it.name,
      price: fromPaisa(it.unitPricePaisa),
      quantity: it.quantity,
      variants: [],
      addons: [],
      specialInstructions: it.specialInstructions,
      itemTotal: fromPaisa(it.lineTotalPaisa),
      addedBy: {
        userId: it.addedByUserId,
        name: it.addedByName,
        avatar: it.addedByAvatar,
      },
    })),
    deliveryAddress: {
      street: HOST_ADDRESS.street,
      apartment: HOST_ADDRESS.apartment,
      area: HOST_ADDRESS.area,
      district: HOST_ADDRESS.district,
      coordinates: { ...HOST_ADDRESS.coordinates },
    },
    status: OrderStatus.PREPARING,
    statusHistory: [
      {
        status: OrderStatus.PENDING,
        timestamp: new Date(now.getTime() - 30 * 60_000),
        actorId: host._id,
        actorRole: "customer",
        note: "Group order (GRP567) placed (Split Bill)",
      },
      {
        status: OrderStatus.CONFIRMED,
        timestamp: new Date(now.getTime() - 25 * 60_000),
        actorId: vendor._id,
        actorRole: "vendor",
        note: "Confirmed by kitchen",
      },
      {
        status: OrderStatus.PREPARING,
        timestamp: new Date(now.getTime() - 20 * 60_000),
        actorId: vendor._id,
        actorRole: "vendor",
        note: "Packing individual bags by participant",
      },
    ],
    paymentMethod: "split_bill",
    paymentStatus: PaymentStatus.PAID,
    transactionId: placedTxnIds[0],
    subtotal: fromPaisa(placedPricing.subtotalPaisa),
    tax: fromPaisa(placedPricing.taxPaisa),
    deliveryFee: fromPaisa(placedPricing.deliveryFeeChargedPaisa),
    deliveryFeeOriginal: fromPaisa(placedPricing.deliveryFeeOriginalPaisa),
    deliveryFeeDiscount: fromPaisa(placedPricing.deliveryFeeDiscountPaisa),
    deliveryFeeCharged: fromPaisa(placedPricing.deliveryFeeChargedPaisa),
    deliveryDistanceKm: placedPricing.deliveryDistanceKm,
    deliveryDurationMin: placedPricing.deliveryDurationMin,
    deliveryRouteProvider: placedPricing.deliveryRouteProvider,
    deliveryIsEstimate: placedPricing.deliveryIsEstimate,
    deliveryCoordinates: { ...HOST_ADDRESS.coordinates },
    discount: fromPaisa(placedPricing.totalDiscountPaisa),
    tipAmount: fromPaisa(placedPricing.tipPaisa),
    total: fromPaisa(placedPricing.grandTotalPaisa),
  });
  createdOrdersCount++;

  placedGroup.orderId = placedOrder._id;
  await placedGroup.save();

  // ── Sample 5: GRP678 (CANCELLED — with refunded paid share) ────
  const cancelledParticipants = [
    makeParticipant(host, { isHost: true, isReady: true, joinedMinutesAgo: 120 }),
    makeParticipant(guest1, { isReady: true, joinedMinutesAgo: 115 }),
  ];
  const cancelledItems = [
    makeItem({ user: host, menuItem: shawarma, quantity: 1 }),
    makeItem({ user: guest1, menuItem: fries, quantity: 1 }),
  ];
  const cancelledEval = await evaluateGroupPricing({
    restaurantId: primaryRestaurant._id,
    hostId: host._id,
    participants: cancelledParticipants,
    items: cancelledItems,
    deliveryAddress: HOST_ADDRESS,
    paymentMode: "split_bill",
  });
  const cancelledGroup = await GroupCart.create({
    inviteCode: "GRP678",
    hostId: host._id,
    restaurantId: primaryRestaurant._id,
    restaurantName: primaryRestaurant.name,
    restaurantLogo: primaryRestaurant.images?.logo,
    status: GroupCartStatus.CANCELLED,
    version: 9,
    maxParticipants: 12,
    lockedAt: new Date(now.getTime() - 100 * 60_000),
    lockedBy: "host",
    paymentMode: "split_bill",
    paymentWindowSeconds: 900,
    paymentStartedAt: new Date(now.getTime() - 95 * 60_000),
    paymentDeadlineAt: new Date(now.getTime() - 80 * 60_000),
    cancelReason: "Changed dinner plans",
    cancelledBy: host._id,
    cancelledAt: new Date(now.getTime() - 90 * 60_000),
    deliveryAddress: HOST_ADDRESS,
    frozenPricing: cancelledEval.frozenPricing,
    participants: cancelledParticipants,
    items: cancelledItems,
  });

  for (const b of cancelledEval.breakdowns) {
    const isHostShare = b.participantUserId === host._id.toString();
    const txnId = isHostShare ? "TXN-SEED-GRP678-HOST" : undefined;
    const share = await GroupPaymentShare.create({
      groupCartId: cancelledGroup._id,
      participantUserId: new mongoose.Types.ObjectId(b.participantUserId),
      participantName: b.participantName,
      itemsSubtotalPaisa: b.itemsSubtotalPaisa,
      discountPaisa: b.discountPaisa,
      taxPaisa: b.taxPaisa,
      deliveryFeePaisa: b.deliveryFeePaisa,
      tipPaisa: b.tipPaisa,
      totalPaisa: b.totalPaisa,
      status: isHostShare ? GroupShareStatus.REFUNDED : GroupShareStatus.UNPAID,
      ...(isHostShare
        ? {
            paidByUserId: host._id,
            paidByName: `${host.firstName} ${host.lastName}`,
            paymentMethod: "bkash",
            transactionId: txnId,
            paidAt: new Date(now.getTime() - 93 * 60_000),
            refundedAt: new Date(now.getTime() - 90 * 60_000),
            refundReason: "Changed dinner plans",
          }
        : {}),
    });
    createdSharesCount++;

    if (isHostShare && txnId) {
      await PaymentTransaction.create({
        transactionId: txnId,
        purpose: "group_order_payment",
        groupCartId: cancelledGroup._id,
        groupShareId: share._id,
        payerId: host._id,
        payerRole: "customer",
        amount: fromPaisa(b.totalPaisa),
        refundedAmount: fromPaisa(b.totalPaisa),
        refundReason: "Changed dinner plans",
        currency: "BDT",
        paymentMethod: "bkash",
        status: "refunded",
        gatewayRef: `GW-${txnId}`,
        last4: "0001",
      });
    }
  }

  // ── Sample 6: GRP789 (EXPIRED — payment window ended, paid share refunded) ──
  const expiredParticipants = [
    makeParticipant(host, { isHost: true, isReady: true, joinedMinutesAgo: 180 }),
    makeParticipant(guest2, { isReady: true, joinedMinutesAgo: 175 }),
  ];
  const expiredItems = [
    makeItem({ user: host, menuItem: shawarma, quantity: 1 }),
    makeItem({ user: guest2, menuItem: lemonade, quantity: 2 }),
  ];
  const expiredEval = await evaluateGroupPricing({
    restaurantId: primaryRestaurant._id,
    hostId: host._id,
    participants: expiredParticipants,
    items: expiredItems,
    deliveryAddress: HOST_ADDRESS,
    paymentMode: "split_bill",
  });
  const expiredGroup = await GroupCart.create({
    inviteCode: "GRP789",
    hostId: host._id,
    restaurantId: primaryRestaurant._id,
    restaurantName: primaryRestaurant.name,
    restaurantLogo: primaryRestaurant.images?.logo,
    status: GroupCartStatus.EXPIRED,
    version: 9,
    maxParticipants: 12,
    lockedAt: new Date(now.getTime() - 160 * 60_000),
    lockedBy: "deadline",
    paymentMode: "split_bill",
    paymentWindowSeconds: 900,
    paymentStartedAt: new Date(now.getTime() - 155 * 60_000),
    paymentDeadlineAt: new Date(now.getTime() - 140 * 60_000),
    expiredAt: new Date(now.getTime() - 140 * 60_000),
    deliveryAddress: HOST_ADDRESS,
    frozenPricing: expiredEval.frozenPricing,
    participants: expiredParticipants,
    items: expiredItems,
  });

  for (const b of expiredEval.breakdowns) {
    const isHostShare = b.participantUserId === host._id.toString();
    const txnId = isHostShare ? "TXN-SEED-GRP789-HOST" : undefined;
    const share = await GroupPaymentShare.create({
      groupCartId: expiredGroup._id,
      participantUserId: new mongoose.Types.ObjectId(b.participantUserId),
      participantName: b.participantName,
      itemsSubtotalPaisa: b.itemsSubtotalPaisa,
      discountPaisa: b.discountPaisa,
      taxPaisa: b.taxPaisa,
      deliveryFeePaisa: b.deliveryFeePaisa,
      tipPaisa: b.tipPaisa,
      totalPaisa: b.totalPaisa,
      status: isHostShare ? GroupShareStatus.REFUNDED : GroupShareStatus.UNPAID,
      ...(isHostShare
        ? {
            paidByUserId: host._id,
            paidByName: `${host.firstName} ${host.lastName}`,
            paymentMethod: "nagad",
            transactionId: txnId,
            paidAt: new Date(now.getTime() - 150 * 60_000),
            refundedAt: new Date(now.getTime() - 140 * 60_000),
            refundReason: "Payment window expired",
          }
        : {}),
    });
    createdSharesCount++;

    if (isHostShare && txnId) {
      await PaymentTransaction.create({
        transactionId: txnId,
        purpose: "group_order_payment",
        groupCartId: expiredGroup._id,
        groupShareId: share._id,
        payerId: host._id,
        payerRole: "customer",
        amount: fromPaisa(b.totalPaisa),
        refundedAmount: fromPaisa(b.totalPaisa),
        refundReason: "Payment window expired",
        currency: "BDT",
        paymentMethod: "nagad",
        status: "refunded",
        gatewayRef: `GW-${txnId}`,
        last4: "0001",
      });
    }
  }

  return {
    users: 5,
    restaurants: 2,
    menuItems: 7,
    groups: SEED_GROUP_CODES.length,
    shares: createdSharesCount,
    orders: createdOrdersCount,
  };
}

async function runCli() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error("ERROR: MONGODB_URI is not set.");
    process.exit(2);
  }
  assertSafeLocalOrTestUri(uri);

  await mongoose.connect(uri);
  try {
    const summary = await seedGroupOrders();
    console.log("Order Together seed completed successfully (idempotent):");
    console.log(
      `  Users: ${summary.users} (host + 3 guests + vendor) | Restaurants: ${summary.restaurants} | Menu items: ${summary.menuItems}`,
    );
    console.log(
      `  Sample groups: ${summary.groups} (${SEED_GROUP_CODES.join(", ")}) | Shares: ${summary.shares} | Group Orders: ${summary.orders}`,
    );
    console.log("  Test credentials:");
    console.log("    host.group@seed.com   / Host@123456   (Amina Host)");
    console.log("    guest1.group@seed.com / Guest@123456  (Bilal Guest)");
    console.log("    guest2.group@seed.com / Guest@123456  (Chitra Guest)");
    console.log("    guest3.group@seed.com / Guest@123456  (Danish Guest)");
    console.log("    vendor.group@seed.com / Vendor@123456 (Order Together Test Kitchen)");
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  runCli().catch((err) => {
    console.error("Order Together seed failed:", err);
    process.exit(1);
  });
}
