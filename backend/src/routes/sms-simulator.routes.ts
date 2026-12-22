/**
 * SMS Simulator Routes — Mock Payment OTP Inbox API
 *
 * Protected by:
 * 1. Explicit opt-in enable flag (SMS_SIMULATOR_ENABLED=true)
 * 2. Constant-time access code header (X-Simulator-Access-Code === SMS_SIMULATOR_ACCESS_CODE)
 * 3. Dedicated rate limiter to prevent enumeration or brute-forcing
 */
import { Request, Response, Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  isSmsSimulatorEnabled,
  normalizeSimulatorPhone,
  smsSimulatorService,
  verifySmsSimulatorAccessCode,
} from '../services/sms-simulator/sms-simulator.service';

export function createSmsSimulatorRouter(options?: {
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
}): Router {
  const router = Router();

  const lookupLimiter = rateLimit({
    windowMs: options?.rateLimitWindowMs ?? 60 * 1000,
    max: options?.rateLimitMax ?? 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      message: 'Too many SMS simulator lookup requests. Please slow down.',
    },
  });

  // Public status probe (reveals only whether simulator is enabled, never secrets)
  router.get('/status', (_req: Request, res: Response) => {
    res.status(200).json({
      success: true,
      data: {
        enabled: isSmsSimulatorEnabled(),
        notice: 'Simulator: no real SMS is sent',
      },
    });
  });

  // Protected inbox lookup for a normalized Bangladesh phone number
  router.get('/messages', lookupLimiter, (req: Request, res: Response) => {
    if (!isSmsSimulatorEnabled()) {
      res.status(403).json({
        success: false,
        message: 'SMS simulator is disabled on this server',
      });
      return;
    }

    const headerCode =
      (req.headers['x-simulator-access-code'] as string | undefined) ||
      (typeof req.query.accessCode === 'string' ? req.query.accessCode : undefined);

    if (!verifySmsSimulatorAccessCode(headerCode)) {
      res.status(401).json({
        success: false,
        message: 'Invalid or missing SMS simulator access code',
      });
      return;
    }

    const rawPhone = typeof req.query.phone === 'string' ? req.query.phone : '';
    const canonicalPhone = normalizeSimulatorPhone(rawPhone);
    if (!canonicalPhone) {
      res.status(400).json({
        success: false,
        message:
          'Please enter a valid Bangladesh mobile number (01XXXXXXXXX, 8801XXXXXXXXX, or +8801XXXXXXXXX)',
      });
      return;
    }

    const messages = smsSimulatorService.getMessagesForPhone(canonicalPhone);
    res.status(200).json({
      success: true,
      data: {
        phoneNumber: canonicalPhone,
        notice: 'Simulator: no real SMS is sent',
        messages,
      },
    });
  });

  return router;
}

export default createSmsSimulatorRouter();
