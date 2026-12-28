import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { getOrCreateStaffUser, type StaffProfile, type StaffRole } from '../db/users.ts';
import { verifyExecutiveSessionToken } from '../lib/admin-auth.ts';
import { adminAuth } from '../lib/firebase-admin.ts';

export interface AuthenticatedRequest extends Request {
  staffUser?: StaffProfile;
  authSource?: 'firebase' | 'executive_session';
}

function extractBearer(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token || null;
}

/**
 * Verifies a Firebase ID token or an /executive HMAC Bearer session token
 * and enforces that the caller holds one of the allowed staff roles.
 */
export function requireStaffRole(allowedRoles: StaffRole[]) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    const token = extractBearer(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }

    // 1. Check /executive owner session token (grants 'owner' role)
    if (verifyExecutiveSessionToken(token)) {
      if (!allowedRoles.includes('owner')) {
        res.status(403).json({ error: 'Insufficient permissions for this action.' });
        return;
      }
      req.authSource = 'executive_session';
      req.staffUser = {
        id: 0,
        uid: 'executive-owner',
        email: 'owner@al-noor.local',
        fullName: 'Atelier Owner',
        role: 'owner',
        isActive: true,
      };
      next();
      return;
    }

    // 2. Verify Firebase Auth ID token cryptographically
    try {
      const decoded = await adminAuth.verifyIdToken(token);
      const profile = await getOrCreateStaffUser({
        uid: decoded.uid,
        email: decoded.email ?? '',
        fullName: decoded.name ?? decoded.email ?? 'Staff User',
      });
      if (!profile.isActive || profile.role === 'pending') {
        const message =
          profile.role === 'pending'
            ? 'Your account is pending approval from the shop owner.'
            : 'Your staff account has been suspended.';
        res.status(403).json({ error: message });
        return;
      }
      const roleAllowed =
        allowedRoles.includes(profile.role) ||
        (profile.role === 'rep' && allowedRoles.includes('staff')) ||
        (profile.role === 'staff' && allowedRoles.includes('rep'));
      if (!roleAllowed) {
        res.status(403).json({ error: `Role '${profile.role}' cannot access this endpoint.` });
        return;
      }
      req.authSource = 'firebase';
      req.staffUser = profile;
      next();
    } catch {
      res.status(401).json({ error: 'Invalid or expired sign-in token.' });
    }
  };
}

/**
 * Optional staff authentication helper for routes that serve public clients after
 * verification while letting signed-in staff bypass extra client prompts.
 */
export async function tryVerifyStaffBearer(req: Request, allowedRoles: StaffRole[] = ['owner', 'rep', 'staff', 'fundi']): Promise<StaffProfile | null> {
  const token = extractBearer(req);
  if (!token) return null;

  if (verifyExecutiveSessionToken(token)) {
    if (!allowedRoles.includes('owner')) return null;
    return {
      id: 0,
      uid: 'executive-owner',
      email: 'owner@al-noor.local',
      fullName: 'Atelier Owner',
      role: 'owner',
      isActive: true,
    };
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    const profile = await getOrCreateStaffUser({
      uid: decoded.uid,
      email: decoded.email ?? '',
      fullName: decoded.name ?? decoded.email ?? 'Staff User',
    });
    const roleAllowed =
      allowedRoles.includes(profile.role) ||
      (profile.role === 'rep' && allowedRoles.includes('staff')) ||
      (profile.role === 'staff' && allowedRoles.includes('rep'));
    if (!profile.isActive || !roleAllowed) return null;
    return profile;
  } catch {
    return null;
  }
}

/**
 * Security headers compatible with AI Studio iframe preview (omits X-Frame-Options).
 */
export function securityHeadersMiddleware(_req: Request, res: Response, next: NextFunction) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}

/**
 * Strict Meta WhatsApp webhook HMAC-SHA256 verification.
 * When META_APP_SECRET is set, requests missing a valid X-Hub-Signature-256 are rejected (401).
 */
export function verifyMetaWebhookSignature(rawBody: Buffer | undefined, signatureHeader: string | undefined): {
  ok: boolean;
  reason?: string;
} {
  const appSecret = process.env.META_APP_SECRET?.trim();
  if (!appSecret) {
    if (process.env.NODE_ENV === 'production') {
      return { ok: false, reason: 'META_APP_SECRET is not configured in production.' };
    }
    return { ok: true };
  }
  if (!signatureHeader || !signatureHeader.startsWith('sha256=') || !rawBody) {
    return { ok: false, reason: 'Missing X-Hub-Signature-256 header.' };
  }

  const expectedHex = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const providedHex = signatureHeader.slice('sha256='.length).trim();

  const a = Buffer.from(expectedHex, 'hex');
  const b = Buffer.from(providedHex, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'Invalid webhook signature.' };
  }
  return { ok: true };
}

/**
 * Verifies the Cloud Scheduler CRON_SECRET Bearer token via timing-safe comparison.
 */
export function requireCronSecret(req: Request, res: Response, next: NextFunction): void {
  const expected = process.env.CRON_SECRET?.trim();
  if (!expected) {
    res.status(503).json({ error: 'CRON_SECRET is not configured on this server.' });
    return;
  }
  const provided = extractBearer(req);
  if (!provided) {
    res.status(401).json({ error: 'Missing Bearer CRON_SECRET token.' });
    return;
  }
  const hashA = crypto.createHash('sha256').update(provided).digest();
  const hashB = crypto.createHash('sha256').update(expected).digest();
  if (!crypto.timingSafeEqual(hashA, hashB)) {
    res.status(403).json({ error: 'Invalid CRON_SECRET token.' });
    return;
  }
  next();
}
