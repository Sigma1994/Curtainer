import crypto from 'node:crypto';
import http from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../server.ts';
import { db } from '../lib/db/repository.ts';
import { buildOptimizedCloudinaryUrl, validateSafeHttpsImageUrl } from '../lib/media/cloudinary.ts';
import { verifyMetaWebhookSignature } from '../middleware/auth.ts';

describe('Production hardening, RBAC, webhooks & Cloudinary safeguards', () => {
  let server: http.Server;
  let baseUrl: string;
  const origCronSecret = process.env.CRON_SECRET;
  const origMetaSecret = process.env.META_APP_SECRET;

  beforeAll(async () => {
    db.reset(new Date('2026-06-15T10:00:00+03:00'));
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterEach(() => {
    if (origCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = origCronSecret;
    if (origMetaSecret === undefined) delete process.env.META_APP_SECRET;
    else process.env.META_APP_SECRET = origMetaSecret;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  });

  it('rejects unauthenticated requests to protected internal routes with 401', async () => {
    const checks: Array<[string, string]> = [
      ['GET', '/api/admin/overview'],
      ['GET', '/api/admin/backup-export'],
      ['GET', '/api/admin/telemetry'],
      ['GET', '/api/orders'],
      ['GET', '/api/leads'],
      ['POST', '/api/media/upload'],
      ['POST', '/api/whatsapp/admin-command'],
      ['GET', '/api/admin/staff'],
      ['PATCH', '/api/shop/settings'],
      ['POST', '/api/fabrics'],
      ['GET', '/api/fabrics?all=true'],
    ];
    for (const [method, path] of checks) {
      const res = await fetch(`${baseUrl}${path}`, { method });
      expect(res.status, `${method} ${path} should return 401`).toBe(401);
    }

    // Disabled optional modules return 404 by default
    const fundiDisabled = await fetch(`${baseUrl}/api/fundi/TKT-101`);
    expect(fundiDisabled.status).toBe(404);
    const staffDisabled = await fetch(`${baseUrl}/api/staff/leads`);
    expect(staffDisabled.status).toBe(404);

    // When Fundi is enabled, unauthenticated requests must return 401
    db.getShop().featureFlags.enableFundiWorkbench = true;
    const fundiEnabledNoAuth = await fetch(`${baseUrl}/api/fundi/TKT-101`);
    expect(fundiEnabledNoAuth.status).toBe(401);
    db.getShop().featureFlags.enableFundiWorkbench = false;
  });

  it('returns iframe-safe security headers and live integration status on /api/health', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBeNull();
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(typeof json.postgresConfigured).toBe('boolean');
    expect(typeof json.cloudinaryConfigured).toBe('boolean');
    expect(typeof json.whatsappLiveConfigured).toBe('boolean');
  });

  it('protects POST /api/internal/daily-summary/run with CRON_SECRET', async () => {
    delete process.env.CRON_SECRET;
    const unconfigured = await fetch(`${baseUrl}/api/internal/daily-summary/run`, { method: 'POST' });
    expect([401, 403, 503]).toContain(unconfigured.status);

    process.env.CRON_SECRET = 'test-cron-secret-2026';
    const missing = await fetch(`${baseUrl}/api/internal/daily-summary/run`, { method: 'POST' });
    expect([401, 403]).toContain(missing.status);

    const wrong = await fetch(`${baseUrl}/api/internal/daily-summary/run`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-secret' },
    });
    expect([401, 403]).toContain(wrong.status);

    const valid = await fetch(`${baseUrl}/api/internal/daily-summary/run`, {
      method: 'POST',
      headers: { Authorization: 'Bearer test-cron-secret-2026' },
    });
    expect([200, 201]).toContain(valid.status);
  });

  it('verifies Meta WhatsApp webhook HMAC-SHA256 signatures strictly when META_APP_SECRET is set', () => {
    process.env.META_APP_SECRET = 'meta-webhook-secret-xyz';
    const rawBody = Buffer.from(JSON.stringify({ object: 'whatsapp_business_account' }));
    const expectedSig = `sha256=${crypto.createHmac('sha256', 'meta-webhook-secret-xyz').update(rawBody).digest('hex')}`;

    expect(verifyMetaWebhookSignature(rawBody, expectedSig).ok).toBe(true);
    expect(verifyMetaWebhookSignature(rawBody, 'sha256=0000').ok).toBe(false);
    expect(verifyMetaWebhookSignature(rawBody, undefined).ok).toBe(false);
    expect(verifyMetaWebhookSignature(Buffer.from('tampered'), expectedSig).ok).toBe(false);
  });

  it('blocks unsafe image URLs and optimizes Cloudinary HTTPS delivery URLs', () => {
    const blocked = [
      'http://res.cloudinary.com/demo/image/upload/sample.jpg',
      'https://localhost:3000/secret.png',
      'https://127.0.0.1/admin.png',
      'https://169.254.169.254/latest/meta-data/',
      'javascript:alert(1)',
    ];
    for (const url of blocked) {
      expect(validateSafeHttpsImageUrl(url).ok, `${url} should be blocked`).toBe(false);
    }

    const validUrl = 'https://res.cloudinary.com/demo/image/upload/v1234/al-noor/curtain.jpg';
    const ok = validateSafeHttpsImageUrl(validUrl);
    expect(ok.ok).toBe(true);
    expect(buildOptimizedCloudinaryUrl(validUrl)).toContain('/upload/f_auto,q_auto,w_1200,c_limit/');
  });
});
