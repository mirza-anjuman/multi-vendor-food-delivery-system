/**
 * High-level Recommendation Orchestration Service.
 *
 * Calls the dedicated ML service (Hybrid Implicit ALS + TF-IDF) first, hydrates
 * live availability & restaurant state from MongoDB, and degrades transparently
 * to deterministic heuristic fallbacks whenever the ML service is offline.
 */
import { Types } from 'mongoose';
import MenuItemModel from '../../models/MenuItem';
import RestaurantModel from '../../models/Restaurant';
import {
  CATEGORY_PAIRING_RULES,
  getDishPairings as getHeuristicDishPairings,
  PairingItemResult,
} from '../menu/dish-pairings.service';
import { mlClient, MlRecommendationItem } from './ml-client.service';

export interface RecommendationResponsePayload {
  source: 'ml' | 'fallback';
  modelVersion?: string;
  personalized: boolean;
  items: PairingItemResult[];
}

/**
 * Hydrate ML item recommendations against live MongoDB availability and restaurant status.
 */
async function hydrateMlRecommendations(
  mlItems: MlRecommendationItem[],
  excludeSet: Set<string>,
  targetRestaurantIds: Set<string>,
  limit: number,
): Promise<PairingItemResult[]> {
  const validObjectIds = mlItems
    .map((m) => m.itemId)
    .filter((id) => !excludeSet.has(id) && Types.ObjectId.isValid(id))
    .map((id) => new Types.ObjectId(id));

  if (validObjectIds.length === 0) return [];

  const [menuItems, openRestaurants] = await Promise.all([
    MenuItemModel.find({
      _id: { $in: validObjectIds },
      isAvailable: true,
      stockStatus: 'available',
      deletedAt: null,
    })
      .select('_id restaurantId name price originalPrice image description isPopular')
      .lean(),
    RestaurantModel.find({
      isActive: true,
      approvalStatus: 'approved',
      isTemporarilyClosed: { $ne: true },
    })
      .select('_id name rating')
      .lean(),
  ]);

  const itemMap = new Map(menuItems.map((it) => [it._id.toString(), it]));
  const restMap = new Map(openRestaurants.map((r) => [r._id.toString(), r]));

  const hydrated: PairingItemResult[] = [];
  for (const mlItem of mlItems) {
    if (excludeSet.has(mlItem.itemId)) continue;
    const dbItem = itemMap.get(mlItem.itemId);
    if (!dbItem) continue;
    const rest = restMap.get(dbItem.restaurantId.toString());
    if (!rest) continue;

    hydrated.push({
      itemId: dbItem._id.toString(),
      name: dbItem.name,
      price: dbItem.price,
      originalPrice: dbItem.originalPrice,
      image: dbItem.image,
      description: dbItem.description,
      isPopular: dbItem.isPopular,
      score: mlItem.score,
      matchReason: mlItem.matchReason,
      isSameRestaurant:
        targetRestaurantIds.size > 0
          ? targetRestaurantIds.has(rest._id.toString())
          : mlItem.isSameRestaurant,
      restaurant: {
        restaurantId: rest._id.toString(),
        name: rest.name,
        isOpen: true,
        rating: rest.rating,
      },
    });

    if (hydrated.length >= limit) break;
  }

  return hydrated;
}

/**
 * Item Detail Complementary Pairings (ML primary -> heuristic fallback).
 */
export async function getHybridDishPairings(
  itemId: string,
  options?: {
    userId?: string;
    excludeItemIds?: string[];
    userLocation?: { lat: number; lng: number };
    limit?: number;
  },
): Promise<RecommendationResponsePayload> {
  const limit = options?.limit ?? 6;
  const excludeIds = options?.excludeItemIds || [];
  const excludeSet = new Set<string>([itemId, ...excludeIds]);

  const targetItem = Types.ObjectId.isValid(itemId)
    ? await MenuItemModel.findById(itemId).select('restaurantId').lean()
    : null;
  const targetRestSet = new Set<string>(
    targetItem?.restaurantId ? [targetItem.restaurantId.toString()] : [],
  );

  // 1. Primary: Hybrid ML service
  const mlRes = await mlClient.getItemPairings({
    itemId,
    userId: options?.userId,
    excludeItemIds: excludeIds,
    limit: Math.min(limit + 4, 20), // over-fetch slightly to survive stock filters
  });

  if (mlRes && mlRes.recommendations.length > 0) {
    const hydrated = await hydrateMlRecommendations(
      mlRes.recommendations,
      excludeSet,
      targetRestSet,
      limit,
    );
    if (hydrated.length > 0) {
      return {
        source: 'ml',
        modelVersion: mlRes.modelVersion,
        personalized: mlRes.personalized,
        items: hydrated,
      };
    }
  }

  // 2. Fallback: Deterministic heuristic pairings
  const fallbackItems = await getHeuristicDishPairings(itemId, {
    excludeItemIds: excludeIds,
    userLocation: options?.userLocation,
  });

  return {
    source: 'fallback',
    personalized: false,
    items: fallbackItems.slice(0, limit),
  };
}

