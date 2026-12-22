"""Time-based offline evaluation with validation-only weight tuning, random & popularity
baselines, raw hit counts, seen-item filtering comparison, bootstrap 95% CIs, and
empirical attribution of complementary pairing / checkout ranking signals.

Split design (strictly chronological by `created_at`, zero future leakage):
  - Earliest 60%: Train split (used to fit candidate models during weight tuning)
  - Middle   20%: Validation split (ONLY split used to select hybrid weights)
  - Latest   20%: Held-out Test split (evaluated ONCE with frozen validation weights)
"""

from __future__ import annotations

from collections import defaultdict
from typing import Any

import numpy as np

from data_loader import CatalogItem, OrderInteraction
from model import HybridRecommender

# Simplex candidate grid for validation-only weight tuning: (weight_als, weight_tfidf, weight_popularity)
WEIGHT_GRID: list[tuple[float, float, float]] = [
    (0.80, 0.20, 0.00),
    (0.70, 0.30, 0.00),
    (0.60, 0.30, 0.10),
    (0.50, 0.35, 0.15),
    (0.50, 0.50, 0.00),
    (0.40, 0.40, 0.20),
    (0.35, 0.50, 0.15),
    (0.30, 0.70, 0.00),
    (0.20, 0.60, 0.20),
]


def _dcg_at_k(relevances: list[int], k: int) -> float:
    return sum(rel / np.log2(idx + 2) for idx, rel in enumerate(relevances[:k]) if rel > 0)


def _ndcg_at_k(recommended: list[str], ground_truth: set[str], k: int) -> float:
    rels = [1 if item_id in ground_truth else 0 for item_id in recommended[:k]]
    dcg = _dcg_at_k(rels, k)
    ideal_rels = [1] * min(len(ground_truth), k)
    idcg = _dcg_at_k(ideal_rels, k)
    return float(dcg / idcg) if idcg > 0 else 0.0


def _bootstrap_ci(
    values: list[float],
    n_resamples: int = 1000,
    seed: int = 42,
) -> list[float]:
    if not values:
        return [0.0, 0.0]
    arr = np.asarray(values, dtype=np.float64)
    if arr.size == 1:
        v = round(float(arr[0]), 6)
        return [v, v]
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, arr.size, size=(n_resamples, arr.size))
    means = arr[idx].mean(axis=1)
    low, high = np.percentile(means, [2.5, 97.5])
    return [round(float(low), 6), round(float(high), 6)]


