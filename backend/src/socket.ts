/**
 * Socket.IO server – real-time notifications for vendors and customers.
 *
 * Rooms:
 *   vendor:<userId>  – vendor receives newOrder events
 *   user:<userId>    – customer receives orderStatusUpdate events
 */
import { Server as HTTPServer } from 'http';
import { Socket, Server as SocketServer } from 'socket.io';
import { verifyAccessToken } from './utils/jwt.util';
import {
  isSmsSimulatorEnabled,
  normalizeSimulatorPhone,
  smsSimulatorService,
  verifySmsSimulatorAccessCode,
} from './services/sms-simulator/sms-simulator.service';

// ── Module-level singleton ────────────────────────────────────
let io: SocketServer | null = null;

// ── Types ─────────────────────────────────────────────────────
interface SocketData {
  userId: string;
  role: string;
}

export interface NewOrderPayload {
  _id: string;
  orderNumber: string;
  customerName: string;
  total: number;
  items: { name: string; quantity: number }[];
  status: string;
  createdAt: Date;
}

export interface OrderStatusUpdatePayload {
  _id: string;
  orderNumber: string;
  newStatus: string;
  previousStatus: string;
  updatedAt: Date;
}

export interface DriverLocationPayload {
  driverId: string;
  orderId: string;
  latitude: number;
  longitude: number;
  heading?: number;
  speed?: number;
  accuracy?: number;
  batteryLevel?: number;
  timestamp: string;
}

// ── Initialise ────────────────────────────────────────────────

/** Parse a raw Cookie header string into a key→value map. */
function parseCookieHeader(cookieHeader: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    if (key) result[key] = value;
  }
  return result;
}

/**
 * Attach Socket.IO to an existing HTTP server.
 * Call once at startup, before the server starts listening.
 */
