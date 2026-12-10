import crypto from 'node:crypto';
import type { Express, NextFunction, Request, Response } from 'express';

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  message?: string;
  enforceInTests?: boolean;
}

interface BucketEntry {
  count: number;
  resetAt: number;
}

export function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || '127.0.0.1';
}

export function containsNullByte(value: unknown, depth = 0): boolean {
  if (depth > 12 || value === null || value === undefined) return false;
  if (typeof value === 'string') {
    return value.includes('\0');
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsNullByte(item, depth + 1));
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k.includes('\0') || containsNullByte(v, depth + 1)) {
        return true;
      }
    }
  }
  return false;
}

export function sanitizeUntrustedValue<T>(value: T, depth = 0): T {
  if (depth > 12 || value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeUntrustedValue(item, depth + 1)) as unknown as T;
  }
  if (typeof value === 'object') {
    const clean = Object.create(null) as Record<string, unknown>;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (DANGEROUS_KEYS.has(k)) continue;
      clean[k] = sanitizeUntrustedValue(v, depth + 1);
    }
    return Object.assign({}, clean) as T;
  }
  return value;
}

export function createRateLimiter(options: RateLimiterOptions) {
  const buckets = new Map<string, BucketEntry>();
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets.entries()) {
      if (entry.resetAt <= now) {
        buckets.delete(key);
      }
    }
  }, Math.max(30_000, options.windowMs));
  cleanupTimer.unref();

  return (req: Request, res: Response, next: NextFunction): void => {
    const isTestEnv = Boolean(process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === 'test');
    const forceTestLimit = req.headers['x-enforce-rate-limit'] === '1';
    if (isTestEnv && !options.enforceInTests && !forceTestLimit) {
      next();
      return;
    }

    const now = Date.now();
    const bucketKey = `${options.keyPrefix}:${getClientIp(req)}`;
    const existing = buckets.get(bucketKey);

    if (!existing || existing.resetAt <= now) {
      buckets.set(bucketKey, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    existing.count += 1;
    if (existing.count > options.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error:
          options.message ||
          `تم تجاوز الحد المسموح من الطلبات مؤقتاً. يرجى المحاولة بعد ${retryAfterSec} ثانية.`,
        retryAfterSeconds: retryAfterSec,
      });
      return;
    }

    next();
  };
}

export function securityHeadersMiddleware(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: https:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'"
  );
  next();
}

export function sameOriginMutationFirewall(req: Request, res: Response, next: NextFunction): void {
  if (!req.path.startsWith('/api/') || req.path === '/api/telegram/webhook') {
    next();
    return;
  }

  // Never serve wildcard CORS headers on API routes; reflect matching same-origin only when present
  const rawOrigin = req.headers.origin;
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();

  if (typeof rawOrigin === 'string' && rawOrigin.trim()) {
    try {
      const parsedOrigin = new URL(rawOrigin);
      const originHost = parsedOrigin.host.toLowerCase();
      if (hostHeader && originHost !== hostHeader) {
        if (MUTATING_METHODS.has(req.method.toUpperCase())) {
          res.status(403).json({
            error: 'تم حظر الطلب عبر جدار الحماية بسبب عدم تطابق المصدر (Origin mismatch).',
          });
          return;
        }
      } else if (hostHeader && originHost === hostHeader) {
        res.setHeader('Access-Control-Allow-Origin', parsedOrigin.origin);
        res.setHeader('Vary', 'Origin');
      }
    } catch {
      if (MUTATING_METHODS.has(req.method.toUpperCase())) {
        res.status(403).json({ error: 'مصدر الطلب غير صالح.' });
        return;
      }
    }
  }

  if (req.method.toUpperCase() === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
    res.status(204).end();
    return;
  }

  next();
}

export function payloadSanitizerMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (containsNullByte(req.body) || containsNullByte(req.query) || containsNullByte(req.params)) {
    res.status(400).json({ error: 'تم رفض الطلب لاحتوائه على أحرف تحكم غير صالحة.' });
    return;
  }
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeUntrustedValue(req.body);
  }
  next();
}

export function verifyTelegramWebhookRequest(req: Request): boolean {
  const configuredSecret = (process.env.TELEGRAM_WEBHOOK_SECRET ?? '').trim();
  if (!configuredSecret) return true;

  const headerRaw = req.headers['x-telegram-bot-api-secret-token'];
  if (typeof headerRaw !== 'string' || !headerRaw) return false;

  const expectedBuf = Buffer.from(configuredSecret, 'utf8');
  const providedBuf = Buffer.from(headerRaw, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export const authRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 15,
  keyPrefix: 'auth',
  message: 'تم حظر محاولات الدخول المتكررة مؤقتاً لحماية لوحة الإدارة.',
});

export const mutationRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 60,
  keyPrefix: 'mutate',
  message: 'عدد كبير جداً من العمليات في الدقيقة. يرجى التمهل قليلاً.',
});

export const generalApiRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 300,
  keyPrefix: 'api',
});

export function applySecurityFirewall(app: Express): void {
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(securityHeadersMiddleware);
  app.use(sameOriginMutationFirewall);
  app.use('/api', generalApiRateLimiter);
}
