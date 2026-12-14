/**
 * GroupCart Controller — REST endpoints for "Order Together" collaborative carts
 * and Split-Bill / Host-Pays-All checkout.
 *
 * All state mutations go through REST; Socket.IO only broadcasts server state.
 */
import { NextFunction, Request, Response } from "express";
import type { AuthRequest } from "../types";
import { AuthenticationError } from "../utils/errors";
import { successResponse } from "../utils/response.util";
import {
  ActorUser,
  addItemToGroupCart,
  cancelGroupCart,
  createGroupCart,
  getGroupCartViewForUser,
  getPublicGroupPreview,
  initiateGroupSharePayment,
  joinGroupCart,
  leaveGroupCart,
  listMyGroupCarts,
  lockGroupCart,
  quoteGroupCheckout,
  removeGroupItem,
  removeParticipantByHost,
  setParticipantReady,
  startGroupCheckout,
  unlockGroupCart,
  updateGroupItem,
  updateGroupSettings,
} from "../services/group-order/group-cart.service";

const requireUser = (req: Request): ActorUser => {
  const authReq = req as AuthRequest;
  if (!authReq.user) throw new AuthenticationError();
  return authReq.user as unknown as ActorUser;
};

/** GET /api/group-carts/preview/:inviteCode (public) */
export const previewGroupCartHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const preview = await getPublicGroupPreview(String(req.params.inviteCode));
    successResponse(res, { preview });
  } catch (error) {
    next(error);
  }
};

/** POST /api/group-carts */
export const createGroupCartHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = requireUser(req);
    const group = await createGroupCart({
      host: user,
      restaurantId: req.body.restaurantId,
      deadlineAt: req.body.deadlineAt,
      perPersonCap: req.body.perPersonCap,
      maxParticipants: req.body.maxParticipants,
      copyFromPersonalCart: req.body.copyFromPersonalCart,
    });
    const view = await getGroupCartViewForUser(group.inviteCode, user);
    successResponse(res, view, "Group order created", 201);
  } catch (error) {
    next(error);
  }
};

/** GET /api/group-carts/mine */
export const listMyGroupCartsHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = requireUser(req);
    const groups = await listMyGroupCarts(user);
    successResponse(res, { groups });
  } catch (error) {
    next(error);
  }
};

/** GET /api/group-carts/:inviteCode */
export const getGroupCartHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = requireUser(req);
    const view = await getGroupCartViewForUser(String(req.params.inviteCode), user);
    successResponse(res, view);
  } catch (error) {
    next(error);
  }
};

/** POST /api/group-carts/:inviteCode/join */
export const joinGroupCartHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = requireUser(req);
    const group = await joinGroupCart(String(req.params.inviteCode), user);
    const view = await getGroupCartViewForUser(group.inviteCode, user);
    successResponse(res, view, "Joined group order");
  } catch (error) {
    next(error);
  }
};

/** POST /api/group-carts/:inviteCode/leave */
export const leaveGroupCartHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = requireUser(req);
    await leaveGroupCart(String(req.params.inviteCode), user);
    successResponse(res, { left: true }, "Left group order");
  } catch (error) {
    next(error);
  }
};

/** DELETE /api/group-carts/:inviteCode/participants/:userId */
export const removeParticipantHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = requireUser(req);
    const group = await removeParticipantByHost(
      String(req.params.inviteCode),
      user,
      String(req.params.userId),
    );
    const view = await getGroupCartViewForUser(group.inviteCode, user);
    successResponse(res, view, "Participant removed");
  } catch (error) {
    next(error);
  }
};

/** POST /api/group-carts/:inviteCode/items */
export const addGroupItemHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = requireUser(req);
    const group = await addItemToGroupCart({
      inviteCode: String(req.params.inviteCode),
      user,
      menuItemId: req.body.menuItemId,
      quantity: req.body.quantity,
      variants: req.body.variants,
      addons: req.body.addons,
      specialInstructions: req.body.specialInstructions,
    });
    const view = await getGroupCartViewForUser(group.inviteCode, user);
    successResponse(res, view, "Item added to group cart", 201);
  } catch (error) {
    next(error);
  }
};

/** PATCH /api/group-carts/:inviteCode/items/:itemId */
export const updateGroupItemHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = requireUser(req);
    const group = await updateGroupItem({
      inviteCode: String(req.params.inviteCode),
      user,
      itemId: String(req.params.itemId),
      quantity: req.body.quantity,
      specialInstructions: req.body.specialInstructions,
    });
    const view = await getGroupCartViewForUser(group.inviteCode, user);
    successResponse(res, view, "Item updated");
  } catch (error) {
    next(error);
  }
};

