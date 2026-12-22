"""FastAPI HTTP server for FoodRush Hybrid ML Recommendations.

Security:
- Binds to localhost (127.0.0.1) by default (or private Docker network via ML_HOST).
- Requires `X-ML-API-Key` header matching `ML_INTERNAL_API_KEY` on EVERY endpoint
  except `GET /health`. Fails closed if the API key is not configured.
"""

from __future__ import annotations

import hmac
import json
import threading
from contextlib import asynccontextmanager
from typing import Any

import joblib
from fastapi import Depends, FastAPI, Header, HTTPException, status
from pydantic import BaseModel, Field

from config import get_settings
from model import HybridRecommender, RecommendationEntry
from train import train_and_save


class ModelState:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.model: HybridRecommender | None = None
        self.metadata: dict[str, Any] = {}
        self.evaluation: dict[str, Any] = {}

    def load_from_disk(self) -> bool:
        settings = get_settings()
        with self.lock:
            if not settings.model_path.exists():
                self.model = None
                self.metadata = {}
                return False
            self.model = joblib.load(settings.model_path)
            if settings.metadata_path.exists():
                self.metadata = json.loads(settings.metadata_path.read_text(encoding="utf-8"))
            if settings.evaluation_path.exists():
                eval_doc = json.loads(settings.evaluation_path.read_text(encoding="utf-8"))
                self.evaluation = eval_doc.get("evaluation", {})
            return True


state = ModelState()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    state.load_from_disk()
    yield


app = FastAPI(
    title="FoodRush ML Recommendation Service",
    version="1.0.0",
    lifespan=lifespan,
)


def verify_internal_api_key(
    x_ml_api_key: str | None = Header(default=None, alias="X-ML-API-Key"),
) -> None:
    """Enforce shared internal API key on every non-health endpoint."""
    expected = get_settings().internal_api_key
    if not expected:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="ML service internal API key is not configured",
        )
    if not x_ml_api_key or not hmac.compare_digest(x_ml_api_key, expected):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing X-ML-API-Key header",
        )


class ItemPairingsRequest(BaseModel):
    itemId: str = Field(..., min_length=1)
    userId: str | None = None
    excludeItemIds: list[str] = Field(default_factory=list)
    limit: int = Field(default=6, ge=1, le=20)


class CheckoutRecommendRequest(BaseModel):
    cartItemIds: list[str] = Field(default_factory=list)
    restaurantIds: list[str] = Field(default_factory=list)
    userId: str | None = None
    excludeItemIds: list[str] = Field(default_factory=list)
    limit: int = Field(default=6, ge=1, le=20)


class ForUserRecommendRequest(BaseModel):
    userId: str | None = None
    restaurantIds: list[str] | None = None
    excludeItemIds: list[str] = Field(default_factory=list)
    limit: int = Field(default=8, ge=1, le=24)


def _serialize_entries(entries: list[RecommendationEntry]) -> list[dict[str, Any]]:
    return [
        {
            "itemId": e.item_id,
            "restaurantId": e.restaurant_id,
            "name": e.name,
            "score": e.score,
            "matchReason": e.match_reason,
            "isSameRestaurant": e.is_same_restaurant,
            "components": e.components,
        }
        for e in entries
    ]


@app.get("/health")
def health() -> dict[str, Any]:
    with state.lock:
        loaded = state.model is not None
        return {
            "status": "ok" if loaded else "degraded",
            "modelLoaded": loaded,
            "modelVersion": state.metadata.get("model_version"),
            "trainedAt": state.metadata.get("trained_at_utc"),
            "catalogSize": state.metadata.get("catalog_size", 0),
            "trainedUsers": state.metadata.get("trained_users", 0),
            "trainedOrders": state.metadata.get("trained_orders", 0),
        }


@app.post("/recommend/item-pairings", dependencies=[Depends(verify_internal_api_key)])
def recommend_item_pairings(req: ItemPairingsRequest) -> dict[str, Any]:
    with state.lock:
        if state.model is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Recommendation model not loaded",
            )
        recs = state.model.recommend_item_pairings(
            item_id=req.itemId,
            user_id=req.userId,
            limit=req.limit,
            exclude_ids=req.excludeItemIds,
        )
        return {
            "modelVersion": state.metadata.get("model_version"),
            "personalized": bool(req.userId and req.userId in state.model.user_id_to_idx),
            "recommendations": _serialize_entries(recs),
        }


@app.post("/recommend/checkout", dependencies=[Depends(verify_internal_api_key)])
def recommend_checkout(req: CheckoutRecommendRequest) -> dict[str, Any]:
    with state.lock:
        if state.model is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Recommendation model not loaded",
            )
        recs = state.model.recommend_checkout(
            cart_item_ids=req.cartItemIds,
            restaurant_ids=req.restaurantIds,
            user_id=req.userId,
            limit=req.limit,
            exclude_ids=req.excludeItemIds,
        )
        return {
            "modelVersion": state.metadata.get("model_version"),
            "personalized": bool(req.userId and req.userId in state.model.user_id_to_idx),
            "recommendations": _serialize_entries(recs),
        }


@app.post("/recommend/for-user", dependencies=[Depends(verify_internal_api_key)])
def recommend_for_user(req: ForUserRecommendRequest) -> dict[str, Any]:
    with state.lock:
        if state.model is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Recommendation model not loaded",
            )
        recs = state.model.recommend_for_user(
            user_id=req.userId,
            limit=req.limit,
            exclude_ids=req.excludeItemIds,
            restaurant_ids=req.restaurantIds,
        )
        return {
            "modelVersion": state.metadata.get("model_version"),
            "personalized": bool(req.userId and req.userId in state.model.user_id_to_idx),
            "recommendations": _serialize_entries(recs),
        }


@app.post("/admin/retrain", dependencies=[Depends(verify_internal_api_key)])
def admin_retrain() -> dict[str, Any]:
    report = train_and_save()
    state.load_from_disk()
    return {
        "status": "retrained",
        "metadata": report.get("metadata", {}),
        "evaluation": report.get("evaluation", {}),
    }


if __name__ == "__main__":
    import uvicorn

    cfg = get_settings()
    uvicorn.run("app:app", host=cfg.host, port=cfg.port, reload=False)
