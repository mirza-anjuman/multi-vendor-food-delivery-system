/**
 * Zod validation schemas for vendor endpoints.
 */
import { z } from 'zod';
import {
  BD_PHONE_ERROR_MESSAGE,
  isValidBdPhoneNumber,
  normalizeBdPhoneNumber,
} from '../utils/phone.util';

// ── Reusable field schemas ─────────────────────────────────────

const PERSON_NAME_PATTERN = /^[a-zA-Z\s.'-]+$/;
const ENTITY_NAME_PATTERN = /^[a-zA-Z0-9\s&'().,\-/]+$/;

const AT_LEAST_ONE_LETTER = /[a-zA-Z]/;

const nameSchema = z
  .string()
  .trim()
  .min(2, 'Must be at least 2 characters')
  .max(50, 'Cannot exceed 50 characters')
  .regex(
    PERSON_NAME_PATTERN,
    'Can only contain letters, spaces, hyphens, apostrophes, and periods',
  )
  .refine((v) => AT_LEAST_ONE_LETTER.test(v), {
    message: 'Must contain at least one letter',
  });

const businessNameSchema = z
  .string()
  .trim()
  .min(2, 'Must be at least 2 characters')
  .max(100, 'Cannot exceed 100 characters')
  .regex(
    ENTITY_NAME_PATTERN,
    'Contains invalid characters',
  )
  .refine((v) => AT_LEAST_ONE_LETTER.test(v), {
    message: 'Must contain at least one letter',
  });

const phoneSchema = z
  .string()
  .transform((v) => normalizeBdPhoneNumber(v))
  .refine((v) => isValidBdPhoneNumber(v), {
    message: BD_PHONE_ERROR_MESSAGE,
  });

const emailSchema = z
  .string()
  .trim()
  .min(1, 'Email is required')
  .max(254, 'Email is too long')
  .email('Please enter a valid email address')
  .refine(
    (v) => {
      const [local, domain] = v.split('@');
      if (!local || !domain) return false;
      if (!/[a-zA-Z]/.test(local)) return false;
      const dotIdx = domain.lastIndexOf('.');
      if (dotIdx <= 0 || dotIdx >= domain.length - 1) return false;
      const tld = domain.slice(dotIdx + 1);
      if (!/^[a-zA-Z]{2,}$/.test(tld)) return false;
      if (tld.length <= 2 && [...new Set(tld)].length === 1) return false;
      if (!/[a-zA-Z]/.test(domain)) return false;
      return true;
    },
    { message: 'Please enter a valid email address' },
  )
  .transform((v) => v.toLowerCase().trim());

// ── Vendor Registration (extends base register) ────────────────

export const vendorRegisterSchema = z.object({
  email: emailSchema,
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must not exceed 128 characters')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
    .regex(/\d/, 'Password must contain at least one number')
    .regex(
      /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/,
      'Password must contain at least one special character',
    ),
  firstName: nameSchema,
  lastName: nameSchema,
  phoneNumber: phoneSchema,
  businessName: businessNameSchema,
  businessLicense: z
    .string()
    .min(1, 'Business license is required')
    .max(100, 'Business license cannot exceed 100 characters')
    .trim(),
  taxId: z
    .string()
    .min(1, 'Tax ID is required')
    .max(50, 'Tax ID cannot exceed 50 characters')
    .trim(),
});

export type VendorRegisterInput = z.infer<typeof vendorRegisterSchema>;

// ── Vendor Profile Update ──────────────────────────────────────

export const updateVendorProfileSchema = z.object({
  businessName: businessNameSchema.optional(),
  businessLicense: z
    .string()
    .min(1, 'Business license is required')
    .max(100, 'Business license cannot exceed 100 characters')
    .trim()
    .optional(),
  taxId: z
    .string()
    .min(1, 'Tax ID is required')
    .max(50, 'Tax ID cannot exceed 50 characters')
    .trim()
    .optional(),
  bankDetails: z.record(z.string(), z.unknown()).optional(),
  autoAcceptOrders: z.boolean().optional(),
  notificationSettings: z
    .object({
      emailOnNewOrder: z.boolean().optional(),
      lowStockAlerts: z.boolean().optional(),
      reviewAlerts: z.boolean().optional(),
      promotionPerformance: z.boolean().optional(),
    })
    .optional(),
});

export type UpdateVendorProfileInput = z.infer<
  typeof updateVendorProfileSchema
>;

// ── Restaurant CRUD ────────────────────────────────────────────

const coordinatesSchema = z
  .object({
    lat: z.number(),
    lng: z.number(),
  })
  .optional();

const addressSchema = z.object({
  street: z
    .string()
    .trim()
    .min(2, 'Street must be at least 2 characters')
    .max(200, 'Street cannot exceed 200 characters'),
  area: z
    .string()
    .trim()
    .min(2, 'Area must be at least 2 characters')
    .max(100, 'Area cannot exceed 100 characters'),
  district: z
    .string()
    .trim()
    .min(2, 'District must be at least 2 characters')
    .max(100, 'District cannot exceed 100 characters'),
  coordinates: coordinatesSchema,
});

const contactInfoSchema = z.object({
  phone: phoneSchema,
  email: emailSchema,
  website: z
    .string()
    .trim()
    .url('Please enter a valid URL')
    .optional()
    .or(z.literal('')),
});

const operatingHoursSchema = z.object({
  day: z.enum([
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday',
  ]),
  openTime: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM format'),
  closeTime: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM format'),
  isOpen: z.boolean().default(true),
});

export const createRestaurantSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Restaurant name must be at least 2 characters')
    .max(100, 'Name cannot exceed 100 characters')
    .regex(ENTITY_NAME_PATTERN, 'Name contains invalid characters')
    .refine((v) => AT_LEAST_ONE_LETTER.test(v), {
      message: 'Must contain at least one letter',
    }),
  description: z
    .string()
    .trim()
    .min(10, 'Description must be at least 10 characters')
    .max(500, 'Description cannot exceed 500 characters'),
  address: addressSchema,
  contactInfo: contactInfoSchema,
  cuisineType: z
    .array(z.string().trim())
    .min(1, 'At least one cuisine type is required'),
  images: z.object({
    logo: z.string().min(1, 'Logo URL is required').trim(),
    coverPhoto: z.string().min(1, 'Cover photo URL is required').trim(),
    gallery: z.array(z.string().trim()).optional().default([]),
  }),
  operatingHours: z.array(operatingHoursSchema).optional().default([]),
  deliveryTime: z
    .object({
      min: z.number().int().min(1).max(180),
      max: z.number().int().min(1).max(180),
    })
    .optional()
    .default({ min: 30, max: 45 }),
  deliveryFee: z
    .number()
    .min(10, 'Delivery fee cannot be less than ৳10')
    .optional()
    .default(30),
  minimumOrder: z.number().min(0).optional().default(0),
});

