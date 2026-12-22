/**
 * In-Memory SMS Simulator Service (Payment OTPs Only)
 *
 * Stores simulated payment gateway OTP messages strictly in process memory
 * keyed by canonical Bangladesh phone number (+8801XXXXXXXXX), with the exact
 * same TTL as the PaymentSession OTP.
 *
 * Hard security boundaries:
 * - Never persists plaintext OTPs to MongoDB or disk.
 * - Never receives auth, email-verification, or password-reset tokens.
 * - Disabled unless SMS_SIMULATOR_ENABLED=true AND SMS_SIMULATOR_ACCESS_CODE is set.
 */
import crypto from 'crypto';
import { normalizeBdPhoneNumber } from '../../utils/phone.util';

export interface SimulatedSmsMessage {
  id: string;
  phoneNumber: string; // canonical +8801XXXXXXXXX
  sender: string;
  text: string;
  otp: string;
  amount: number;
  currency: string;
  method: string;
  sessionId: string;
  createdAt: string;
  expiresAt: string;
}

export interface PushPaymentOtpInput {
  phoneNumber: string;
  sender: string;
  text: string;
  otp: string;
  amount: number;
  currency: string;
  method: string;
  sessionId: string;
  expiresAt: Date;
}

type SmsEmitter = (canonicalPhone: string, message: SimulatedSmsMessage) => void;

const STRICT_CANONICAL_BD_PHONE = /^\+8801[3-9]\d{8}$/;
const MAX_MESSAGES_PER_PHONE = 25;
const MAX_TRACKED_PHONES = 5000;

/**
 * Normalizes Bangladesh phone numbers in any of these formats:
 *   01XXXXXXXXX
 *   8801XXXXXXXXX
 *   +8801XXXXXXXXX
 * (with optional spaces, dashes, or parentheses) to canonical +8801XXXXXXXXX.
 * Returns null if the input is not a valid Bangladesh mobile number.
 */
export function normalizeSimulatorPhone(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const normalized = normalizeBdPhoneNumber(raw);
  if (!STRICT_CANONICAL_BD_PHONE.test(normalized)) {
    return null;
  }
  return normalized;
}

export function isSmsSimulatorEnabled(): boolean {
  const flag = (process.env.SMS_SIMULATOR_ENABLED || '').trim().toLowerCase();
  const code = (process.env.SMS_SIMULATOR_ACCESS_CODE || '').trim();
  return flag === 'true' && code.length > 0;
}

export function verifySmsSimulatorAccessCode(candidate: string | undefined | null): boolean {
  if (!isSmsSimulatorEnabled()) return false;
  if (!candidate || typeof candidate !== 'string') return false;

  const expected = (process.env.SMS_SIMULATOR_ACCESS_CODE || '').trim();
  const provided = candidate.trim();
  if (!expected || !provided) return false;

  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

class SmsSimulatorService {
  private readonly inbox = new Map<string, SimulatedSmsMessage[]>();
  private emitter: SmsEmitter | null = null;
  private sweepTimer: NodeJS.Timeout | null = null;

  registerEmitter(emitter: SmsEmitter): void {
    this.emitter = emitter;
  }

  startExpirySweep(intervalMs = 30_000): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      this.pruneExpired();
    }, intervalMs);
    this.sweepTimer.unref();
  }

  stopExpirySweep(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  pruneExpired(nowMs = Date.now()): void {
    for (const [phone, messages] of this.inbox.entries()) {
      const active = messages.filter((msg) => Date.parse(msg.expiresAt) > nowMs);
      if (active.length === 0) {
        this.inbox.delete(phone);
      } else if (active.length !== messages.length) {
        this.inbox.set(phone, active);
      }
    }
  }

  pushPaymentOtp(input: PushPaymentOtpInput): SimulatedSmsMessage | null {
    if (!isSmsSimulatorEnabled()) {
      return null;
    }

    const canonicalPhone = normalizeSimulatorPhone(input.phoneNumber);
    if (!canonicalPhone) {
      return null;
    }

    const nowMs = Date.now();
    this.pruneExpired(nowMs);

    if (input.expiresAt.getTime() <= nowMs) {
      return null;
    }

    // Evict oldest phone bucket if memory cap reached
    if (!this.inbox.has(canonicalPhone) && this.inbox.size >= MAX_TRACKED_PHONES) {
      const oldestKey = this.inbox.keys().next().value;
      if (oldestKey) this.inbox.delete(oldestKey);
    }

    const message: SimulatedSmsMessage = {
      id: `sms_${nowMs}_${crypto.randomBytes(4).toString('hex')}`,
      phoneNumber: canonicalPhone,
      sender: input.sender,
      text: input.text,
      otp: input.otp,
      amount: input.amount,
      currency: input.currency,
      method: input.method,
      sessionId: input.sessionId,
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: input.expiresAt.toISOString(),
    };

    const existing = this.inbox.get(canonicalPhone) ?? [];
    const next = [message, ...existing].slice(0, MAX_MESSAGES_PER_PHONE);
    this.inbox.set(canonicalPhone, next);

    if (this.emitter) {
      try {
        this.emitter(canonicalPhone, message);
      } catch {
        // Real-time fanout is best-effort; REST polling/hydrate still sees the message
      }
    }

    return message;
  }

  getMessagesForPhone(rawPhone: string, nowMs = Date.now()): SimulatedSmsMessage[] {
    if (!isSmsSimulatorEnabled()) {
      return [];
    }

    const canonicalPhone = normalizeSimulatorPhone(rawPhone);
    if (!canonicalPhone) {
      return [];
    }

    this.pruneExpired(nowMs);
    const messages = this.inbox.get(canonicalPhone) ?? [];
    return messages.filter((msg) => Date.parse(msg.expiresAt) > nowMs);
  }

  clearAll(): void {
    this.inbox.clear();
  }
}

export const smsSimulatorService = new SmsSimulatorService();
