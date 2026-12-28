import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import type { Server } from 'http';
import { createApp } from '../../server.ts';
import { db } from '../lib/db/repository.ts';
import {
  claimInitialExecutivePassword,
  getAuthStatus,
  resetExecutiveAuthRateLimits,
  verifyExecutivePasscode,
} from '../lib/admin-auth.ts';
import {
  buildExecutiveDailySummary,
  checkAndRunScheduledDailySummary,
  dispatchDailySummaryToWhatsApp,
} from '../lib/daily-summary.ts';
import { runExecutiveInquiry } from '../lib/ai/executive-inquiry.ts';

let server: Server;
let baseUrl: string;
const origEnvPasscode = process.env.EXECUTIVE_ADMIN_PASSCODE;

beforeEach(async () => {
  delete process.env.EXECUTIVE_ADMIN_PASSCODE;
  db.reset();
  resetExecutiveAuthRateLimits();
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
  if (origEnvPasscode !== undefined) {
    process.env.EXECUTIVE_ADMIN_PASSCODE = origEnvPasscode;
  } else {
    delete process.env.EXECUTIVE_ADMIN_PASSCODE;
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('Executive Daily Summary & Hidden Password-Protected Vault', () => {
  it('1. Rejects unauthenticated access to all protected /api/executive/* endpoints', async () => {
    const r1 = await fetch(`${baseUrl}/api/executive/summary`);
    const r2 = await fetch(`${baseUrl}/api/executive/config`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const r3 = await fetch(`${baseUrl}/api/executive/send-now`, { method: 'POST' });
    const r4 = await fetch(`${baseUrl}/api/executive/inquiry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'sales?' }),
    });
    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r3.status).toBe(401);
    expect(r4.status).toBe(401);
  });

  it('2. Supports first-run password claim once, locks setup, and verifies login', async () => {
    expect(getAuthStatus(db).mode).toBe('needs_setup');

    const weak = claimInitialExecutivePassword('short', db);
    expect(weak.ok).toBe(false);

    const setupRes = await fetch(`${baseUrl}/api/executive/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'Atelier-Owner-2026!' }),
    });
    expect(setupRes.status).toBe(201);
    const setupData = await setupRes.json();
    expect(typeof setupData.token).toBe('string');

    // Second claim must be rejected (409)
    const secondClaim = await fetch(`${baseUrl}/api/executive/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'Another-Password-99' }),
    });
    expect(secondClaim.status).toBe(409);

    // Wrong password rejected (401)
    const badLogin = await fetch(`${baseUrl}/api/executive/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong-password' }),
    });
    expect(badLogin.status).toBe(401);

    // Correct password succeeds and unlocks summary
    const goodLogin = await fetch(`${baseUrl}/api/executive/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'Atelier-Owner-2026!' }),
    });
    expect(goodLogin.status).toBe(200);
    const { token } = await goodLogin.json();

    const summaryRes = await fetch(`${baseUrl}/api/executive/summary`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(summaryRes.status).toBe(200);
    const body = await summaryRes.json();
    expect(body.summary.revenue.completedMpesaKes).toBe(101000);
    expect(body.summary.whatsappFormattedText).toContain('Daily Executive Summary');
  });

  it('3. Environment passcode overrides claimed password and enforces brute-force lockout', () => {
    claimInitialExecutivePassword('Claimed-Pass-123!', db);
    process.env.EXECUTIVE_ADMIN_PASSCODE = 'Env-Override-Pass!';
    expect(getAuthStatus(db).mode).toBe('env_passcode');
    expect(verifyExecutivePasscode('Claimed-Pass-123!', 'ip-a', db).ok).toBe(false);
    expect(verifyExecutivePasscode('Env-Override-Pass!', 'ip-a', db).ok).toBe(true);

    // 5 failed attempts trigger 429 lockout
    for (let i = 0; i < 5; i++) {
      verifyExecutivePasscode('nope', 'ip-lock', db);
    }
    const locked = verifyExecutivePasscode('Env-Override-Pass!', 'ip-lock', db);
    expect(locked.ok).toBe(false);
    if (!locked.ok) expect(locked.status).toBe(429);
  });

  it('4. Customizing sections, thresholds, and recipients updates live summary and WhatsApp text', async () => {
    const setupRes = await fetch(`${baseUrl}/api/executive/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'Strong-Password-42' }),
    });
    const { token } = await setupRes.json();

    const patchRes = await fetch(`${baseUrl}/api/executive/config`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        sendHourEat: 19,
        sendMinuteEat: 30,
        lowStockThresholdMeters: 15,
        slaThresholdMinutes: 10,
        recipientPhones: ['+254722884100', '+254711223344'],
        includedSections: { marketing: false },
      }),
    });
    expect(patchRes.status).toBe(200);
    const { summary } = await patchRes.json();
    expect(summary.config.sendHourEat).toBe(19);
    expect(summary.config.sendMinuteEat).toBe(30);
    expect(summary.inventory.lowStockThresholdMeters).toBe(15);
    expect(summary.whatsappFormattedText).not.toContain('*4. Marketing Attribution*');
    expect(summary.whatsappFormattedText).toContain('*1. Revenue & M-Pesa');

    // Manual dispatch delivers to both configured numbers
    const sendRes = await fetch(`${baseUrl}/api/executive/send-now`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(sendRes.status).toBe(201);
    const sendData = await sendRes.json();
    expect(sendData.record.recipients).toEqual(['254722884100', '254711223344']);
    expect(db.listOutbox().length).toBeGreaterThanOrEqual(2);
  });

  it('5. Automatic EAT scheduler sends once at/after configured time and skips duplicate runs', () => {
    db.updateDailySummaryConfig({ autoSendEnabled: true, sendHourEat: 20, sendMinuteEat: 0 });
    // 16:30 UTC = 19:30 EAT (before 20:00 EAT) -> should NOT fire
    const before = new Date('2026-12-19T16:30:00Z');
    expect(checkAndRunScheduledDailySummary(db, before)).toBeNull();

    // 17:05 UTC = 20:05 EAT -> should fire once
    const after = new Date('2026-12-19T17:05:00Z');
    const sent = checkAndRunScheduledDailySummary(db, after);
    expect(sent).not.toBeNull();
    expect(sent?.trigger).toBe('scheduled_eat');
    expect(sent?.summaryDateEat).toBe('2026-12-19');

    // Calling again same EAT day -> should NOT double-send
    expect(checkAndRunScheduledDailySummary(db, new Date('2026-12-19T18:00:00Z'))).toBeNull();
  });

  it('6. Grounded executive inquiry returns exact staff, M-Pesa, order, and low-stock facts', async () => {
    const summary = buildExecutiveDailySummary(db);
    expect(summary.marketing.channels.length).toBe(5);

    const staffRes = await runExecutiveInquiry('Who is underperforming today?', {
      repo: db,
      llmOverride: async () => {
        throw new Error('offline');
      },
    });
    expect(staffRes.engine).toBe('verified_live_ledger');
    expect(staffRes.answer).toContain('Hassan Ali');
    expect(staffRes.answer).toContain('#QT-4091');

    const ordRes = await runExecutiveInquiry('Status of #ORD-8821?', {
      repo: db,
      llmOverride: async () => {
        throw new Error('offline');
      },
    });
    expect(ordRes.answer).toContain('Amina Hassan');
    expect(ordRes.answer).toContain('25,000');

    const mpesaRes = await runExecutiveInquiry('Which channel brings the most actual M-Pesa?', {
      repo: db,
      llmOverride: async () => {
        throw new Error('offline');
      },
    });
    expect(mpesaRes.answer).toContain('completed M-Pesa');

    // Verify dispatchDailySummaryToWhatsApp helper records history cleanly
    const rec = dispatchDailySummaryToWhatsApp({ trigger: 'whatsapp_command' }, db);
    expect(rec.messageFull).toContain('Daily Executive Summary');
    expect(db.listDailySummaryHistory().length).toBe(1);
  });

  it('7. Team scorecard flags owner-owned overdue quotes (#QT-4092) and separates Won, Visits, and Lost', async () => {
    // Replicate live scenario: #QT-4091 already converted, #QT-4092 still new & 4d overdue under Abdi Noor (owner)
    const qt4091 = db.getLeadByCode('QT-4091')!;
    qt4091.status = 'converted';
    const qt4092 = db.getLeadByCode('QT-4092')!;
    qt4092.status = 'new';
    qt4092.ownerId = 'u-owner-1';
    qt4092.assignedTo = 'u-owner-1';
    qt4092.createdAt = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();

    const summary = buildExecutiveDailySummary(db);
    expect(summary.staffSla.activeBreachedCount).toBe(1);
    const ownerRow = summary.staffSla.salesmen.find((s) => s.userId === 'u-owner-1');
    expect(ownerRow).toBeDefined();
    expect(ownerRow?.overdueCount).toBe(1);
    expect(ownerRow?.overdueLeadCodes).toContain('#QT-4092');

    // OWNER PULSE Team section must include Owner and overdue quote code
    expect(summary.whatsappFormattedText).toContain('Abdi Noor (Owner)');
    expect(summary.whatsappFormattedText).toContain('#QT-4092');

    // Executive inquiry for "Who is underperforming today?" must NOT claim everyone is within SLA
    const res = await runExecutiveInquiry('Who is underperforming today?', {
      repo: db,
      llmOverride: async () => {
        throw new Error('offline');
      },
    });
    expect(res.answer).toContain('Abdi Noor (Owner)');
    expect(res.answer).toContain('#QT-4092');
    expect(res.answer).toContain('Halima Yusuf');
    expect(res.answer).not.toContain('within the 15-minute response SLA');
    expect(res.answer).toContain('Won: 0');
    expect(res.answer).toContain('Visits booked: 2');
    expect(res.answer).toContain('Lost: 1');
    expect(res.answer).not.toContain('converted/visit');
  });
});
