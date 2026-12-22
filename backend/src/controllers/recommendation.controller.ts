import { Request, Response } from 'express';
import {
  getCheckoutRecommendations,
  getForYouRecommendations,
} from '../services/ml/recommendation.service';
import { mlClient } from '../services/ml/ml-client.service';

/**
 * POST /api/recommendations/checkout
 */
export async function getCheckoutRecommendationsHandler(
  req: Request,
  res: Response,
): Promise<void> {
  try {
    const body = req.body as {
      cartItemIds?: string[];
      restaurantIds?: string[];
      excludeItemIds?: string[];
      limit?: number;
    };

    const cartItemIds = Array.isArray(body.cartItemIds)
      ? body.cartItemIds.map(String).filter(Boolean)
      : [];
    const restaurantIds = Array.isArray(body.restaurantIds)
      ? body.restaurantIds.map(String).filter(Boolean)
      : [];
    const excludeItemIds = Array.isArray(body.excludeItemIds)
      ? body.excludeItemIds.map(String).filter(Boolean)
      : [];
    const limit = typeof body.limit === 'number' ? body.limit : 6;

    const result = await getCheckoutRecommendations({
      cartItemIds,
      restaurantIds,
      userId: req.user?._id?.toString(),
      excludeItemIds,
      limit,
    });

    res.json({
      success: true,
      data: {
        recommendations: result.items,
        source: result.source,
        modelVersion: result.modelVersion,
        personalized: result.personalized,
      },
    });
  } catch (error: unknown) {
    res.status(500).json({
      success: false,
      message:
        error instanceof Error
          ? error.message
          : 'Failed to load checkout recommendations',
    });
  }
}

/**
 * GET /api/recommendations/for-you
 */
export async function getForYouRecommendationsHandler(
  req: Request,
  res: Response,
): Promise<void> {
  try {
    const rawLimit = parseInt(String(req.query.limit || '8'), 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 20) : 8;
    const rawExclude = req.query.excludeIds as string | undefined;
    const excludeItemIds = rawExclude
      ? rawExclude
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    const result = await getForYouRecommendations({
      userId: req.user?._id?.toString(),
      excludeItemIds,
      limit,
    });

    res.json({
      success: true,
      data: {
        recommendations: result.items,
        source: result.source,
        modelVersion: result.modelVersion,
        personalized: result.personalized,
      },
    });
  } catch (error: unknown) {
    res.status(500).json({
      success: false,
      message:
        error instanceof Error
          ? error.message
          : 'Failed to load personalized recommendations',
    });
  }
}

/**
 * GET /api/recommendations/health
 */
export async function getMlHealthHandler(
  _req: Request,
  res: Response,
): Promise<void> {
  const health = await mlClient.getHealth();
  res.json({
    success: true,
    data: health,
  });
}

/**
 * POST /api/recommendations/retrain (Admin only)
 */
export async function triggerMlRetrainHandler(
  _req: Request,
  res: Response,
): Promise<void> {
  try {
    const result = await mlClient.triggerRetrain();
    res.json({
      success: true,
      data: result,
    });
  } catch (error: unknown) {
    res.status(502).json({
      success: false,
      message:
        error instanceof Error
          ? `ML retrain failed: ${error.message}`
          : 'ML service unavailable for retraining',
    });
  }
}
