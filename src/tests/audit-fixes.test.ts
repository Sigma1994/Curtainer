import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'http';
import { createApp } from '../../server.ts';
import { resetExecutiveAuthRateLimits } from '../lib/admin-auth.ts';
import { runExecutiveInquiry } from '../lib/ai/executive-inquiry.ts';
import { handleWhatsAppAdminMessage } from '../lib/ai/whatsapp-admin-router.ts';
import { calculateSingleWindow, type ShopPricingRules, type WindowSpecInput } from '../lib/curtain-math.ts';
import { db } from '../lib/db/repository.ts';
import { computeMarketingAttribution } from '../lib/leads.ts';
import {
  calculateWholesaleCart,
  issueDealerOtp,
  resetDealerOtpStore,
  submitWholesaleRfq,
  verifyDealerOtp,
} from '../lib/wholesale.ts';

const RULES: ShopPricingRules = {
  sheerPricePerM: 750,
  blackoutLiningPerM: 650,
  tailoringPerM: 350,
  doubleRodPerM: 1200,
  ceilingTrackPerM: 1400,
  motorizedRailPerM: 8500,
  installationBaseKes: 0,
};

function makeWin(overrides: Partial<WindowSpecInput> = {}): WindowSpecInput {
  return {
    id: 'audit-w1',
    label: 'Audit Test Window',
    fabricId: 'fab-trk-104',
    fabricSku: 'TRK-104',
    rollWidthCm: 280,
    retailPriceKes: 1850,
    widthCm: 300,
    heightCm: 240,
    fullness: 2.5,
    pleatStyle: 'ripple_wave',
    hardwareType: 'ceiling_track',
    includeSheer: true,
    includeBlackoutLining: false,
    ...overrides,
  };
}

let server: Server;
let baseUrl: string;
const origEnv = { ...process.env };