export type CreateRestaurantInput = z.infer<typeof createRestaurantSchema>;

export const updateRestaurantSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Restaurant name must be at least 2 characters')
    .max(100, 'Name cannot exceed 100 characters')
    .regex(ENTITY_NAME_PATTERN, 'Name contains invalid characters')
    .refine((v) => AT_LEAST_ONE_LETTER.test(v), {
      message: 'Must contain at least one letter',
    })
    .optional(),
  description: z
    .string()
    .trim()
    .min(10, 'Description must be at least 10 characters')
    .max(500, 'Description cannot exceed 500 characters')
    .optional(),
  address: addressSchema.optional(),
  contactInfo: contactInfoSchema.optional(),
  cuisineType: z
    .array(z.string().trim())
    .min(1, 'At least one cuisine type is required')
    .optional(),
  images: z
    .object({
      logo: z.string().min(1).trim(),
      coverPhoto: z.string().min(1).trim(),
      gallery: z.array(z.string().trim()).optional(),
    })
    .optional(),
  operatingHours: z.array(operatingHoursSchema).optional(),
  deliveryTime: z
    .object({
      min: z.number().int().min(1).max(180),
      max: z.number().int().min(1).max(180),
    })
    .optional(),
  deliveryFee: z
    .number()
    .min(10, 'Delivery fee cannot be less than ৳10')
    .optional(),
  minimumOrder: z.number().min(0).optional(),
  isActive: z.boolean().optional(),
  isTemporarilyClosed: z.boolean().optional(),
  closureReason: z.string().max(300).trim().optional(),
});

