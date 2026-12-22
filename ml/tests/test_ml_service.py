"""Unit and HTTP API tests for the FoodRush Hybrid ML Recommendation Service."""

from __future__ import annotations

import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app import app, state
from data_loader import (
    CatalogItem,
    OrderInteraction,
    is_seeded_order,
    is_test_generated_order,
)
from evaluate import evaluate_time_split
from model import HybridRecommender


def _build_fixture_data() -> tuple[list[CatalogItem], list[OrderInteraction]]:
    items = [
        CatalogItem("i1", "r1", "Burger Point", "Classic Beef Burger", "Grilled beef patty", "Burgers", ["Fast Food"], ["halal"], 280.0, True, True, 4.6),
        CatalogItem("i2", "r1", "Burger Point", "Crispy French Fries", "Salted potato fries side", "Sides", ["Fast Food"], ["vegan"], 110.0, True, True, 4.6),
        CatalogItem("i3", "r1", "Burger Point", "Chilled Cola Drink", "Cold soft beverage", "Drinks", ["Fast Food"], [], 60.0, False, True, 4.6),
        CatalogItem("i4", "r1", "Burger Point", "Chocolate Brownie Dessert", "Rich fudge cake", "Desserts", ["Fast Food"], [], 150.0, False, True, 4.6),
        CatalogItem("i5", "r2", "Panshi", "Mutton Kacchi Biryani", "Traditional sylhet kacchi", "Biryani", ["Bengali"], ["halal"], 350.0, True, True, 4.8),
        CatalogItem("i6", "r2", "Panshi", "Spiced Borhani Drink", "Yogurt mint drink for biryani", "Drinks", ["Bengali"], ["halal"], 80.0, True, True, 4.8),
        CatalogItem("i7", "r2", "Panshi", "Chicken Roast", "Bengali festive roast", "Mains", ["Bengali"], ["halal"], 220.0, False, True, 4.8),
        CatalogItem("i8", "r2", "Panshi", "Unavailable Mystery Dish", "Sold out", "Mains", ["Bengali"], [], 300.0, True, False, 4.8),
    ]

    t0 = datetime(2026, 1, 1, 12, 0, tzinfo=timezone.utc)
    orders: list[OrderInteraction] = []
    # Users u1..u5 prefer burger+fries+cola; u6..u10 prefer kacchi+borhani+roast
    idx = 0
    for day in range(20):
        ts = t0 + timedelta(days=day)
        u_burger = f"u{(day % 5) + 1}"
        orders.append(OrderInteraction(f"o{idx}", f"SEED-{idx}", u_burger, "r1", ["i1", "i2"], ts, True))
        idx += 1
        orders.append(OrderInteraction(f"o{idx}", f"SEED-{idx}", u_burger, "r1", ["i1", "i3"], ts + timedelta(hours=1), True))
        idx += 1
        u_biryani = f"u{(day % 5) + 6}"
        orders.append(OrderInteraction(f"o{idx}", f"SEED-{idx}", u_biryani, "r2", ["i5", "i6"], ts + timedelta(hours=2), True))
        idx += 1
        # In the final days, include novel items so novel-only evaluation has unseen ground truth
        if day >= 16:
            orders.append(OrderInteraction(f"o{idx}", f"SEED-{idx}", u_burger, "r1", ["i4"], ts + timedelta(hours=3), True))
            idx += 1
            orders.append(OrderInteraction(f"o{idx}", f"SEED-{idx}", u_biryani, "r2", ["i7"], ts + timedelta(hours=4), True))
            idx += 1
    return items, orders


def test_test_record_exclusion_filters():
    assert is_test_generated_order({"orderNumber": "ORD-DEMO-LIVE1"}, "customer@seed.com") is True
    assert is_test_generated_order({"orderNumber": "ORD-GRP-SEED-567"}, "customer@seed.com") is True
    assert is_test_generated_order({"orderNumber": "ORD-123"}, "host.group@seed.com") is True
    assert is_test_generated_order({"orderNumber": "ORD-123"}, "guest2.group@seed.com") is True
    assert is_test_generated_order({"orderNumber": "ORD-123"}, "alice@test.com") is True
    assert is_test_generated_order({"orderNumber": "SEED-000123"}, "user42@seed.com") is False
    assert is_seeded_order({"orderNumber": "SEED-000123"}, "user42@seed.com") is True
    assert is_seeded_order({"orderNumber": "ORD-REAL-99"}, "real.customer@gmail.com") is False