/**
 * Checkout / Cart Add-On Recommendations (ML primary -> same-restaurant heuristic fallback).
 */
export async function getCheckoutRecommendations(params: {
  cartItemIds: string[];
  restaurantIds?: string[];
  userId?: string;
  excludeItemIds?: string[];
  limit?: number;
}): Promise<RecommendationResponsePayload> {
  const limit = Math.min(Math.max(params.limit ?? 6, 1), 12);
  const excludeIds = Array.from(
    new Set([...params.cartItemIds, ...(params.excludeItemIds || [])]),
  );
  const excludeSet = new Set<string>(excludeIds);

  const validCartObjectIds = params.cartItemIds
    .filter((id) => Types.ObjectId.isValid(id))
    .map((id) => new Types.ObjectId(id));

  // Resolve restaurantIds from cart items if not explicitly supplied
  const restIdSet = new Set<string>(
    (params.restaurantIds || []).filter((id) => Types.ObjectId.isValid(id)),
  );
  const cartItemsDb =
    validCartObjectIds.length > 0
      ? await MenuItemModel.find({ _id: { $in: validCartObjectIds } })
          .select('_id restaurantId name')
          .lean()
      : [];
  for (const ci of cartItemsDb) {
    restIdSet.add(ci.restaurantId.toString());
  }
  const resolvedRestaurantIds = Array.from(restIdSet);

  // 1. Primary: Hybrid ML service
  const mlRes = await mlClient.getCheckoutRecommendations({
    cartItemIds: params.cartItemIds,
    restaurantIds: resolvedRestaurantIds,
    userId: params.userId,
    excludeItemIds: excludeIds,
    limit: Math.min(limit + 4, 20),
  });

  if (mlRes && mlRes.recommendations.length > 0) {
    const hydrated = await hydrateMlRecommendations(
      mlRes.recommendations,
      excludeSet,
      restIdSet,
      limit,
    );
    if (hydrated.length > 0) {
      return {
        source: 'ml',
        modelVersion: mlRes.modelVersion,
        personalized: mlRes.personalized,
        items: hydrated,
      };
    }
  }

  // 2. Fallback: Same-restaurant complementary + popular items
  const excludeObjectIds = Array.from(excludeSet)
    .filter((id) => Types.ObjectId.isValid(id))
    .map((id) => new Types.ObjectId(id));

  const targetKeywords = new Set<string>();
  for (const ci of cartItemsDb) {
    const lower = ci.name.toLowerCase();
    for (const [key, comp] of Object.entries(CATEGORY_PAIRING_RULES)) {
      if (lower.includes(key)) {
        comp.forEach((kw) => targetKeywords.add(kw));
      }
    }
  }
  if (targetKeywords.size === 0) {
    ['side', 'drink', 'beverage', 'fries', 'dessert'].forEach((k) =>
      targetKeywords.add(k),
    );
  }

  const openRestaurants = await RestaurantModel.find({
    isActive: true,
    approvalStatus: 'approved',
    isTemporarilyClosed: { $ne: true },
    ...(resolvedRestaurantIds.length > 0
      ? { _id: { $in: resolvedRestaurantIds.map((id) => new Types.ObjectId(id)) } }
      : {}),
  })
    .select('_id name rating')
    .lean();

  const restMap = new Map(openRestaurants.map((r) => [r._id.toString(), r]));
  const openRestIds = openRestaurants.map((r) => r._id);

  const candidates =
    openRestIds.length > 0
      ? await MenuItemModel.find({
          restaurantId: { $in: openRestIds },
          _id: { $nin: excludeObjectIds },
          isAvailable: true,
          stockStatus: 'available',
          deletedAt: null,
        })
          .select('_id restaurantId name price originalPrice image description isPopular')
          .limit(40)
          .lean()
      : [];

  const kwList = Array.from(targetKeywords);
  const scored = candidates
    .map((c) => {
      const lower = c.name.toLowerCase();
      const compMatch = kwList.some((kw) => lower.includes(kw));
      const score = (compMatch ? 40 : 0) + (c.isPopular ? 20 : 0) + 50;
      const reason = compMatch
        ? 'Complete your meal'
        : 'Popular add-on (no extra delivery fee)';
      return { c, score, reason };
    })
    .sort((a, b) => b.score - a.score);

  const seenNames = new Set<string>(cartItemsDb.map((i) => i.name.toLowerCase().trim()));
  const fallbackItems: PairingItemResult[] = [];
  for (const { c, score, reason } of scored) {
    const norm = c.name.toLowerCase().trim();
    if (seenNames.has(norm)) continue;
    seenNames.add(norm);
    const rest = restMap.get(c.restaurantId.toString());
    if (!rest) continue;

    fallbackItems.push({
      itemId: c._id.toString(),
      name: c.name,
      price: c.price,
      originalPrice: c.originalPrice,
      image: c.image,
      description: c.description,
      isPopular: c.isPopular,
      score,
      matchReason: reason,
      isSameRestaurant: true,
      restaurant: {
        restaurantId: rest._id.toString(),
        name: rest.name,
        isOpen: true,
        rating: rest.rating,
      },
    });
    if (fallbackItems.length >= limit) break;
  }

  return {
    source: 'fallback',
    personalized: false,
    items: fallbackItems,
  };
}

