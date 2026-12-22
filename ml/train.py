"""CLI training and evaluation entrypoint for the FoodRush Hybrid Recommender."""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib

from config import get_settings
from data_loader import load_dataset_from_mongo
from evaluate import evaluate_time_split
from model import HybridRecommender


def train_and_save(mongodb_uri: str | None = None, artifact_dir: Path | None = None) -> dict[str, Any]:
    """Load data from MongoDB, evaluate with time split, fit full model, and persist artifacts."""
    settings = get_settings()
    uri = mongodb_uri or settings.mongodb_uri
    out_dir = artifact_dir or settings.artifact_dir
    out_dir.mkdir(parents=True, exist_ok=True)

    catalog_items, interactions, provenance = load_dataset_from_mongo(uri)
    evaluation = evaluate_time_split(
        catalog_items,
        interactions,
        train_ratio=0.60,
        val_ratio=0.20,
        ks=(5, 10),
        bootstrap_resamples=1000,
    )

    # Apply the frozen weights selected on the validation split (never tuned on test)
    tuned = evaluation.get("validation_weight_tuning", {}).get("selected_weights", {})
    model = HybridRecommender(
        weight_als=float(tuned.get("als", 0.50)),
        weight_tfidf=float(tuned.get("tfidf", 0.35)),
        weight_popularity=float(tuned.get("popularity", 0.15)),
    )
    model.fit(catalog_items, interactions)

    trained_at = datetime.now(timezone.utc).isoformat()
    model_version = f"hybrid-als-tfidf-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}"

    metadata = {
        "model_version": model_version,
        "trained_at_utc": trained_at,
        "algorithm": "Hybrid Implicit ALS (Hu-Koren-Volinsky 2008) + TF-IDF Cosine Similarity",
        "hyperparameters": {
            "als_factors": model.als.factors,
            "als_regularization": model.als.regularization,
            "als_alpha": model.als.alpha,
            "als_iterations": model.als.iterations,
            "weight_als": model.weight_als,
            "weight_tfidf": model.weight_tfidf,
            "weight_popularity": model.weight_popularity,
        },
        "catalog_size": len(catalog_items),
        "available_catalog_size": int(model.available_mask.sum()),
        "trained_users": len(model.user_id_to_idx),
        "trained_orders": len(interactions),
        "provenance": provenance.to_dict(),
    }

    report = {
        "metadata": metadata,
        "evaluation": evaluation,
    }

    joblib.dump(model, out_dir / "model_bundle.joblib")
    (out_dir / "metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    (out_dir / "evaluation_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")

    return report


def main() -> int:
    report = train_and_save()
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