def test_hybrid_model_recommendations_and_cold_start():
    items, orders = _build_fixture_data()
    model = HybridRecommender(als_factors=8, als_iterations=6)
    model.fit(items, orders)

    # Warm burger user gets burger-cluster items, never unavailable i8
    warm_recs = model.recommend_for_user("u1", limit=4)
    assert len(warm_recs) == 4
    assert all(r.item_id != "i8" for r in warm_recs)
    assert any(r.item_id in {"i1", "i2", "i3"} for r in warm_recs[:3])

    # Cold-start unseen user gets valid popular items
    cold_recs = model.recommend_for_user("brand-new-user-xyz", limit=4)
    assert len(cold_recs) == 4
    assert all(r.item_id != "i8" for r in cold_recs)

    # Item pairings exclude target item and requested exclusions, prefer same restaurant
    pairings = model.recommend_item_pairings("i1", user_id="u1", limit=3, exclude_ids=["i4"])
    pairing_ids = [p.item_id for p in pairings]
    assert "i1" not in pairing_ids
    assert "i4" not in pairing_ids
    assert "i8" not in pairing_ids
    assert any(pid in {"i2", "i3"} for pid in pairing_ids)

    # Checkout add-ons prioritize same-restaurant items and exclude cart items
    checkout_recs = model.recommend_checkout(
        cart_item_ids=["i5"], restaurant_ids=["r2"], user_id="u6", limit=3
    )
    checkout_ids = [c.item_id for c in checkout_recs]
    assert "i5" not in checkout_ids
    assert "i8" not in checkout_ids
    assert checkout_recs[0].restaurant_id == "r2"


def test_time_based_evaluation_reports_metrics():
    items, orders = _build_fixture_data()
    report = evaluate_time_split(
        items, orders, train_ratio=0.60, val_ratio=0.20, ks=(5, 10), bootstrap_resamples=100
    )
    assert report["split_method"] == "chronological_train_val_test"
    assert report["train_orders"] + report["val_orders"] + report["test_orders"] == len(orders)
    assert "selected_weights" in report["validation_weight_tuning"]
    assert len(report["validation_weight_tuning"]["trials"]) >= 5
    for mode_key in ("test_metrics_repeat_allowed", "test_metrics_novel_only_seen_filtered"):
        models_dict = report[mode_key]["all_users"]["models"]
        for model_name in ("random", "popularity", "als", "tfidf", "hybrid"):
            metrics = models_dict[model_name]
            for key in ("precision@5", "recall@5", "ndcg@5", "hit_rate@5", "total_hits@10", "users_with_hit@10", "ndcg@10"):
                assert key in metrics
            assert len(metrics["ndcg@10_ci95"]) == 2
            assert metrics["ndcg@10_ci95"][0] <= metrics["ndcg@10_ci95"][1]
    assert "empirical_item_pairings_attribution" in report["complementary_ranking_attribution"]
    assert "empirical_checkout_attribution" in report["complementary_ranking_attribution"]


def test_api_key_enforcement_and_endpoints(monkeypatch: pytest.MonkeyPatch):
    items, orders = _build_fixture_data()
    model = HybridRecommender(als_factors=8, als_iterations=6)
    model.fit(items, orders)

    with state.lock:
        state.model = model
        state.metadata = {
            "model_version": "test-v1",
            "trained_at_utc": "2026-12-22T00:00:00+00:00",
            "catalog_size": len(items),
            "trained_users": len(model.user_id_to_idx),
            "trained_orders": len(orders),
        }

    monkeypatch.setenv("ML_INTERNAL_API_KEY", "super-secret-ml-key")
    client = TestClient(app)

    # 1. /health does NOT require API key
    health_res = client.get("/health")
    assert health_res.status_code == 200
    assert health_res.json()["modelLoaded"] is True

    # 2. Every non-health endpoint MUST reject missing or wrong API key
    protected_calls = [
        ("/recommend/item-pairings", {"itemId": "i1"}),
        ("/recommend/checkout", {"cartItemIds": ["i1"], "restaurantIds": ["r1"]}),
        ("/recommend/for-user", {"userId": "u1"}),
        ("/admin/retrain", {}),
    ]
    for path, body in protected_calls:
        no_key = client.post(path, json=body)
        assert no_key.status_code == 401, f"{path} should reject missing key"
        bad_key = client.post(path, json=body, headers={"X-ML-API-Key": "wrong-key"})
        assert bad_key.status_code == 401, f"{path} should reject wrong key"

    # 3. Valid API key succeeds on recommendation endpoints
    headers = {"X-ML-API-Key": "super-secret-ml-key"}
    r_pair = client.post("/recommend/item-pairings", json={"itemId": "i1", "userId": "u1", "limit": 3}, headers=headers)
    assert r_pair.status_code == 200
    assert r_pair.json()["personalized"] is True
    assert len(r_pair.json()["recommendations"]) > 0

    r_chk = client.post(
        "/recommend/checkout",
        json={"cartItemIds": ["i1"], "restaurantIds": ["r1"], "userId": "u1", "limit": 3},
        headers=headers,
    )
    assert r_chk.status_code == 200
    assert len(r_chk.json()["recommendations"]) > 0

    r_user = client.post("/recommend/for-user", json={"userId": "u1", "limit": 4}, headers=headers)
    assert r_user.status_code == 200
    assert len(r_user.json()["recommendations"]) == 4

    # 4. Unconfigured API key fails closed (503)
    monkeypatch.setenv("ML_INTERNAL_API_KEY", "")
    closed_res = client.post("/recommend/for-user", json={"userId": "u1"}, headers=headers)
    assert closed_res.status_code == 503
