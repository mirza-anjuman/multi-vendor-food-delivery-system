import cookieParser from 'cookie-parser';
import cors from 'cors';
import 'dotenv/config';
import express, { Express, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import http from 'http';
import path from 'path';
import { mongoSanitiseMiddleware } from './middleware/sanitize.middleware';
import { initSocket } from './socket';

import { RATE_LIMITS } from './config/constants';
import { connectDatabase } from './config/database';
import { errorHandler } from './middleware/error.middleware';
import routes from './routes';

// ── App setup ────────────────────────────────────────────────────
const app: Express = express();
app.set('trust proxy', 1);

// ── CORS (must be before other middleware) ──────────────────────
const baseAllowedOrigins = (
  process.env.CORS_ALLOWED_ORIGINS ||
  process.env.FRONTEND_URL ||
  'http://localhost:5173'
)
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const smsSimulatorOrigin = (process.env.SMS_SIMULATOR_URL || 'http://localhost:5175').trim();
const allowedOrigins = Array.from(
  new Set([...baseAllowedOrigins, ...(smsSimulatorOrigin ? [smsSimulatorOrigin] : [])]),
);

const corsOptions: cors.CorsOptions = {
  origin: (origin, callback) => {
    // Allow non-browser requests (no origin header).
    if (!origin) {
      callback(null, true);
      return;
    }

    if (allowedOrigins.includes(origin)) {
      callback(null, true);
      return;
    }

    callback(new Error('CORS: Origin not allowed'));
  },
  credentials: true,
  optionsSuccessStatus: 200,
};

app.use(cors(corsOptions));

if (process.env.NODE_ENV === 'production') {
  app.use((req: Request, res: Response, next) => {
    const forwardedProto = req.headers['x-forwarded-proto'];
    const isForwardedHttps =
      typeof forwardedProto === 'string' &&
      forwardedProto.split(',')[0].trim() === 'https';

    if (req.secure || isForwardedHttps) {
      next();
      return;
    }

    res.status(400).json({
      success: false,
      message: 'HTTPS is required in production',
    });
  });
}

// ── Security middleware ──────────────────────────────────────────
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  }),
);
app.use(mongoSanitiseMiddleware);

// General rate limit
app.use(
  rateLimit({
    windowMs: RATE_LIMITS.GENERAL_API.windowMs,
    max: RATE_LIMITS.GENERAL_API.max,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      message: 'Too many requests, please try again later',
    },
  }),
);
app.use(express.json({ limit: '12mb' }));
app.use(express.urlencoded({ extended: true, limit: '12mb' }));
app.use(cookieParser());

// ── Static uploads ───────────────────────────────────────────────
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

// ── Database ─────────────────────────────────────────────────────
connectDatabase();

// ── Routes ───────────────────────────────────────────────────────
app.use('/api', routes);

app.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({ status: 'OK', timestamp: new Date().toISOString() });
});

// ── Global error handler (must be last) ──────────────────────────
app.use(errorHandler);

// ── Start server ─────────────────────────────────────────────────
const PORT = process.env.PORT || 2002;
const server = http.createServer(app);
initSocket(server);

import { validateEmailConfig } from './services/email/email-config';
import { emailWorker } from './services/email/email-worker';
import { emailScheduler } from './services/email/email-scheduler';
import { groupOrderScheduler } from './services/group-order/group-order-scheduler';
import { scheduledOrderScheduler } from './services/order/scheduled-order.scheduler';
import { paymentProvider } from './services/payment/payment.provider';
import { smsSimulatorService } from './services/sms-simulator/sms-simulator.service';

validateEmailConfig();
emailWorker.start(10000);
emailScheduler.start(15 * 60 * 1000);
groupOrderScheduler.start(5000);
scheduledOrderScheduler.start(30 * 1000);
smsSimulatorService.startExpirySweep(30 * 1000);
// Recover any wallet refunds interrupted mid-flight before a restart
paymentProvider.recoverPendingRefunds().catch((err) => {
  console.error('[payment-recovery] Failed to recover pending refunds on startup:', err);
});

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});

export default app;

