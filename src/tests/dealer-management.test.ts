import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'http';
import { createApp } from '../../server.ts';
import { db } from '../lib/db/repository.ts';
import { resetExecutiveAuthRateLimits } from '../lib/admin-auth.ts';
import {
  createWholesaleDealer,
  listWholesaleDealersSummary,
  setWholesaleDealerPassword,
  submitWholesaleRfq,
  updateWholesaleDealer,
  verifyDealerOtp,
  verifyDealerPassword,
} from '../lib/wholesale.ts';

let server: Server;
let baseUrl: string;
let adminToken: string;

beforeEach(async () => {
  delete process.env.EXECUTIVE_ADMIN_PASSCODE;
  db.reset();
  db.getShop().featureFlags.enableWholesaleCredit = true;
  resetExecutiveAuthRateLimits();
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 3000}`;
      resolve();
    });
  });

  const setupRes = await fetch(`${baseUrl}/api/executive/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'Owner-Vault-Password-2026' }),
  });
  const d = await setupRes.json();
  adminToken = d.token;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('Admin B2B Wholesale Dealer Management — Comprehensive 30-Test Suite', () => {
  // --- Security & Auth Boundary ---
  it('01. GET /api/executive/dealers rejects unauthenticated request with 401', async () => {
    const r = await fetch(`${baseUrl}/api/executive/dealers`);
    expect(r.status).toBe(401);
  });

  it('02. POST /api/executive/dealers rejects unauthenticated request with 401', async () => {
    const r = await fetch(`${baseUrl}/api/executive/dealers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Hacker', companyOrTown: 'X', phone: '0711000999', creditLimitKes: 999999 }),
    });
    expect(r.status).toBe(401);
  });

  it('03. PATCH /api/executive/dealers/:id rejects unauthenticated request with 401', async () => {
    const r = await fetch(`${baseUrl}/api/executive/dealers/u-b2b-1`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ creditLimitKes: 999999 }),
    });
    expect(r.status).toBe(401);
  });

  it('04. POST /api/executive/dealers/:id/reset-password rejects unauthenticated request with 401', async () => {
    const r = await fetch(`${baseUrl}/api/executive/dealers/u-b2b-1/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'HijackedPassword123' }),
    });
    expect(r.status).toBe(401);
  });

  it('05. Tampered bearer token rejected with 401 on dealer endpoints', async () => {
    const r = await fetch(`${baseUrl}/api/executive/dealers`, {
      headers: { Authorization: 'Bearer fake.token.sig' },
    });
    expect(r.status).toBe(401);
  });

  // --- Listing & Safe Serialization ---
  it('06. GET /api/executive/dealers returns seeded dealers and accurate totals', async () => {
    const r = await fetch(`${baseUrl}/api/executive/dealers`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(r.status).toBe(200);
    const data = await r.json();
    expect(data.totals.totalCount).toBe(2);
    expect(data.totals.activeCount).toBe(2);
    expect(data.totals.totalCreditLimitKes).toBeGreaterThan(0);
  });

  it('07. Dealer API responses never leak passwordHash or passwordSalt', async () => {
    const created = await fetch(`${baseUrl}/api/executive/dealers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        fullName: 'Amina Nakuru',
        companyOrTown: 'Rift Drapes — Nakuru',
        phone: '0712345601',
        creditLimitKes: 200000,
        accessMode: 'password',
        password: 'StrongDealerPassword!',
      }),
    });
    const text = await created.text();
    expect(created.status).toBe(201);
    expect(text).not.toContain('passwordHash');
    expect(text).not.toContain('passwordSalt');
    expect(text).not.toContain('StrongDealerPassword!');
  });

  // --- Creation & Input Validation ---
  it('08. Normalizes Kenyan 07... phone format on dealer creation', () => {
    const res = createWholesaleDealer(
      { fullName: 'Peter Omondi', companyOrTown: 'Lakefront — Kisumu', phone: '0722990011', creditLimitKes: 150000 },
      db
    );
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.dealer.phone).toBe('254722990011');
  });

  it('09. Normalizes Ugandan +256... phone format on dealer creation', () => {
    const res = createWholesaleDealer(
      { fullName: 'Musa Kato', companyOrTown: 'Kampala Curtains — Uganda', phone: '+256772554433', creditLimitKes: 400000 },
      db
    );
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.dealer.phone).toBe('256772554433');
  });

  it('10. Rejects invalid phone format with 400', () => {
    const res = createWholesaleDealer(
      { fullName: 'Bad Phone', companyOrTown: 'Town', phone: '12345', creditLimitKes: 100000 },
      db
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(400);
  });

  it('11. Rejects duplicate phone already registered to another user (409)', () => {
    const res = createWholesaleDealer(
      { fullName: 'Dup User', companyOrTown: 'Eastleigh', phone: '+256772112233', creditLimitKes: 100000 },
      db
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(409);
  });

  it('12. Rejects negative credit limit (400)', () => {
    const res = createWholesaleDealer(
      { fullName: 'Neg Credit', companyOrTown: 'Mombasa', phone: '0712000111', creditLimitKes: -5000 },
      db
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(400);
  });

  it('13. Rejects short dealer contact name or missing company/town (400)', () => {
    const r1 = createWholesaleDealer({ fullName: 'A', companyOrTown: 'Town', phone: '0712000112', creditLimitKes: 0 }, db);
    const r2 = createWholesaleDealer({ fullName: 'Valid Name', companyOrTown: '', phone: '0712000113', creditLimitKes: 0 }, db);
    expect(r1.ok).toBe(false);
    expect(r2.ok).toBe(false);
  });

  it('14. Password-only dealer creation requires 8+ character password', () => {
    const r1 = createWholesaleDealer(
      { fullName: 'Short Pass', companyOrTown: 'Eldoret', phone: '0712000114', creditLimitKes: 100000, accessMode: 'password' },
      db
    );
    const r2 = createWholesaleDealer(
      { fullName: 'Short Pass', companyOrTown: 'Eldoret', phone: '0712000114', creditLimitKes: 100000, accessMode: 'password', password: '123' },
      db
    );
    expect(r1.ok).toBe(false);
    expect(r2.ok).toBe(false);
  });

  it('15. Creating dealer pushes welcome WhatsApp notification without leaking password', () => {
    const before = db.listOutbox().length;
    createWholesaleDealer(
      {
        fullName: 'Zainab Coast',
        companyOrTown: 'Mombasa Homes',
        phone: '0712000115',
        creditLimitKes: 250000,
        accessMode: 'password',
        password: 'SecretValue99!',
      },
      db
    );
    const outbox = db.listOutbox();
    expect(outbox.length).toBe(before + 1);
    expect(outbox[0].message).toContain('Mombasa Homes');
    expect(outbox[0].message).not.toContain('SecretValue99!');
  });

  // --- Access Mode & Login Enforcement ---
  it('16. Password-only dealer can sign in with password and is blocked from SMS OTP (403)', () => {
    createWholesaleDealer(
      {
        fullName: 'Pwd Only',
        companyOrTown: 'Nyeri Interiors',
        phone: '0712000116',
        creditLimitKes: 120000,
        accessMode: 'password',
        password: 'NyeriPassword88',
      },
      db
    );
    const pwdOk = verifyDealerPassword('0712000116', 'NyeriPassword88', db);
    expect(pwdOk.ok).toBe(true);

    const otpBlocked = verifyDealerOtp('0712000116', '4820', db);
    expect(otpBlocked.ok).toBe(false);
    if (!otpBlocked.ok) expect(otpBlocked.status).toBe(403);
  });

  it('17. OTP-only dealer can sign in with OTP and is blocked from password login (403)', () => {
    createWholesaleDealer(
      {
        fullName: 'Otp Only',
        companyOrTown: 'Thika Curtains',
        phone: '0712000117',
        creditLimitKes: 120000,
        accessMode: 'otp',
      },
      db
    );
    expect(verifyDealerOtp('0712000117', '4820', db).ok).toBe(true);
    const pwdBlocked = verifyDealerPassword('0712000117', 'anything123', db);
    expect(pwdBlocked.ok).toBe(false);
    if (!pwdBlocked.ok) expect(pwdBlocked.status).toBe(403);
  });

  it('18. Wrong dealer password returns 401 and does not leak account existence', () => {
    createWholesaleDealer(
      {
        fullName: 'Test Dealer',
        companyOrTown: 'Meru',
        phone: '0712000118',
        creditLimitKes: 50000,
        accessMode: 'both',
        password: 'CorrectHorseBattery',
      },
      db
    );
    const wrong = verifyDealerPassword('0712000118', 'WrongPassword', db);
    const missing = verifyDealerPassword('0799999999', 'WrongPassword', db);
    expect(wrong.ok).toBe(false);
    expect(missing.ok).toBe(false);
    if (!wrong.ok && !missing.ok) {
      expect(wrong.status).toBe(401);
      expect(missing.status).toBe(401);
      expect(wrong.message).toBe(missing.message);
    }
  });

  it('19. Admin resetting password on OTP-only dealer automatically upgrades mode to both', () => {
    const created = createWholesaleDealer(
      { fullName: 'Upgrade Me', companyOrTown: 'Machakos', phone: '0712000119', creditLimitKes: 80000, accessMode: 'otp' },
      db
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const reset = setWholesaleDealerPassword(created.dealer.id, 'NewSecurePass99', db);
    expect(reset.ok).toBe(true);
    if (reset.ok) {
      expect(reset.dealer.accessMode).toBe('both');
      expect(reset.dealer.hasPassword).toBe(true);
    }
    expect(verifyDealerPassword('0712000119', 'NewSecurePass99', db).ok).toBe(true);
    expect(verifyDealerOtp('0712000119', '4820', db).ok).toBe(true);
  });

  it('20. Cannot switch dealer to password-only mode if no password is set yet (400)', () => {
    const created = createWholesaleDealer(
      { fullName: 'No Pwd Yet', companyOrTown: 'Malindi', phone: '0712000120', creditLimitKes: 90000, accessMode: 'otp' },
      db
    );
    if (!created.ok) return;
    const upd = updateWholesaleDealer(created.dealer.id, { accessMode: 'password' }, db);
    expect(upd.ok).toBe(false);
    if (!upd.ok) expect(upd.status).toBe(400);
  });

  // --- Editing, Credit Adjustments & Suspension ---
  it('21. Updating dealer credit limit & recording offline RTGS repayment updates remaining credit accurately', () => {
    const upd = updateWholesaleDealer('u-b2b-1', { creditLimitKes: 500000, creditUsedKes: 50000 }, db);
    expect(upd.ok).toBe(true);
    if (upd.ok) {
      expect(upd.dealer.creditLimitKes).toBe(500000);
      expect(upd.dealer.creditUsedKes).toBe(50000);
      expect(upd.dealer.remainingCreditKes).toBe(450000);
    }
  });

  it('22. Rejects updating dealer phone to a number owned by another user (409)', () => {
    const upd = updateWholesaleDealer('u-b2b-1', { phone: '254722884100' }, db);
    expect(upd.ok).toBe(false);
    if (!upd.ok) expect(upd.status).toBe(409);
  });

  it('23. Suspending dealer immediately blocks OTP login, password login, and RFQ submission', async () => {
    const created = createWholesaleDealer(
      {
        fullName: 'Suspend Test',
        companyOrTown: 'Kitale',
        phone: '0712000123',
        creditLimitKes: 300000,
        accessMode: 'both',
        password: 'SuspendPassword1!',
      },
      db
    );
    if (!created.ok) return;

    updateWholesaleDealer(created.dealer.id, { isActive: false }, db);

    const otpRes = verifyDealerOtp('0712000123', '4820', db);
    const pwdRes = verifyDealerPassword('0712000123', 'SuspendPassword1!', db);
    const rfqRes = await submitWholesaleRfq(
      {
        dealerUserId: created.dealer.id,
        lines: [{ fabricId: 'fab-trk-104', rollsCount: 2, metersPerRoll: 30 }],
        carrierHub: 'Easy Coach - Kisumu',
        paymentMethod: 'credit_14d',
      },
      db
    );

    expect(otpRes.ok).toBe(false);
    expect(pwdRes.ok).toBe(false);
    expect(rfqRes.ok).toBe(false);
    if (!otpRes.ok) expect(otpRes.status).toBe(403);
    if (!pwdRes.ok) expect(pwdRes.status).toBe(403);
    if (!rfqRes.ok) expect(rfqRes.code).toBe('DEALER_SUSPENDED');
  });

  it('24. Reactivating a suspended dealer restores login and RFQ capability immediately', async () => {
    updateWholesaleDealer('u-b2b-1', { isActive: false }, db);
    expect(verifyDealerOtp('+256772112233', '4820', db).ok).toBe(false);
    updateWholesaleDealer('u-b2b-1', { isActive: true }, db);
    expect(verifyDealerOtp('+256772112233', '4820', db).ok).toBe(true);
  });

  it('25. Unknown dealer ID returns 404 on PATCH and reset-password', async () => {
    const p1 = await fetch(`${baseUrl}/api/executive/dealers/no-such-id`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ fullName: 'Ghost' }),
    });
    const p2 = await fetch(`${baseUrl}/api/executive/dealers/no-such-id/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ password: 'GhostPassword123' }),
    });
    expect(p1.status).toBe(404);
    expect(p2.status).toBe(404);
  });

  // --- Full Live HTTP End-to-End Flow ---
  it('26. End-to-End: Admin creates dealer -> Dealer logs in via /api/wholesale/login -> Places RFQ -> Exceeds credit -> Admin raises credit -> RFQ succeeds', async () => {
    // 1. Admin creates dealer with 20,000 KES credit limit
    const createRes = await fetch(`${baseUrl}/api/executive/dealers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        fullName: 'Samuel Kiptoo',
        companyOrTown: 'Rift Valley Drapes — Nakuru',
        phone: '+254712345699',
        creditLimitKes: 20000,
        accessMode: 'password',
        password: 'RiftPassword2026!',
      }),
    });
    expect(createRes.status).toBe(201);
    const { dealer } = await createRes.json();

    // 2. Dealer logs in via public /api/wholesale/login
    const loginRes = await fetch(`${baseUrl}/api/wholesale/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '+254712345699', password: 'RiftPassword2026!' }),
    });
    expect(loginRes.status).toBe(200);
    const loginData = await loginRes.json();
    expect(loginData.dealer.id).toBe(dealer.id);
    expect(typeof loginData.dealerToken).toBe('string');
    expect(loginData.fabrics.length).toBeGreaterThan(0);

    const dealerAuthHeader = { Authorization: `Bearer ${loginData.dealerToken}` };

    // 2b. Unauthenticated RFQ rejected with 401
    const rfqUnauth = await fetch(`${baseUrl}/api/wholesale/rfq`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dealerUserId: dealer.id,
        lines: [{ fabricId: 'fab-trk-104', rollsCount: 1, metersPerRoll: 30 }],
        carrierHub: 'Guardian Angel - Eldoret',
        paymentMethod: 'credit_14d',
      }),
    });
    expect(rfqUnauth.status).toBe(401);

    // 2c. Cross-dealer impersonation rejected with 403
    const rfqImpersonate = await fetch(`${baseUrl}/api/wholesale/rfq`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...dealerAuthHeader },
      body: JSON.stringify({
        dealerUserId: 'u-b2b-1',
        lines: [{ fabricId: 'fab-trk-104', rollsCount: 1, metersPerRoll: 30 }],
        carrierHub: 'Guardian Angel - Eldoret',
        paymentMethod: 'credit_14d',
      }),
    });
    expect(rfqImpersonate.status).toBe(403);

    // 3. RFQ for 1 roll of TRK-104 (1 * 30 * 1120 = 33,600) exceeds 20,000 limit -> rejected
    const rfqFail = await fetch(`${baseUrl}/api/wholesale/rfq`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...dealerAuthHeader },
      body: JSON.stringify({
        dealerUserId: dealer.id,
        lines: [{ fabricId: 'fab-trk-104', rollsCount: 1, metersPerRoll: 30 }],
        carrierHub: 'Guardian Angel - Eldoret',
        paymentMethod: 'credit_14d',
      }),
    });
    expect(rfqFail.status).toBe(400);
    const failJson = await rfqFail.json();
    expect(failJson.code).toBe('CREDIT_LIMIT_EXCEEDED');

    // 4. Admin raises credit limit to 60,000
    const raiseRes = await fetch(`${baseUrl}/api/executive/dealers/${dealer.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ creditLimitKes: 60000 }),
    });
    expect(raiseRes.status).toBe(200);

    // 5. Same RFQ now succeeds!
    const rfqOk = await fetch(`${baseUrl}/api/wholesale/rfq`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...dealerAuthHeader },
      body: JSON.stringify({
        dealerUserId: dealer.id,
        lines: [{ fabricId: 'fab-trk-104', rollsCount: 1, metersPerRoll: 30 }],
        carrierHub: 'Guardian Angel - Eldoret',
        paymentMethod: 'credit_14d',
      }),
    });
    expect(rfqOk.status).toBe(201);
    const okJson = await rfqOk.json();
    expect(okJson.order.orderCode).toMatch(/^#ORD-\d+$/);

    // 6. Admin dealers summary reflects new orderCount & creditUsed
    const summary = listWholesaleDealersSummary(db);
    const updated = summary.dealers.find((d) => d.id === dealer.id)!;
    expect(updated.orderCount).toBe(1);
    expect(updated.creditUsedKes).toBe(okJson.order.totalAgreedKes);
  });

  it('27. Executive Daily Summary B2B credit stats immediately reflect newly added dealers & repayments', async () => {
    const before = listWholesaleDealersSummary(db).totals.totalCreditLimitKes;
    createWholesaleDealer(
      { fullName: 'Credit Add', companyOrTown: 'Nanyuki', phone: '0712000127', creditLimitKes: 175000 },
      db
    );
    const after = listWholesaleDealersSummary(db).totals.totalCreditLimitKes;
    expect(after).toBe(before + 175000);
  });

  it('28. POST /api/wholesale/otp returns 403 for password-only dealer over HTTP', async () => {
    createWholesaleDealer(
      {
        fullName: 'HTTP Pwd Only',
        companyOrTown: 'Garissa',
        phone: '0712000128',
        creditLimitKes: 60000,
        accessMode: 'password',
        password: 'GarissaPassword99',
      },
      db
    );
    const res = await fetch(`${baseUrl}/api/wholesale/otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '0712000128', otpCode: '4820' }),
    });
    expect(res.status).toBe(403);
  });

  it('29. POST /api/wholesale/login enforces brute-force lockout (429) after 6 failed attempts', async () => {
    createWholesaleDealer(
      {
        fullName: 'Lock Test',
        companyOrTown: 'Naivasha',
        phone: '0712000129',
        creditLimitKes: 60000,
        accessMode: 'password',
        password: 'ValidPassword123',
      },
      db
    );
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${baseUrl}/api/wholesale/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '0712000129', password: 'WrongPassword' }),
      });
      expect(r.status).toBe(401);
    }
    const locked = await fetch(`${baseUrl}/api/wholesale/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '0712000129', password: 'ValidPassword123' }),
    });
    expect(locked.status).toBe(429);
  });

  it('30. Resetting password immediately invalidates the dealer’s previous password', () => {
    const created = createWholesaleDealer(
      {
        fullName: 'Rotate Test',
        companyOrTown: 'Kericho',
        phone: '0712000130',
        creditLimitKes: 80000,
        accessMode: 'password',
        password: 'OldPassword123!',
      },
      db
    );
    if (!created.ok) return;
    expect(verifyDealerPassword('0712000130', 'OldPassword123!', db).ok).toBe(true);
    setWholesaleDealerPassword(created.dealer.id, 'NewRotatedPass456!', db);
    expect(verifyDealerPassword('0712000130', 'OldPassword123!', db).ok).toBe(false);
    expect(verifyDealerPassword('0712000130', 'NewRotatedPass456!', db).ok).toBe(true);
  });
});
