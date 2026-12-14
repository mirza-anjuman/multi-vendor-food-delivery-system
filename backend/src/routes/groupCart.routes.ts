/**
 * GroupCart Routes — mounted at /api/group-carts
 */
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { RATE_LIMITS, UserRole } from "../config/constants";
import {
  addGroupItemHandler,
  cancelGroupCartHandler,
  createGroupCartHandler,
  getGroupCartHandler,
  initiateSharePaymentHandler,
  joinGroupCartHandler,
  leaveGroupCartHandler,
  listMyGroupCartsHandler,
  lockGroupCartHandler,
  previewGroupCartHandler,
  quoteGroupCheckoutHandler,
  removeGroupItemHandler,
  removeParticipantHandler,
  setReadyHandler,
  startGroupCheckoutHandler,
  unlockGroupCartHandler,
  updateGroupItemHandler,
  updateSettingsHandler,
} from "../controllers/groupCart.controller";
import { authenticate, authorize } from "../middleware/auth.middleware";
import { validate } from "../middleware/validation.middleware";
import {
  addGroupItemSchema,
  cancelGroupCartSchema,
  createGroupCartSchema,
  groupCheckoutQuoteSchema,
  initiateSharePaymentSchema,
  setReadySchema,
  startGroupCheckoutSchema,
  unlockGroupSchema,
  updateGroupItemSchema,
  updateGroupSettingsSchema,
} from "../validations/groupCart.validation";

const router: Router = Router();

const joinRateLimiter = rateLimit({
  windowMs: RATE_LIMITS.GROUP_JOIN.windowMs,
  max: RATE_LIMITS.GROUP_JOIN.max,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many join attempts. Please wait a few minutes and try again.",
  },
});

const previewRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === "production" ? 60 : 500,
  standardHeaders: true,
  legacyHeaders: false,
});

// Public non-sensitive invite preview (for /group/join/:code before auth)
router.get("/preview/:inviteCode", previewRateLimiter, previewGroupCartHandler);

// All remaining endpoints require authenticated customer
router.use(authenticate, authorize(UserRole.CUSTOMER));

router.post("/", validate(createGroupCartSchema), createGroupCartHandler);
router.get("/mine", listMyGroupCartsHandler);
router.get("/:inviteCode", getGroupCartHandler);

router.post("/:inviteCode/join", joinRateLimiter, joinGroupCartHandler);
router.post("/:inviteCode/leave", leaveGroupCartHandler);
router.delete("/:inviteCode/participants/:userId", removeParticipantHandler);

router.post("/:inviteCode/items", validate(addGroupItemSchema), addGroupItemHandler);
router.patch("/:inviteCode/items/:itemId", validate(updateGroupItemSchema), updateGroupItemHandler);
router.delete("/:inviteCode/items/:itemId", removeGroupItemHandler);

router.patch("/:inviteCode/ready", validate(setReadySchema), setReadyHandler);
router.patch("/:inviteCode/settings", validate(updateGroupSettingsSchema), updateSettingsHandler);

router.post("/:inviteCode/lock", lockGroupCartHandler);
router.post("/:inviteCode/unlock", validate(unlockGroupSchema), unlockGroupCartHandler);

router.post(
  "/:inviteCode/checkout/quote",
  validate(groupCheckoutQuoteSchema),
  quoteGroupCheckoutHandler,
);
router.post(
  "/:inviteCode/checkout/start",
  validate(startGroupCheckoutSchema),
  startGroupCheckoutHandler,
);

router.post(
  "/:inviteCode/shares/:shareId/pay/initiate",
  validate(initiateSharePaymentSchema),
  initiateSharePaymentHandler,
);

router.post("/:inviteCode/cancel", validate(cancelGroupCartSchema), cancelGroupCartHandler);

export default router;
