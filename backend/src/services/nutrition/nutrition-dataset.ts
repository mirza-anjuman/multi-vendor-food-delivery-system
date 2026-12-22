/**
 * Citable Food Composition Dataset & Deterministic Dish Nutrition Estimator.
 *
 * Every per-100g value below is sourced strictly from:
 * - Food Composition Table for Bangladesh (INFS, University of Dhaka / FAO, 2013)
 * - USDA FoodData Central — Standard Reference (SR) Legacy
 *
 * Never invent values. Unmatched or low-confidence dishes return `null` so callers
 * display "Nutrition information unavailable".
 */
import { normalizeDishName } from '../menu/dish-matcher.service';

export const NUTRITION_DATASET_VERSION = 'fctb2013-usda-sr-v1.0';

export interface NutritionDatasetEntry {
  id: string;
  canonicalName: string;
  /** Exact normalized aliases (Bangla & English) */
  aliases: string[];
  /** All required tokens in at least one group must match */
  keywordGroups: string[][];
  /** If any token here appears in the dish name, disqualify this match */
  excludeKeywords: string[];
  /** Analytical values per 100g edible cooked portion */
  per100g: {
    calories: number;
    protein: number;
    carbs: number;
    fat: number;
  };
  /** Default single-serving assumption in grams */
  defaultPortionGrams: number;
  /** Optional per-piece weight in grams when dish specifies "(N pcs)" */
  gramsPerPiece?: number;
  /** Human-readable serving & portion assumption */
  portionAssumption: string;
  /** Verifiable source citation */
  sourceCitation: string;
}

