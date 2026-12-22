import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  AlertTriangle,
  BatteryCharging,
  Bell,
  Check,
  Clock,
  Copy,
  KeyRound,
  Lock,
  MessageSquare,
  Phone,
  RefreshCw,
  ShieldAlert,
  Signal,
  Smartphone,
  Unlock,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { formatCountdown, formatCurrency, normalizeBdPhone } from './phone';

interface SimulatedSmsMessage {
  id: string;
  phoneNumber: string;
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

const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || 'http://localhost:2002'
).replace(/\/+$/, '');

function getSenderAccent(method: string): string {
  switch (method.toLowerCase()) {
    case 'bkash':
      return 'bg-pink-500/20 text-pink-300 border-pink-500/30';
    case 'nagad':
      return 'bg-orange-500/20 text-orange-300 border-orange-500/30';
    case 'rocket':
      return 'bg-purple-500/20 text-purple-300 border-purple-500/30';
    case 'upay':
      return 'bg-amber-500/20 text-amber-300 border-amber-500/30';
    default:
      return 'bg-sky-500/20 text-sky-300 border-sky-500/30';
  }
}

export default function App() {
  const initialParams = useMemo(() => {
    const sp = new URLSearchParams(window.location.search);
    return {
      phone: sp.get('phone') || '',
      code: sp.get('code') || '',
    };
  }, []);

  const [phoneInput, setPhoneInput] = useState(initialParams.phone);
  const [accessCode, setAccessCode] = useState(initialParams.code);
  const [activePhone, setActivePhone] = useState<string | null>(null);
  const [activeCode, setActiveCode] = useState<string>('');
  const [messages, setMessages] = useState<SimulatedSmsMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [socketConnected, setSocketConnected] = useState(false);
  const [screenMode, setScreenMode] = useState<'thread' | 'lockscreen'>('thread');
  const [bannerMsg, setBannerMsg] = useState<SimulatedSmsMessage | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const socketRef = useRef<Socket | null>(null);
  const bannerTimerRef = useRef<number | null>(null);

  // Live 1-second clock for status bar & OTP expiry countdowns
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const normalizedPreview = useMemo(() => normalizeBdPhone(phoneInput), [phoneInput]);

  const showNotificationBanner = useCallback((msg: SimulatedSmsMessage) => {
    setBannerMsg(msg);
    if (bannerTimerRef.current) {
      window.clearTimeout(bannerTimerRef.current);
    }
    bannerTimerRef.current = window.setTimeout(() => {
      setBannerMsg(null);
    }, 8000);
  }, []);

  const mergeMessage = useCallback((incoming: SimulatedSmsMessage) => {
    setMessages((prev) => {
      if (prev.some((m) => m.id === incoming.id)) return prev;
      return [incoming, ...prev];
    });
  }, []);

  const disconnectSocket = useCallback(() => {
    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current = null;
    }
    setSocketConnected(false);
  }, []);

  const connectAndLoad = useCallback(
    async (rawPhone: string, code: string) => {
      const canonical = normalizeBdPhone(rawPhone);
      if (!canonical) {
        setError(
          'Enter a valid Bangladesh mobile number (01XXXXXXXXX, 8801XXXXXXXXX, or +8801XXXXXXXXX).',
        );
        return;
      }
      if (!code.trim()) {
        setError('Enter the SMS simulator access code.');
        return;
      }

      setLoading(true);
      setError(null);

      try {
        const res = await fetch(
          `${API_BASE_URL}/api/sms-simulator/messages?phone=${encodeURIComponent(canonical)}`,
          {
            headers: {
              'X-Simulator-Access-Code': code.trim(),
            },
          },
        );
        const body = (await res.json().catch(() => ({}))) as {
          success?: boolean;
          message?: string;
          data?: { phoneNumber: string; messages: SimulatedSmsMessage[] };
        };

        if (!res.ok || !body.success) {
          disconnectSocket();
          setActivePhone(null);
          setError(body.message || `Request failed (${res.status})`);
          setLoading(false);
          return;
        }

        const initialMessages = body.data?.messages ?? [];
        setActivePhone(canonical);
        setActiveCode(code.trim());
        setMessages(initialMessages);

        // Open dedicated Socket.IO namespace for live incoming OTPs
        disconnectSocket();
        const sock = io(`${API_BASE_URL}/sms-simulator`, {
          auth: { accessCode: code.trim() },
          transports: ['websocket', 'polling'],
        });

        sock.on('connect', () => {
          setSocketConnected(true);
          sock.emit('subscribe', { phone: canonical });
        });

        sock.on('disconnect', () => {
          setSocketConnected(false);
        });

        sock.on('connect_error', (err) => {
          setSocketConnected(false);
          setError(err.message || 'Live SMS socket connection failed');
        });

        sock.on('sms:subscribed', (payload: { messages?: SimulatedSmsMessage[] }) => {
          if (Array.isArray(payload?.messages)) {
            setMessages(payload.messages);
          }
        });

        sock.on('sms:new', (msg: SimulatedSmsMessage) => {
          mergeMessage(msg);
          showNotificationBanner(msg);
        });

        socketRef.current = sock;
      } catch {
        setError(`Cannot reach FoodRush backend at ${API_BASE_URL}.`);
      } finally {
        setLoading(false);
      }
    },
    [disconnectSocket, mergeMessage, showNotificationBanner],
  );

  // Auto-connect if ?phone=...&code=... are present in the URL
  useEffect(() => {
    if (initialParams.phone && initialParams.code) {
      void connectAndLoad(initialParams.phone, initialParams.code);
    }
    return () => {
      disconnectSocket();
      if (bannerTimerRef.current) window.clearTimeout(bannerTimerRef.current);
    };
  }, [initialParams.phone, initialParams.code, connectAndLoad, disconnectSocket]);

  const handleRefresh = async () => {
    if (!activePhone || !activeCode) return;
    await connectAndLoad(activePhone, activeCode);
  };

  const handleSwitchNumber = () => {
    disconnectSocket();
    setActivePhone(null);
    setMessages([]);
    setBannerMsg(null);
    setError(null);
    setScreenMode('thread');
  };

  const handleCopyOtp = async (msg: SimulatedSmsMessage) => {
    try {
      await navigator.clipboard.writeText(msg.otp);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = msg.otp;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
    }
    setCopiedId(msg.id);
    window.setTimeout(() => {
      setCopiedId((prev) => (prev === msg.id ? null : prev));
    }, 2000);
  };

  const dhakaTime = useMemo(
    () =>
      new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Dhaka',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(nowMs)),
    [nowMs],
  );

  const dhakaDate = useMemo(
    () =>
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Dhaka',
        weekday: 'long',
        month: 'short',
        day: 'numeric',
      }).format(new Date(nowMs)),
    [nowMs],
  );

  return (
    <div className="min-h-dvh w-full bg-slate-950 sm:bg-gradient-to-br sm:from-slate-950 sm:via-slate-900 sm:to-orange-950/40 sm:flex sm:items-center sm:justify-center sm:p-6">
      {/* Smartphone Frame on desktop (>= sm), full-screen edge-to-edge on real phones (< sm) */}
      <div className="relative flex flex-col w-full h-dvh sm:h-[780px] sm:max-h-[92dvh] sm:max-w-[392px] bg-slate-950 text-slate-100 sm:rounded-[44px] sm:border-[10px] sm:border-slate-800 sm:shadow-[0_25px_80px_rgba(0,0,0,0.75)] overflow-hidden">
        {/* Desktop Phone Notch */}
        <div className="hidden sm:flex justify-center pt-2 pb-0.5 bg-slate-950 shrink-0">
          <div className="h-5 w-28 rounded-full bg-slate-900 border border-slate-800/80 flex items-center justify-center gap-2">
            <span className="h-1.5 w-10 rounded-full bg-slate-700" />
            <span className="h-2 w-2 rounded-full bg-slate-700" />
          </div>
        </div>

        {/* Status Bar */}
        <div className="flex items-center justify-between px-5 pt-2 pb-1.5 text-[11px] font-semibold text-slate-300 bg-slate-950 shrink-0">
          <span>{dhakaTime}</span>
          <div className="flex items-center gap-1.5">
            <Signal className="h-3 w-3" />
            {socketConnected ? (
              <Wifi className="h-3 w-3 text-emerald-400" />
            ) : (
              <WifiOff className="h-3 w-3 text-slate-500" />
            )}
            <BatteryCharging className="h-3.5 w-3.5 text-emerald-400" />
          </div>
        </div>

        {/* Permanent Non-Negotiable Simulator Disclaimer Banner */}
        <div
          data-testid="simulator-disclaimer"
          className="flex items-center justify-center gap-1.5 px-3 py-1.5 bg-amber-500/15 border-y border-amber-500/30 text-amber-200 text-[11px] font-semibold tracking-wide shrink-0"
        >
          <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          <span>Simulator: no real SMS is sent</span>
        </div>

        {/* Floating Lock-Screen / Top Notification Banner on live incoming SMS */}
        {bannerMsg && (
          <div
            data-testid="lockscreen-notification"
            role="status"
            className="absolute top-16 left-3 right-3 z-30 rounded-2xl bg-slate-900/95 backdrop-blur-md border border-orange-500/40 shadow-2xl p-3.5 animate-pulse-once"
          >
            <div className="flex items-start justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setScreenMode('thread');
                  setBannerMsg(null);
                }}
                className="flex items-start gap-2.5 text-left flex-1 min-w-0"
              >
                <div className="h-8 w-8 rounded-xl bg-orange-500/20 text-orange-400 flex items-center justify-center shrink-0 mt-0.5">
                  <Bell className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-white truncate">
                      {bannerMsg.sender}
                    </span>
                    <span className="text-[10px] text-slate-400">now</span>
                  </div>
                  <p className="text-xs text-slate-200 mt-0.5 line-clamp-2">
                    {bannerMsg.text}
                  </p>
                  <div className="mt-1.5 flex items-center gap-2 text-[11px]">
                    <span className="font-mono font-bold text-orange-300 bg-orange-500/20 px-1.5 py-0.5 rounded">
                      OTP: {bannerMsg.otp}
                    </span>
                    <span className="text-slate-300">
                      {formatCurrency(bannerMsg.amount, bannerMsg.currency)}
                    </span>
                  </div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => setBannerMsg(null)}
                aria-label="Dismiss notification"
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Main Screen Area */}
        {!activePhone ? (
          /* Setup / Connect Screen */
          <div className="flex-1 overflow-y-auto px-5 py-6 flex flex-col justify-between">
            <div>
              <div className="flex flex-col items-center text-center mb-6">
                <div className="h-14 w-14 rounded-2xl bg-gradient-to-br from-orange-500 to-amber-600 flex items-center justify-center shadow-lg shadow-orange-500/20 mb-3">
                  <Smartphone className="h-7 w-7 text-white" />
                </div>
                <h1 className="text-lg font-bold text-white">FoodRush SMS Inbox</h1>
                <p className="text-xs text-slate-400 mt-1 max-w-[270px]">
                  Receive live mock payment OTPs for bKash, Nagad, Rocket, Upay, and 3DS card checkouts.
                </p>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void connectAndLoad(phoneInput, accessCode);
                }}
                className="space-y-4"
              >
                <div>
                  <label
                    htmlFor="sim-phone"
                    className="block text-xs font-medium text-slate-300 mb-1.5"
                  >
                    Bangladesh Mobile Number
                  </label>
                  <div className="relative">
                    <Phone className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="sim-phone"
                      data-testid="phone-input"
                      type="tel"
                      value={phoneInput}
                      onChange={(e) => setPhoneInput(e.target.value)}
                      placeholder="01712345678 or +8801712345678"
                      autoComplete="tel"
                      className="w-full rounded-xl bg-slate-900 border border-slate-700 pl-9 pr-3 py-2.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20"
                    />
                  </div>
                  {phoneInput.trim() && (
                    <p
                      className={`text-[11px] mt-1 ${
                        normalizedPreview ? 'text-emerald-400' : 'text-amber-400'
                      }`}
                    >
                      {normalizedPreview
                        ? `Normalized inbox: ${normalizedPreview}`
                        : 'Accepts 01XXXXXXXXX, 8801XXXXXXXXX, or +8801XXXXXXXXX'}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="sim-code"
                    className="block text-xs font-medium text-slate-300 mb-1.5"
                  >
                    Simulator Access Code
                  </label>
                  <div className="relative">
                    <KeyRound className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="sim-code"
                      data-testid="access-code-input"
                      type="password"
                      value={accessCode}
                      onChange={(e) => setAccessCode(e.target.value)}
                      placeholder="Enter SMS_SIMULATOR_ACCESS_CODE"
                      className="w-full rounded-xl bg-slate-900 border border-slate-700 pl-9 pr-3 py-2.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20"
                    />
                  </div>
                </div>

                {error && (
                  <div
                    data-testid="simulator-error"
                    className="rounded-xl bg-red-500/15 border border-red-500/30 p-3 text-xs text-red-200 flex items-start gap-2"
                  >
                    <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                )}

                <button
                  type="submit"
                  data-testid="connect-button"
                  disabled={loading}
                  className="w-full rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white font-semibold text-sm py-3 transition-colors flex items-center justify-center gap-2 min-h-[44px]"
                >
                  {loading ? (
                    <>
                      <RefreshCw className="h-4 w-4 animate-spin" />
                      Connecting…
                    </>
                  ) : (
                    <>
                      <MessageSquare className="h-4 w-4" />
                      Open SMS Inbox
                    </>
                  )}
                </button>
              </form>
            </div>

            <div className="mt-6 rounded-xl bg-slate-900/70 border border-slate-800 p-3 text-[11px] text-slate-400 space-y-1">
              <p className="font-semibold text-slate-300">Payment OTPs only</p>
              <p>
                Messages live strictly in server RAM and disappear automatically when the payment OTP expires. Auth and password-reset tokens are never sent here.
              </p>
            </div>
          </div>
        ) : screenMode === 'lockscreen' ? (
          /* Lock Screen View */
          <div className="flex-1 flex flex-col justify-between bg-gradient-to-b from-slate-900 via-slate-950 to-orange-950/30 px-5 py-6 overflow-y-auto">
            <div className="text-center mt-4">
              <Lock className="h-5 w-5 text-slate-400 mx-auto mb-2" />
              <div className="text-5xl font-light tracking-tight text-white">
                {dhakaTime}
              </div>
              <div className="text-xs text-slate-400 mt-1">{dhakaDate}</div>
              <div className="text-[11px] text-orange-300 mt-1 font-mono">
                {activePhone}
              </div>
            </div>

            <div className="my-6 space-y-2.5 flex-1">
              {messages.length === 0 ? (
                <div className="rounded-2xl bg-slate-900/60 border border-slate-800 p-4 text-center text-xs text-slate-400">
                  No active OTP notifications yet. Start a payment on FoodRush to see live alerts here.
                </div>
              ) : (
                messages.slice(0, 3).map((msg) => {
                  const countdown = formatCountdown(msg.expiresAt, nowMs);
                  return (
                    <button
                      key={msg.id}
                      type="button"
                      onClick={() => setScreenMode('thread')}
                      className="w-full text-left rounded-2xl bg-slate-900/85 backdrop-blur border border-slate-700/80 p-3.5 hover:border-orange-500/50 transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="text-xs font-bold text-white flex items-center gap-1.5">
                          <Bell className="h-3.5 w-3.5 text-orange-400" />
                          {msg.sender}
                        </span>
                        <span
                          className={`text-[10px] font-mono ${
                            countdown.expired ? 'text-red-400' : 'text-emerald-400'
                          }`}
                        >
                          {countdown.label}
                        </span>
                      </div>
                      <p className="text-xs text-slate-300 line-clamp-2">{msg.text}</p>
                      <div className="mt-1.5 flex items-center justify-between text-[11px]">
                        <span className="font-mono font-bold text-orange-300">
                          OTP: {msg.otp}
                        </span>
                        <span className="text-slate-400">
                          {formatCurrency(msg.amount, msg.currency)}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            <button
              type="button"
              onClick={() => setScreenMode('thread')}
              className="w-full rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 py-3 text-xs font-semibold text-white flex items-center justify-center gap-2 min-h-[44px]"
            >
              <Unlock className="h-4 w-4" />
              Open Messages Thread
            </button>
          </div>
        ) : (
          /* Message Thread View */
          <div className="flex-1 flex flex-col min-h-0">
            {/* Thread Header */}
            <div className="px-4 py-3 bg-slate-900/90 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span
                    data-testid="active-phone"
                    className="text-sm font-bold text-white font-mono truncate"
                  >
                    {activePhone}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full font-medium ${
                      socketConnected
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        socketConnected ? 'bg-emerald-400' : 'bg-amber-400'
                      }`}
                    />
                    {socketConnected ? 'Live' : 'Syncing'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">Payment OTP Messages</p>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setScreenMode('lockscreen')}
                  title="Lock screen view"
                  aria-label="Lock screen view"
                  className="p-2 rounded-lg text-slate-300 hover:bg-slate-800 hover:text-white"
                >
                  <Lock className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleRefresh()}
                  title="Refresh messages"
                  aria-label="Refresh messages"
                  className="p-2 rounded-lg text-slate-300 hover:bg-slate-800 hover:text-white"
                >
                  <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={handleSwitchNumber}
                  className="px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-slate-800 hover:bg-slate-700 text-slate-200"
                >
                  Change
                </button>
              </div>
            </div>

            {error && (
              <div className="mx-4 mt-3 rounded-xl bg-red-500/15 border border-red-500/30 p-2.5 text-xs text-red-200 flex items-center gap-2 shrink-0">
                <AlertTriangle className="h-4 w-4 text-red-400 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {/* Messages List */}
            <div
              data-testid="message-thread"
              className="flex-1 overflow-y-auto px-4 py-4 space-y-3"
            >
              {messages.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center px-4">
                  <div className="h-12 w-12 rounded-full bg-slate-900 border border-slate-800 flex items-center justify-center mb-3">
                    <MessageSquare className="h-5 w-5 text-slate-500" />
                  </div>
                  <p className="text-sm font-medium text-slate-300">
                    Waiting for incoming payment OTPs
                  </p>
                  <p className="text-xs text-slate-500 mt-1 max-w-[250px]">
                    Initiate a bKash, Nagad, Rocket, Upay, or Card checkout for{' '}
                    <span className="font-mono text-slate-300">{activePhone}</span>. New SMS messages appear here instantly.
                  </p>
                </div>
              ) : (
                messages.map((msg) => {
                  const countdown = formatCountdown(msg.expiresAt, nowMs);
                  const isCopied = copiedId === msg.id;
                  const timeStr = new Intl.DateTimeFormat('en-GB', {
                    timeZone: 'Asia/Dhaka',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                    hour12: false,
                  }).format(new Date(msg.createdAt));

                  return (
                    <article
                      key={msg.id}
                      data-testid="sms-message-card"
                      className={`rounded-2xl border p-3.5 transition-opacity ${
                        countdown.expired
                          ? 'bg-slate-900/40 border-slate-800/80 opacity-65'
                          : 'bg-slate-900 border-slate-800 shadow-sm'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <span
                          className={`inline-flex items-center text-[11px] font-bold px-2 py-0.5 rounded-full border ${getSenderAccent(
                            msg.method,
                          )}`}
                        >
                          {msg.sender}
                        </span>
                        <span className="text-xs font-bold text-white">
                          {formatCurrency(msg.amount, msg.currency)}
                        </span>
                      </div>

                      <p className="text-xs leading-relaxed text-slate-200">{msg.text}</p>

                      {/* OTP Box + Copy CTA */}
                      <div className="mt-3 flex items-center justify-between gap-2 rounded-xl bg-slate-950 border border-slate-800 px-3 py-2">
                        <div>
                          <span className="block text-[10px] uppercase tracking-wider text-slate-500">
                            Verification Code
                          </span>
                          <span
                            data-testid="sms-otp-code"
                            className="font-mono text-lg font-bold tracking-[0.22em] text-orange-400"
                          >
                            {msg.otp}
                          </span>
                        </div>

                        <button
                          type="button"
                          data-testid="copy-otp-button"
                          onClick={() => void handleCopyOtp(msg)}
                          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors min-h-[38px] ${
                            isCopied
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                              : 'bg-orange-500 hover:bg-orange-600 text-white'
                          }`}
                        >
                          {isCopied ? (
                            <>
                              <Check className="h-3.5 w-3.5" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" />
                              Copy
                            </>
                          )}
                        </button>
                      </div>

                      {/* Timestamp & Live Expiry Countdown */}
                      <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-400">
                        <span>{timeStr} BST</span>
                        <span
                          data-testid="sms-expiry-countdown"
                          className={`inline-flex items-center gap-1 font-mono font-semibold ${
                            countdown.expired ? 'text-red-400' : 'text-emerald-400'
                          }`}
                        >
                          <Clock className="h-3 w-3" />
                          {countdown.expired ? 'Expired' : `Expires in ${countdown.label}`}
                        </span>
                      </div>
                    </article>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* Home Indicator Bar (desktop phone bezel) */}
        <div className="hidden sm:flex justify-center py-2 bg-slate-950 shrink-0">
          <div className="h-1 w-32 rounded-full bg-slate-700" />
        </div>
      </div>
    </div>
  );
}
