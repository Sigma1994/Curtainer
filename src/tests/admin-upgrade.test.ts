import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.ts';
import {
  approveLocalStaffEmail,
  getOrCreateStaffUser,
  resetLocalStaffEmails,
} from '../db/users.ts';
import * as usersModule from '../db/users.ts';
import { issueExecutiveSessionToken } from '../lib/admin-auth.ts';
import { buildExecutiveDailySummary, getEatClock } from '../lib/daily-summary.ts';
import { db } from '../lib/db/repository.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import { buildDailyOwnerPulseDigest } from '../lib/leads.ts';
import { handleWhatsAppAdminMessage } from '../lib/ai/whatsapp-admin-router.ts';

describe('Admin Upgrade — Security, Non-Destructive Inventory, EAT KPIs, Pagination & Bootstrap Lock', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    db.reset(new Date());
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  beforeEach(() => {
    db.reset(new Date());
    resetLocalStaffEmails();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  });

  it('blocks staff (403) on /api/whatsapp/admin-command and on owner-only media targetTypes (hero/fabric/lookbook)', async () => {
    const verifySpy = vi.spyOn(adminAuth, 'verifyIdToken').mockImplementation(async (tok: string) => {
      if (tok === 'staff-tok') {
        return { uid: 'uid-staff-upg', email: 'staff@alnoor.test', name: 'Staff Member' } as never;
      }
      throw new Error('bad token');
    });
    const userSpy = vi.spyOn(usersModule, 'getOrCreateStaffUser').mockResolvedValue({
      id: 999,
      uid: 'uid-staff-upg',
      email: 'staff@alnoor.test',
      fullName: 'Staff Member',
      role: 'staff',
      isActive: true,
    });
    approveLocalStaffEmail('staff@alnoor.test', 'staff', 'Staff Member');
    const staffHeaders = { Authorization: 'Bearer staff-tok', 'Content-Type': 'application/json' };

    const cmdRes = await fetch(`${baseUrl}/api/whatsapp/admin-command`, {
      method: 'POST',
      headers: staffHeaders,
      body: JSON.stringify({ text: 'update TRK-104 999' }),
    });
    expect(cmdRes.status).toBe(403);

    for (const targetType of ['hero', 'fabric', 'lookbook']) {
      const uploadRes = await fetch(`${baseUrl}/api/media/upload`, {
        method: 'POST',
        headers: staffHeaders,
        body: JSON.stringify({
          externalUrl: 'https://res.cloudinary.com/demo/image/upload/v1/sample.jpg',
          targetType,
          targetId: 'fab-trk-104',
        }),
      });
      expect(uploadRes.status, `staff must be 403 for targetType=${targetType}`).toBe(403);
    }

    // fundi / general target types remain permitted for staff
    const fundiUploadRes = await fetch(`${baseUrl}/api/media/upload`, {
      method: 'POST',
      headers: staffHeaders,
      body: JSON.stringify({
        externalUrl: 'https://res.cloudinary.com/demo/image/upload/v1/sample.jpg',
        targetType: 'fundi',
        targetId: 'ord-8821',
      }),
    });
    expect(fundiUploadRes.status).toBe(201);
    verifySpy.mockRestore();
    userSpy.mockRestore();
  });

  it('returns adminWhatsappPhones from overview & summary and never wipes them on single feature-flag PATCH', async () => {
    const { token } = issueExecutiveSessionToken();
    const ownerHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    const saveRes = await fetch(`${baseUrl}/api/shop/settings`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ adminWhatsappPhones: ['0722884100', '0711998877'] }),
    });
    expect(saveRes.status).toBe(200);

    // Toggle a single feature flag without sending adminWhatsappPhones
    const flagRes = await fetch(`${baseUrl}/api/shop/settings`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ featureFlags: { enableStaffDesk: true } }),
    });
    expect(flagRes.status).toBe(200);
    const flagJson = await flagRes.json();
    expect(flagJson.shop.featureFlags.enableStaffDesk).toBe(true);
    expect(flagJson.shop.adminWhatsappPhones).toEqual(['254722884100', '254711998877']);

    const summaryRes = await fetch(`${baseUrl}/api/admin/summary`, { headers: ownerHeaders });
    expect(summaryRes.status).toBe(200);
    const summaryJson = await summaryRes.json();
    expect(summaryJson.shop.adminWhatsappPhones).toEqual(['254722884100', '254711998877']);
    expect(summaryJson.counts.ordersTotal).toBeGreaterThan(0);
    expect(summaryJson.leads).toBeUndefined();

    const overviewRes = await fetch(`${baseUrl}/api/admin/overview`, { headers: ownerHeaders });
    expect(overviewRes.status).toBe(200);
    const overviewJson = await overviewRes.json();
    expect(overviewJson.shop.adminWhatsappPhones).toEqual(['254722884100', '254711998877']);
  });

  it('computes paidTodayEatKes strictly for today in EAT while totalCollectedKes sums all completed receipts', async () => {
    const { token } = issueExecutiveSessionToken();
    const ownerHeaders = { Authorization: `Bearer ${token}` };

    const raw = db.getRawState();
    raw.mpesaTransactions = [
      {
        id: 'tx-eat-today',
        shopId: 'shop-alnoor',
        phone: '254722884100',
        amountKes: 12500,
        purpose: 'deposit',
        status: 'completed',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'tx-eat-old',
        shopId: 'shop-alnoor',
        phone: '254722884100',
        amountKes: 50000,
        purpose: 'balance',
        status: 'completed',
        createdAt: '2021-05-01T10:00:00.000Z',
      },
      {
        id: 'tx-eat-pending',
        shopId: 'shop-alnoor',
        phone: '254722884100',
        amountKes: 8000,
        purpose: 'deposit',
        status: 'pending',
        createdAt: new Date().toISOString(),
      },
    ];
    expect(getEatClock(new Date()).dateKey).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const res = await fetch(`${baseUrl}/api/admin/summary`, { headers: ownerHeaders });
    const json = await res.json();
    expect(json.kpis.paidTodayEatKes).toBe(12500);
    expect(json.kpis.paidThisMonthEatKes).toBe(12500);
    expect(json.kpis.totalCollectedKes).toBe(62500);
    expect(json.kpis.todayMpesaKes).toBe(62500);
    // Owed on active orders must be strictly separate from open quote estimates
    expect(json.kpis.openQuotesKes).toBe(json.kpis.openPipelineKes);
    expect(json.kpis.outstandingBalancesKes).toBe(217500);
    expect(json.kpis.ordersWithBalanceCount).toBe(3);

    // Cross-system reconciliation: Executive Daily Summary & Owner Pulse MUST match /api/admin/summary
    const execSummary = buildExecutiveDailySummary(db);
    const pulse = buildDailyOwnerPulseDigest(db);
    expect(execSummary.revenue.paidTodayEatKes).toBe(json.kpis.paidTodayEatKes);
    expect(execSummary.revenue.paidThisMonthEatKes).toBe(json.kpis.paidThisMonthEatKes);
    expect(execSummary.revenue.completedMpesaKes).toBe(json.kpis.totalCollectedKes);
    expect(execSummary.revenue.outstandingBalancesKes).toBe(json.kpis.outstandingBalancesKes);
    expect(execSummary.revenue.ordersWithBalanceCount).toBe(json.kpis.ordersWithBalanceCount);
    expect(execSummary.pipeline.pipelineMidpointKes).toBe(json.kpis.openPipelineKes);
    expect(execSummary.pipeline.activeQuotesCount).toBe(json.kpis.openQuotesCount);

    expect(pulse.paidTodayEatKes).toBe(json.kpis.paidTodayEatKes);
    expect(pulse.paidThisMonthEatKes).toBe(json.kpis.paidThisMonthEatKes);
    expect(pulse.mpesaCollectedKes).toBe(json.kpis.totalCollectedKes);
    expect(pulse.outstandingBalancesKes).toBe(json.kpis.outstandingBalancesKes);
    expect(pulse.ordersWithBalanceCount).toBe(json.kpis.ordersWithBalanceCount);
    expect(pulse.pipelineValueKes).toBe(json.kpis.openPipelineKes);
    expect(pulse.totalQuotes).toBe(json.kpis.openQuotesCount);
    expect(pulse.lowRollsCount).toBe(json.kpis.lowStockCount);
  });

  it('toggles lowStockManual without overwriting real fabric_rolls.availableMeters and preserves wholesale tiers 2 & 3', async () => {
    const { token } = issueExecutiveSessionToken();
    const ownerHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    const fab = db.getRawState().fabrics[0];
    const rollsBefore = db.listRolls(fab.id).map((r) => ({ id: r.id, availableMeters: r.availableMeters }));

    const toggleLow = await fetch(`${baseUrl}/api/fabrics/${fab.id}/stock-toggle`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ status: 'low' }),
    });
    expect(toggleLow.status).toBe(200);
    const lowJson = await toggleLow.json();
    expect(lowJson.lowStockManual).toBe(true);

    const rollsAfterLow = db.listRolls(fab.id).map((r) => ({ id: r.id, availableMeters: r.availableMeters }));
    expect(rollsAfterLow).toEqual(rollsBefore);

    // Editing wholesalePriceKes preserves custom tier2 & tier3
    const setTiers = await fetch(`${baseUrl}/api/fabrics/${fab.id}`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ wholesaleTiers: { tier1_1_4: 1300, tier2_5_14: 1180, tier3_15_plus: 1090 } }),
    });
    expect(setTiers.status).toBe(200);

    const updateTier1Only = await fetch(`${baseUrl}/api/fabrics/${fab.id}`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ wholesalePriceKes: 1350 }),
    });
    expect(updateTier1Only.status).toBe(200);
    const updatedJson = await updateTier1Only.json();
    expect(updatedJson.fabric.wholesaleTiers).toEqual({
      tier1_1_4: 1350,
      tier2_5_14: 1180,
      tier3_15_plus: 1090,
    });
  });

  it('paginates and filters GET /api/admin/orders and GET /api/admin/leads cleanly', async () => {
    const { token } = issueExecutiveSessionToken();
    const ownerHeaders = { Authorization: `Bearer ${token}` };

    const ordersRes = await fetch(`${baseUrl}/api/admin/orders?page=1&limit=1&status=all`, { headers: ownerHeaders });
    expect(ordersRes.status).toBe(200);
    const ordersJson = await ordersRes.json();
    expect(ordersJson.orders).toHaveLength(1);
    expect(ordersJson.total).toBeGreaterThanOrEqual(1);
    expect(ordersJson.totalPages).toBe(Math.ceil(ordersJson.total / 1));

    const leadsRes = await fetch(`${baseUrl}/api/admin/leads?page=1&limit=1&status=all`, { headers: ownerHeaders });
    expect(leadsRes.status).toBe(200);
    const leadsJson = await leadsRes.json();
    expect(leadsJson.leads).toHaveLength(1);
    expect(leadsJson.total).toBeGreaterThanOrEqual(1);
    expect(leadsJson.page).toBe(1);
    expect(leadsJson.meta.period).toBe('30d');
    expect(leadsJson.meta.periodLabel).toBe('Last 30 days');
    expect(typeof leadsJson.counts.open).toBe('number');
    expect(typeof leadsJson.counts.needs_followup).toBe('number');
    expect(typeof leadsJson.counts.converted).toBe('number');
    expect(typeof leadsJson.counts.openEstKes).toBe('number');
    expect(typeof leadsJson.linkedOrdersByLeadId).toBe('object');

    const openLeadsRes = await fetch(`${baseUrl}/api/admin/leads?page=1&limit=20&status=open&period=30d`, { headers: ownerHeaders });
    expect(openLeadsRes.status).toBe(200);
    const openLeadsJson = await openLeadsRes.json();
    expect(openLeadsJson.leads.every((l: { status: string }) => !['converted', 'lost', 'booked'].includes(l.status))).toBe(true);

    const searchLeadsRes = await fetch(`${baseUrl}/api/admin/leads?page=1&limit=20&status=converted&period=7d&q=QT-`, { headers: ownerHeaders });
    expect(searchLeadsRes.status).toBe(200);
    const searchLeadsJson = await searchLeadsRes.json();
    expect(searchLeadsJson.meta.searchOverrodeFilters).toBe(true);

    const insightsRes = await fetch(`${baseUrl}/api/admin/insights`, { headers: ownerHeaders });
    expect(insightsRes.status).toBe(200);
    const insightsJson = await insightsRes.json();
    expect(Array.isArray(insightsJson.attribution)).toBe(true);
    expect(insightsJson.attribution.length).toBeGreaterThan(0);
    for (const row of insightsJson.attribution) {
      expect(typeof row.label).toBe('string');
      expect(Number.isFinite(row.actualMpesaCollectedKes)).toBe(true);
      expect(Number.isFinite(row.verifiedRevenueKes)).toBe(true);
      expect(Number.isFinite(row.leadsCount)).toBe(true);
      expect(Number.isFinite(row.paidOrders)).toBe(true);
      expect(Number.isFinite(row.visitsBooked)).toBe(true);
    }
    expect(Array.isArray(insightsJson.mpesaTransactions)).toBe(true);
  });

  it('locks down first-user auto-owner bootstrap when NODE_ENV === production without OWNER_EMAILS or ADMIN_BOOTSTRAP_SECRET', async () => {
    const prevNodeEnv = process.env['NODE_ENV'];
    const prevOwners = process.env['OWNER_EMAILS'];
    const prevSecret = process.env['ADMIN_BOOTSTRAP_SECRET'];
    try {
      process.env['NODE_ENV'] = 'production';
      delete process.env['OWNER_EMAILS'];
      delete process.env['ADMIN_BOOTSTRAP_SECRET'];

      const u = await getOrCreateStaffUser({ uid: 'prod-anon-1', email: 'anon-prod@example.com' });
      expect(u.role).toBe('pending');
      expect(u.isActive).toBe(false);
    } finally {
      if (prevNodeEnv === undefined) delete process.env['NODE_ENV'];
      else process.env['NODE_ENV'] = prevNodeEnv;
      if (prevOwners === undefined) delete process.env['OWNER_EMAILS'];
      else process.env['OWNER_EMAILS'] = prevOwners;
      if (prevSecret === undefined) delete process.env['ADMIN_BOOTSTRAP_SECRET'];
      else process.env['ADMIN_BOOTSTRAP_SECRET'] = prevSecret;
    }
  });

  it('distinguishes Flagged Low vs Under 6m and stays synchronized across /admin, Daily Summary, Owner Pulse, Insights alerts, and WhatsApp bot', async () => {
    const { token } = issueExecutiveSessionToken();
    const ownerHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const shop = db.getShop();
    const adminPhone = shop.adminWhatsappPhones?.[0] || shop.whatsappOfficialNumber || '254722884100';
    shop.adminWhatsappPhones = [adminPhone];

    // Pick a single-roll healthy fabric (>= 10m) so dropping it under 6m makes the whole SKU low stock
    const singleRollFab = db
      .listFabrics(true)
      .find((f) => f.rolls.length === 1 && f.rolls[0].availableMeters - f.rolls[0].reservedMeters >= 10);
    const multiRollFab = db
      .listFabrics(true)
      .find((f) => f.rolls.length >= 2 && f.rolls.every((r) => r.availableMeters - r.reservedMeters >= 10));
    const fab = singleRollFab ?? multiRollFab;
    expect(fab).toBeDefined();
    const roll = fab!.rolls[0];

    // If multi-roll SKU drops only one roll < 6m while sibling rolls remain >= 6m, it is a remnant (no false SKU alert)
    if (multiRollFab) {
      const remRes = await fetch(`${baseUrl}/api/fabrics/${multiRollFab.id}/meters`, {
        method: 'PATCH',
        headers: ownerHeaders,
        body: JSON.stringify({ rollId: multiRollFab.rolls[0].id, availableMeters: 4.5 }),
      });
      expect(remRes.status).toBe(200);
      const remJson = await remRes.json();
      expect(remJson.physicallyLow).toBe(false);
      expect(remJson.rollRemnant).toBe(true);
      expect(db.listLowStockAlerts().some((a) => a.rollId === multiRollFab.rolls[0].id)).toBe(false);
    }

    // 1. Flag Low manually -> shows as Flagged Low (NOT physically low) everywhere
    const flagRes = await fetch(`${baseUrl}/api/fabrics/${fab!.id}/stock-toggle`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ status: 'low' }),
    });
    expect(flagRes.status).toBe(200);
    const flagJson = await flagRes.json();
    expect(flagJson.lowStockManual).toBe(true);
    expect(flagJson.physicallyLow).toBe(false);

    const execFlagged = buildExecutiveDailySummary(db);
    expect(execFlagged.inventory.flaggedLowFabrics.some((f) => f.fabricSku === fab!.sku)).toBe(true);
    const pulseFlagged = buildDailyOwnerPulseDigest(db);
    expect(pulseFlagged.flaggedLowSkus).toContain(fab!.sku);
    const waFlagged = await handleWhatsAppAdminMessage({
      senderPhone: adminPhone,
      text: 'low stock',
    });
    expect(waFlagged.replyText).toContain('Flagged Low (Manual)');
    expect(waFlagged.replyText).toContain(fab!.sku);

    // 2. Drop all rolls of this SKU physically under 6m via PATCH /meters -> creates alert & marks SKU low
    for (const r of fab!.rolls) {
      const dropRes = await fetch(`${baseUrl}/api/fabrics/${fab!.id}/meters`, {
        method: 'PATCH',
        headers: ownerHeaders,
        body: JSON.stringify({ rollId: r.id, availableMeters: r.id === roll.id ? 4.5 : 0 }),
      });
      expect(dropRes.status).toBe(200);
    }
    expect(db.listLowStockAlerts().some((a) => a.fabricSku === fab!.sku)).toBe(true);

    // 3. Restock from WhatsApp Admin -> clears alert & notes manual flag still on
    const waRestock = await handleWhatsAppAdminMessage({
      senderPhone: adminPhone,
      text: `restock ${roll.rollCode} 30m`,
    });
    expect(waRestock.replyText).toContain(`Updated ${roll.rollCode}`);
    expect(waRestock.replyText).toContain('Flagged Low (manual flag still on)');
    expect(db.listLowStockAlerts().some((a) => a.fabricSku === fab!.sku)).toBe(false);

    // 4. Clear manual flag -> back to healthy everywhere
    const unflagRes = await fetch(`${baseUrl}/api/fabrics/${fab!.id}/stock-toggle`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ status: 'in_stock' }),
    });
    expect(unflagRes.status).toBe(200);
    expect((await unflagRes.json()).status).toBe('in_stock');

    const waSkuCheck = await handleWhatsAppAdminMessage({
      senderPhone: adminPhone,
      text: `check ${fab!.sku}`,
    });
    expect(waSkuCheck.replyText).toContain('[In Stock]');
  });
});