/**
 * Personalized "Recommended For You" Feed (ML primary -> popular catalog fallback).
 */
export async function getForYouRecommendations(params: {
  userId?: string;
  excludeItemIds?: string[];
  limit?: number;
}): Promise<RecommendationResponsePayload> {
  const limit = Math.min(Math.max(params.limit ?? 8, 1), 20);
  const excludeIds = params.excludeItemIds || [];
  const excludeSet = new Set<string>(excludeIds);

  // 1. Primary: Hybrid ML service
  const mlRes = await mlClient.getForUserRecommendations({
    userId: params.userId,
    excludeItemIds: excludeIds,
    limit: Math.min(limit + 4, 24),
  });

  if (mlRes && mlRes.recommendations.length > 0) {
    const hydrated = await hydrateMlRecommendations(
      mlRes.recommendations,
      excludeSet,
      new Set<string>(),
      limit,
    );
    if (hydrated.length > 0) {
      return {
        source: 'ml',
        modelVersion: mlRes.modelVersion,
        personalized: mlRes.personalized,
        items: hydrated,
      };
    }
  }

  // 2. Fallback: Popular & top-rated available dishes across open Sylhet restaurants
  const excludeObjectIds = excludeIds
    .filter((id) => Types.ObjectId.isValid(id))
    .map((id) => new Types.ObjectId(id));

  const openRestaurants = await RestaurantModel.find({
    isActive: true,
    approvalStatus: 'approved',
    isTemporarilyClosed: { $ne: true },
  })
    .select('_id name rating')
    .sort({ 'rating.average': -1 })
    .limit(60)
    .lean();

  const restMap = new Map(openRestaurants.map((r) => [r._id.toString(), r]));
  const items = await MenuItemModel.find({
    restaurantId: { $in: openRestaurants.map((r) => r._id) },
    _id: { $nin: excludeObjectIds },
    isAvailable: true,
    stockStatus: 'available',
    deletedAt: null,
  })
    .sort({ isPopular: -1, isFeatured: -1 })
    .select('_id restaurantId name price originalPrice image description isPopular')
    .limit(limit * 3)
    .lean();

  const seenNames = new Set<string>();
  const fallbackItems: PairingItemResult[] = [];
  for (const it of items) {
    const norm = it.name.toLowerCase().trim();
    if (seenNames.has(norm)) continue;
    seenNames.add(norm);
    const rest = restMap.get(it.restaurantId.toString());
    if (!rest) continue;

    fallbackItems.push({
      itemId: it._id.toString(),
      name: it.name,
      price: it.price,
      originalPrice: it.originalPrice,
      image: it.image,
      description: it.description,
      isPopular: it.isPopular,
      score: it.isPopular ? 10 : 5,
      matchReason: it.isPopular ? 'Popular dish' : 'Top rated nearby',
      isSameRestaurant: false,
      restaurant: {
        restaurantId: rest._id.toString(),
        name: rest.name,
        isOpen: true,
        rating: rest.rating,
      },
    });
    if (fallbackItems.length >= limit) break;
  }

  return {
    source: 'fallback',
    personalized: false,
    items: fallbackItems,
  };
}
