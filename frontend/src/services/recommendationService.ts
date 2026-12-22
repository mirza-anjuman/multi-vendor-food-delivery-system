/**
 * Recommendations API wrapper for hybrid ML recommendations (with backend fallback).
 */
import httpClient from '@/lib/httpClient';
import type { ApiResponse } from '@/services/authService';
import type { PairingItem } from '@/services/menuService';

export interface RecommendationFeedResponse {
  recommendations: PairingItem[];
  source: 'ml' | 'fallback';
  modelVersion?: string;
  personalized: boolean;
}

const recommendationService = {
  /** POST /api/recommendations/checkout */
  async getCheckoutAddOns(params: {
    cartItemIds: string[];
    restaurantIds: string[];
    excludeItemIds?: string[];
    limit?: number;
  }): Promise<ApiResponse<RecommendationFeedResponse>> {
    try {
      const res = await httpClient.post<ApiResponse<RecommendationFeedResponse>>(
        '/api/recommendations/checkout',
        params,
      );
      return res.data;
    } catch {
      return {
        success: false,
        message: 'Could not load checkout recommendations',
      };
    }
  },

  /** GET /api/recommendations/for-you */
  async getForYou(params?: {
    limit?: number;
    excludeIds?: string[];
  }): Promise<ApiResponse<RecommendationFeedResponse>> {
    try {
      const query: Record<string, string | number> = {};
      if (params?.limit) query.limit = params.limit;
      if (params?.excludeIds && params.excludeIds.length > 0) {
        query.excludeIds = params.excludeIds.join(',');
      }
      const res = await httpClient.get<ApiResponse<RecommendationFeedResponse>>(
        '/api/recommendations/for-you',
        { params: query },
      );
      return res.data;
    } catch {
      return {
        success: false,
        message: 'Could not load recommendations',
      };
    }
  },
};

export default recommendationService;