def _evaluate_model_on_split(
    model: HybridRecommender,
    eval_orders: list[OrderInteraction],
    modes: list[str],
    ks: tuple[int, ...] = (5, 10),
    filter_seen: bool = False,
    bootstrap_resamples: int = 1000,
    random_trials: int = 5,
) -> dict[str, Any]:
    """Evaluate models on a held-out chronological split."""
    test_user_truth: dict[str, set[str]] = defaultdict(set)
    for o in eval_orders:
        for iid in o.item_ids:
            if iid in model.item_id_to_idx:
                test_user_truth[o.user_id].add(iid)

    all_users = [u for u, truth in test_user_truth.items() if truth]
    warm_users = [u for u in all_users if u in model.user_id_to_idx]
    cold_users = [u for u in all_users if u not in model.user_id_to_idx]

    # When filter_seen=True, mask items the user already ordered in train
    seen_by_user: dict[str, set[int]] = {
        u: set(hist) for u, hist in model.user_history.items()
    }

    available_indices = np.where(model.available_mask)[0]
    max_k = max(ks)

    def eval_subset(users: list[str]) -> dict[str, Any]:
        if not users or len(available_indices) == 0:
            return {"num_users": 0, "models": {}}

        # For novel-only evaluation, keep only users who have at least one unseen ground-truth item
        effective_users: list[tuple[str, set[str], set[int]]] = []
        for u in users:
            seen_idx = seen_by_user.get(u, set()) if filter_seen else set()
            seen_ids = {model.idx_to_item_id[i] for i in seen_idx}
            truth = (
                test_user_truth[u] - seen_ids
                if filter_seen
                else test_user_truth[u]
            )
            if truth:
                effective_users.append((u, truth, seen_idx))

        if not effective_users:
            return {"num_users": 0, "models": {}}

        subset_models: dict[str, dict[str, Any]] = {}
        n_u = len(effective_users)

        for mode in modes:
            prec_per_user: dict[int, list[float]] = {k: [] for k in ks}
            rec_per_user: dict[int, list[float]] = {k: [] for k in ks}
            ndcg_per_user: dict[int, list[float]] = {k: [] for k in ks}
            hit_per_user: dict[int, list[float]] = {k: [] for k in ks}
            total_hits: dict[int, int] = {k: 0 for k in ks}
            users_with_hit: dict[int, int] = {k: 0 for k in ks}
            recommended_union: set[str] = set()

            if mode == "random":
                rng = np.random.default_rng(42)
                for u, truth, seen_idx in effective_users:
                    candidates = (
                        np.array([i for i in available_indices if i not in seen_idx], dtype=np.int64)
                        if seen_idx
                        else available_indices
                    )
                    if candidates.size == 0:
                        for k in ks:
                            prec_per_user[k].append(0.0)
                            rec_per_user[k].append(0.0)
                            ndcg_per_user[k].append(0.0)
                            hit_per_user[k].append(0.0)
                        continue

                    trial_prec = {k: 0.0 for k in ks}
                    trial_rec = {k: 0.0 for k in ks}
                    trial_ndcg = {k: 0.0 for k in ks}
                    trial_hit = {k: 0.0 for k in ks}
                    for t_idx in range(random_trials):
                        k_draw = min(max_k, candidates.size)
                        chosen = rng.choice(candidates, size=k_draw, replace=False)
                        rec_ids = [model.idx_to_item_id[int(i)] for i in chosen]
                        if t_idx == 0:
                            recommended_union.update(rec_ids[:max_k])
                        for k in ks:
                            top_k = rec_ids[:k]
                            hits = sum(1 for iid in top_k if iid in truth)
                            trial_prec[k] += hits / k
                            trial_rec[k] += hits / len(truth)
                            trial_ndcg[k] += _ndcg_at_k(top_k, truth, k)
                            trial_hit[k] += 1.0 if hits > 0 else 0.0
                            if t_idx == 0:
                                total_hits[k] += hits
                                if hits > 0:
                                    users_with_hit[k] += 1
                    for k in ks:
                        prec_per_user[k].append(trial_prec[k] / random_trials)
                        rec_per_user[k].append(trial_rec[k] / random_trials)
                        ndcg_per_user[k].append(trial_ndcg[k] / random_trials)
                        hit_per_user[k].append(trial_hit[k] / random_trials)
            else:
                for u, truth, seen_idx in effective_users:
                    scores = model.score_for_user(u, mode=mode)
                    if seen_idx:
                        scores = scores.copy()
                        for s_i in seen_idx:
                            scores[s_i] = -1e9
                    avail_scores = scores[available_indices]
                    k_draw = min(max_k, len(avail_scores))
                    # Stable tie-breaking by deterministic item index
                    order = np.argsort(-avail_scores, kind="mergesort")[:k_draw]
                    rec_ids = [model.idx_to_item_id[int(available_indices[i])] for i in order]
                    recommended_union.update(rec_ids[:max_k])

                    for k in ks:
                        top_k = rec_ids[:k]
                        hits = sum(1 for iid in top_k if iid in truth)
                        prec_per_user[k].append(hits / k)
                        rec_per_user[k].append(hits / len(truth))
                        ndcg_per_user[k].append(_ndcg_at_k(top_k, truth, k))
                        hit_per_user[k].append(1.0 if hits > 0 else 0.0)
                        total_hits[k] += hits
                        if hits > 0:
                            users_with_hit[k] += 1

            metrics: dict[str, Any] = {}
            for k in ks:
                metrics[f"precision@{k}"] = round(float(np.mean(prec_per_user[k])), 6)
                metrics[f"recall@{k}"] = round(float(np.mean(rec_per_user[k])), 6)
                metrics[f"ndcg@{k}"] = round(float(np.mean(ndcg_per_user[k])), 6)
                metrics[f"hit_rate@{k}"] = round(float(np.mean(hit_per_user[k])), 6)
                metrics[f"total_hits@{k}"] = int(total_hits[k])
                metrics[f"users_with_hit@{k}"] = int(users_with_hit[k])

            if bootstrap_resamples > 0:
                metrics[f"ndcg@{max_k}_ci95"] = _bootstrap_ci(
                    ndcg_per_user[max_k], n_resamples=bootstrap_resamples
                )
                metrics[f"hit_rate@{max_k}_ci95"] = _bootstrap_ci(
                    hit_per_user[max_k], n_resamples=bootstrap_resamples
                )

            metrics[f"catalog_coverage@{max_k}"] = round(
                len(recommended_union) / max(1, len(available_indices)), 6
            )
            subset_models[mode] = metrics

        return {"num_users": n_u, "models": subset_models}

    return {
        "all_users": eval_subset(all_users),
        "warm_users": eval_subset(warm_users),
        "counts": {
            "all_eval_users": len(all_users),
            "warm_eval_users": len(warm_users),
            "cold_eval_users": len(cold_users),
        },
    }


