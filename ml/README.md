# FoodRush ML Recommendation Service

Dedicated FastAPI service implementing a **Hybrid Recommendation Model** combining:
1. **Implicit Alternating Least Squares (ALS)** weighted matrix factorization (Hu, Koren & Volinsky, 2008) on historical user-item order interactions.
2. **TF-IDF + Cosine Similarity** content-based filtering over Bangla/English normalized dish names, categories, descriptions, cuisines, dietary tags, and price tiers.
3. **Complementary Category Affinities, Same-Restaurant Preference & Popularity Fallbacks** for cold-start users and items.

## Setup & Training

```bash
cd /home/usign/.temp/mvfds/ml
python3.12 -m venv .venv
.venv/bin/pip install -r requirements.txt
cp .env.example .env
.venv/bin/python train.py
```

## Running the Service

```bash
cd /home/usign/.temp/mvfds/ml
.venv/bin/python app.py
```

- Default bind: `127.0.0.1:8100` (localhost-only; override `ML_HOST` / `ML_PORT` inside a private Docker network).
- Authentication: Every endpoint except `GET /health` requires header `X-ML-API-Key` matching `ML_INTERNAL_API_KEY`.

## Testing

```bash
cd /home/usign/.temp/mvfds/ml
.venv/bin/pytest -v
```
