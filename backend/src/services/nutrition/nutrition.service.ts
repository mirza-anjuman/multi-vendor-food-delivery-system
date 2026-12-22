/**
 * Dish & Customer Nutrition Service (Two-Tier: Vendor Official -> Citable Dataset).
 *
 * Resolution priority:
 *   1. Official restaurant-supplied `MenuItem.nutritionInfo` (isEstimated === false)
 *   2. Deterministic match against `CITABLE_NUTRITION_DATASET` (INFS FCTB 2013 & USDA SR Legacy)
 *   3. Low-confidence or unlisted dishes return `source: "unavailable"` (never invented)
 */
import crypto from 'crypto';
import { Types } from 'mongoose';
import { z } from 'zod';
import MenuItemModel from '../../models/MenuItem';
import OrderModel, { OrderStatus } from '../../models/Order';
import { normalizeDishName } from '../menu/dish-matcher.service';
import {
  matchNutritionDataset,
  NUTRITION_DATASET_VERSION,
} from './nutrition-dataset';

export { NUTRITION_DATASET_VERSION };

const rawNutritionSchema = z.object({
  servingSizeDescription: z.string().min(2).max(200),
  caloriesMin: z.number(),
  caloriesMax: z.number(),
  proteinGrams: z.number().optional(),
  carbsGrams: z.number().optional(),
  fatGrams: z.number().optional(),
});

export type ValidatedNutrition = {
  servingSizeDescription: string;
  caloriesMin: number;
  caloriesMax: number;
  proteinGrams?: number;
  carbsGrams?: number;
  fatGrams?: number;
};

export interface NutritionResult {
  enabled: boolean;
  source: 'vendor' | 'dataset' | 'unavailable';
  status: 'ready' | 'unavailable';
  label: string;
  servingSize?: string;
  calories?: number;
  caloriesMin?: number;
  caloriesMax?: number;
  proteinGrams?: number;
  carbsGrams?: number;
  fatGrams?: number;
  fiberGrams?: number;
  sodiumMg?: number;
  portionAssumption?: string;
  sourceCitation?: string;
  confidence?: number;
  datasetVersion?: string;
}

export interface CustomerNutritionSummary {
  days: number;
  ordersAnalyzed: number;
  totalItemsOrdered: number;
  coveredItems: number;
  unavailableItems: number;
  vendorBackedItems: number;
  datasetEstimatedItems: number;
  totals: {
    caloriesMin: number;
    caloriesMax: number;
    caloriesMid: number;
    proteinGrams: number;
    carbsGrams: number;
    fatGrams: number;
  };
  averagePerOrder: {
    caloriesMid: number;
    proteinGrams: number;
    carbsGrams: number;
    fatGrams: number;
  };
  disclaimer: string;
}

/**
 * Computes deterministic SHA-256 hash of normalized dish inputs.
 */
export function computeInputHash(name: string, description: string, variant: string): string {
  const content = `${normalizeDishName(name)}|${description.trim().slice(0, 300)}|${variant.trim()}`;
  return crypto.createHash('sha256').update(content).digest('hex');
}

/**
 * Validates and clamps a nutrition payload to plausible culinary bounds.
 */
export function validateAndClampNutrition(raw: unknown): ValidatedNutrition | null {
  const parsed = rawNutritionSchema.safeParse(raw);
  if (!parsed.success) {
    return null;
  }

  const data = parsed.data;
  let minCal = Math.min(data.caloriesMin, data.caloriesMax);
  let maxCal = Math.max(data.caloriesMin, data.caloriesMax);

  minCal = Math.max(30, Math.min(Math.round(minCal), 3500));
  maxCal = Math.max(minCal, Math.min(Math.round(maxCal), 3500));

  const proteinGrams =
    data.proteinGrams !== undefined
      ? Math.max(0, Math.min(Math.round(data.proteinGrams), 300))
      : undefined;
  const carbsGrams =
    data.carbsGrams !== undefined
      ? Math.max(0, Math.min(Math.round(data.carbsGrams), 300))
      : undefined;
  const fatGrams =
    data.fatGrams !== undefined
      ? Math.max(0, Math.min(Math.round(data.fatGrams), 300))
      : undefined;

  return {
    servingSizeDescription: data.servingSizeDescription.trim().slice(0, 100),
    caloriesMin: minCal,
    caloriesMax: maxCal,
    proteinGrams,
    carbsGrams,
    fatGrams,
  };
}