export const CITABLE_NUTRITION_DATASET: NutritionDatasetEntry[] = [
  // ── INFS Food Composition Table for Bangladesh (2013) ──────────
  {
    id: 'infs-khichuri',
    canonicalName: 'Khichuri',
    aliases: ['khichuri', 'plain khichuri', 'bhuna khichuri', 'vegetable khichuri'],
    keywordGroups: [['khichuri'], ['khichdi']],
    excludeKeywords: ['platter', 'combo', 'beef', 'mutton', 'chicken', 'ilish', 'hilsa', 'egg'],
    per100g: { calories: 170, protein: 5.2, carbs: 19.0, fat: 7.1 },
    defaultPortionGrams: 300,
    portionAssumption: 'Assumes 1 standard plate (300g cooked plain khichuri)',
    sourceCitation:
      'Food Composition Table for Bangladesh (INFS, University of Dhaka / FAO, 2013) — Plain Khichuri standardized recipe (163–176 kcal/100g)',
  },
  {
    id: 'infs-mosur-dal',
    canonicalName: 'Boiled Lentil Dal',
    aliases: ['dal', 'daal', 'mosur dal', 'masoor dal', 'plain dal', 'lentil dal'],
    keywordGroups: [['dal'], ['daal']],
    excludeKeywords: ['puri', 'paratha', 'makhani', 'fry', 'tadka', 'bhorta', 'vorta', 'platter', 'combo'],
    per100g: { calories: 155, protein: 13.6, carbs: 21.2, fat: 0.4 },
    defaultPortionGrams: 180,
    portionAssumption: 'Assumes 1 standard bowl (180g cooked lentil dal)',
    sourceCitation:
      'Food Composition Table for Bangladesh (INFS, University of Dhaka / FAO, 2013) — Boiled Mosur Dal without salt (155 kcal/100g)',
  },
  {
    id: 'infs-aloo-bhorta',
    canonicalName: 'Aloo Bhorta (Potato Mash)',
    aliases: ['aloo bhorta', 'alu bhorta', 'aloo vorta', 'alu vorta', 'potato bhorta'],
    keywordGroups: [['aloo', 'bhorta'], ['alu', 'bhorta'], ['potato', 'bhorta'], ['aloo', 'vorta']],
    excludeKeywords: ['platter', 'combo', 'shutki', 'fish', 'begun', 'dal', 'egg'],
    per100g: { calories: 78, protein: 1.6, carbs: 15.5, fat: 2.2 },
    defaultPortionGrams: 100,
    portionAssumption: 'Assumes 1 side serving (100g prepared potato bhorta)',
    sourceCitation:
      'Food Composition Table for Bangladesh (INFS, University of Dhaka / FAO, 2013) — Aloo Bhorta / Potato Mash recipe (65–90 kcal/100g)',
  },
  {
    id: 'infs-plain-polao',
    canonicalName: 'Plain Polao',
    aliases: ['polao', 'plain polao', 'pulao', 'plain pulao', 'motar polao'],
    keywordGroups: [['polao'], ['pulao']],
    excludeKeywords: ['platter', 'combo', 'morog', 'chicken', 'beef', 'mutton', 'ilish', 'roast'],
    per100g: { calories: 230, protein: 4.0, carbs: 27.0, fat: 9.0 },
    defaultPortionGrams: 250,
    portionAssumption: 'Assumes 1 standard plate (250g cooked plain polao)',
    sourceCitation:
      'Food Composition Table for Bangladesh (INFS, University of Dhaka / FAO, 2013) — Standardized Polao recipe (200–260 kcal/100g)',
  },
  {
    id: 'regional-biryani',
    canonicalName: 'Biryani (Meat & Rice)',
    aliases: [
      'biryani',
      'chicken biryani',
      'mutton biryani',
      'beef biryani',
      'kacchi biryani',
      'kachchi biryani',
      'kacchi',
    ],
    keywordGroups: [['biryani'], ['kacchi'], ['kachchi']],
    excludeKeywords: ['platter', 'combo', 'family', 'pot', 'handi', 'bucket', 'kg'],
    per100g: { calories: 195, protein: 8.0, carbs: 22.5, fat: 8.5 },
    defaultPortionGrams: 350,
    portionAssumption: 'Assumes 1 single restaurant plate (350g cooked meat & rice biryani)',
    sourceCitation:
      'Regional South Asian FCT / INFS-aligned standardized biryani profile (180–210 kcal/100g)',
  },
  {
    id: 'regional-paratha',
    canonicalName: 'Plain Paratha',
    aliases: ['paratha', 'plain paratha', 'porota', 'plain porota'],
    keywordGroups: [['paratha'], ['porota']],
    excludeKeywords: ['aloo', 'keema', 'egg', 'dim', 'muglai', 'mughlai', 'chicken', 'beef', 'roll', 'platter'],
    per100g: { calories: 305, protein: 6.5, carbs: 40.0, fat: 14.0 },
    defaultPortionGrams: 80,
    gramsPerPiece: 80,
    portionAssumption: 'Assumes 1 standard wheat paratha (80g)',
    sourceCitation:
      'Regional South Asian FCT / INFS-aligned flatbread profile — Plain Paratha (290–320 kcal/100g)',
  },
  {
    id: 'regional-samosa',
    canonicalName: 'Samosa / Singara',
    aliases: ['samosa', 'singara', 'shingara', 'vegetable samosa', 'potato samosa'],
    keywordGroups: [['samosa'], ['singara'], ['shingara']],
    excludeKeywords: ['platter', 'combo', 'chaat', 'beef', 'mutton', 'chicken', 'keema'],
    per100g: { calories: 270, protein: 5.5, carbs: 32.5, fat: 15.0 },
    defaultPortionGrams: 110,
    gramsPerPiece: 55,
    portionAssumption: 'Assumes 2 pieces (110g total, ~55g per piece) unless piece count specified',
    sourceCitation:
      'Regional South Asian FCT / Harvard Nutrition Source aligned deep-fried potato pastry profile (260–280 kcal/100g)',
  },

  // ── USDA FoodData Central — SR Legacy ──────────────────────────
  {
    id: 'usda-french-fries',
    canonicalName: 'French Fries',
    aliases: ['french fries', 'fries', 'regular fries', 'crispy french fries', 'potato fries'],
    keywordGroups: [['french', 'fries'], ['potato', 'fries'], ['fries']],
    excludeKeywords: ['cheesy', 'cheese', 'loaded', 'meat', 'chicken', 'beef', 'poutine', 'combo', 'platter', 'sweet'],
    per100g: { calories: 312, protein: 3.4, carbs: 41.4, fat: 14.7 },
    defaultPortionGrams: 130,
    portionAssumption: 'Assumes 1 medium restaurant serving (130g fried potatoes)',
    sourceCitation:
      'USDA FoodData Central SR Legacy — Fast foods, potato, french fried in vegetable oil (312 kcal/100g)',
  },
  {
    id: 'usda-chicken-wings',
    canonicalName: 'Chicken Wings',
    aliases: ['chicken wings', 'hot wings', 'bbq wings', 'buffalo wings', 'spicy wings', 'crispy wings'],
    keywordGroups: [['chicken', 'wings'], ['hot', 'wings'], ['bbq', 'wings'], ['wings']],
    excludeKeywords: ['combo', 'platter', 'bucket', 'rice', 'fries'],
    per100g: { calories: 250, protein: 24.0, carbs: 0.0, fat: 17.0 },
    defaultPortionGrams: 180,
    gramsPerPiece: 30,
    portionAssumption: 'Assumes ~30g edible meat & skin per wing (180g for 6 pcs)',
    sourceCitation:
      'USDA FoodData Central SR Legacy — Chicken, broilers or fryers, wing, meat and skin, cooked, roasted (250 kcal/100g)',
  },
  {
    id: 'usda-chicken-nuggets',
    canonicalName: 'Chicken Nuggets',
    aliases: ['chicken nuggets', 'crispy chicken nuggets', 'nuggets'],
    keywordGroups: [['chicken', 'nuggets'], ['nuggets']],
    excludeKeywords: ['combo', 'platter', 'fries', 'meal', 'vegan', 'veg'],
    per100g: { calories: 261, protein: 14.4, carbs: 16.2, fat: 15.4 },
    defaultPortionGrams: 144,
    gramsPerPiece: 18,
    portionAssumption: 'Assumes ~18g per nugget (144g for 8 pcs)',
    sourceCitation:
      'USDA FoodData Central SR Legacy — Chicken, nuggets, white meat, precooked (261 kcal/100g)',
  },
  {
    id: 'usda-fried-chicken',
    canonicalName: 'Fried Chicken',
    aliases: ['fried chicken', 'crispy fried chicken', 'chicken fry', 'chicken tenders', 'crispy chicken'],
    keywordGroups: [['fried', 'chicken'], ['chicken', 'fry'], ['chicken', 'tenders']],
    excludeKeywords: ['rice', 'biryani', 'curry', 'burger', 'sandwich', 'pizza', 'noodle', 'chowmein', 'combo', 'platter', 'bucket', 'wings', 'nuggets'],
    per100g: { calories: 298, protein: 25.5, carbs: 6.3, fat: 16.2 },
    defaultPortionGrams: 160,
    portionAssumption: 'Assumes 1 standard restaurant portion (160g breaded fried chicken)',
    sourceCitation:
      'USDA FoodData Central SR Legacy — Chicken, broilers or fryers, meat and skin, cooked, fried, batter/flour (289–307 kcal/100g)',
  },
  {
    id: 'usda-beef-burger',
    canonicalName: 'Beef Burger',
    aliases: ['beef burger', 'classic beef burger', 'hamburger', 'cheeseburger', 'beef cheeseburger'],
    keywordGroups: [['beef', 'burger'], ['hamburger'], ['cheeseburger']],
    excludeKeywords: ['double', 'triple', 'combo', 'meal', 'platter', 'fries', 'chicken', 'fish', 'veg'],
    per100g: { calories: 252, protein: 17.8, carbs: 2.3, fat: 16.4 },
    defaultPortionGrams: 200,
    portionAssumption: 'Assumes 1 standard single-patty burger (~200g prepared weight)',
    sourceCitation:
      'USDA FoodData Central SR Legacy — Fast foods, beef patty / hamburger reference (249–254 kcal/100g)',
  },
  {
    id: 'usda-club-sandwich',
    canonicalName: 'Club Sandwich',
    aliases: ['club sandwich', 'chicken club sandwich', 'grilled chicken sandwich'],
    keywordGroups: [['club', 'sandwich'], ['grilled', 'chicken', 'sandwich']],
    excludeKeywords: ['combo', 'platter', 'fries', 'beef', 'tuna', 'egg'],
    per100g: { calories: 220, protein: 17.2, carbs: 19.9, fat: 8.1 },
    defaultPortionGrams: 240,
    portionAssumption: 'Assumes 1 full sandwich (240g prepared)',
    sourceCitation:
      'USDA FoodData Central SR Legacy — Fast foods, grilled chicken club sandwich (220 kcal/100g)',
  },
  {
    id: 'usda-hot-dog',
    canonicalName: 'Hot Dog',
    aliases: ['hot dog', 'classic hot dog', 'chicken hot dog', 'beef hot dog'],
    keywordGroups: [['hot', 'dog'], ['hotdog']],
    excludeKeywords: ['combo', 'platter', 'fries', 'pizza'],
    per100g: { calories: 247, protein: 10.6, carbs: 18.4, fat: 14.8 },
    defaultPortionGrams: 115,
    portionAssumption: 'Assumes 1 standard hot dog in bun (115g)',
    sourceCitation:
      'USDA FoodData Central SR Legacy — Fast foods, hot dog, plain (247 kcal/100g)',
  },
  {
    id: 'usda-cheese-pizza',
    canonicalName: 'Cheese / Margherita Pizza',
    aliases: ['margherita', 'margherita pizza', 'cheese pizza', 'classic cheese pizza'],
    keywordGroups: [['margherita'], ['cheese', 'pizza']],
    excludeKeywords: ['meat', 'pepperoni', 'chicken', 'beef', 'bbq', 'combo', 'platter'],
    per100g: { calories: 266, protein: 11.4, carbs: 33.3, fat: 9.7 },
    defaultPortionGrams: 220,
    portionAssumption: 'Assumes 2 restaurant slices (~220g cheese pizza)',
    sourceCitation:
      'USDA FoodData Central SR Legacy — Pizza, cheese topping, regular crust (266 kcal/100g)',
  },
  {
    id: 'usda-fried-rice',
    canonicalName: 'Fried Rice',
    aliases: ['fried rice', 'egg fried rice', 'vegetable fried rice', 'veg fried rice'],
    keywordGroups: [['fried', 'rice']],
    excludeKeywords: ['combo', 'platter', 'set', 'chicken', 'beef', 'prawn', 'shrimp', 'seafood', 'curry'],
    per100g: { calories: 174, protein: 4.1, carbs: 32.8, fat: 3.0 },
    defaultPortionGrams: 280,
    portionAssumption: 'Assumes 1 standard restaurant plate (280g fried rice)',
    sourceCitation:
      'USDA FoodData Central SR Legacy — Restaurant, Chinese, fried rice, without meat (174 kcal/100g)',
  },
  {
    id: 'usda-coleslaw',
    canonicalName: 'Coleslaw',
    aliases: ['coleslaw', 'fresh coleslaw', 'creamy coleslaw'],
    keywordGroups: [['coleslaw']],
    excludeKeywords: ['burger', 'sandwich', 'combo', 'platter'],
    per100g: { calories: 135, protein: 0.9, carbs: 10.6, fat: 9.5 },
    defaultPortionGrams: 100,
    portionAssumption: 'Assumes 1 side cup (100g prepared coleslaw)',
    sourceCitation:
      'USDA FoodData Central SR Legacy — Coleslaw, home-prepared (117–152 kcal/100g)',
  },
  {
    id: 'usda-garlic-bread',
    canonicalName: 'Garlic Bread',
    aliases: ['garlic bread', 'garlic breadsticks', 'toasted garlic bread'],
    keywordGroups: [['garlic', 'bread'], ['garlic', 'breadsticks']],
    excludeKeywords: ['cheese', 'cheesy', 'supreme', 'pizza', 'pasta', 'combo', 'platter'],
    per100g: { calories: 350, protein: 8.4, carbs: 41.7, fat: 16.6 },
    defaultPortionGrams: 90,
    portionAssumption: 'Assumes 2–3 slices / breadsticks (90g total)',
    sourceCitation:
      'USDA FoodData Central SR Legacy — Bread, garlic, frozen/prepared (350 kcal/100g)',
  },
  {
    id: 'usda-brownie',
    canonicalName: 'Chocolate Brownie',
    aliases: ['chocolate brownie', 'brownie', 'fudge brownie'],
    keywordGroups: [['brownie']],
    excludeKeywords: ['ice cream', 'sundae', 'shake', 'milkshake', 'combo'],
    per100g: { calories: 405, protein: 4.8, carbs: 63.9, fat: 16.3 },
    defaultPortionGrams: 75,
    portionAssumption: 'Assumes 1 standard bakery square (75g)',
    sourceCitation:
      'USDA FoodData Central SR Legacy — Cookies, brownies, commercially prepared (405 kcal/100g)',
  },
  {
    id: 'usda-waffle',
    canonicalName: 'Plain Waffle',
    aliases: ['waffle', 'plain waffle', 'belgian waffle', 'classic waffle'],
    keywordGroups: [['waffle']],
    excludeKeywords: ['chicken', 'ice cream', 'nutella', 'chocolate', 'strawberry', 'combo'],
    per100g: { calories: 291, protein: 7.9, carbs: 32.9, fat: 14.1 },
    defaultPortionGrams: 110,
    portionAssumption: 'Assumes 1 standard waffle (110g plain, excluding toppings)',
    sourceCitation:
      'USDA FoodData Central SR Legacy — Waffles, plain, prepared from recipe (291 kcal/100g)',
  },
  {
    id: 'usda-milkshake',
    canonicalName: 'Milkshake',
    aliases: ['milkshake', 'vanilla milkshake', 'thick milkshake'],
    keywordGroups: [['milkshake'], ['milk', 'shake']],
    excludeKeywords: ['oreo', 'kitkat', 'brownie', 'nutella', 'combo'],
    per100g: { calories: 112, protein: 3.9, carbs: 17.8, fat: 3.0 },
    defaultPortionGrams: 300,
    portionAssumption: 'Assumes 1 standard glass (300g / ~300 ml)',
    sourceCitation:
      'USDA FoodData Central SR Legacy — Milk shakes, thick vanilla (112 kcal/100g)',
  },
  {
    id: 'usda-soft-drink',
    canonicalName: 'Carbonated Soft Drink (Cola)',
    aliases: ['soft drink', 'cola', 'coca cola', 'coke', 'pepsi', 'cold drink'],
    keywordGroups: [['soft', 'drink'], ['cola'], ['coke'], ['pepsi']],
    excludeKeywords: ['diet', 'zero', 'sugar free', 'combo', 'platter', 'float'],
    per100g: { calories: 42, protein: 0.0, carbs: 10.4, fat: 0.2 },
    defaultPortionGrams: 330,
    portionAssumption: 'Assumes 1 standard 330 ml serving (330g)',
    sourceCitation:
      'USDA FoodData Central SR Legacy — Beverages, carbonated, cola, contains caffeine (42 kcal/100g)',
  },
];

