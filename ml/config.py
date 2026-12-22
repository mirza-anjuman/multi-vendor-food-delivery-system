"""Configuration for the FoodRush ML Recommendation Service."""

from __future__ import annotations

import os
from pathlib import Path
from dotenv import load_dotenv

ML_ROOT = Path(__file__).resolve().parent
load_dotenv(ML_ROOT / ".env")


class Settings:
    host: str = os.getenv("ML_HOST", "127.0.0.1")
    port: int = int(os.getenv("ML_PORT", "8100"))
    internal_api_key: str = os.getenv("ML_INTERNAL_API_KEY", "").strip()
    mongodb_uri: str = os.getenv(
        "MONGODB_URI", "mongodb://127.0.0.1:27017/food-delivery-verify"
    )
    artifact_dir: Path = (
        Path(os.getenv("ML_ARTIFACT_DIR", str(ML_ROOT / "artifacts"))).resolve()
        if Path(os.getenv("ML_ARTIFACT_DIR", "")).is_absolute()
        else (ML_ROOT / os.getenv("ML_ARTIFACT_DIR", "artifacts")).resolve()
    )

    @property
    def model_path(self) -> Path:
        return self.artifact_dir / "model_bundle.joblib"

    @property
    def metadata_path(self) -> Path:
        return self.artifact_dir / "metadata.json"

    @property
    def evaluation_path(self) -> Path:
        return self.artifact_dir / "evaluation_report.json"


def get_settings() -> Settings:
    """Return a fresh Settings instance reflecting current environment variables."""
    s = Settings()
    s.host = os.getenv("ML_HOST", "127.0.0.1")
    s.port = int(os.getenv("ML_PORT", "8100"))
    s.internal_api_key = os.getenv("ML_INTERNAL_API_KEY", "").strip()
    s.mongodb_uri = os.getenv(
        "MONGODB_URI", "mongodb://127.0.0.1:27017/food-delivery-verify"
    )
    raw_dir = os.getenv("ML_ARTIFACT_DIR", "artifacts")
    s.artifact_dir = (
        Path(raw_dir).resolve()
        if Path(raw_dir).is_absolute()
        else (ML_ROOT / raw_dir).resolve()
    )
    return s
