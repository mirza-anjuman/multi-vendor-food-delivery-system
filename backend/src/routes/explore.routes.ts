/**
 * Explore routes – public discovery endpoints for the home page.
 */
import { Router } from "express";
import {
  getTopCategories,
  getTrendingItems,
  getPopularRestaurants,
  getMenuItemsByCategory,
  getExploreMenuItems,
  getExploreCategories,
  getPublicFeatureFlags,
} from "../controllers/explore.controller";

const router: Router = Router();

router.get("/top-categories", getTopCategories);
router.get("/trending-items", getTrendingItems);
router.get("/popular-restaurants", getPopularRestaurants);
router.get("/categories", getExploreCategories);
router.get("/feature-flags", getPublicFeatureFlags);
router.get("/menu-items", getExploreMenuItems);
router.get("/menu-items/:category", getMenuItemsByCategory);

export default router;