beforeEach(async () => {
  db.reset(new Date('2026-06-15T10:00:00+03:00'));
  resetExecutiveAuthRateLimits();
  resetDealerOtpStore();
  delete process.env.DARAJA_WEBHOOK_SECRET;
  delete process.env.DARAJA_CONSUMER_KEY;
  delete process.env.DARAJA_CONSUMER_SECRET;
  delete process.env.DARAJA_SHORTCODE;
  delete process.env.DARAJA_PASSKEY;
  delete process.env.AFRICASTALKING_USERNAME;
  process.env.NODE_ENV = 'test';

  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 3000}`;
      resolve();
    });
  });
});

afterEach(async () => {
  process.env = { ...origEnv };
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('Surgical Audit Fixes, Security Hardening & Accounting Suite', () => {
  it('1. Curtain Math: IEEE-754 epsilon prevents 4th phantom panel on 210x240cm 140cm linen (8.5m)', () => {
    const res = calculateSingleWindow(
      makeWin({ widthCm: 210, heightCm: 240, fullness: 2.0, rollWidthCm: 140, includeSheer: false }),
      RULES
    );
    expect(res.calculationMode).toBe('narrow_vertical_drops');
    expect(res.mainMeters).toBe(8.5);
  });

  it('2. Curtain Math: Double-height villa (350x440cm, 2.5x) computes 4 vertical sheer drops (19.0m)', () => {
    const res = calculateSingleWindow(
      makeWin({ widthCm: 350, heightCm: 440, fullness: 2.5, rollWidthCm: 280, includeSheer: true }),
      RULES
    );
    expect(res.sheerMeters).toBe(19.0);

    // Narrow 140cm sheer roll on standard height also switches to vertical drops
    const narrowSheer = calculateSingleWindow(
      makeWin({ widthCm: 210, heightCm: 240, fullness: 2.0, rollWidthCm: 280, sheerRollWidthCm: 140, includeSheer: true }),
      RULES
    );
    expect(narrowSheer.sheerMeters).toBe(8.5);
  });

  it('3. Wholesale Math: BLD-601 (25m roll, 23.0m available) succeeds on 1-roll order without 30m hardcoding', async () => {
    const cart = calculateWholesaleCart([{ fabricId: 'fab-bld-601', rollsCount: 1 }], db);
    expect(cart.items[0].totalMeters).toBe(23.0);
    expect(cart.items[0].metersPerRoll).toBe(23.0);

    const rfq = await submitWholesaleRfq(
      {
        dealerUserId: 'u-b2b-2',
        lines: [{ fabricId: 'fab-bld-601', rollsCount: 1 }],
        carrierHub: 'Tahmeed Coach - Mombasa',
        paymentMethod: 'rtgs',
      },
      db
    );
    expect(rfq.ok).toBe(true);
    if (rfq.ok) {
      expect(rfq.order.totalAgreedKes).toBe(23 * 1450);
    }
  });

  it('4. Attribution: separates actualMpesaCollectedKes strictly from Order Book (verifiedRevenueKes)', async () => {
    const rows = computeMarketingAttribution(db);
    const direct = rows.find((r) => r.channel === 'direct')!;
    const google = rows.find((r) => r.channel === 'google')!;
    const tiktok = rows.find((r) => r.channel === 'tiktok')!;

    expect(direct.verifiedRevenueKes).toBe(306000);
    expect(direct.actualMpesaCollectedKes).toBe(0);
    expect(google.actualMpesaCollectedKes).toBe(75000);
    expect(tiktok.actualMpesaCollectedKes).toBe(25000);

    const botReply = await handleWhatsAppAdminMessage({
      senderPhone: '+254722884100',
      text: 'Which marketing channel brings the most money?',
      simulateFault: 'timeout',
    });
    expect(botReply.replyText).toContain('Actual M-Pesa: Google Search (KES 75,000');
    expect(botReply.replyText).toContain('Order Book (incl. RTGS & 14d credit): Walk-In / Direct');
  });

  it('5. Wholesale Security: rejects hardcoded 4820/1234 in production, accepts dynamic 6-digit OTP once, and locks out after 5 bad tries', () => {
    process.env.NODE_ENV = 'production';
    expect(verifyDealerOtp('+256772112233', '4820', db).ok).toBe(false);
    expect(verifyDealerOtp('+256772112233', '1234', db).ok).toBe(false);

    const issued = issueDealerOtp('+256772112233');
    expect(issued.code).toMatch(/^\d{6}$/);

    // Wrong code fails cleanly
    const bad = verifyDealerOtp('+256772112233', '000000', db);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.status).toBe(401);

    // Correct code succeeds once
    const good = verifyDealerOtp('+256772112233', issued.code, db);
    expect(good.ok).toBe(true);

    // Replay of consumed OTP rejected
    expect(verifyDealerOtp('+256772112233', issued.code, db).ok).toBe(false);

    // Lockout after 5 failed attempts
    issueDealerOtp('+256772112233');
    for (let i = 0; i < 4; i++) {
      expect(verifyDealerOtp('+256772112233', '999999', db).status).toBe(401);
    }
    const fifth = verifyDealerOtp('+256772112233', '999999', db);
    expect(fifth.ok).toBe(false);
    if (!fifth.ok) expect(fifth.status).toBe(429);
  });

  it('6. Wholesale HTTP Auth: /api/wholesale/rfq enforces 401 missing token and 403 cross-dealer impersonation', async () => {
    const otpLogin = await fetch(`${baseUrl}/api/wholesale/otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '+256772112233', otpCode: '4820' }),
    });
    expect(otpLogin.status).toBe(200);
    const { dealerToken } = await otpLogin.json();
    expect(typeof dealerToken).toBe('string');

    const noAuth = await fetch(`${baseUrl}/api/wholesale/rfq`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dealerUserId: 'u-b2b-1',
        lines: [{ fabricId: 'fab-bld-601', rollsCount: 1 }],
        carrierHub: 'Kampala Coaches - Uganda',
        paymentMethod: 'rtgs',
      }),
    });
    expect(noAuth.status).toBe(401);

    const crossDealer = await fetch(`${baseUrl}/api/wholesale/rfq`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dealerToken}` },
      body: JSON.stringify({
        dealerUserId: 'u-b2b-2',
        lines: [{ fabricId: 'fab-bld-601', rollsCount: 1 }],
        carrierHub: 'Kampala Coaches - Uganda',
        paymentMethod: 'rtgs',
      }),
    });
    expect(crossDealer.status).toBe(403);

    const valid = await fetch(`${baseUrl}/api/wholesale/rfq`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dealerToken}` },
      body: JSON.stringify({
        dealerUserId: 'u-b2b-1',
        lines: [{ fabricId: 'fab-bld-601', rollsCount: 1 }],
        carrierHub: 'Kampala Coaches - Uganda',
        paymentMethod: 'rtgs',
      }),
    });
    expect(valid.status).toBe(201);
  });

  it('7. M-Pesa Webhook Security: enforces DARAJA_WEBHOOK_SECRET and blocks unauthenticated production C2B/callback', async () => {
    process.env.DARAJA_WEBHOOK_SECRET = 'super-secret-daraja-hook';
    const badCallback = await fetch(`${baseUrl}/api/mpesa/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-daraja-webhook-secret': 'wrong' },
      body: JSON.stringify({ eventId: 'evt-bad-1', checkoutRequestId: 'ws_missing', resultCode: 0 }),
    });
    expect(badCallback.status).toBe(401);

    const badC2b = await fetch(`${baseUrl}/api/mpesa/c2b`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventId: 'c2b-bad-1',
        accountReference: 'QT4092',
        mpesaReceipt: 'UAX12345',
        phone: '0712345678',
        amountKes: 1000,
      }),
    });
    expect(badC2b.status).toBe(401);

    // Without secret configured in production -> 503 block
    delete process.env.DARAJA_WEBHOOK_SECRET;
    process.env.NODE_ENV = 'production';
    const prodC2b = await fetch(`${baseUrl}/api/mpesa/c2b`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventId: 'c2b-prod-1',
        accountReference: 'QT4092',
        mpesaReceipt: 'UAX99999',
        phone: '0712345678',
        amountKes: 1000,
      }),
    });
    expect(prodC2b.status).toBe(503);

    const prodCallback = await fetch(`${baseUrl}/api/mpesa/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId: 'stk-prod-1', checkoutRequestId: 'ws_missing', resultCode: 0 }),
    });
    expect(prodCallback.status).toBe(503);
  });

  it('8. Executive Inquiry: treats placeholder MY_GEMINI_API_KEY as unconfigured and returns verified_live_ledger', async () => {
    process.env.GEMINI_API_KEY = 'MY_GEMINI_API_KEY';
    const res = await runExecutiveInquiry('Which channel brings the most actual M-Pesa?', { repo: db });
    expect(res.engine).toBe('verified_live_ledger');
    expect(res.answer).toContain('Google Search');
  });
});