export type UpdateRestaurantInput = z.infer<typeof updateRestaurantSchema>;

// ── Menu Category CRUD ─────────────────────────────────────────

export const createMenuCategorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Category name must be at least 2 characters')
    .max(80, 'Category name cannot exceed 80 characters')
    .regex(ENTITY_NAME_PATTERN, 'Category name contains invalid characters')
    .refine((v) => AT_LEAST_ONE_LETTER.test(v), {
      message: 'Must contain at least one letter',
    }),
  description: z
    .string()
    .max(300, 'Description cannot exceed 300 characters')
    .trim()
    .optional(),
  displayOrder: z.number().int().min(0).optional().default(0),
});

export type CreateMenuCategoryInput = z.infer<typeof createMenuCategorySchema>;

export const updateMenuCategorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Category name must be at least 2 characters')
    .max(80, 'Category name cannot exceed 80 characters')
    .regex(ENTITY_NAME_PATTERN, 'Category name contains invalid characters')
    .refine((v) => AT_LEAST_ONE_LETTER.test(v), {
      message: 'Must contain at least one letter',
    })
    .optional(),
  description: z
    .string()
    .max(300, 'Description cannot exceed 300 characters')
    .trim()
    .optional(),
  displayOrder: z.number().int().min(0).optional(),
  isActive: z.boolean().optional(),
});

export type UpdateMenuCategoryInput = z.infer<typeof updateMenuCategorySchema>;

// ── Menu Item CRUD ─────────────────────────────────────────────

const variantSchema = z.object({
  name: z.string().min(1, 'Variant name is required').trim(),
  price: z.number().min(0, 'Variant price must be non-negative'),
});

const addonSchema = z.object({
  name: z.string().min(1, 'Addon name is required').trim(),
  price: z.number().min(0, 'Addon price must be non-negative'),
});

const nutritionInfoSchema = z.object({
  servingSize: z.string().trim().max(100, 'Serving size is too long').optional(),
  calories: z.number().min(0, 'Calories must be non-negative').max(5000, 'Calories exceed plausible single-item maximum').optional(),
  protein: z.number().min(0).max(500).optional(),
  carbs: z.number().min(0).max(500).optional(),
  fat: z.number().min(0).max(500).optional(),
  fiber: z.number().min(0).max(200).optional(),
  sodium: z.number().min(0).max(10000).optional(),
});

export const createMenuItemSchema = z.object({
  categoryId: z.string().optional(),
  name: z
    .string()
    .trim()
    .min(2, 'Item name must be at least 2 characters')
    .max(100, 'Item name cannot exceed 100 characters')
    .regex(ENTITY_NAME_PATTERN, 'Item name contains invalid characters')
    .refine((v) => AT_LEAST_ONE_LETTER.test(v), {
      message: 'Must contain at least one letter',
    }),
  description: z
    .string()
    .trim()
    .min(5, 'Description must be at least 5 characters')
    .max(500, 'Description cannot exceed 500 characters'),
  price: z.number().min(0.01, 'Price must be greater than 0'),
  image: z.string().trim().optional(),
  dietaryTags: z.array(z.string().trim()).optional().default([]),
  variants: z.array(variantSchema).optional().default([]),
  addons: z.array(addonSchema).optional().default([]),
  isAvailable: z.boolean().optional().default(true),
  stockStatus: z
    .enum(['available', 'out_of_stock', 'hidden'])
    .optional()
    .default('available'),
  preparationTime: z.number().int().min(1).optional().default(15),
  servingSize: z.string().trim().max(100).optional(),
  nutritionInfo: nutritionInfoSchema.nullable().optional(),
});

export type CreateMenuItemInput = z.infer<typeof createMenuItemSchema>;

