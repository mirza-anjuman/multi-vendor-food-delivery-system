import { Router } from 'express';
import { UserRole } from '../config/constants';
import {
  authenticate,
  authorize,
  optionalAuthenticate,
} from '../middleware/auth.middleware';
import {
  getCheckoutRecommendationsHandler,
  getForYouRecommendationsHandler,
  getMlHealthHandler,
  triggerMlRetrainHandler,
} from '../controllers/recommendation.controller';

const router: Router = Router();

router.post('/checkout', optionalAuthenticate, getCheckoutRecommendationsHandler);
router.get('/for-you', optionalAuthenticate, getForYouRecommendationsHandler);
router.get('/health', getMlHealthHandler);
router.post(
  '/retrain',
  authenticate,
  authorize(UserRole.ADMIN),
  triggerMlRetrainHandler,
);

export default router;
