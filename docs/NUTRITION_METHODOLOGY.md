# FoodRush Nutrition Estimation Methodology & Data Sources

## 1. Two-Tier Resolution Policy (Zero External LLM Calls)
1. **Tier 1 — Vendor-Provided Values (`source: "vendor"`):** When a restaurant enters nutrition facts in `/vendor/menu`, FoodRush displays those values directly with the label *"Provided by the restaurant"*.
2. **Tier 2 — Citable Food Composition Dataset (`source: "dataset"`):** When vendor nutrition is absent, FoodRush matches the normalized dish name (Bangla & English aliases with strict negative-keyword guards) against a curated reference table of verified per-100g analytical values.
3. **Low-Confidence / Unlisted Dishes (`source: "unavailable"`):** If a dish does not match a verified table entry with high confidence, FoodRush returns `source: "unavailable"` and renders *"Nutrition information unavailable"* rather than guessing or inventing values.

## 2. Authoritative Citable Sources
Every numeric value in `backend/src/services/nutrition/nutrition-dataset.ts` comes exclusively from one of two public reference sources:
- **INFS FCTB 2013:** Shaheen, N., Rahim, A. T. M., Mohiduzzaman, M., Banu, C. P., Bari, M. L., Tukun, A. B., Mannan, M. A., Bhattacharjee, L., & Stadlmayr, B. (2013). *Food Composition Table for Bangladesh*. Institute of Nutrition and Food Science (INFS), Centre for Advanced Research in Sciences, University of Dhaka / FAO Bangladesh.
- **USDA FoodData Central (SR Legacy):** U.S. Department of Agriculture, Agricultural Research Service. *FoodData Central — Standard Reference (SR) Legacy*. https://fdc.nal.usda.gov/

## 3. Portion Assumptions & Variance Range
Because commercial restaurant portions vary by kitchen and cooking oil usage:
- Each dataset entry documents an explicit **standard single-serving weight in grams** (e.g., `150g` medium french fries, `220g` single beef burger, `300g` plate of khichuri or biryani, `180g` for 6 chicken wings, `330g` for a 330 ml carbonated cola).
- When a dish name specifies a piece count (e.g. `(8 pcs)` vs `(6 pcs)` wings or `(2 pcs)` samosa), the estimator scales linearly by the documented per-piece weight.
- Calorie estimates are displayed as a **±15% range** (`caloriesMin` – `caloriesMax`) around the portion-scaled reference value, labeled explicitly as an **estimate** with the portion assumption and citation shown in the UI.

## 4. Measured Catalog Coverage & Known Gaps (Shown as "Unavailable")
Measured across the live Sylhet catalog (`1,660` active menu items in `food-delivery-verify`):
- **High-confidence dataset matches:** **842 / 1,660 (50.7%)**
- **Explicitly marked `unavailable`:** **818 / 1,660 (49.3%)**

Top unavailable dishes lacking a direct single-line analytical entry in the 2013 INFS print table or USDA SR Legacy include *Beef Curry* (46), *Fish Curry* (46), *Beef Tehari* (36), *Chicken Roast* (36), *Mutton Bhuna* (36), *Begun Fry* (36), *Shutki Bhorta* (36), *Pakora* (30), *Chotpoti* (30), *Fuchka* (30), *Jhal Muri* (30), and *Fresh Juice* (17). These intentionally return `source: "unavailable"` until either the restaurant enters verified kitchen nutrition facts or validated laboratory composition data is added.
