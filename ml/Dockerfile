# ── FoodRush ML Recommendation Service (Internal Private Network Only) ──
FROM python:3.12-slim AS runner
WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    ML_HOST=0.0.0.0 \
    ML_PORT=8100

RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential \
      libgomp1 \
      curl \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py config.py data_loader.py evaluate.py model.py train.py ./
COPY artifacts ./artifacts

RUN useradd -m -u 1001 mluser && chown -R mluser:mluser /app
USER mluser

# Exposed ONLY inside the private Docker network (never publish to host 0.0.0.0)
EXPOSE 8100

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8100/health || exit 1

CMD ["python", "app.py"]
