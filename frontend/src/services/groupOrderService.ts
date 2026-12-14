/**
 * Group Order service – wraps all /api/group-carts endpoints.
 * All state mutations flow through REST; Socket.IO only broadcasts invalidations.
 */
import httpClient from "@/lib/httpClient";
import type { ApiResponse } from "@/services/authService";
import type {
  AddGroupItemPayload,
  CreateGroupCartPayload,
  GroupCartListItem,
  GroupCartView,
  GroupCheckoutQuote,
  GroupPublicPreview,
  QuoteGroupCheckoutPayload,
  StartGroupCheckoutPayload,
  StartGroupCheckoutResponse,
  UpdateGroupItemPayload,
  UpdateGroupSettingsPayload,
} from "@/types/groupOrder";

export interface GroupApiResponse<T = unknown> extends ApiResponse<T> {
  statusCode?: number;
  code?: string;
}

const extractError = <T = unknown>(error: unknown): GroupApiResponse<T> => {
  if (typeof error === "object" && error !== null && "response" in error) {
    const axiosErr = error as {
      response?: { status?: number; data?: GroupApiResponse<T> };
    };
    const status = axiosErr.response?.status;
    if (axiosErr.response?.data) {
      return { ...axiosErr.response.data, statusCode: status };
    }
    return {
      success: false,
      message: "Request failed. Please try again.",
      statusCode: status,
    };
  }
  if (typeof error === "object" && error !== null && "request" in error) {
    return {
      success: false,
      message: "Network error. Please check your connection.",
    };
  }
  return { success: false, message: "An unexpected error occurred." };
};

