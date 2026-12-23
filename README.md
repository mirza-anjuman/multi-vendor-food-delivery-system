# FoodRush — Multi-Vendor Food Delivery System

Full-stack multi-vendor food delivery platform featuring a React + TypeScript + Tailwind/shadcn frontend, Node.js/Express + MongoDB backend, Socket.IO real-time updates, self-hosted OpenStreetMap/OSRM routing, a dedicated Python FastAPI ML recommendation service (`ml/`), and a standalone mobile-framed SMS OTP simulator (`sms-simulator/`).

## Requirements

- Node.js 20+ and npm (or pnpm)
- MongoDB 7+ running locally (standalone mode supported; no transactions required)
- Python 3.12+ (optional; required only to run the dedicated `ml/` service — backend degrades gracefully to heuristics when ML is stopped)
- Docker Engine (optional locally for OSRM; used for AWS VPS production deployment)

## Architecture & Modules

| Directory | Description | Default Local Port |
| --- | --- | --- |
| `frontend/` | Customer, Vendor, Rider, and Admin web app (Vite + React + TS + Tailwind + shadcn/ui) | `5173` |
| `backend/` | Express + TypeScript REST API, Socket.IO server, scheduled order worker, email outbox worker | `2002` |
| `ml/` | FastAPI Hybrid Recommendation Service (Implicit ALS + TF-IDF content similarity) bound to `127.0.0.1` / private Docker network with `X-ML-API-Key` | `8100` |
| `sms-simulator/` | Mobile-framed mock payment OTP inbox (Vite + React + TS + Tailwind + live Socket.IO; **Simulator: no real SMS is sent**) | `5175` |

## Key Implemented Capabilities

- **Dynamic Delivery Distance & Fees:** Server-authoritative HMAC-signed delivery quotes, ৳10 minimum fee floor, database-backed admin `DeliveryCampaign` waivers, OSRM road routing with automatic Haversine circuit-breaker fallback.
- **Order Together (Group Ordering):** Shared invite rooms, split-bill & host-pays modes, atomic per-share locks, and crash-recoverable refunds.
- **Scheduled Orders (`Asia/Dhaka`):** Validates restaurant operating hours at both kitchen preparation start and scheduled delivery time, enforces minimum lead time `max(45 min, prep + delivery)`, releases orders atomically via a restart-safe catch-up worker, and persists durable `refundPending` retries without double refunds.
- **Citable Nutrition Estimates:** Vendor-entered nutrition values first, followed by a deterministic estimator strictly grounded in the **INFS Food Composition Table for Bangladesh (2013)** and **USDA FoodData Central SR Legacy** with documented portion assumptions and explicit `"Unavailable"` states for low-confidence/unlisted items. See `docs/NUTRITION_METHODOLOGY.md`.
- **Mock Payment Engine & SMS Simulator:** Payment OTPs are generated via `crypto.randomInt`, stored in MongoDB strictly as HMAC-SHA256 hashes (`otpHash` — zero plaintext OTPs persisted), logged to the dev console, and pushed in-memory to the phone-number-based SMS Simulator (`/sms-simulator`). Auth and password-reset tokens are strictly excluded from the simulator.
- **ML Recommendation Service & Honest Limitations:** Dedicated FastAPI service (`ml/`) with 1.5s timeout, 3-failure circuit breaker, and graceful heuristic fallback whenever `ml/` is stopped or unreachable.

### Honest ML Evaluation & Data Disclosure

To keep all reporting accurate and transparent:
1. **100% Seeded Training Data:** The current `ml/` model is trained exclusively on **3,085 seeded synthetic orders** (0 real user orders; 39 test/demo orders excluded).
2. **Pairings Are Mostly Rule-Based:** Because all seeded orders contain a single item, there is **0% learned basket co-occurrence**. Empirically measured across the catalog, complementary item pairings derive **76.16%** of their score from category compatibility rules (with TF-IDF similarity contributing ~20.8% and popularity ~3.0%), and checkout add-ons derive **85.03%** from category rules.
3. **Novel-Item Offline Results Are Indistinguishable from Random:** In the strict 60/20/20 chronological Train/Validation/Test split (`ml/artifacts/evaluation_report.json`), once previously ordered items are filtered out (novel-item discovery), all evaluated models (Hybrid ALS+TF-IDF, Popularity, and Random) score within overlapping 95% bootstrap confidence intervals and are **not statistically distinguishable from random**. Repeat-item performance reflects seeded user repeat patterns rather than real-world behavioral generalization. Real multi-item pilot orders are required before claiming learned personalization or co-occurrence gains (see `docs/DEPLOYMENT.md`).

## Local Setup & Run

1. Install dependencies:
   ```bash
   cd backend && npm install
   cd ../frontend && npm install
   cd ../sms-simulator && npm install
   ```
2. Copy environment templates and configure secrets:
   ```bash
   cp backend/.env.example backend/.env
   cp ml/.env.example ml/.env
   cp sms-simulator/.env.example sms-simulator/.env
   ```
3. Optional Python ML setup:
   ```bash
   cd ml
   python3.12 -m venv .venv
   .venv/bin/pip install -r requirements.txt
   .venv/bin/python train.py
   ```
4. Start all services together (ML if `.venv` exists, Backend, Frontend, SMS Simulator):
   ```bash
   npm run dev
   ```

## Validation & Test Suites

```bash
# Backend type-check, build, and full test suite
cd backend && npm run type-check && npm run build && npm test

# Frontend lint, type-check, and production build
cd frontend && npm run lint && npx tsc --noEmit && npm run build

# SMS Simulator type-check and production build
cd sms-simulator && npm run type-check && npm run build

# ML service pytest suite
cd ml && .venv/bin/pytest -v

# Cross-browser Playwright E2E (checkout -> live SMS simulator OTP -> payment completion)
node scripts/test-sms-simulator-playwright.mjs
```

## Production Deployment (AWS VPS)

See `docs/DEPLOYMENT.md` for full AWS VPS provisioning, Docker Compose (`docker-compose.prod.yml`), Nginx reverse proxy (`deploy/nginx/foodrush.conf`), GitHub Actions CI/CD (`.github/workflows/aws-vps-deploy.yml`), and pilot-user data collection instructions.