/** DELETE /api/group-carts/:inviteCode/items/:itemId */
export const removeGroupItemHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = requireUser(req);
    const group = await removeGroupItem({
      inviteCode: String(req.params.inviteCode),
      user,
      itemId: String(req.params.itemId),
    });
    const view = await getGroupCartViewForUser(group.inviteCode, user);
    successResponse(res, view, "Item removed");
  } catch (error) {
    next(error);
  }
};

/** PATCH /api/group-carts/:inviteCode/ready */
export const setReadyHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = requireUser(req);
    const group = await setParticipantReady(
      String(req.params.inviteCode),
      user,
      req.body.isReady,
    );
    const view = await getGroupCartViewForUser(group.inviteCode, user);
    successResponse(res, view, "Ready status updated");
  } catch (error) {
    next(error);
  }
};

/** PATCH /api/group-carts/:inviteCode/settings */
export const updateSettingsHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = requireUser(req);
    const group = await updateGroupSettings({
      inviteCode: String(req.params.inviteCode),
      host: user,
      deadlineAt: req.body.deadlineAt,
      perPersonCap: req.body.perPersonCap,
      maxParticipants: req.body.maxParticipants,
    });
    const view = await getGroupCartViewForUser(group.inviteCode, user);
    successResponse(res, view, "Group settings updated");
  } catch (error) {
    next(error);
  }
};

/** POST /api/group-carts/:inviteCode/lock */
export const lockGroupCartHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = requireUser(req);
    const group = await lockGroupCart(String(req.params.inviteCode), user);
    const view = await getGroupCartViewForUser(group.inviteCode, user);
    successResponse(res, view, "Group cart locked");
  } catch (error) {
    next(error);
  }
};

/** POST /api/group-carts/:inviteCode/unlock */
export const unlockGroupCartHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = requireUser(req);
    const group = await unlockGroupCart(
      String(req.params.inviteCode),
      user,
      req.body?.newDeadlineAt,
    );
    const view = await getGroupCartViewForUser(group.inviteCode, user);
    successResponse(res, view, "Group cart unlocked");
  } catch (error) {
    next(error);
  }
};

/** POST /api/group-carts/:inviteCode/checkout/quote */
export const quoteGroupCheckoutHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = requireUser(req);
    const quote = await quoteGroupCheckout({
      inviteCode: String(req.params.inviteCode),
      host: user,
      deliveryAddress: req.body.deliveryAddress,
      couponCode: req.body.couponCode,
      tipAmount: req.body.tipAmount,
    });
    successResponse(res, quote);
  } catch (error) {
    next(error);
  }
};

/** POST /api/group-carts/:inviteCode/checkout/start */
export const startGroupCheckoutHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = requireUser(req);
    const result = await startGroupCheckout({
      inviteCode: String(req.params.inviteCode),
      host: user,
      deliveryAddress: req.body.deliveryAddress,
      paymentMode: req.body.paymentMode,
      hostPaymentMethod: req.body.hostPaymentMethod,
      couponCode: req.body.couponCode,
      tipAmount: req.body.tipAmount,
      specialInstructions: req.body.specialInstructions,
      quoteSignature: req.body.quoteSignature,
      expectedChargedFee: req.body.expectedChargedFee,
    });
    const view = await getGroupCartViewForUser(result.groupCart.inviteCode, user);
    successResponse(
      res,
      {
        ...view,
        order: result.order,
        cancelled: result.cancelled,
        reason: result.reason,
      },
      result.order
        ? "Group order placed successfully"
        : result.cancelled
          ? result.reason || "Group order cancelled"
          : "Checkout started — awaiting payment",
      201,
    );
  } catch (error) {
    next(error);
  }
};

/** POST /api/group-carts/:inviteCode/shares/:shareId/pay/initiate */
export const initiateSharePaymentHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = requireUser(req);
    const session = await initiateGroupSharePayment({
      inviteCode: String(req.params.inviteCode),
      shareId: String(req.params.shareId),
      payer: user,
      method: req.body.method,
      savedPaymentMethodId: req.body.savedPaymentMethodId,
      idempotencyKey: req.body.idempotencyKey,
      cardDetails: req.body.cardDetails,
      walletDetails: req.body.walletDetails,
    });
    successResponse(res, session, "Payment session initialized", 201);
  } catch (error) {
    next(error);
  }
};

/** POST /api/group-carts/:inviteCode/cancel */
export const cancelGroupCartHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = requireUser(req);
    const result = await cancelGroupCart(
      String(req.params.inviteCode),
      user,
      req.body?.reason,
    );
    const view = await getGroupCartViewForUser(result.groupCart.inviteCode, user);
    successResponse(
      res,
      { ...view, refundedCount: result.refundedCount },
      "Group order cancelled",
    );
  } catch (error) {
    next(error);
  }
};