/**
 * Resolves nutrition for a single MenuItem document (vendor official -> citable dataset -> unavailable).
 */
export function resolveNutritionFromItemDoc(item: {
  name: string;
  servingSize?: string;
  variants?: Array<{ name: string }>;
  nutritionInfo?: {
    calories?: number;
    protein?: number;
    carbs?: number;
    fat?: number;
    fiber?: number;
    sodium?: number;
    servingSize?: string;
    isEstimated?: boolean;
  };
}): NutritionResult {
  // Tier 1: Official vendor-supplied nutrition facts
  if (
    item.nutritionInfo &&
    item.nutritionInfo.isEstimated === false &&
    typeof item.nutritionInfo.calories === 'number'
  ) {
    return {
      enabled: true,
      source: 'vendor',
      status: 'ready',
      label: 'Provided by the restaurant',
      calories: Math.round(item.nutritionInfo.calories),
      servingSize: item.nutritionInfo.servingSize || item.servingSize || '1 serving',
      proteinGrams:
        item.nutritionInfo.protein !== undefined
          ? Math.round(item.nutritionInfo.protein)
          : undefined,
      carbsGrams:
        item.nutritionInfo.carbs !== undefined
          ? Math.round(item.nutritionInfo.carbs)
          : undefined,
      fatGrams:
        item.nutritionInfo.fat !== undefined
          ? Math.round(item.nutritionInfo.fat)
          : undefined,
      fiberGrams:
        item.nutritionInfo.fiber !== undefined
          ? Math.round(item.nutritionInfo.fiber)
          : undefined,
      sodiumMg:
        item.nutritionInfo.sodium !== undefined
          ? Math.round(item.nutritionInfo.sodium)
          : undefined,
    };
  }

  // Tier 2: Verified citable food-composition dataset match
  const servingHint = item.servingSize || item.variants?.[0]?.name;
  const matched = matchNutritionDataset(item.name, servingHint);
  if (matched) {
    return {
      enabled: true,
      source: 'dataset',
      status: 'ready',
      label: 'Estimate (Food Composition Table)',
      servingSize: matched.servingSizeDescription,
      calories: matched.caloriesMid,
      caloriesMin: matched.caloriesMin,
      caloriesMax: matched.caloriesMax,
      proteinGrams: matched.proteinGrams,
      carbsGrams: matched.carbsGrams,
      fatGrams: matched.fatGrams,
      portionAssumption: matched.portionAssumption,
      sourceCitation: matched.sourceCitation,
      confidence: matched.confidence,
      datasetVersion: NUTRITION_DATASET_VERSION,
    };
  }

  // Tier 3: Honest unavailable (never invent values)
  return {
    enabled: true,
    source: 'unavailable',
    status: 'unavailable',
    label: 'Nutrition information unavailable',
  };
}

/**
 * Fetches MenuItem and returns its resolved nutrition information.
 */
export async function getNutritionForItem(itemId: string): Promise<NutritionResult> {
  if (!Types.ObjectId.isValid(itemId)) {
    return {
      enabled: true,
      source: 'unavailable',
      status: 'unavailable',
      label: 'Nutrition information unavailable',
    };
  }

  const item = await MenuItemModel.findById(itemId).lean();
  if (!item) {
    return {
      enabled: true,
      source: 'unavailable',
      status: 'unavailable',
      label: 'Nutrition information unavailable',
    };
  }

  return resolveNutritionFromItemDoc(item);
}

/**
 * Aggregates meal-history nutrition estimates over a customer's delivered orders
 * in the last `days` days, transparently tracking covered vs unavailable dishes.
 */
