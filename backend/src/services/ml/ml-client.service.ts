/**
 * Resilient HTTP client for the dedicated FoodRush ML Recommendation Service.
 *
 * Features:
 * - Authenticates every non-health call with X-ML-API-Key (ML_INTERNAL_API_KEY).
 * - Enforces tight per-request timeout so slow/down ML never stalls checkout or item pages.
 * - Circuit breaker (3 consecutive failures -> 30s open cooldown -> half-open probe).
 * - Bounded in-memory TTL cache (120s, max 500 entries) to absorb repeat traffic.
 */
import axios, { AxiosInstance } from 'axios';

export interface MlRecommendationItem {
  itemId: string;
  restaurantId: string;
  name: string;
  score: number;
  matchReason: string;
  isSameRestaurant: boolean;
  components?: Record<string, number>;
}

export interface MlRecommendResponse {
  modelVersion?: string;
  personalized: boolean;
  recommendations: MlRecommendationItem[];
}

export interface MlHealthResponse {
  status: string;
  modelLoaded: boolean;
  modelVersion?: string | null;
  trainedAt?: string | null;
  catalogSize?: number;
  trainedUsers?: number;
  trainedOrders?: number;
}

export type CircuitState = 'closed' | 'open' | 'half-open';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class MlCircuitBreaker {
  private failures = 0;
  private state: CircuitState = 'closed';
  private nextAttemptAt = 0;

  constructor(
    private readonly failureThreshold = 3,
    private readonly cooldownMs = 30_000,
  ) {}

  canRequest(): boolean {
    if (this.state === 'closed') return true;
    if (this.state === 'open') {
      if (Date.now() >= this.nextAttemptAt) {
        this.state = 'half-open';
        return true;
      }
      return false;
    }
    // half-open allows probe
    return true;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.state = 'closed';
    this.nextAttemptAt = 0;
  }

  recordFailure(): void {
    this.failures += 1;
    if (this.state === 'half-open' || this.failures >= this.failureThreshold) {
      this.state = 'open';
      this.nextAttemptAt = Date.now() + this.cooldownMs;
    }
  }

  getStatus(): { state: CircuitState; consecutiveFailures: number; nextAttemptAt: number } {
    if (this.state === 'open' && Date.now() >= this.nextAttemptAt) {
      this.state = 'half-open';
    }
    return {
      state: this.state,
      consecutiveFailures: this.failures,
      nextAttemptAt: this.nextAttemptAt,
    };
  }

  reset(): void {
    this.failures = 0;
    this.state = 'closed';
    this.nextAttemptAt = 0;
  }
}

class BoundedTtlCache {
  private readonly store = new Map<string, CacheEntry<MlRecommendResponse>>();

  constructor(
    private readonly maxEntries = 500,
    private readonly defaultTtlMs = 120_000,
  ) {}

  get(key: string): MlRecommendResponse | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  set(key: string, value: MlRecommendResponse, ttlMs = this.defaultTtlMs): void {
    if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  clear(): void {
    this.store.clear();
  }
}

export class MlClientService {
  private readonly breaker = new MlCircuitBreaker(3, 30_000);
  private readonly cache = new BoundedTtlCache(500, 120_000);

  private getBaseUrl(): string {
    return (process.env.ML_SERVICE_URL || 'http://127.0.0.1:8100').replace(/\/$/, '');
  }

  private getApiKey(): string {
    return (process.env.ML_INTERNAL_API_KEY || '').trim();
  }

  private getTimeoutMs(): number {
    const parsed = parseInt(process.env.ML_SERVICE_TIMEOUT_MS || '1500', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 1500;
  }

  private createClient(): AxiosInstance {
    const apiKey = this.getApiKey();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (apiKey) {
      headers['X-ML-API-Key'] = apiKey;
    }
    return axios.create({
      baseURL: this.getBaseUrl(),
      timeout: this.getTimeoutMs(),
      headers,
    });
  }

  private async postCached(
    endpoint: string,
    payload: Record<string, unknown>,
  ): Promise<MlRecommendResponse | null> {
    if (process.env.ML_SERVICE_ENABLED === 'false') {
      return null;
    }

    const cacheKey = `${endpoint}:${JSON.stringify(payload)}`;
    const cached = this.cache.get(cacheKey);
    if (cached) {
      return cached;
    }

    if (!this.breaker.canRequest()) {
      return null;
    }

    try {
      const client = this.createClient();
      const response = await client.post<MlRecommendResponse>(endpoint, payload);
      if (
        response.status === 200 &&
        response.data &&
        Array.isArray(response.data.recommendations)
      ) {
        this.breaker.recordSuccess();
        this.cache.set(cacheKey, response.data);
        return response.data;
      }
      this.breaker.recordFailure();
      return null;
    } catch {
      this.breaker.recordFailure();
      return null;
    }
  }

  async getItemPairings(params: {
    itemId: string;
    userId?: string;
    excludeItemIds?: string[];
    limit?: number;
  }): Promise<MlRecommendResponse | null> {
    return this.postCached('/recommend/item-pairings', {
      itemId: params.itemId,
      userId: params.userId || null,
      excludeItemIds: [...(params.excludeItemIds || [])].sort(),
      limit: params.limit ?? 6,
    });
  }

  async getCheckoutRecommendations(params: {
    cartItemIds: string[];
    restaurantIds?: string[];
    userId?: string;
    excludeItemIds?: string[];
    limit?: number;
  }): Promise<MlRecommendResponse | null> {
    return this.postCached('/recommend/checkout', {
      cartItemIds: [...params.cartItemIds].sort(),
      restaurantIds: [...(params.restaurantIds || [])].sort(),
      userId: params.userId || null,
      excludeItemIds: [...(params.excludeItemIds || [])].sort(),
      limit: params.limit ?? 6,
    });
  }

  async getForUserRecommendations(params: {
    userId?: string;
    restaurantIds?: string[];
    excludeItemIds?: string[];
    limit?: number;
  }): Promise<MlRecommendResponse | null> {
    return this.postCached('/recommend/for-user', {
      userId: params.userId || null,
      restaurantIds: params.restaurantIds ? [...params.restaurantIds].sort() : null,
      excludeItemIds: [...(params.excludeItemIds || [])].sort(),
      limit: params.limit ?? 8,
    });
  }

  async getHealth(): Promise<{
    reachable: boolean;
    circuitBreaker: ReturnType<MlCircuitBreaker['getStatus']>;
    service: MlHealthResponse | null;
  }> {
    try {
      const client = this.createClient();
      const res = await client.get<MlHealthResponse>('/health', { timeout: 1500 });
      return {
        reachable: res.status === 200,
        circuitBreaker: this.breaker.getStatus(),
        service: res.data,
      };
    } catch {
      return {
        reachable: false,
        circuitBreaker: this.breaker.getStatus(),
        service: null,
      };
    }
  }

  async triggerRetrain(): Promise<Record<string, unknown>> {
    const client = this.createClient();
    const res = await client.post<Record<string, unknown>>('/admin/retrain', {}, { timeout: 60_000 });
    this.cache.clear();
    this.breaker.reset();
    return res.data;
  }

  getCircuitBreakerStatus(): ReturnType<MlCircuitBreaker['getStatus']> {
    return this.breaker.getStatus();
  }

  resetForTesting(): void {
    this.breaker.reset();
    this.cache.clear();
  }
}

export const mlClient = new MlClientService();