def tune_hybrid_weights_on_validation(
    catalog_items: list[CatalogItem],
    train_orders: list[OrderInteraction],
    val_orders: list[OrderInteraction],
) -> tuple[tuple[float, float, float], list[dict[str, Any]]]:
    """Select hybrid weights strictly on the chronological validation split."""
    base_model = HybridRecommender()
    base_model.fit(catalog_items, train_orders)

    trials: list[dict[str, Any]] = []
    best_weights = (0.50, 0.35, 0.15)
    best_key = (-1.0, -1.0, -1.0)

    for w_als, w_tfidf, w_pop in WEIGHT_GRID:
        base_model.weight_als = w_als
        base_model.weight_tfidf = w_tfidf
        base_model.weight_popularity = w_pop
        val_eval = _evaluate_model_on_split(
            base_model,
            val_orders,
            modes=["hybrid"],
            ks=(5, 10),
            filter_seen=False,
            bootstrap_resamples=0,
        )
        all_m = val_eval["all_users"]["models"].get("hybrid", {})
        warm_m = val_eval["warm_users"]["models"].get("hybrid", {})
        val_ndcg10 = float(all_m.get("ndcg@10", 0.0))
        val_hr10 = float(all_m.get("hit_rate@10", 0.0))
        warm_ndcg10 = float(warm_m.get("ndcg@10", 0.0))
        trials.append(
            {
                "weights": {"als": w_als, "tfidf": w_tfidf, "popularity": w_pop},
                "val_all_ndcg@10": val_ndcg10,
                "val_all_hit_rate@10": val_hr10,
                "val_all_hits@10": int(all_m.get("total_hits@10", 0)),
                "val_warm_ndcg@10": warm_ndcg10,
                "val_warm_hits@10": int(warm_m.get("total_hits@10", 0)),
            }
        )
        key = (val_ndcg10, val_hr10, w_als + w_tfidf)
        if key > best_key:
            best_key = key
            best_weights = (w_als, w_tfidf, w_pop)

    return best_weights, trials