export const updateMenuItemSchema = z.object({
  categoryId: z.string().nullable().optional(),
  name: z
    .string()
    .trim()
    .min(2, 'Item name must be at least 2 characters')
    .max(100, 'Item name cannot exceed 100 characters')
    .regex(ENTITY_NAME_PATTERN, 'Item name contains invalid characters')
    .refine((v) => AT_LEAST_ONE_LETTER.test(v), {
      message: 'Must contain at least one letter',
    })
    .optional(),
  description: z
    .string()
    .trim()
    .min(5, 'Description must be at least 5 characters')
    .max(500, 'Description cannot exceed 500 characters')
    .optional(),
  price: z.number().min(0.01, 'Price must be greater than 0').optional(),
  image: z.string().trim().nullable().optional(),
  dietaryTags: z.array(z.string().trim()).optional(),
  variants: z.array(variantSchema).optional(),
  addons: z.array(addonSchema).optional(),
  isAvailable: z.boolean().optional(),
  stockStatus: z.enum(['available', 'out_of_stock', 'hidden']).optional(),
  preparationTime: z.number().int().min(1).optional(),
  servingSize: z.string().trim().max(100).nullable().optional(),
  nutritionInfo: nutritionInfoSchema.nullable().optional(),
});

export type UpdateMenuItemInput = z.infer<typeof updateMenuItemSchema>;

// ── Vendor Order Status Update ─────────────────────────────────

export const updateOrderStatusSchema = z.object({
  status: z.enum(
    ['confirmed', 'preparing', 'ready', 'cancelled'],
    {
      message:
        'Status must be one of: confirmed, preparing, ready, cancelled',
    },
  ),
  note: z.string().max(300, 'Note cannot exceed 300 characters').optional(),
});

export type UpdateOrderStatusInput = z.infer<typeof updateOrderStatusSchema>;

// ── Review Reply ───────────────────────────────────────────────

export const replyToReviewSchema = z.object({
  text: z
    .string()
    .min(1, 'Reply text is required')
    .max(500, 'Reply cannot exceed 500 characters')
    .trim(),
});

export type ReplyToReviewInput = z.infer<typeof replyToReviewSchema>;

// ── Coupon CRUD ────────────────────────────────────────────────

export const createCouponSchema = z.object({
  code: z
    .string()
    .min(3, 'Code must be at least 3 characters')
    .max(20, 'Code cannot exceed 20 characters')
    .trim()
    .transform((v) => v.toUpperCase()),
  type: z.enum(['percentage', 'fixed'], {
    message: 'Type must be percentage or fixed',
  }),
  value: z.number().min(0.01, 'Value must be greater than 0'),
  minOrderAmount: z.number().min(0).optional().default(0),
  maxDiscount: z.number().min(0).optional(),
  validFrom: z.preprocess((value) => {
    if (value instanceof Date) return value;
    if (typeof value === 'string' || typeof value === 'number') {
      return new Date(value);
    }
    return value;
  }, z.date()),
  validTo: z.preprocess((value) => {
    if (value instanceof Date) return value;
    if (typeof value === 'string' || typeof value === 'number') {
      return new Date(value);
    }
    return value;
  }, z.date()),
  usageLimit: z.number().int().min(0).optional().default(0),
  perUserLimit: z.number().int().min(0).optional().default(1),
  applicableRestaurants: z.array(z.string()).optional().default([]),
  isActive: z.boolean().optional().default(true),
});

export type CreateCouponInput = z.infer<typeof createCouponSchema>;

export const updateCouponSchema = z.object({
  code: z
    .string()
    .min(3)
    .max(20)
    .trim()
    .transform((v) => v.toUpperCase())
    .optional(),
  type: z.enum(['percentage', 'fixed']).optional(),
  value: z.number().min(0).optional(),
  minOrderAmount: z.number().min(0).optional(),
  maxDiscount: z.number().min(0).nullable().optional(),
  validFrom: z
    .preprocess((value) => {
      if (value instanceof Date) return value;
      if (typeof value === 'string' || typeof value === 'number') {
        return new Date(value);
      }
      return value;
    }, z.date())
    .optional(),
  validTo: z
    .preprocess((value) => {
      if (value instanceof Date) return value;
      if (typeof value === 'string' || typeof value === 'number') {
        return new Date(value);
      }
      return value;
    }, z.date())
    .optional(),
  usageLimit: z.number().int().min(0).optional(),
  perUserLimit: z.number().int().min(0).optional(),
  applicableRestaurants: z.array(z.string()).optional(),
  isActive: z.boolean().optional(),
});

export type UpdateCouponInput = z.infer<typeof updateCouponSchema>;
