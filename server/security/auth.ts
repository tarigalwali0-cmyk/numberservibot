import crypto from 'node:crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import { isPlaceholderValue } from '../config.ts';
import { db } from '../db.ts';
import { authRateLimiter } from './firewall.ts';

const ADMIN_PASSCODE_HASH_KEY = 'admin_passcode_hash';
const ADMIN_SESSION_EPOCH_KEY = 'admin_session_epoch';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MIN_PASSCODE_LENGTH = 6;
const MAX_PASSCODE_LENGTH = 128;

// Keep signing secret strictly in server memory when ADMIN_SESSION_SECRET env is absent
const EPHEMERAL_SIGNING_SECRET = crypto.randomBytes(32);
const REVOKED_TOKENS = new Set<string>();

function getAdminSessionEpoch(): number {
  const raw = Number.parseInt(db.getSetting(ADMIN_SESSION_EPOCH_KEY, '0'), 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

function bumpAdminSessionEpoch(): number {
  const next = Math.max(Date.now(), getAdminSessionEpoch() + 1);
  db.setSetting(ADMIN_SESSION_EPOCH_KEY, String(next));
  return next;
}

function getSigningSecret(): Buffer {
  const envSecret = (process.env.ADMIN_SESSION_SECRET ?? '').trim();
  if (envSecret && !isPlaceholderValue(envSecret)) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  return EPHEMERAL_SIGNING_SECRET;
}

export function isEnvPasscodeConfigured(): boolean {
  const raw = (process.env.ADMIN_PASSCODE ?? '').trim();
  return Boolean(raw) && !isPlaceholderValue(raw);
}

export function isAdminPasscodeClaimed(): boolean {
  if (isEnvPasscodeConfigured()) return true;
  return Boolean(db.getSetting(ADMIN_PASSCODE_HASH_KEY, '').trim());
}

export function hashPasscode(passcode: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPasscodeHash(passcode: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(passcode, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function timingSafeCompareText(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

interface AdminSessionPayload {
  sub: 'admin';
  iat: number;
  exp: number;
  jti: string;
}

export function issueAdminSessionToken(): { token: string; expiresAt: string } {
  const now = Date.now();
  const exp = now + SESSION_TTL_MS;
  const payload: AdminSessionPayload = {
    sub: 'admin',
    iat: now,
    exp,
    jti: crypto.randomBytes(16).toString('hex'),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encodedPayload)
    .digest('base64url');
  return {
    token: `${encodedPayload}.${sig}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifyAdminSessionToken(token: string): AdminSessionPayload | null {
  if (!token || REVOKED_TOKENS.has(token)) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encodedPayload)
    .digest('base64url');

  const bufA = Buffer.from(providedSig, 'utf8');
  const bufB = Buffer.from(expectedSig, 'utf8');
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8')
    ) as Partial<AdminSessionPayload>;
    const epoch = getAdminSessionEpoch();
    if (
      parsed.sub !== 'admin' ||
      typeof parsed.iat !== 'number' ||
      parsed.iat < epoch ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now() ||
      typeof parsed.jti !== 'string'
    ) {
      return null;
    }
    return parsed as AdminSessionPayload;
  } catch {
    return null;
  }
}

export function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (typeof auth !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return match ? match[1].trim() : null;
}

export function hasValidAdminSession(req: Request): boolean {
  const token = extractBearerToken(req);
  if (!token) return false;
  return verifyAdminSessionToken(token) !== null;
}

export function revokeAdminSession(req: Request): void {
  const token = extractBearerToken(req);
  if (token) {
    REVOKED_TOKENS.add(token);
  }
}

export function claimInitialAdminPasscode(
  passcode: string
): { ok: true; token: string; expiresAt: string } | { ok: false; status: number; error: string } {
  if (isEnvPasscodeConfigured()) {
    return {
      ok: false,
      status: 409,
      error: 'تم ضبط رمز الإدارة عبر متغيرات البيئة بالفعل. يرجى تسجيل الدخول به.',
    };
  }
  if (db.getSetting(ADMIN_PASSCODE_HASH_KEY, '').trim()) {
    return {
      ok: false,
      status: 409,
      error: 'تم تعيين كلمة مرور الإدارة مسبقاً. يرجى استخدام نموذج تسجيل الدخول.',
    };
  }
  const clean = String(passcode ?? '').trim();
  if (clean.length < MIN_PASSCODE_LENGTH || clean.length > MAX_PASSCODE_LENGTH) {
    return {
      ok: false,
      status: 400,
      error: `كلمة مرور الإدارة يجب أن تكون بين ${MIN_PASSCODE_LENGTH} و ${MAX_PASSCODE_LENGTH} حرفاً.`,
    };
  }

  db.setSetting(ADMIN_PASSCODE_HASH_KEY, hashPasscode(clean));
  bumpAdminSessionEpoch();
  const session = issueAdminSessionToken();
  return { ok: true, ...session };
}

export function loginAdminWithPasscode(
  passcode: string
): { ok: true; token: string; expiresAt: string } | { ok: false; status: number; error: string } {
  const clean = String(passcode ?? '').trim();
  if (!clean) {
    return { ok: false, status: 400, error: 'يرجى إدخال كلمة مرور الإدارة.' };
  }

  if (isEnvPasscodeConfigured()) {
    const envPass = (process.env.ADMIN_PASSCODE ?? '').trim();
    if (!timingSafeCompareText(clean, envPass)) {
      return { ok: false, status: 401, error: 'كلمة مرور الإدارة غير صحيحة.' };
    }
    return { ok: true, ...issueAdminSessionToken() };
  }

  const storedHash = db.getSetting(ADMIN_PASSCODE_HASH_KEY, '').trim();
  if (!storedHash) {
    return {
      ok: false,
      status: 409,
      error: 'لم يتم تعيين كلمة مرور الإدارة بعد. يرجى إعدادها لأول مرة.',
    };
  }
  if (!verifyPasscodeHash(clean, storedHash)) {
    return { ok: false, status: 401, error: 'كلمة مرور الإدارة غير صحيحة.' };
  }
  return { ok: true, ...issueAdminSessionToken() };
}

export function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  if (hasValidAdminSession(req)) {
    next();
    return;
  }
  res.status(401).json({
    error: 'يتطلب الوصول إلى لوحة الإدارة تسجيل الدخول أولاً.',
    requiresAdminAuth: true,
    adminClaimed: isAdminPasscodeClaimed(),
    envPasscodeConfigured: isEnvPasscodeConfigured(),
  });
}

export function registerAdminAuthRoutes(app: Express): void {
  app.get('/api/admin/auth/status', (req, res) => {
    res.json({
      authenticated: hasValidAdminSession(req),
      adminClaimed: isAdminPasscodeClaimed(),
      envPasscodeConfigured: isEnvPasscodeConfigured(),
    });
  });

  app.post('/api/admin/auth/claim', authRateLimiter, (req, res) => {
    const { passcode } = (req.body ?? {}) as { passcode?: string };
    const result = claimInitialAdminPasscode(String(passcode ?? ''));
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.status(201).json({
      ok: true,
      token: result.token,
      expiresAt: result.expiresAt,
      authenticated: true,
      adminClaimed: true,
    });
  });

  app.post('/api/admin/auth/login', authRateLimiter, (req, res) => {
    const { passcode } = (req.body ?? {}) as { passcode?: string };
    const result = loginAdminWithPasscode(String(passcode ?? ''));
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({
      ok: true,
      token: result.token,
      expiresAt: result.expiresAt,
      authenticated: true,
      adminClaimed: true,
    });
  });

  app.post('/api/admin/auth/logout', (req, res) => {
    revokeAdminSession(req);
    res.json({ ok: true, authenticated: false });
  });

  app.post('/api/admin/auth/change-passcode', requireAdminAuth, authRateLimiter, (req, res) => {
    if (isEnvPasscodeConfigured()) {
      res.status(400).json({
        error: 'كلمة المرور مُدارة حالياً عبر متغير البيئة ADMIN_PASSCODE في الخادم.',
      });
      return;
    }
    const { currentPasscode, newPasscode } = (req.body ?? {}) as {
      currentPasscode?: string;
      newPasscode?: string;
    };
    if (currentPasscode !== undefined) {
      const storedHash = db.getSetting(ADMIN_PASSCODE_HASH_KEY, '').trim();
      if (storedHash && !verifyPasscodeHash(String(currentPasscode).trim(), storedHash)) {
        res.status(401).json({ error: 'كلمة المرور الحالية غير صحيحة.' });
        return;
      }
    }
    const clean = String(newPasscode ?? '').trim();
    if (clean.length < MIN_PASSCODE_LENGTH || clean.length > MAX_PASSCODE_LENGTH) {
      res.status(400).json({
        error: `كلمة المرور الجديدة يجب أن تكون بين ${MIN_PASSCODE_LENGTH} و ${MAX_PASSCODE_LENGTH} حرفاً.`,
      });
      return;
    }
    revokeAdminSession(req);
    db.setSetting(ADMIN_PASSCODE_HASH_KEY, hashPasscode(clean));
    bumpAdminSessionEpoch();
    const freshSession = issueAdminSessionToken();
    res.json({ ok: true, token: freshSession.token, expiresAt: freshSession.expiresAt });
  });
}