def audit_complementary_ranking_attribution(
    model: HybridRecommender,
    sample_size: int = 50,
) -> dict[str, Any]:
    """Empirically measure how much of item-pairing and checkout scores come from rules vs ML."""
    avail_items = [it for it in model.items if it.is_available]
    if not avail_items:
        return {}

    step = max(1, len(avail_items) // sample_size)
    sampled = avail_items[::step][:sample_size]

    def summarize(entries_list: list[list[Any]]) -> dict[str, Any]:
        totals: dict[str, float] = defaultdict(float)
        count = 0
        for entries in entries_list:
            for e in entries:
                for k, v in e.components.items():
                    totals[k] += float(v)
                count += 1
        if count == 0:
            return {}
        mean_contrib = {k: round(v / count, 4) for k, v in totals.items()}
        grand = sum(totals.values()) or 1.0
        pct_share = {k: round((v / grand) * 100.0, 2) for k, v in totals.items()}
        learned_pct = round(
            pct_share.get("als_item", 0.0)
            + pct_share.get("als_user", 0.0)
            + pct_share.get("co_occurrence", 0.0),
            2,
        )
        content_pct = round(pct_share.get("tfidf", 0.0), 2)
        rule_pct = round(
            pct_share.get("same_restaurant_rule", 0.0)
            + pct_share.get("category_rule", 0.0),
            2,
        )
        pop_pct = round(pct_share.get("popularity", 0.0), 2)
        return {
            "sampled_recommendations": count,
            "mean_weighted_contribution": mean_contrib,
            "share_pct": pct_share,
            "summary_pct": {
                "learned_collaborative_als_and_cooccurrence": learned_pct,
                "content_tfidf": content_pct,
                "deterministic_rules_same_rest_and_category": rule_pct,
                "popularity": pop_pct,
            },
        }

    # Include a warm user if available to reflect personalized serving too
    sample_warm_user = next(iter(model.user_id_to_idx.keys()), None)

    pairing_lists = [
        model.recommend_item_pairings(it.item_id, user_id=sample_warm_user, limit=6)
        for it in sampled
    ]
    checkout_lists = [
        model.recommend_checkout(
            cart_item_ids=[it.item_id],
            restaurant_ids=[it.restaurant_id],
            user_id=sample_warm_user,
            limit=4,
        )
        for it in sampled
    ]

    return {
        "note": (
            "Item pairings and checkout add-ons are rule-assisted hybrid rankings, NOT pure learned models. "
            "On the current single-item seeded dataset, basket co-occurrence is 0% because 0 valid multi-item orders exist."
        ),
        "item_pairings_formula_weights": {
            "same_restaurant_rule": 0.30,
            "category_rule": 0.22,
            "als_item": 0.18,
            "co_occurrence": 0.12,
            "als_user_when_logged_in": 0.10,
            "tfidf": 0.08,
            "popularity": 0.10,
        },
        "checkout_formula_weights": {
            "same_restaurant_rule": 0.40,
            "category_rule": 0.22,
            "als_item": 0.14,
            "co_occurrence": 0.10,
            "als_user_when_logged_in": 0.08,
            "tfidf": 0.06,
            "popularity": 0.10,
        },
        "empirical_item_pairings_attribution": summarize(pairing_lists),
        "empirical_checkout_attribution": summarize(checkout_lists),
    }


def evaluate_time_split(
    catalog_items: list[CatalogItem],
    interactions: list[OrderInteraction],
    train_ratio: float = 0.60,
    val_ratio: float = 0.20,
    ks: tuple[int, ...] = (5, 10),
    bootstrap_resamples: int = 1000,
) -> dict[str, Any]:
    """Run strict chronological Train/Val/Test split with validation-only tuning."""
    sorted_orders = sorted(interactions, key=lambda o: o.created_at)
    n_total = len(sorted_orders)
    if n_total < 10:
        return {
            "error": "Insufficient valid orders for 3-way time-based split evaluation",
            "total_valid_orders": n_total,
        }

    train_end = max(1, int(n_total * train_ratio))
    val_end = max(train_end + 1, min(n_total - 1, int(n_total * (train_ratio + val_ratio))))

    train_orders = sorted_orders[:train_end]
    val_orders = sorted_orders[train_end:val_end]
    train_val_orders = sorted_orders[:val_end]
    test_orders = sorted_orders[val_end:]

    # 1. Tune hybrid weights STRICTLY on Validation split (middle 20%)
    best_weights, val_tuning_trials = tune_hybrid_weights_on_validation(
        catalog_items, train_orders, val_orders
    )

    # 2. Refit on Train+Val (earliest 80%) using frozen validation weights; evaluate ONCE on Test (latest 20%)
    final_eval_model = HybridRecommender(
        weight_als=best_weights[0],
        weight_tfidf=best_weights[1],
        weight_popularity=best_weights[2],
    )
    final_eval_model.fit(catalog_items, train_val_orders)

    modes = ["random", "popularity", "als", "tfidf", "hybrid"]
    repeat_allowed = _evaluate_model_on_split(
        final_eval_model,
        test_orders,
        modes=modes,
        ks=ks,
        filter_seen=False,
        bootstrap_resamples=bootstrap_resamples,
    )
    novel_only = _evaluate_model_on_split(
        final_eval_model,
        test_orders,
        modes=modes,
        ks=ks,
        filter_seen=True,
        bootstrap_resamples=bootstrap_resamples,
    )

    # Exact repeat-item count in test
    test_user_truth: dict[str, set[str]] = defaultdict(set)
    for o in test_orders:
        for iid in o.item_ids:
            if iid in final_eval_model.item_id_to_idx:
                test_user_truth[o.user_id].add(iid)
    warm_repeat_users = 0
    for u, truth in test_user_truth.items():
        if u in final_eval_model.user_id_to_idx:
            seen_ids = {
                final_eval_model.idx_to_item_id[i]
                for i in final_eval_model.user_history.get(u, [])
            }
            if seen_ids & truth:
                warm_repeat_users += 1

    # Overlap & popularity diagnostics
    train_item_set = {
        iid for o in train_val_orders for iid in o.item_ids if iid in final_eval_model.item_id_to_idx
    }
    test_item_set = {
        iid for o in test_orders for iid in o.item_ids if iid in final_eval_model.item_id_to_idx
    }

    all_pop_ndcg10 = repeat_allowed["all_users"]["models"].get("popularity", {}).get("ndcg@10", 0.0)
    all_hyb_ndcg10 = repeat_allowed["all_users"]["models"].get("hybrid", {}).get("ndcg@10", 0.0)
    warm_pop_ndcg10 = repeat_allowed["warm_users"]["models"].get("popularity", {}).get("ndcg@10", 0.0)
    warm_hyb_ndcg10 = repeat_allowed["warm_users"]["models"].get("hybrid", {}).get("ndcg@10", 0.0)

    return {
        "split_method": "chronological_train_val_test",
        "ratios": {"train": train_ratio, "validation": val_ratio, "test": round(1.0 - train_ratio - val_ratio, 2)},
        "val_start_timestamp_utc": val_orders[0].created_at.isoformat(),
        "test_start_timestamp_utc": test_orders[0].created_at.isoformat(),
        "train_orders": len(train_orders),
        "val_orders": len(val_orders),
        "train_plus_val_orders": len(train_val_orders),
        "test_orders": len(test_orders),
        "all_test_users": repeat_allowed["counts"]["all_eval_users"],
        "warm_test_users": repeat_allowed["counts"]["warm_eval_users"],
        "cold_test_users": repeat_allowed["counts"]["cold_eval_users"],
        "warm_users_with_exact_repeat_item": warm_repeat_users,
        "available_catalog_items": int(final_eval_model.available_mask.sum()),
        "train_unique_items": len(train_item_set),
        "test_unique_items": len(test_item_set),
        "train_test_item_overlap": len(train_item_set & test_item_set),
        "validation_weight_tuning": {
            "selected_weights": {
                "als": best_weights[0],
                "tfidf": best_weights[1],
                "popularity": best_weights[2],
            },
            "selection_criterion": "Highest validation all-user NDCG@10 (never tuned on test set)",
            "trials": val_tuning_trials,
        },
        "test_metrics_repeat_allowed": repeat_allowed,
        "test_metrics_novel_only_seen_filtered": novel_only,
        "complementary_ranking_attribution": audit_complementary_ranking_attribution(
            final_eval_model, sample_size=50
        ),
        "hybrid_beats_popularity_ndcg10_all_users": bool(all_hyb_ndcg10 > all_pop_ndcg10),
        "hybrid_beats_popularity_ndcg10_warm_users": bool(warm_hyb_ndcg10 > warm_pop_ndcg10),
    }
