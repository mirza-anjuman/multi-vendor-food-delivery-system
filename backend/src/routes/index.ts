/**
 * Central route aggregator.
 */
import { Router } from "express";
import { getRestaurantReviews } from "../controllers/review.controller";
import adminRoutes from "./admin.routes";
import authRoutes from "./auth.routes";
import campaignRoutes from "./campaign.routes";
import cartRoutes from "./cart.routes";
import groupCartRoutes from "./groupCart.routes";
import deliveryZoneRoutes from "./delivery-zone.routes";
import driverRoutes from "./driver.routes";
import exploreRoutes from "./explore.routes";
import menuRoutes from "./menu.routes";
import notificationRoutes from "./notification.routes";
import orderChatRoutes from "./orderChat.routes";
import orderRoutes from "./order.routes";
import payoutRoutes from "./payout.routes";
import referralRoutes from "./referral.routes";
import restaurantRoutes from "./restaurantRoutes";
import paymentRoutes from "./payment.routes";
import reservationRoutes from "./reservation.routes";
import reviewRoutes from "./review.routes";
import supportRoutes from "./support.routes";
import contactRoutes from "./contact.routes";
import emailRoutes from "./email.routes";
import userRoutes from "./user.routes";
import vendorRoutes from "./vendor.routes";
import deliveryRoutes from "./delivery.routes";
import menuItemFeaturesRoutes from "./menu-item-features.routes";
import recommendationRoutes from "./recommendation.routes";
import smsSimulatorRoutes from "./sms-simulator.routes";

const router: Router = Router();

router.use("/delivery", deliveryRoutes);
router.use("/email", emailRoutes);
router.use("/payments", paymentRoutes);
router.use("/reservations", reservationRoutes);
router.use("/menu-items", menuItemFeaturesRoutes);
router.use("/recommendations", recommendationRoutes);
router.use("/sms-simulator", smsSimulatorRoutes);

router.use("/auth", authRoutes);
router.use("/users", userRoutes);
router.use("/restaurants", restaurantRoutes);
// Multi-role order live endpoints (chat + ETA) must precede the customer-only
// order routes so drivers/vendors/admins can reach them.
router.use("/orders", orderChatRoutes);
router.use("/orders", orderRoutes);
router.use("/restaurants", menuRoutes);
router.use("/reviews", reviewRoutes);
router.use("/notifications", notificationRoutes);
router.use("/vendor", vendorRoutes);
router.use("/explore", exploreRoutes);
router.use(payoutRoutes);
router.use("/admin", adminRoutes);
router.use("/cart", cartRoutes);
router.use("/group-carts", groupCartRoutes);
router.use("/vendor/delivery-zone", deliveryZoneRoutes);
router.use(supportRoutes);
router.use(contactRoutes);
router.use("/admin/campaigns", campaignRoutes);
router.use("/referrals", referralRoutes);

import { UserRole } from "../config/constants";
import { authenticate, authorize } from "../controllers/../middleware/auth.middleware";
import { submitDriverRating } from "../controllers/driver.controller";

// Customer rates a driver — must be before /driver driverRoutes to avoid DRIVER-only auth
router.post("/driver/ratings", authenticate, authorize(UserRole.CUSTOMER), submitDriverRating);

router.use("/driver", driverRoutes);

// Restaurant-scoped review listing (public)
router.get("/restaurants/:restaurantId/reviews", getRestaurantReviews);

export default router;
