import { Router } from "express";
import { optionalAuthenticate } from "../middleware/auth.middleware";
import {
  getCompareHandler,
  getPairingsHandler,
  getNutritionHandler,
} from "../controllers/menu-item-features.controller";

const router: Router = Router();

// Public routes for menu item extended features (optionalAuthenticate personalizes pairings when logged in)
router.get("/:id/compare", getCompareHandler);
router.get("/:id/pairings", optionalAuthenticate, getPairingsHandler);
router.get("/:id/nutrition", getNutritionHandler);

export default router;
