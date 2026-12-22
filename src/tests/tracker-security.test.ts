import http from 'http';
import type { AddressInfo } from 'net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.ts';
import { resetExecutiveAuthRateLimits } from '../lib/admin-auth.ts';
import { db } from '../lib/db/repository.ts';

let server: http.Server;
let baseUrl: string;

beforeAll(async () => {
  db.reset();
  const app = await createApp();
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

beforeEach(() => {
  resetExecutiveAuthRateLimits();
});

describe('Client Order Tracker Privacy & Verification Lockdown', () => {
  it('blocks sequential order code enumeration (ORD-8821 / ORD-8822 return 404)', async () => {
    const r1 = await fetch(`${baseUrl}/api/orders/track/ORD-8821`);
    expect(r1.status).toBe(404);

    const r2 = await fetch(`${baseUrl}/api/orders/track/ORD-8822`);
    expect(r2.status).toBe(404);
  });

  it('requires phone last-4 verification and leaks no PII before verification', async () => {
    const res = await fetch(`${baseUrl}/api/orders/track/kilimani-8821`);
    expect(res.status).toBe(200);
    const data = await res.json();

    expect(data.verified).toBe(false);
    expect(data.requiresPhoneVerification).toBe(true);
    expect(data.orderCode).toBe('#ORD-8821');
    expect(data.order).toBeUndefined();
    expect(JSON.stringify(data)).not.toContain('Amina');
    expect(JSON.stringify(data)).not.toContain('254722109876');
    expect(JSON.stringify(data)).not.toContain('Chaka Rd');
    expect(data.shop.pricingRules).toBeUndefined();
  });

  it('rejects wrong last-4 digits and locks out after 5 failed attempts', async () => {
    for (let i = 0; i < 5; i++) {
      const bad = await fetch(`${baseUrl}/api/orders/track/kilimani-8821/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ last4: '0000' }),
      });
      expect(bad.status).toBe(401);
    }

    const locked = await fetch(`${baseUrl}/api/orders/track/kilimani-8821/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ last4: '9876' }),
    });
    expect(locked.status).toBe(429);
  });

  it('unlocks sanitized order details with correct last-4 and scopes token strictly to that order', async () => {
    const verifyRes = await fetch(`${baseUrl}/api/orders/track/kilimani-8821/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ last4: '9876' }),
    });
    expect(verifyRes.status).toBe(200);
    const verified = await verifyRes.json();

    expect(verified.ok).toBe(true);
    expect(verified.verified).toBe(true);
    expect(typeof verified.trackerToken).toBe('string');
    expect(verified.order.customerName).toBe('Amina Hassan');
    expect(verified.order.customerPhone).toBe('');
    expect(verified.order.customerPhoneMasked).toContain('9876');
    expect(JSON.stringify(verified.order)).not.toContain('254722109876');
    expect(verified.order.leadId).toBeUndefined();
    expect(verified.order.sourceChannel).toBeUndefined();

    // Subsequent fetch with Bearer trackerToken succeeds
    const authedGet = await fetch(`${baseUrl}/api/orders/track/kilimani-8821`, {
      headers: { Authorization: `Bearer ${verified.trackerToken}` },
    });
    expect(authedGet.status).toBe(200);
    const authedData = await authedGet.json();
    expect(authedData.verified).toBe(true);
    expect(authedData.order.orderCode).toBe('#ORD-8821');

    // Token issued for kilimani-8821 cannot unlock mombasa-8819
    const crossOrder = await fetch(`${baseUrl}/api/orders/track/mombasa-8819`, {
      headers: { Authorization: `Bearer ${verified.trackerToken}` },
    });
    expect(crossOrder.status).toBe(200);
    const crossData = await crossOrder.json();
    expect(crossData.verified).toBe(false);
    expect(crossData.requiresPhoneVerification).toBe(true);
    expect(crossData.order).toBeUndefined();
  });
});
