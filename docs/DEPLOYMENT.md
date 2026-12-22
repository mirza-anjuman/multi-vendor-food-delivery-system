# FoodRush Deployment & Operations Guide (AWS VPS)

This document lists the exact manual steps required to provision an AWS EC2 / Lightsail VPS, configure GitHub Actions secrets, deploy FoodRush via Docker Compose, and run an honest pilot-user data collection round for ML retraining.

---

## 1. Provision the AWS VPS

1. Launch an Ubuntu 24.04 LTS instance (recommended minimum: **2 vCPU / 4 GB RAM / 30 GB SSD**; **4 vCPU / 8 GB RAM** if running self-hosted OSRM for Bangladesh).
2. Configure the AWS Security Group & UFW firewall to allow ONLY:
   - `22/tcp` (SSH — restrict to your IP or GitHub Actions runner if desired)
   - `80/tcp` (HTTP — Nginx + Certbot ACME)
   - `443/tcp` (HTTPS — Nginx TLS)
   - **Do NOT open** `27017` (MongoDB), `8100` (ML service), `2002` (backend), or `5000` (OSRM) publicly. `docker-compose.prod.yml` isolates MongoDB, ML, and OSRM on a private `internal: true` Docker network with zero host ports published.
3. Install Docker Engine & Docker Compose plugin:
   ```bash
   curl -fsSL https://get.docker.com | sudo sh
   sudo usermod -aG docker "$USER"
   newgrp docker
   ```
4. Clone the repository on the VPS and create `.env.prod`:
   ```bash
   sudo mkdir -p /opt/foodrush && sudo chown "$USER:$USER" /opt/foodrush
   git clone <YOUR_REPO_URL> /opt/foodrush
   cd /opt/foodrush
   cp .env.prod.example .env.prod
   chmod 600 .env.prod
   ```
5. Generate unique 64-char hex secrets (`openssl rand -hex 32`) for every secret in `.env.prod`:
   - `JWT_ACCESS_SECRET`
   - `JWT_REFRESH_SECRET`
   - `UNSUBSCRIBE_JWT_SECRET`
   - `EMAIL_PAYLOAD_SECRET`
   - `DELIVERY_QUOTE_SECRET`
   - `PAYMENT_OTP_HMAC_SECRET`
   - `ML_INTERNAL_API_KEY`
6. Set `FRONTEND_URL` and `CORS_ALLOWED_ORIGINS` to your production domain (e.g. `https://foodrush.example.com`) and configure real SMTP credentials (`EMAIL_MODE=smtp`). Leave `SMS_SIMULATOR_ENABLED=false` for production (only enable with a strong `SMS_SIMULATOR_ACCESS_CODE` during supervised demos).

---

## 2. Optional: Self-Hosted Bangladesh OSRM Map Data

Without OSRM, FoodRush automatically falls back to Haversine road-detour distance estimation via `RoutingCircuitBreaker`. To enable full road routing on the VPS:

```bash
cd /opt/foodrush
./scripts/setup-osrm.sh
docker compose --env-file .env.prod -f docker-compose.prod.yml --profile osrm up -d
```

---

## 3. Configure HTTPS (Let's Encrypt / Certbot)

1. Point your domain's DNS `A` record to the AWS VPS public IP.
2. Start the stack on port 80 so Nginx serves `/.well-known/acme-challenge/`.
3. Issue a certificate with Certbot (mounting the `certbot_www` and `certbot_conf` Docker volumes or using host Certbot), then uncomment the `443 ssl` server block in `deploy/nginx/foodrush.conf` and reload `foodrush-nginx`.

---

## 4. Configure GitHub Actions Secrets (for `aws-vps-deploy.yml`)

In your GitHub repository under **Settings → Secrets and variables → Actions**, add:

| Secret Name | Purpose |
| --- | --- |
| `AWS_VPS_HOST` | Public IP or DNS hostname of the AWS VPS |
| `AWS_VPS_USER` | SSH username (e.g. `ubuntu`) |
| `AWS_VPS_SSH_KEY` | Private SSH key matching an authorized key on the VPS |
| `AWS_VPS_APP_DIR` | Absolute clone directory on the VPS (e.g. `/opt/foodrush`) |
| `AWS_VPS_PORT` | Optional SSH port (defaults to `22`) |

To deploy, run **Actions → AWS VPS Production Deploy → Run workflow** (or push a version tag `v1.0.0`). The workflow runs backend tests, frontend lint/typecheck/build, SMS simulator build, and ML pytest **before** touching the VPS.

---

## 5. Pilot-User Data Collection & ML Retraining Protocol

Current offline ML artifacts are trained on **100% seeded synthetic data** (3,085 single-item seeded orders, 0 real orders). Before claiming learned personalization or learned item pairings in production:

1. **Separate Real Orders from Seeded Records:** Tag or separate real pilot orders (either in a clean production MongoDB database with zero seeded orders, or by filtering `createdAt >= PILOT_CUTOVER_ISO` and excluding seeded emails/markers). Never mix fabricated baskets into training data.
2. **Collect Natural Multi-Item Orders:** Invite 20–50 real pilot users (e.g. classmates/beta testers) to browse restaurants, build realistic multi-item baskets (main + side + drink/dessert), and place orders over 2–4 weeks.
3. **Train & Re-Evaluate Honestly:** Trigger `POST /api/recommendations/retrain` (admin-only) or run `python ml/train.py` on the pilot dataset, inspect `ml/artifacts/evaluation_report.json` (including validation-tuned hybrid weights, repeat-allowed + novel-only metrics, hit counts, and 95% bootstrap confidence intervals), and verify whether ALS + co-occurrence genuinely outperforms popularity and random baselines.
