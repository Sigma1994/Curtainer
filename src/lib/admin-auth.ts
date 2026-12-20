import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { db, type AtelierRepository } from './db/repository.ts';

const EPHEMERAL_SIGNING_SECRET = crypto.randomBytes(32);
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes

const failedAttempts = new Map<string, { count: number; firstAttemptAt: number }>();

function getSigningKey(): Buffer {
  const configured = process.env.EXECUTIVE_SESSION_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return crypto.createHash('sha256').update(configured).digest();
  }
  return EPHEMERAL_SIGNING_SECRET;
}

export function getAuthStatus(repo: AtelierRepository = db) {
  const envPasscode = process.env.EXECUTIVE_ADMIN_PASSCODE?.trim();
  const hasEnvPasscode = Boolean(envPasscode);
  const hasClaimedPassword = Boolean(repo.getExecutiveCredential());
  return {
    configured: hasEnvPasscode || hasClaimedPassword,
    mode: hasEnvPasscode ? 'env_passcode' : hasClaimedPassword ? 'claimed_password' : 'needs_setup',
  } as const;
}

function sha256Equal(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a).digest();
  const digestB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

export function hashPasswordScrypt(password: string): { salt: string; hash: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash: derived };
}

export function verifyPasswordScrypt(password: string, salt: string, storedHash: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(storedHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function claimInitialExecutivePassword(
  password: string,
  repo: AtelierRepository = db
): { ok: true } | { ok: false; status: number; error: string } {
  const status = getAuthStatus(repo);
  if (status.mode === 'env_passcode') {
    return {
      ok: false,
      status: 403,
      error: 'An environment passcode is already configured. Please sign in with it.',
    };
  }
  if (status.mode === 'claimed_password') {
    return {
      ok: false,
      status: 409,
      error: 'Admin password has already been claimed. Please sign in.',
    };
  }
  if (typeof password !== 'string' || password.trim().length < 8) {
    return {
      ok: false,
      status: 400,
      error: 'Choose an admin password with at least 8 characters.',
    };
  }

  const { salt, hash } = hashPasswordScrypt(password);
  const now = new Date().toISOString();
  repo.setExecutiveCredential({
    salt,
    hash,
    claimedAt: now,
    updatedAt: now,
  });
  return { ok: true };
}

export function verifyExecutivePasscode(
  password: string,
  clientKey: string,
  repo: AtelierRepository = db
): { ok: true } | { ok: false; status: number; error: string } {
  const now = Date.now();
  const attempt = failedAttempts.get(clientKey);
  if (attempt) {
    if (now - attempt.firstAttemptAt > LOCKOUT_WINDOW_MS) {
      failedAttempts.delete(clientKey);
    } else if (attempt.count >= MAX_FAILED_ATTEMPTS) {
      const minutesLeft = Math.max(1, Math.ceil((LOCKOUT_WINDOW_MS - (now - attempt.firstAttemptAt)) / 60_000));
      return {
        ok: false,
        status: 429,
        error: `Too many incorrect attempts. Try again in ${minutesLeft} minute(s).`,
      };
    }
  }

  if (typeof password !== 'string' || !password.length) {
    return { ok: false, status: 400, error: 'Enter the admin password.' };
  }

  const envPasscode = process.env.EXECUTIVE_ADMIN_PASSCODE?.trim();
  let matched = false;

  if (envPasscode) {
    matched = sha256Equal(password, envPasscode);
  } else {
    const cred = repo.getExecutiveCredential();
    if (!cred) {
      return {
        ok: false,
        status: 403,
        error: 'No admin password is set yet. Complete first-time setup first.',
      };
    }
    matched = verifyPasswordScrypt(password, cred.salt, cred.hash);
  }

  if (!matched) {
    const existing = failedAttempts.get(clientKey);
    if (!existing || now - existing.firstAttemptAt > LOCKOUT_WINDOW_MS) {
      failedAttempts.set(clientKey, { count: 1, firstAttemptAt: now });
    } else {
      existing.count += 1;
    }
    return { ok: false, status: 401, error: 'Incorrect admin password.' };
  }

  failedAttempts.delete(clientKey);
  return { ok: true };
}

export function changeExecutivePassword(
  currentPassword: string,
  newPassword: string,
  clientKey: string,
  repo: AtelierRepository = db
): { ok: true } | { ok: false; status: number; error: string } {
  const envPasscode = process.env.EXECUTIVE_ADMIN_PASSCODE?.trim();
  if (envPasscode) {
    return {
      ok: false,
      status: 400,
      error: 'Passcode is managed via environment settings. Update EXECUTIVE_ADMIN_PASSCODE there.',
    };
  }
  const verify = verifyExecutivePasscode(currentPassword, clientKey, repo);
  if (!verify.ok) return verify;
  if (typeof newPassword !== 'string' || newPassword.trim().length < 8) {
    return { ok: false, status: 400, error: 'New password must be at least 8 characters.' };
  }
  const existing = repo.getExecutiveCredential();
  const { salt, hash } = hashPasswordScrypt(newPassword);
  const now = new Date().toISOString();
  repo.setExecutiveCredential({
    salt,
    hash,
    claimedAt: existing?.claimedAt ?? now,
    updatedAt: now,
  });
  return { ok: true };
}

export function issueExecutiveSessionToken(): { token: string; expiresAt: string } {
  const exp = Date.now() + SESSION_TTL_MS;
  const payload = Buffer.from(
    JSON.stringify({ role: 'executive_admin', iat: Date.now(), exp, nonce: crypto.randomBytes(12).toString('hex') })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningKey()).update(payload).digest('base64url');
  return {
    token: `${payload}.${sig}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifyExecutiveSessionToken(token: string | undefined): boolean {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  if (!payload || !sig) return false;
  const expectedSig = crypto.createHmac('sha256', getSigningKey()).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
    };
    if (parsed.role !== 'executive_admin') return false;
    if (typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) return false;
    return true;
  } catch {
    return false;
  }
}

export function extractBearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return undefined;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : undefined;
}

export function requireExecutiveAuth(req: Request, res: Response, next: NextFunction) {
  const token = extractBearerToken(req);
  if (!verifyExecutiveSessionToken(token)) {
    return res.status(401).json({ error: 'Executive session expired or unauthorized. Please sign in.' });
  }
  next();
}

export function getClientRateLimitKey(req: Request): string {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  return String(ip);
}

export function resetExecutiveAuthRateLimits() {
  failedAttempts.clear();
}
