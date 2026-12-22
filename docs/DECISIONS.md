# Engineering Decisions Log (Phases 2–5)

This document records technical and product decisions made during autonomous execution of Phases 2–5 on branch `feat/phases-2-to-5`.

## Phase 1 & Verification Round (Baseline Context)
- **ML Default Port (`8100`)**: Host ports `8000`, `8001`, and `8088` were occupied by unrelated local services; `ML_PORT` defaults to `8100` (configurable via env).
- **Honest ML Reporting**: All 3,085 valid training orders in `food-delivery-verify` are 100% seeded (39 test/demo orders + 1 cancelled order excluded). Complementary item pairings (`76.16%`) and checkout add-ons (`85.03%`) are dominated by deterministic rules (same-restaurant + category rules), with `0%` basket co-occurrence because `scripts/seed.ts` generated single-item orders. Novel-item (seen-filtered) evaluation results overlap with the random baseline's 95% confidence interval.

## Phase 2: Nutrition
- **Removed OpenRouter LLM Tier**: Removed all external LLM HTTP calls from `backend/src/services/nutrition/nutrition.service.ts`. Resolution is strictly two-tier: (1) Vendor-entered official `MenuItem.nutritionInfo` (`isEstimated: false`), (2) Deterministic citable dataset lookup (`INFS Food Composition Table for Bangladesh 2013` and `USDA FoodData Central SR Legacy`).
- **Precision Over Recall (`unavailable` over invented numbers)**: Dishes lacking a verified analytical entry in our citable tables (e.g., *Shutki Bhorta*, *Fuchka*, *Chotpoti*, *Jhal Muri*, *Begun Fry*, *Lava Cake*, *Tiramisu*, custom platters) explicitly return `source: "unavailable"` and display "Nutrition information unavailable" instead of fabricating estimates.
- **Range Spread (±15%)**: Dataset estimates display a ±15% calorie range around the portion-scaled reference value to reflect real restaurant oil/portion variance, alongside the exact portion assumption (grams) and citable reference.
- **Meal-History Nutrition Summary Transparency**: `GET /api/orders/nutrition-summary` aggregates delivered orders over a configurable day window (default 30 days) and explicitly reports `coveredItems` vs `unavailableItems` so unmatched dishes are never silently counted as 0 kcal.