export const initSocket = (server: HTTPServer): SocketServer => {
  const baseOrigins = (
    process.env.CORS_ALLOWED_ORIGINS ||
    process.env.FRONTEND_URL ||
    'http://localhost:5173'
  )
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  const smsSimulatorUrl = (process.env.SMS_SIMULATOR_URL || 'http://localhost:5175').trim();
  const allowedOrigins = Array.from(new Set([...baseOrigins, ...(smsSimulatorUrl ? [smsSimulatorUrl] : [])]));

  io = new SocketServer(server, {
    cors: {
      origin: allowedOrigins,
      credentials: true,
    },
  });

  // ── Authentication middleware ────────────────────────────────
  io.use((socket: Socket, next) => {
    // 1. Explicit token in handshake auth or query (kept for non-browser clients)
    // 2. HttpOnly accessToken cookie sent automatically by the browser
    const cookieHeader = socket.handshake.headers.cookie ?? '';
    const cookieToken = parseCookieHeader(cookieHeader)['accessToken'];

    const token =
      (socket.handshake.auth.token as string | undefined) ||
      (socket.handshake.query.token as string | undefined) ||
      cookieToken;

    if (!token) {
      return next(new Error('Authentication error: no token provided'));
    }

    try {
      const decoded = verifyAccessToken(token);
      (socket.data as SocketData).userId = decoded.userId;
      (socket.data as SocketData).role = decoded.role;
      next();
    } catch {
      next(new Error('Authentication error: invalid or expired token'));
    }
  });

  // ── Connection handler ────────────────────────────────────────
  io.on('connection', (socket: Socket) => {
    const { userId, role } = socket.data as SocketData;

    // Join role-scoped room for targeted delivery
    let room: string;
    if (role === 'vendor') {
      room = `vendor:${userId}`;
    } else if (role === 'driver') {
      room = `driver:${userId}`;
    } else if (role === 'admin' || role === 'support') {
      room = 'admin:room';
    } else {
      room = `user:${userId}`;
    }
    void socket.join(room);

    // Role-agnostic personal room — every user joins `notify:<userId>` so the
    // notification service can push in-app notifications without knowing the
    // recipient's role.
    void socket.join(`notify:${userId}`);

    const canAccessOrder = async (orderId: string): Promise<boolean> => {
      if (typeof orderId !== 'string' || !orderId) return false;
      if (role === 'admin' || role === 'support') return true;
      try {
        const Order = (await import('./models/Order')).default;
        const order = await Order.findById(orderId)
          .select('customerId driverId restaurantId participantIds')
          .lean();
        if (!order) return false;
        if (order.customerId?.toString() === userId) return true;
        if (order.driverId?.toString() === userId) return true;
        if (
          Array.isArray(order.participantIds) &&
          order.participantIds.some((pid) => pid.toString() === userId)
        ) {
          return true;
        }
        if (role === 'vendor' && order.restaurantId) {
          const VendorProfile = (await import('./models/VendorProfile')).default;
          const vp = await VendorProfile.findOne({
            userId,
            restaurantIds: order.restaurantId,
          })
            .select('_id')
            .lean();
          return Boolean(vp);
        }
        return false;
      } catch {
        return false;
      }
    };

    // Any authenticated party viewing a live order joins its order room so it
    // receives location, stage, ETA and chat events. Per-message/-channel
    // authorization is still enforced by the REST layer.
    socket.on('joinOrderRoom', async (orderId: string) => {
      if (await canAccessOrder(orderId)) {
        void socket.join(`order:${orderId}`);
      }
    });
    socket.on('leaveOrderRoom', (orderId: string) => {
      if (typeof orderId === 'string' && orderId) void socket.leave(`order:${orderId}`);
    });

    // Group Cart ("Order Together") rooms: only verified active participants may join.
    socket.on('joinGroupCartRoom', async (inviteCode: string) => {
      if (typeof inviteCode !== 'string' || !inviteCode.trim()) return;
      const normalized = inviteCode.trim().toUpperCase();
      try {
        const GroupCart = (await import('./models/GroupCart')).default;
        const group = await GroupCart.findOne({
          inviteCode: normalized,
          'participants.userId': userId,
        })
          .sort({ createdAt: -1 })
          .select('_id inviteCode')
          .lean();
        if (!group) {
          socket.emit('groupCart:accessDenied', { inviteCode: normalized });
          return;
        }
        void socket.join(`groupCart:${normalized}`);
      } catch {
        socket.emit('groupCart:accessDenied', { inviteCode: normalized });
      }
    });

    socket.on('leaveGroupCartRoom', (inviteCode: string) => {
      if (typeof inviteCode === 'string' && inviteCode.trim()) {
        void socket.leave(`groupCart:${inviteCode.trim().toUpperCase()}`);
      }
    });

    // Back-compat: the rider location-broadcast hook emits this name.
    if (role === 'driver') {
      socket.on('driver:joinOrderRoom', async (orderId: string) => {
        if (await canAccessOrder(orderId)) {
          void socket.join(`order:${orderId}`);
        }
      });
    }

    // Ephemeral typing indicator — relayed live, never persisted.
    socket.on(
      'order:chatTyping',
      async (data: { orderId: string; channel: string; isTyping: boolean }) => {
        if (!data?.orderId) return;
        if (!(await canAccessOrder(data.orderId))) return;
        socket.to(`order:${data.orderId}`).emit('order:chatTyping', {
          orderId: data.orderId,
          channel: data.channel,
          isTyping: !!data.isTyping,
          userId,
          role,
        });
      },
    );

    // Driver location updates — persist and relay to customer
    if (role === 'driver') {
      socket.on('driver:locationUpdate', async (payload: DriverLocationPayload) => {
        try {
          const DriverLocationEvent = (await import('./models/DriverLocationEvent')).default;
          const Order = (await import('./models/Order')).default;

          await DriverLocationEvent.create({
            driverId: payload.driverId,
            orderId: payload.orderId,
            location: {
              type: 'Point',
              coordinates: [payload.longitude, payload.latitude],
            },
            heading: payload.heading,
            speed: payload.speed,
            accuracy: payload.accuracy,
            batteryLevel: payload.batteryLevel,
            timestamp: new Date(payload.timestamp),
          });

          // Relay to the customer who owns this order…
          const order = await Order.findById(payload.orderId).select('customerId');
          if (order) {
            io!.to(`user:${order.customerId.toString()}`).emit('driver:locationUpdate', payload);
          }
          // …and to anyone watching the order room (vendor, admin) plus the
          // admin ops room that drives the live fleet map.
          io!.to(`order:${payload.orderId}`).emit('driver:locationUpdate', payload);
          io!.to('admin:room').emit('driver:locationUpdate', payload);
        } catch {
          // Non-blocking
        }
      });

      // Auto-set unavailable on disconnect while on a delivery
      socket.on('disconnect', async () => {
        try {
          const DriverProfile = (await import('./models/DriverProfile')).default;
          await DriverProfile.updateOne(
            { userId, isAvailable: true },
            { isAvailable: false },
          );
        } catch {
          // Non-blocking
        }
      });
    }
  });

  // ── Dedicated SMS Simulator Namespace (/sms-simulator) ────────
  // Isolated from main app JWT socket auth and gated by SMS_SIMULATOR_ACCESS_CODE.
  const smsNs = io.of('/sms-simulator');
  smsNs.use((socket: Socket, next) => {
    if (!isSmsSimulatorEnabled()) {
      return next(new Error('SMS simulator is disabled'));
    }
    const accessCode =
      (socket.handshake.auth?.accessCode as string | undefined) ||
      (socket.handshake.query?.accessCode as string | undefined);
    if (!verifySmsSimulatorAccessCode(accessCode)) {
      return next(new Error('Invalid SMS simulator access code'));
    }
    return next();
  });

  smsNs.on('connection', (socket: Socket) => {
    let subscribedRoom: string | null = null;

    socket.on('subscribe', (payload: { phone?: string } | string) => {
      const rawPhone = typeof payload === 'string' ? payload : payload?.phone;
      const canonical = normalizeSimulatorPhone(rawPhone);
      if (!canonical) {
        socket.emit('sms:error', {
          message: 'Please enter a valid Bangladesh mobile number',
        });
        return;
      }

      if (subscribedRoom && subscribedRoom !== `phone:${canonical}`) {
        void socket.leave(subscribedRoom);
      }
      subscribedRoom = `phone:${canonical}`;
      void socket.join(subscribedRoom);

      socket.emit('sms:subscribed', {
        phoneNumber: canonical,
        messages: smsSimulatorService.getMessagesForPhone(canonical),
      });
    });

    socket.on('unsubscribe', () => {
      if (subscribedRoom) {
        void socket.leave(subscribedRoom);
        subscribedRoom = null;
      }
    });
  });

  smsSimulatorService.registerEmitter((canonicalPhone, message) => {
    smsNs.to(`phone:${canonicalPhone}`).emit('sms:new', message);
  });

  return io;
};

// ── Accessor ──────────────────────────────────────────────────

/** Retrieve the initialised Socket.IO instance (throws if not yet set up). */
export const getIO = (): SocketServer => {
  if (!io) {
    throw new Error('Socket.IO has not been initialised. Call initSocket() first.');
  }
  return io;
};
