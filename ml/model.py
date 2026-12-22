"""Hybrid Recommendation Model: Implicit ALS + TF-IDF Content-Based Filtering.

Implements:
1. ImplicitALSModel — Weighted Alternating Least Squares for implicit feedback
   (Hu, Koren & Volinsky, 2008) using sparse CSR/CSC operations in NumPy/SciPy.
2. ContentTFIDFModel — TF-IDF + Cosine Similarity over normalized dish text
   (name, category, description, cuisine, dietary tags, price tier).
3. HybridRecommender — Combines ALS collaborative signals, TF-IDF content
   signals, complementary category affinities, same-restaurant preference, and
   popularity cold-start fallback for:
   - Personalized "For You" recommendations
   - Item detail complementary pairings
   - Basket-aware checkout add-ons
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from typing import Any

import numpy as np
from scipy.sparse import csr_matrix
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.preprocessing import normalize

from data_loader import CatalogItem, OrderInteraction

# Complementary culinary category rules used as a soft boost for pairings & checkout add-ons
COMPLEMENTARY_RULES: dict[str, list[str]] = {
    "burger": ["fries", "side", "drink", "beverage", "shake", "cola", "dessert", "wings"],
    "pizza": ["garlic", "side", "drink", "beverage", "wings", "dessert", "salad"],
    "biryani": ["borhani", "drink", "beverage", "kabab", "kebab", "rezala", "roast", "dessert", "firni", "doi"],
    "kacchi": ["borhani", "drink", "beverage", "kabab", "kebab", "roast", "dessert", "firni"],
    "tehari": ["borhani", "drink", "beverage", "kabab", "salad", "dessert"],
    "curry": ["rice", "naan", "paratha", "roti", "bhorta", "drink", "beverage"],
    "rice": ["curry", "bhorta", "dal", "fry", "roast", "kabab", "drink"],
    "chicken": ["fries", "rice", "naan", "paratha", "drink", "beverage", "coleslaw"],
    "noodle": ["soup", "wonton", "momos", "drink", "beverage", "spring roll"],
    "chowmein": ["soup", "wonton", "chicken", "drink", "beverage"],
    "pasta": ["garlic", "soup", "drink", "beverage", "dessert"],
    "snack": ["tea", "coffee", "drink", "beverage", "lassi", "juice"],
    "roll": ["fries", "drink", "beverage", "tea", "coffee"],
    "shawarma": ["fries", "drink", "beverage", "hummus"],
}

BANGLA_TOKEN_MAP: dict[str, str] = {
    "কাচ্চি": "kacchi",
    "বিরিয়ানি": "biryani",
    "বিরিয়ানি": "biryani",
    "তেহারি": "tehari",
    "বোরহানি": "borhani",
    "চিকেন": "chicken",
    "বিফ": "beef",
    "মাটন": "mutton",
    "বার্গার": "burger",
    "পিজ্জা": "pizza",
    "ভর্তা": "bhorta",
    "খিচুড়ি": "khichuri",
    "পরোটা": "paratha",
    "নান": "naan",
    "কাবাব": "kabab",
    "লাচ্ছি": "lassi",
    "চা": "tea",
    "কফি": "coffee",
    "ফ্রাই": "fry",
}


def normalize_text_for_tfidf(text: str) -> str:
    lowered = text.lower()
    for bn, en in BANGLA_TOKEN_MAP.items():
        if bn in lowered:
            lowered = lowered.replace(bn, f" {en} ")
    return lowered


def price_bucket(price: float) -> str:
    if price < 150:
        return "price_budget"
    if price < 350:
        return "price_mid"
    if price < 700:
        return "price_upper"
    return "price_premium"


def _minmax_scale(scores: np.ndarray) -> np.ndarray:
    if scores.size == 0:
        return scores
    s_min = float(np.min(scores))
    s_max = float(np.max(scores))
    if s_max - s_min <= 1e-12:
        return np.zeros_like(scores, dtype=np.float32)
    return ((scores - s_min) / (s_max - s_min)).astype(np.float32)


class ImplicitALSModel:
    """Weighted Alternating Least Squares (Hu, Koren & Volinsky, 2008)."""

    def __init__(
        self,
        factors: int = 32,
        regularization: float = 0.15,
        alpha: float = 15.0,
        iterations: int = 12,
        random_state: int = 42,
    ) -> None:
        self.factors = factors
        self.regularization = regularization
        self.alpha = alpha
        self.iterations = iterations
        self.random_state = random_state

        self.user_factors: np.ndarray = np.zeros((0, factors), dtype=np.float32)
        self.item_factors: np.ndarray = np.zeros((0, factors), dtype=np.float32)
        self.item_factors_norm: np.ndarray = np.zeros((0, factors), dtype=np.float32)

    def fit(self, user_item_csr: csr_matrix) -> "ImplicitALSModel":
        n_users, n_items = user_item_csr.shape
        k = self.factors
        if n_users == 0 or n_items == 0 or user_item_csr.nnz == 0:
            self.user_factors = np.zeros((n_users, k), dtype=np.float32)
            self.item_factors = np.zeros((n_items, k), dtype=np.float32)
            self.item_factors_norm = np.zeros((n_items, k), dtype=np.float32)
            return self

        rng = np.random.default_rng(self.random_state)
        X = (rng.normal(0.0, 0.05, size=(n_users, k))).astype(np.float64)
        Y = (rng.normal(0.0, 0.05, size=(n_items, k))).astype(np.float64)

        # Confidence weights c_ui - 1 = alpha * log1p(r_ui)
        C_u = user_item_csr.tocsr().astype(np.float64)
        C_u.data = self.alpha * np.log1p(C_u.data)
        C_i = C_u.tocsc()

        reg_eye = self.regularization * np.eye(k, dtype=np.float64)

        for _ in range(self.iterations):
            # 1. Solve for all user factors given Y
            YtY = Y.T @ Y + reg_eye
            for u in range(n_users):
                start, end = C_u.indptr[u], C_u.indptr[u + 1]
                if start == end:
                    X[u] = 0.0
                    continue
                idx = C_u.indices[start:end]
                conf_minus_1 = C_u.data[start:end]
                Yu = Y[idx]  # (nnz_u, k)
                # A = Y^T Y + Yu^T diag(c - 1) Yu + lambda I
                A = YtY + (Yu.T * conf_minus_1) @ Yu
                # b = Yu^T c  (where c = 1 + conf_minus_1)
                b = Yu.T @ (1.0 + conf_minus_1)
                X[u] = np.linalg.solve(A, b)

            # 2. Solve for all item factors given X
            XtX = X.T @ X + reg_eye
            for i in range(n_items):
                start, end = C_i.indptr[i], C_i.indptr[i + 1]
                if start == end:
                    Y[i] = 0.0
                    continue
                idx = C_i.indices[start:end]
                conf_minus_1 = C_i.data[start:end]
                Xi = X[idx]
                A = XtX + (Xi.T * conf_minus_1) @ Xi
                b = Xi.T @ (1.0 + conf_minus_1)
                Y[i] = np.linalg.solve(A, b)

        self.user_factors = X.astype(np.float32)
        self.item_factors = Y.astype(np.float32)
        norms = np.linalg.norm(self.item_factors, axis=1, keepdims=True)
        norms = np.where(norms > 1e-12, norms, 1.0)
        self.item_factors_norm = (self.item_factors / norms).astype(np.float32)
        return self

    def score_user(self, user_idx: int) -> np.ndarray:
        if user_idx < 0 or user_idx >= self.user_factors.shape[0]:
            return np.zeros(self.item_factors.shape[0], dtype=np.float32)
        return (self.item_factors @ self.user_factors[user_idx]).astype(np.float32)

    def similar_items(self, item_idx: int) -> np.ndarray:
        if item_idx < 0 or item_idx >= self.item_factors_norm.shape[0]:
            return np.zeros(self.item_factors_norm.shape[0], dtype=np.float32)
        vec = self.item_factors_norm[item_idx]
        if np.all(vec == 0):
            return np.zeros(self.item_factors_norm.shape[0], dtype=np.float32)
        return (self.item_factors_norm @ vec).astype(np.float32)


class ContentTFIDFModel:
    """TF-IDF + Cosine Similarity content-based recommender."""

    def __init__(self, max_features: int = 3500) -> None:
        self.vectorizer = TfidfVectorizer(
            ngram_range=(1, 2),
            max_features=max_features,
            sublinear_tf=True,
            min_df=1,
            stop_words="english",
        )
        self.item_matrix: csr_matrix = csr_matrix((0, 0), dtype=np.float32)

    def fit(self, items: list[CatalogItem]) -> "ContentTFIDFModel":
        if not items:
            self.item_matrix = csr_matrix((0, 0), dtype=np.float32)
            return self
        docs = [self._build_doc(it) for it in items]
        mat = self.vectorizer.fit_transform(docs)
        self.item_matrix = normalize(mat, norm="l2", axis=1).astype(np.float32)
        return self

    @staticmethod
    def _build_doc(it: CatalogItem) -> str:
        # Weight name and category slightly higher by repetition
        parts = [
            it.name,
            it.name,
            it.category_name,
            it.category_name,
            it.description,
            " ".join(it.cuisine_types),
            " ".join(it.dietary_tags),
            price_bucket(it.price),
        ]
        return normalize_text_for_tfidf(" ".join(p for p in parts if p))

    def similar_items(self, item_idx: int) -> np.ndarray:
        if item_idx < 0 or item_idx >= self.item_matrix.shape[0]:
            return np.zeros(self.item_matrix.shape[0], dtype=np.float32)
        sim = (self.item_matrix @ self.item_matrix[item_idx].T).toarray().ravel()
        return sim.astype(np.float32)

    def score_user_profile(self, item_indices: list[int]) -> np.ndarray:
        n_items = self.item_matrix.shape[0]
        if not item_indices or n_items == 0:
            return np.zeros(n_items, dtype=np.float32)
        profile = np.asarray(self.item_matrix[item_indices].mean(axis=0)).ravel()
        norm = float(np.linalg.norm(profile))
        if norm <= 1e-12:
            return np.zeros(n_items, dtype=np.float32)
        profile = (profile / norm).astype(np.float32)
        return (self.item_matrix @ profile).astype(np.float32)


@dataclass
class RecommendationEntry:
    item_id: str
    restaurant_id: str
    name: str
    score: float
    match_reason: str
    is_same_restaurant: bool
    components: dict[str, float]


class HybridRecommender:
    """Combines Implicit ALS + TF-IDF Content-Based + Popularity + Complementary rules."""

    def __init__(
        self,
        als_factors: int = 32,
        als_reg: float = 0.15,
        als_alpha: float = 15.0,
        als_iterations: int = 12,
        weight_als: float = 0.50,
        weight_tfidf: float = 0.35,
        weight_popularity: float = 0.15,
    ) -> None:
        self.als = ImplicitALSModel(
            factors=als_factors,
            regularization=als_reg,
            alpha=als_alpha,
            iterations=als_iterations,
        )
        self.content = ContentTFIDFModel()
        self.weight_als = weight_als
        self.weight_tfidf = weight_tfidf
        self.weight_popularity = weight_popularity

        # Lookup structures populated on fit()
        self.items: list[CatalogItem] = []
        self.item_id_to_idx: dict[str, int] = {}
        self.idx_to_item_id: list[str] = []
        self.user_id_to_idx: dict[str, int] = {}
        self.user_history: dict[str, list[int]] = {}
        self.item_order_counts: np.ndarray = np.zeros(0, dtype=np.float32)
        self.pure_popularity_scores: np.ndarray = np.zeros(0, dtype=np.float32)
        self.popularity_scores: np.ndarray = np.zeros(0, dtype=np.float32)
        self.co_occurrence: dict[int, dict[int, int]] = {}
        self.item_searchable_text: list[str] = []
        self.available_mask: np.ndarray = np.zeros(0, dtype=bool)
        self.restaurant_item_indices: dict[str, list[int]] = {}

    def fit(
        self,
        catalog_items: list[CatalogItem],
        interactions: list[OrderInteraction],
    ) -> "HybridRecommender":
        self.items = list(catalog_items)
        self.idx_to_item_id = [it.item_id for it in self.items]
        self.item_id_to_idx = {it.item_id: idx for idx, it in enumerate(self.items)}
        self.available_mask = np.array([it.is_available for it in self.items], dtype=bool)
        self.item_searchable_text = [
            normalize_text_for_tfidf(f"{it.name} {it.category_name} {it.description}")
            for it in self.items
        ]
        self.restaurant_item_indices = defaultdict(list)
        for idx, it in enumerate(self.items):
            self.restaurant_item_indices[it.restaurant_id].append(idx)

        n_items = len(self.items)

        # Build user-item interaction counts and basket co-occurrence
        user_item_counts: dict[tuple[int, int], float] = defaultdict(float)
        self.user_id_to_idx = {}
        self.user_history = defaultdict(list)
        item_counts = np.zeros(n_items, dtype=np.float32)
        co_occ: dict[int, dict[int, int]] = defaultdict(lambda: defaultdict(int))

        for order in interactions:
            valid_indices = [
                self.item_id_to_idx[iid]
                for iid in order.item_ids
                if iid in self.item_id_to_idx
            ]
            if not valid_indices:
                continue

            if order.user_id not in self.user_id_to_idx:
                self.user_id_to_idx[order.user_id] = len(self.user_id_to_idx)
            u_idx = self.user_id_to_idx[order.user_id]

            for i_idx in valid_indices:
                user_item_counts[(u_idx, i_idx)] += 1.0
                item_counts[i_idx] += 1.0
                self.user_history[order.user_id].append(i_idx)

            unique_basket = list(set(valid_indices))
            if len(unique_basket) >= 2:
                for a in unique_basket:
                    for b in unique_basket:
                        if a != b:
                            co_occ[a][b] += 1

        self.item_order_counts = item_counts
        self.co_occurrence = {k: dict(v) for k, v in co_occ.items()}

        # Pure order-frequency popularity (used for unbiased popularity baseline)
        self.pure_popularity_scores = _minmax_scale(np.log1p(item_counts))

        # Popularity score with gentle catalog prior for cold-start serving
        pop_raw = np.log1p(item_counts)
        for idx, it in enumerate(self.items):
            if it.is_popular:
                pop_raw[idx] += 0.35
            pop_raw[idx] += 0.05 * max(0.0, min(5.0, it.restaurant_rating))
        self.popularity_scores = _minmax_scale(pop_raw)

        # Fit Implicit ALS on CSR interaction matrix
        n_users = len(self.user_id_to_idx)
        if user_item_counts and n_users > 0 and n_items > 0:
            rows = [u for (u, _) in user_item_counts.keys()]
            cols = [i for (_, i) in user_item_counts.keys()]
            data = list(user_item_counts.values())
            ui_mat = csr_matrix((data, (rows, cols)), shape=(n_users, n_items), dtype=np.float32)
        else:
            ui_mat = csr_matrix((n_users, n_items), dtype=np.float32)

        self.als.fit(ui_mat)
        self.content.fit(self.items)
        return self

    def _complementary_targets_for(self, item_idx: int) -> list[str]:
        text = self.item_searchable_text[item_idx]
        targets: list[str] = []
        for src_kw, comp_kws in COMPLEMENTARY_RULES.items():
            if src_kw in text:
                targets.extend(comp_kws)
        if not targets:
            targets = ["drink", "beverage", "side", "fries", "dessert"]
        return targets

    def _complementary_bonus(self, source_indices: list[int]) -> np.ndarray:
        n_items = len(self.items)
        bonus = np.zeros(n_items, dtype=np.float32)
        target_kws: set[str] = set()
        for idx in source_indices:
            target_kws.update(self._complementary_targets_for(idx))
        if not target_kws:
            return bonus
        for idx, text in enumerate(self.item_searchable_text):
            if any(kw in text for kw in target_kws):
                bonus[idx] = 1.0
        return bonus

    def score_for_user(
        self,
        user_id: str | None,
        mode: str = "hybrid",
    ) -> np.ndarray:
        """Score every catalog item for a given user using 'popularity', 'als', 'tfidf', or 'hybrid'."""
        n_items = len(self.items)
        if n_items == 0:
            return np.zeros(0, dtype=np.float32)

        if mode == "popularity":
            return self.pure_popularity_scores.copy()

        is_warm_user = bool(user_id and user_id in self.user_id_to_idx)
        als_norm = np.zeros(n_items, dtype=np.float32)
        tfidf_norm = np.zeros(n_items, dtype=np.float32)

        if is_warm_user and user_id is not None:
            u_idx = self.user_id_to_idx[user_id]
            als_norm = _minmax_scale(self.als.score_user(u_idx))
            hist = self.user_history.get(user_id, [])
            tfidf_norm = _minmax_scale(self.content.score_user_profile(hist))

        if mode == "als":
            return als_norm if is_warm_user else self.pure_popularity_scores.copy()
        if mode == "tfidf":
            return tfidf_norm if is_warm_user else self.pure_popularity_scores.copy()

        # Hybrid: warm users blend ALS + TF-IDF + pure popularity; cold-start falls back smoothly
        if is_warm_user:
            return (
                self.weight_als * als_norm
                + self.weight_tfidf * tfidf_norm
                + self.weight_popularity * self.pure_popularity_scores
            ).astype(np.float32)
        return self.pure_popularity_scores.copy()

    def recommend_for_user(
        self,
        user_id: str | None = None,
        limit: int = 8,
        exclude_ids: list[str] | None = None,
        restaurant_ids: list[str] | None = None,
    ) -> list[RecommendationEntry]:
        n_items = len(self.items)
        if n_items == 0:
            return []

        is_warm = bool(user_id and user_id in self.user_id_to_idx)
        als_norm = (
            _minmax_scale(self.als.score_user(self.user_id_to_idx[user_id]))
            if is_warm and user_id is not None
            else np.zeros(n_items, dtype=np.float32)
        )
        tfidf_norm = (
            _minmax_scale(self.content.score_user_profile(self.user_history.get(user_id, [])))
            if is_warm and user_id is not None
            else np.zeros(n_items, dtype=np.float32)
        )
        scores = (
            self.weight_als * als_norm
            + self.weight_tfidf * tfidf_norm
            + self.weight_popularity * self.popularity_scores
            if is_warm
            else self.popularity_scores.copy()
        )

        excluded = set(exclude_ids or [])
        allowed_restaurants = set(restaurant_ids) if restaurant_ids else None
        order = np.argsort(-scores)
        seen_names: set[str] = set()
        results: list[RecommendationEntry] = []

        for idx in order:
            it = self.items[int(idx)]
            if not it.is_available:
                continue
            if it.item_id in excluded:
                continue
            if allowed_restaurants is not None and it.restaurant_id not in allowed_restaurants:
                continue
            norm_name = it.name.strip().lower()
            if norm_name in seen_names:
                continue
            seen_names.add(norm_name)

            if is_warm:
                if als_norm[idx] >= tfidf_norm[idx] and als_norm[idx] > 0.25:
                    reason = "Based on your order history"
                elif tfidf_norm[idx] > 0.25:
                    reason = "Matches your taste profile"
                else:
                    reason = "Popular in Sylhet"
            else:
                reason = "Popular dish" if it.is_popular else "Top rated nearby"

            results.append(
                RecommendationEntry(
                    item_id=it.item_id,
                    restaurant_id=it.restaurant_id,
                    name=it.name,
                    score=round(float(scores[idx]), 4),
                    match_reason=reason,
                    is_same_restaurant=False,
                    components={
                        "als": round(float(als_norm[idx]), 4),
                        "tfidf": round(float(tfidf_norm[idx]), 4),
                        "popularity": round(float(self.popularity_scores[idx]), 4),
                    },
                )
            )
            if len(results) >= limit:
                break
        return results

    def recommend_item_pairings(
        self,
        item_id: str,
        user_id: str | None = None,
        limit: int = 6,
        exclude_ids: list[str] | None = None,
    ) -> list[RecommendationEntry]:
        if item_id not in self.item_id_to_idx:
            return []
        target_idx = self.item_id_to_idx[item_id]
        target_item = self.items[target_idx]
        n_items = len(self.items)

        # 1. ALS item-item latent similarity
        als_item_sim = _minmax_scale(np.maximum(0.0, self.als.similar_items(target_idx)))

        # 2. Optional user-level ALS personalization
        is_warm_user = bool(user_id and user_id in self.user_id_to_idx)
        user_als = (
            _minmax_scale(self.als.score_user(self.user_id_to_idx[user_id]))
            if is_warm_user and user_id is not None
            else np.zeros(n_items, dtype=np.float32)
        )

        # 3. TF-IDF content similarity (mild weight; avoid near-duplicate clones)
        tfidf_sim = _minmax_scale(np.maximum(0.0, self.content.similar_items(target_idx)))

        # 4. Basket co-occurrence signal
        co_scores = np.zeros(n_items, dtype=np.float32)
        for other_idx, cnt in self.co_occurrence.get(target_idx, {}).items():
            co_scores[other_idx] = float(np.log1p(cnt))
        co_scores = _minmax_scale(co_scores)

        # 5. Complementary category affinity & same-restaurant preference
        comp_bonus = self._complementary_bonus([target_idx])
        same_rest = np.array(
            [1.0 if it.restaurant_id == target_item.restaurant_id else 0.0 for it in self.items],
            dtype=np.float32,
        )

        # Blend scores: same-restaurant + complementary + ALS + TF-IDF + co-occurrence + popularity
        scores = (
            0.30 * same_rest
            + 0.22 * comp_bonus
            + 0.18 * als_item_sim
            + 0.12 * co_scores
            + (0.10 * user_als if is_warm_user else 0.0)
            + 0.08 * tfidf_sim
            + 0.10 * self.popularity_scores
        ).astype(np.float32)

        excluded = set(exclude_ids or [])
        excluded.add(item_id)
        target_norm_name = target_item.name.strip().lower()
        order = np.argsort(-scores)
        seen_names: set[str] = {target_norm_name}
        results: list[RecommendationEntry] = []

        for idx in order:
            it = self.items[int(idx)]
            if not it.is_available or it.item_id in excluded:
                continue
            norm_name = it.name.strip().lower()
            if norm_name in seen_names:
                continue
            seen_names.add(norm_name)

            if co_scores[idx] > 0.3:
                reason = "Frequently bought together"
            elif is_warm_user and user_als[idx] > 0.45:
                reason = "Picked for your taste"
            elif comp_bonus[idx] > 0.5:
                lower_n = it.name.lower()
                if any(w in lower_n for w in ("drink", "cola", "juice", "lassi", "borhani", "shake", "tea", "coffee")):
                    reason = "Great drink pairing"
                elif any(w in lower_n for w in ("cake", "dessert", "sweet", "ice cream", "firni", "doi")):
                    reason = "Sweet finish"
                else:
                    reason = "Complementary side"
            elif als_item_sim[idx] > 0.35:
                reason = "Customers also enjoy"
            elif same_rest[idx] > 0.5:
                reason = "Popular from this kitchen"
            else:
                reason = "Recommended pairing"

            results.append(
                RecommendationEntry(
                    item_id=it.item_id,
                    restaurant_id=it.restaurant_id,
                    name=it.name,
                    score=round(float(scores[idx]), 4),
                    match_reason=reason,
                    is_same_restaurant=bool(same_rest[idx] > 0.5),
                    components={
                        "same_restaurant_rule": round(float(0.30 * same_rest[idx]), 4),
                        "category_rule": round(float(0.22 * comp_bonus[idx]), 4),
                        "als_item": round(float(0.18 * als_item_sim[idx]), 4),
                        "als_user": round(float((0.10 * user_als[idx]) if is_warm_user else 0.0), 4),
                        "co_occurrence": round(float(0.12 * co_scores[idx]), 4),
                        "tfidf": round(float(0.08 * tfidf_sim[idx]), 4),
                        "popularity": round(float(0.10 * self.popularity_scores[idx]), 4),
                    },
                )
            )
            if len(results) >= limit:
                break
        return results

    def recommend_checkout(
        self,
        cart_item_ids: list[str],
        restaurant_ids: list[str] | None = None,
        user_id: str | None = None,
        limit: int = 6,
        exclude_ids: list[str] | None = None,
    ) -> list[RecommendationEntry]:
        n_items = len(self.items)
        if n_items == 0:
            return []

        cart_indices = [
            self.item_id_to_idx[cid]
            for cid in cart_item_ids
            if cid in self.item_id_to_idx
        ]
        inferred_rest_ids = set(restaurant_ids or [])
        for idx in cart_indices:
            inferred_rest_ids.add(self.items[idx].restaurant_id)

        if not cart_indices and not inferred_rest_ids:
            return self.recommend_for_user(
                user_id=user_id, limit=limit, exclude_ids=exclude_ids
            )

        # Aggregate item-item ALS, TF-IDF, and co-occurrence across cart items
        als_agg = np.zeros(n_items, dtype=np.float32)
        tfidf_agg = np.zeros(n_items, dtype=np.float32)
        co_agg = np.zeros(n_items, dtype=np.float32)
        for c_idx in cart_indices:
            als_agg += np.maximum(0.0, self.als.similar_items(c_idx))
            tfidf_agg += np.maximum(0.0, self.content.similar_items(c_idx))
            for other_idx, cnt in self.co_occurrence.get(c_idx, {}).items():
                co_agg[other_idx] += float(np.log1p(cnt))

        als_agg = _minmax_scale(als_agg)
        tfidf_agg = _minmax_scale(tfidf_agg)
        co_agg = _minmax_scale(co_agg)

        is_warm_user = bool(user_id and user_id in self.user_id_to_idx)
        user_als = (
            _minmax_scale(self.als.score_user(self.user_id_to_idx[user_id]))
            if is_warm_user and user_id is not None
            else np.zeros(n_items, dtype=np.float32)
        )

        comp_bonus = (
            self._complementary_bonus(cart_indices)
            if cart_indices
            else np.zeros(n_items, dtype=np.float32)
        )
        same_rest = np.array(
            [1.0 if it.restaurant_id in inferred_rest_ids else 0.0 for it in self.items],
            dtype=np.float32,
        )

        # At checkout, strongly prioritize items from restaurants ALREADY in the cart
        # so adding an upsell never triggers an extra delivery fee!
        scores = (
            0.40 * same_rest
            + 0.22 * comp_bonus
            + 0.14 * als_agg
            + 0.10 * co_agg
            + (0.08 * user_als if is_warm_user else 0.0)
            + 0.06 * tfidf_agg
            + 0.10 * self.popularity_scores
        ).astype(np.float32)

        excluded = set(exclude_ids or [])
        excluded.update(cart_item_ids)
        cart_names = {self.items[i].name.strip().lower() for i in cart_indices}
        order = np.argsort(-scores)
        seen_names: set[str] = set(cart_names)
        results: list[RecommendationEntry] = []

        # Pass 1: prefer items from cart restaurants (zero extra delivery fee)
        # Pass 2: only if fewer than `limit` available in cart restaurants, allow other open kitchens
        for same_rest_only in (True, False):
            if len(results) >= limit:
                break
            for idx in order:
                it = self.items[int(idx)]
                if not it.is_available or it.item_id in excluded:
                    continue
                is_same = it.restaurant_id in inferred_rest_ids
                if same_rest_only and not is_same:
                    continue
                if not same_rest_only and is_same:
                    continue
                norm_name = it.name.strip().lower()
                if norm_name in seen_names:
                    continue
                seen_names.add(norm_name)

                if co_agg[idx] > 0.3:
                    reason = "Frequently ordered together"
                elif comp_bonus[idx] > 0.5 and is_same:
                    reason = "Complete your meal"
                elif is_warm_user and user_als[idx] > 0.45:
                    reason = "Recommended for you"
                elif is_same:
                    reason = "Popular add-on (no extra delivery fee)"
                else:
                    reason = "Popular dish"

                results.append(
                    RecommendationEntry(
                        item_id=it.item_id,
                        restaurant_id=it.restaurant_id,
                        name=it.name,
                        score=round(float(scores[idx]), 4),
                        match_reason=reason,
                        is_same_restaurant=is_same,
                        components={
                            "same_restaurant_rule": round(float(0.40 * same_rest[idx]), 4),
                            "category_rule": round(float(0.22 * comp_bonus[idx]), 4),
                            "als_item": round(float(0.14 * als_agg[idx]), 4),
                            "als_user": round(float((0.08 * user_als[idx]) if is_warm_user else 0.0), 4),
                            "co_occurrence": round(float(0.10 * co_agg[idx]), 4),
                            "tfidf": round(float(0.06 * tfidf_agg[idx]), 4),
                            "popularity": round(float(0.10 * self.popularity_scores[idx]), 4),
                        },
                    )
                )
                if len(results) >= limit:
                    break
        return results