const groupOrderService = {
  /** GET /api/group-carts/preview/:inviteCode (public) */
  async getPreview(
    inviteCode: string,
  ): Promise<GroupApiResponse<{ preview: GroupPublicPreview }>> {
    try {
      const code = encodeURIComponent(inviteCode.trim().toUpperCase());
      const res = await httpClient.get<
        GroupApiResponse<{ preview: GroupPublicPreview }>
      >(`/api/group-carts/preview/${code}`);
      return res.data;
    } catch (err) {
      return extractError(err);
    }
  },

  /** POST /api/group-carts */
  async createGroupCart(
    payload: CreateGroupCartPayload,
  ): Promise<GroupApiResponse<GroupCartView>> {
    try {
      const res = await httpClient.post<GroupApiResponse<GroupCartView>>(
        "/api/group-carts",
        payload,
      );
      return res.data;
    } catch (err) {
      return extractError(err);
    }
  },

  /** GET /api/group-carts/mine */
  async listMyGroupCarts(): Promise<
    GroupApiResponse<{ groups: GroupCartListItem[] }>
  > {
    try {
      const res = await httpClient.get<
        GroupApiResponse<{ groups: GroupCartListItem[] }>
      >("/api/group-carts/mine");
      return res.data;
    } catch (err) {
      return extractError(err);
    }
  },

  /** GET /api/group-carts/:inviteCode */
  async getGroupCart(
    inviteCode: string,
  ): Promise<GroupApiResponse<GroupCartView>> {
    try {
      const code = encodeURIComponent(inviteCode.trim().toUpperCase());
      const res = await httpClient.get<GroupApiResponse<GroupCartView>>(
        `/api/group-carts/${code}`,
      );
      return res.data;
    } catch (err) {
      return extractError(err);
    }
  },

  /** POST /api/group-carts/:inviteCode/join */
  async joinGroupCart(
    inviteCode: string,
  ): Promise<GroupApiResponse<GroupCartView>> {
    try {
      const code = encodeURIComponent(inviteCode.trim().toUpperCase());
      const res = await httpClient.post<GroupApiResponse<GroupCartView>>(
        `/api/group-carts/${code}/join`,
      );
      return res.data;
    } catch (err) {
      return extractError(err);
    }
  },

  /** POST /api/group-carts/:inviteCode/leave */
  async leaveGroupCart(
    inviteCode: string,
  ): Promise<GroupApiResponse<{ left: boolean }>> {
    try {
      const code = encodeURIComponent(inviteCode.trim().toUpperCase());
      const res = await httpClient.post<GroupApiResponse<{ left: boolean }>>(
        `/api/group-carts/${code}/leave`,
      );
      return res.data;
    } catch (err) {
      return extractError(err);
    }
  },

  /** DELETE /api/group-carts/:inviteCode/participants/:userId */
  async removeParticipant(
    inviteCode: string,
    userId: string,
  ): Promise<GroupApiResponse<GroupCartView>> {
    try {
      const code = encodeURIComponent(inviteCode.trim().toUpperCase());
      const res = await httpClient.delete<GroupApiResponse<GroupCartView>>(
        `/api/group-carts/${code}/participants/${userId}`,
      );
      return res.data;
    } catch (err) {
      return extractError(err);
    }
  },

  /** POST /api/group-carts/:inviteCode/items */
  async addItem(
    inviteCode: string,
    payload: AddGroupItemPayload,
  ): Promise<GroupApiResponse<GroupCartView>> {
    try {
      const code = encodeURIComponent(inviteCode.trim().toUpperCase());
      const res = await httpClient.post<GroupApiResponse<GroupCartView>>(
        `/api/group-carts/${code}/items`,
        payload,
      );
      return res.data;
    } catch (err) {
      return extractError(err);
    }
  },

  /** PATCH /api/group-carts/:inviteCode/items/:itemId */
  async updateItem(
    inviteCode: string,
    itemId: string,
    payload: UpdateGroupItemPayload,
  ): Promise<GroupApiResponse<GroupCartView>> {
    try {
      const code = encodeURIComponent(inviteCode.trim().toUpperCase());
      const res = await httpClient.patch<GroupApiResponse<GroupCartView>>(
        `/api/group-carts/${code}/items/${itemId}`,
        payload,
      );
      return res.data;
    } catch (err) {
      return extractError(err);
    }
  },

  /** DELETE /api/group-carts/:inviteCode/items/:itemId */
  async removeItem(
    inviteCode: string,
    itemId: string,
  ): Promise<GroupApiResponse<GroupCartView>> {
    try {
      const code = encodeURIComponent(inviteCode.trim().toUpperCase());
      const res = await httpClient.delete<GroupApiResponse<GroupCartView>>(
        `/api/group-carts/${code}/items/${itemId}`,
      );
      return res.data;
    } catch (err) {
      return extractError(err);
    }
  },

  /** PATCH /api/group-carts/:inviteCode/ready */
  async setReady(
    inviteCode: string,
    isReady: boolean,
  ): Promise<GroupApiResponse<GroupCartView>> {
    try {
      const code = encodeURIComponent(inviteCode.trim().toUpperCase());
      const res = await httpClient.patch<GroupApiResponse<GroupCartView>>(
        `/api/group-carts/${code}/ready`,
        { isReady },
      );
      return res.data;
    } catch (err) {
      return extractError(err);
    }
  },

  /** PATCH /api/group-carts/:inviteCode/settings */
  async updateSettings(
    inviteCode: string,
    payload: UpdateGroupSettingsPayload,
  ): Promise<GroupApiResponse<GroupCartView>> {
    try {
      const code = encodeURIComponent(inviteCode.trim().toUpperCase());
      const res = await httpClient.patch<GroupApiResponse<GroupCartView>>(
        `/api/group-carts/${code}/settings`,
        payload,
      );
      return res.data;
    } catch (err) {
      return extractError(err);
    }
  },

  /** POST /api/group-carts/:inviteCode/lock */
  async lockGroupCart(
    inviteCode: string,
  ): Promise<GroupApiResponse<GroupCartView>> {
    try {
      const code = encodeURIComponent(inviteCode.trim().toUpperCase());
      const res = await httpClient.post<GroupApiResponse<GroupCartView>>(
        `/api/group-carts/${code}/lock`,
      );
      return res.data;
    } catch (err) {
      return extractError(err);
    }
  },

  /** POST /api/group-carts/:inviteCode/unlock */
  async unlockGroupCart(
    inviteCode: string,
    newDeadlineAt?: string | null,
  ): Promise<GroupApiResponse<GroupCartView>> {
    try {
      const code = encodeURIComponent(inviteCode.trim().toUpperCase());
      const res = await httpClient.post<GroupApiResponse<GroupCartView>>(
        `/api/group-carts/${code}/unlock`,
        newDeadlineAt !== undefined ? { newDeadlineAt } : {},
      );
      return res.data;
    } catch (err) {
      return extractError(err);
    }
  },

  /** POST /api/group-carts/:inviteCode/checkout/quote */
  async quoteCheckout(
    inviteCode: string,
    payload: QuoteGroupCheckoutPayload,
  ): Promise<GroupApiResponse<GroupCheckoutQuote>> {
    try {
      const code = encodeURIComponent(inviteCode.trim().toUpperCase());
      const res = await httpClient.post<GroupApiResponse<GroupCheckoutQuote>>(
        `/api/group-carts/${code}/checkout/quote`,
        payload,
      );
      return res.data;
    } catch (err) {
      return extractError(err);
    }
  },

  /** POST /api/group-carts/:inviteCode/checkout/start */
  async startCheckout(
    inviteCode: string,
    payload: StartGroupCheckoutPayload,
  ): Promise<GroupApiResponse<StartGroupCheckoutResponse>> {
    try {
      const code = encodeURIComponent(inviteCode.trim().toUpperCase());
      const res = await httpClient.post<
        GroupApiResponse<StartGroupCheckoutResponse>
      >(`/api/group-carts/${code}/checkout/start`, payload);
      return res.data;
    } catch (err) {
      return extractError(err);
    }
  },

  /** POST /api/group-carts/:inviteCode/cancel */
  async cancelGroupCart(
    inviteCode: string,
    reason?: string,
  ): Promise<GroupApiResponse<GroupCartView & { refundedCount: number }>> {
    try {
      const code = encodeURIComponent(inviteCode.trim().toUpperCase());
      const res = await httpClient.post<
        GroupApiResponse<GroupCartView & { refundedCount: number }>
      >(`/api/group-carts/${code}/cancel`, reason ? { reason } : {});
      return res.data;
    } catch (err) {
      return extractError(err);
    }
  },
};

export default groupOrderService;