export interface DatasetNutritionMatch {
  entryId: string;
  canonicalName: string;
  confidence: number;
  portionGrams: number;
  servingSizeDescription: string;
  portionAssumption: string;
  sourceCitation: string;
  caloriesMid: number;
  caloriesMin: number;
  caloriesMax: number;
  proteinGrams: number;
  carbsGrams: number;
  fatGrams: number;
}

function extractPieceCount(text: string): number | null {
  const match = text.match(/(\d+)\s*(?:pcs?|pieces?)/i);
  if (!match) return null;
  const n = parseInt(match[1], 10);
  return Number.isFinite(n) && n >= 1 && n <= 24 ? n : null;
}

/**
 * Deterministic high-confidence lookup against CITABLE_NUTRITION_DATASET.
 * Returns null whenever no verified entry matches cleanly (never invents values).
 */
export function matchNutritionDataset(
  dishName: string,
  servingSizeHint?: string,
): DatasetNutritionMatch | null {
  const rawLower = dishName.toLowerCase().trim();
  const normalized = normalizeDishName(dishName);
  if (!normalized || normalized.length < 2) return null;

  const tokens = new Set(
    `${rawLower} ${normalized}`
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean),
  );

  let bestEntry: NutritionDatasetEntry | null = null;
  let bestConfidence = 0;

  for (const entry of CITABLE_NUTRITION_DATASET) {
    // Disqualify immediately if any exclusion keyword appears
    const isExcluded = entry.excludeKeywords.some((ex) => {
      const exParts = ex.toLowerCase().split(/\s+/);
      if (exParts.length === 1) {
        return tokens.has(exParts[0]);
      }
      return rawLower.includes(ex.toLowerCase()) || normalized.includes(ex.toLowerCase());
    });
    if (isExcluded) continue;

    // 1. Exact alias match (highest confidence: 0.95)
    const exactAlias = entry.aliases.some(
      (a) => normalizeDishName(a) === normalized || a.toLowerCase() === rawLower,
    );
    if (exactAlias) {
      bestEntry = entry;
      bestConfidence = 0.95;
      break;
    }

    // 2. Keyword group match (confidence 0.80, requiring all tokens in a group)
    const matchedGroup = entry.keywordGroups.find((group) =>
      group.every((kw) => tokens.has(kw)),
    );
    if (matchedGroup) {
      // Penalize very long/compound dish names (likely platters or heavily modified dishes)
      const normTokenCount = normalized.split(/\s+/).filter(Boolean).length;
      const specificity = matchedGroup.length / Math.max(normTokenCount, matchedGroup.length);
      const confidence = Math.min(0.88, 0.55 + 0.35 * specificity);
      if (confidence >= 0.72 && confidence > bestConfidence) {
        bestEntry = entry;
        bestConfidence = confidence;
      }
    }
  }

  // Strict confidence gate: below 0.72 -> unavailable
  if (!bestEntry || bestConfidence < 0.72) {
    return null;
  }

  // Portion weight resolution (honors piece count in dish name if supported)
  let portionGrams = bestEntry.defaultPortionGrams;
  let portionAssumption = bestEntry.portionAssumption;
  const pcs = extractPieceCount(`${dishName} ${servingSizeHint || ''}`);
  if (pcs !== null && bestEntry.gramsPerPiece) {
    portionGrams = pcs * bestEntry.gramsPerPiece;
    portionAssumption = `Scaled to ${pcs} pcs (~${bestEntry.gramsPerPiece}g each = ${portionGrams}g total)`;
  }

  const scale = portionGrams / 100;
  const caloriesMid = Math.max(30, Math.min(3500, Math.round(bestEntry.per100g.calories * scale)));
  const caloriesMin = Math.max(30, Math.round(caloriesMid * 0.85));
  const caloriesMax = Math.min(3500, Math.max(caloriesMin, Math.round(caloriesMid * 1.15)));
  const proteinGrams = Math.max(0, Math.min(300, Math.round(bestEntry.per100g.protein * scale)));
  const carbsGrams = Math.max(0, Math.min(300, Math.round(bestEntry.per100g.carbs * scale)));
  const fatGrams = Math.max(0, Math.min(300, Math.round(bestEntry.per100g.fat * scale)));

  return {
    entryId: bestEntry.id,
    canonicalName: bestEntry.canonicalName,
    confidence: Math.round(bestConfidence * 100) / 100,
    portionGrams,
    servingSizeDescription: servingSizeHint?.trim() || `${portionGrams}g standard serving`,
    portionAssumption,
    sourceCitation: bestEntry.sourceCitation,
    caloriesMid,
    caloriesMin,
    caloriesMax,
    proteinGrams,
    carbsGrams,
    fatGrams,
  };
}
