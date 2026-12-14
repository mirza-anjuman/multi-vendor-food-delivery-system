/**
 * Zod validation schemas for "Order Together" (GroupCart) endpoints.
 */
import { z } from "zod";
import { GROUP_ORDER } from "../config/constants";

const objectIdString = z.string().regex(/^[0-9a-fA-F]{24}$/, "Invalid ID format");

const itemOptionInputSchema = z.object({
  optionId: objectIdString.optional(),
  variantId: objectIdString.optional(),
  addonId: objectIdString.optional(),
  name: z.string().trim().min(1).max(120).optional(),
});

const deliveryAddressSchema = z.object({
  street: z.string().trim().min(1, "Street address is required").max(200),
  apartment: z.string().trim().max(100).optional(),
  area: z.string().trim().min(1, "Area is required").max(100),
  district: z.string().trim().min(1, "District is required").max(100),
  coordinates: z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  }),
});

export const createGroupCartSchema = z.object({
  restaurantId: objectIdString,
  deadlineAt: z.string().datetime().optional(),
  perPersonCap: z.number().positive("Per-person cap must be positive").max(100000).optional(),
  maxParticipants: z
    .number()
    .int()
    .min(GROUP_ORDER.MIN_PARTICIPANTS)
    .max(GROUP_ORDER.MAX_PARTICIPANTS_LIMIT)
    .optional(),
  copyFromPersonalCart: z.boolean().optional().default(false),
});

export const updateGroupSettingsSchema = z.object({
  deadlineAt: z.string().datetime().nullable().optional(),
  perPersonCap: z.number().positive("Per-person cap must be positive").max(100000).nullable().optional(),
  maxParticipants: z
    .number()
    .int()
    .min(GROUP_ORDER.MIN_PARTICIPANTS)
    .max(GROUP_ORDER.MAX_PARTICIPANTS_LIMIT)
    .optional(),
});

export const addGroupItemSchema = z.object({
  menuItemId: objectIdString,
  quantity: z.number().int().min(1, "Quantity must be at least 1").max(50),
  variants: z.array(itemOptionInputSchema).optional().default([]),
  addons: z.array(itemOptionInputSchema).optional().default([]),
  specialInstructions: z.string().trim().max(300).optional(),
});

export const updateGroupItemSchema = z.object({
  quantity: z.number().int().min(1, "Quantity must be at least 1").max(50).optional(),
  specialInstructions: z.string().trim().max(300).nullable().optional(),
});

export const setReadySchema = z.object({
  isReady: z.boolean(),
});

export const unlockGroupSchema = z.object({
  newDeadlineAt: z.string().datetime().nullable().optional(),
});

export const groupCheckoutQuoteSchema = z.object({
  deliveryAddress: deliveryAddressSchema,
  couponCode: z.string().trim().max(20).optional(),
  tipAmount: z.number().min(0).max(10000).optional().default(0),
});

export const startGroupCheckoutSchema = z.object({
  deliveryAddress: deliveryAddressSchema,
  paymentMode: z.enum(["host_pays", "split_bill"]),
  hostPaymentMethod: z
    .enum(["card", "bkash", "nagad", "rocket", "upay", "cash_on_delivery"])
    .optional(),
  couponCode: z.string().trim().max(20).optional(),
  tipAmount: z.number().min(0).max(10000).optional().default(0),
  specialInstructions: z.string().trim().max(500).optional(),
  quoteSignature: z.string().optional(),
  expectedChargedFee: z.number().min(0).optional(),
});

export const initiateSharePaymentSchema = z.object({
  method: z.enum(["card", "bkash", "nagad", "rocket", "upay", "cash_on_delivery"]).optional(),
  savedPaymentMethodId: objectIdString.optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
  cardDetails: z
    .object({
      cardNumber: z.string().min(13).max(25),
      cardHolder: z.string().trim().min(2).max(100),
      expiry: z.string().trim().min(4).max(7),
      cvv: z.string().trim().min(3).max(4),
    })
    .optional(),
  walletDetails: z
    .object({
      walletNumber: z.string().trim().min(10).max(20),
      pin: z.string().trim().min(4).max(6).optional(),
    })
    .optional(),
});

export const cancelGroupCartSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});
