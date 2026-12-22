"""Time-based offline evaluation comparing Hybrid (ALS + TF-IDF) against Popularity Baseline.

Strictly avoids temporal leakage by sorting all valid orders by `created_at`,
training on the earliest `train_ratio` (default 80%) of orders, and evaluating on
the latest `1 - train_ratio` (20%) held-out future orders.
"""

from __future__ import annotations

from collections import defaultdict
from typing import Any

import numpy as np

from data_loader import CatalogItem, OrderInteraction
from model import HybridRecommender


def _dcg_at_k(relevances: list[int], k: int) -> float:
    return sum(rel / np.log2(idx + 2) for idx, rel in enumerate(relevances[:k]) if rel > 0)


def _ndcg_at_k(recommended: list[str], ground_truth: set[str], k: int) -> float:
    rels = [1 if item_id in ground_truth else 0 for item_id in recommended[:k]]
    dcg = _dcg_at_k(rels, k)
    ideal_rels = [1] * min(len(ground_truth), k)
    idcg = _dcg_at_k(ideal_rels, k)
    return float(dcg / idcg) if idcg > 0 else 0.0


def evaluate_time_split(
    catalog_items: list[CatalogItem],
    interactions: list[OrderInteraction],
    train_ratio: float = 0.80,
    ks: tuple[int, ...] = (5, 10),
) -> dict[str, Any]:
    """Run a chronological train/test evaluation and report honest real numbers."""
    sorted_orders = sorted(interactions, key=lambda o: o.created_at)
    n_total = len(sorted_orders)
    if n_total < 5:
        return {
            "error": "Insufficient valid orders for time-based split evaluation",
            "total_valid_orders": n_total,
        }

    split_idx = max(1, min(n_total - 1, int(n_total * train_ratio)))
    train_orders = sorted_orders[:split_idx]
    test_orders = sorted_orders[split_idx:]
    split_timestamp = test_orders[0].created_at.isoformat()

    # Fit model strictly on training window
    model = HybridRecommender()
    model.fit(catalog_items, train_orders)

    # Group held-out ground truth items by user
    test_user_truth: dict[str, set[str]] = defaultdict(set)
    for o in test_orders:
        for iid in o.item_ids:
            if iid in model.item_id_to_idx:
                test_user_truth[o.user_id].add(iid)

    all_test_users = [u for u, truth in test_user_truth.items() if truth]
    warm_test_users = [u for u in all_test_users if u in model.user_id_to_idx]
    cold_test_users = [u for u in all_test_users if u not in model.user_id_to_idx]

    # Measure exact repeat-item rate in test (same user re-ordering same item from train)
    repeat_hits = 0
    for u in warm_test_users:
        train_items = {model.idx_to_item_id[i] for i in model.user_history.get(u, [])}
        if train_items & test_user_truth[u]:
            repeat_hits += 1

    modes = ["popularity", "als", "tfidf", "hybrid"]
    max_k = max(ks)
    available_indices = np.where(model.available_mask)[0]

    def eval_subset(users: list[str]) -> dict[str, Any]:
        if not users:
            return {"num_users": 0, "models": {}}

        subset_results: dict[str, dict[str, float]] = {}
        for mode in modes:
            prec_sums = {k: 0.0 for k in ks}
            rec_sums = {k: 0.0 for k in ks}
            ndcg_sums = {k: 0.0 for k in ks}
            hit_sums = {k: 0.0 for k in ks}
            recommended_union: set[str] = set()

            for u in users:
                scores = model.score_for_user(u, mode=mode)
                # Rank available catalog items
                avail_scores = scores[available_indices]
                top_local = np.argpartition(-avail_scores, min(max_k, len(avail_scores) - 1))[:max_k]
                top_local = top_local[np.argsort(-avail_scores[top_local])]
                rec_ids = [model.idx_to_item_id[int(available_indices[i])] for i in top_local]
                truth = test_user_truth[u]

                for k in ks:
                    top_k = rec_ids[:k]
                    hits = sum(1 for iid in top_k if iid in truth)
                    prec_sums[k] += hits / k
                    rec_sums[k] += hits / len(truth)
                    ndcg_sums[k] += _ndcg_at_k(top_k, truth, k)
                    hit_sums[k] += 1.0 if hits > 0 else 0.0
                recommended_union.update(rec_ids[:max_k])

            n_u = len(users)
            metrics: dict[str, float] = {}
            for k in ks:
                metrics[f"precision@{k}"] = round(prec_sums[k] / n_u, 6)
                metrics[f"recall@{k}"] = round(rec_sums[k] / n_u, 6)
                metrics[f"ndcg@{k}"] = round(ndcg_sums[k] / n_u, 6)
                metrics[f"hit_rate@{k}"] = round(hit_sums[k] / n_u, 6)
            metrics[f"catalog_coverage@{max_k}"] = round(
                len(recommended_union) / max(1, len(available_indices)), 6
            )
            subset_results[mode] = metrics

        return {"num_users": len(users), "models": subset_results}

    all_eval = eval_subset(all_test_users)
    warm_eval = eval_subset(warm_test_users)

    # Honest comparison flag: did Hybrid beat Popularity on NDCG@10?
    all_pop_ndcg10 = all_eval["models"].get("popularity", {}).get("ndcg@10", 0.0)
    all_hyb_ndcg10 = all_eval["models"].get("hybrid", {}).get("ndcg@10", 0.0)
    warm_pop_ndcg10 = warm_eval["models"].get("popularity", {}).get("ndcg@10", 0.0)
    warm_hyb_ndcg10 = warm_eval["models"].get("hybrid", {}).get("ndcg@10", 0.0)

    return {
        "split_method": "chronological_time_based",
        "train_ratio": train_ratio,
        "split_timestamp_utc": split_timestamp,
        "train_orders": len(train_orders),
        "test_orders": len(test_orders),
        "all_test_users": len(all_test_users),
        "warm_test_users": len(warm_test_users),
        "cold_test_users": len(cold_test_users),
        "warm_users_with_exact_repeat_item": repeat_hits,
        "available_catalog_items": int(len(available_indices)),
        "all_users_metrics": all_eval,
        "warm_users_metrics": warm_eval,
        "hybrid_beats_popularity_ndcg10_all_users": bool(all_hyb_ndcg10 > all_pop_ndcg10),
        "hybrid_beats_popularity_ndcg10_warm_users": bool(warm_hyb_ndcg10 > warm_pop_ndcg10),
    }