export async function getCustomerNutritionSummary(
  userId: Types.ObjectId | string,
  days = 30,
): Promise<CustomerNutritionSummary> {
  const safeDays = Math.max(1, Math.min(Math.round(days), 365));
  const since = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);

  const orders = await OrderModel.find({
    customerId: new Types.ObjectId(userId.toString()),
    status: OrderStatus.DELIVERED,
    createdAt: { $gte: since },
  })
    .select('items')
    .lean();

  const uniqueMenuItemIds = new Set<string>();
  for (const ord of orders) {
    for (const line of ord.items || []) {
      if (line.menuItemId) uniqueMenuItemIds.add(line.menuItemId.toString());
    }
  }

  const dbItems =
    uniqueMenuItemIds.size > 0
      ? await MenuItemModel.find({
          _id: { $in: Array.from(uniqueMenuItemIds).map((id) => new Types.ObjectId(id)) },
        })
          .select('_id name servingSize variants nutritionInfo')
          .lean()
      : [];

  const itemById = new Map(dbItems.map((it) => [it._id.toString(), it]));

  let totalItemsOrdered = 0;
  let coveredItems = 0;
  let unavailableItems = 0;
  let vendorBackedItems = 0;
  let datasetEstimatedItems = 0;

  let calMin = 0;
  let calMax = 0;
  let calMid = 0;
  let protein = 0;
  let carbs = 0;
  let fat = 0;

  for (const ord of orders) {
    for (const line of ord.items || []) {
      const qty = Math.max(1, line.quantity || 1);
      totalItemsOrdered += qty;
      const dbItem = line.menuItemId ? itemById.get(line.menuItemId.toString()) : undefined;
      const resolved = resolveNutritionFromItemDoc(
        dbItem || { name: line.name },
      );

      if (resolved.source === 'vendor' && typeof resolved.calories === 'number') {
        coveredItems += qty;
        vendorBackedItems += qty;
        calMin += resolved.calories * qty;
        calMax += resolved.calories * qty;
        calMid += resolved.calories * qty;
        protein += (resolved.proteinGrams ?? 0) * qty;
        carbs += (resolved.carbsGrams ?? 0) * qty;
        fat += (resolved.fatGrams ?? 0) * qty;
      } else if (
        resolved.source === 'dataset' &&
        typeof resolved.caloriesMin === 'number' &&
        typeof resolved.caloriesMax === 'number'
      ) {
        coveredItems += qty;
        datasetEstimatedItems += qty;
        calMin += resolved.caloriesMin * qty;
        calMax += resolved.caloriesMax * qty;
        calMid += (resolved.calories ?? Math.round((resolved.caloriesMin + resolved.caloriesMax) / 2)) * qty;
        protein += (resolved.proteinGrams ?? 0) * qty;
        carbs += (resolved.carbsGrams ?? 0) * qty;
        fat += (resolved.fatGrams ?? 0) * qty;
      } else {
        unavailableItems += qty;
      }
    }
  }

  const orderDenom = Math.max(1, orders.length);

  return {
    days: safeDays,
    ordersAnalyzed: orders.length,
    totalItemsOrdered,
    coveredItems,
    unavailableItems,
    vendorBackedItems,
    datasetEstimatedItems,
    totals: {
      caloriesMin: Math.round(calMin),
      caloriesMax: Math.round(calMax),
      caloriesMid: Math.round(calMid),
      proteinGrams: Math.round(protein),
      carbsGrams: Math.round(carbs),
      fatGrams: Math.round(fat),
    },
    averagePerOrder: {
      caloriesMid: orders.length > 0 ? Math.round(calMid / orderDenom) : 0,
      proteinGrams: orders.length > 0 ? Math.round(protein / orderDenom) : 0,
      carbsGrams: orders.length > 0 ? Math.round(carbs / orderDenom) : 0,
      fatGrams: orders.length > 0 ? Math.round(fat / orderDenom) : 0,
    },
    disclaimer:
      'Estimates combine vendor-supplied nutrition and standard food composition tables (INFS FCTB 2013 & USDA SR Legacy). Items without verified data are excluded from totals and listed as unavailable.',
  };
}
