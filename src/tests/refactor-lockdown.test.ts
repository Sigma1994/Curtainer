import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.ts';
import {
  addOrApproveStaffEmail,
  getOrCreateStaffUser,
  resetLocalStaffEmails,
  revokeStaffAccess,
} from '../db/users.ts';
import { issueExecutiveSessionToken } from '../lib/admin-auth.ts';
import { calculateRoomQuote } from '../lib/curtain-math.ts';
import { db } from '../lib/db/repository.ts';
import { adminAuth } from '../lib/firebase-admin.ts';

describe('Eastleigh Refactor: Auth Lockdown, Feature Flags, Owner Catalog & Staff Desk', () => {
  let server: http.Server;
  let baseUrl: string;
  const origOwners = process.env.OWNER_EMAILS;

  beforeAll(async () => {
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
    db.reset(new Date('2026-06-15T10:00:00+03:00'));
    resetLocalStaffEmails();
    process.env.OWNER_EMAILS = 'owner@eastleigh.shop';
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (origOwners === undefined) delete process.env.OWNER_EMAILS;
    else process.env.OWNER_EMAILS = origOwners;
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  });

  it('defaults unknown Google accounts to pending (isActive: false) and allows owner-invited staff', async () => {
    const stranger = await getOrCreateStaffUser({
      uid: 'uid-stranger',
      email: 'random@gmail.com',
      fullName: 'Stranger',
    });
    expect(stranger.role).toBe('pending');
    expect(stranger.isActive).toBe(false);

    const owner = await getOrCreateStaffUser({
      uid: 'uid-owner',
      email: 'owner@eastleigh.shop',
      fullName: 'Shop Owner',
    });
    expect(owner.role).toBe('owner');
    expect(owner.isActive).toBe(true);

    await addOrApproveStaffEmail({ email: 'sales1@eastleigh.shop', role: 'staff', fullName: 'Hassan' });
    const staff = await getOrCreateStaffUser({
      uid: 'uid-sales1',
      email: 'sales1@eastleigh.shop',
      fullName: 'Hassan',
    });
    expect(staff.role).toBe('staff');
    expect(staff.isActive).toBe(true);

    const revoked = await revokeStaffAccess('sales1@eastleigh.shop');
    expect(revoked).toBe(true);
    const afterRevoke = await getOrCreateStaffUser({
      uid: 'uid-sales1',
      email: 'sales1@eastleigh.shop',
    });
    expect(afterRevoke.role).toBe('pending');
    expect(afterRevoke.isActive).toBe(false);
  });

  it('blocks pending users and non-owner staff from owner-only endpoints', async () => {
    await addOrApproveStaffEmail({ email: 'desk@eastleigh.shop', role: 'staff', fullName: 'Desk Staff' });
    vi.spyOn(adminAuth, 'verifyIdToken').mockImplementation(async (token: string) => {
      if (token === 'staff-tok') {
        return { uid: 'uid-s', email: 'desk@eastleigh.shop', name: 'Desk Staff' } as never;
      }
      if (token === 'pending-tok') {
        return { uid: 'uid-p', email: 'unknown@gmail.com', name: 'Unknown' } as never;
      }
      throw new Error('bad token');
    });

    const pendingAuth = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: 'Bearer pending-tok' },
    });
    expect(pendingAuth.status).toBe(403);
    const pendingBody = await pendingAuth.json();
    expect(String(pendingBody.error).toLowerCase()).toContain('pending');

    const staffOverview = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer staff-tok' },
    });
    expect(staffOverview.status).toBe(403);

    const staffSettings = await fetch(`${baseUrl}/api/shop/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer staff-tok' },
      body: JSON.stringify({ name: 'Hacked' }),
    });
    expect(staffSettings.status).toBe(403);

    const staffAddFabric = await fetch(`${baseUrl}/api/fabrics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer staff-tok' },
      body: JSON.stringify({ name: 'Test', sku: 'TST-9' }),
    });
    expect(staffAddFabric.status).toBe(403);
  });

  it('exposes only safe public flags on GET /api/storefront and no customer orders PII', async () => {
    const res = await fetch(`${baseUrl}/api/storefront`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.orders).toBeUndefined();
    expect(data.featureFlags).toEqual({
      enableDarajaStk: false,
      enableStaffDesk: false,
      enableWholesaleCredit: false,
      enableFundiWorkbench: false,
    });
    expect(data.featureFlags.enableWhatsappBot).toBeUndefined();
    expect(data.featureFlags.enableExecutiveVault).toBeUndefined();
  });

  it('supports owner catalog CRUD, stock toggle, mark-paid receipt, settings, and staff desk gating', async () => {
    const { token } = issueExecutiveSessionToken();
    const authHeader = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    // 1. Add new curtain
    const createRes = await fetch(`${baseUrl}/api/fabrics`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({
        name: 'Eastleigh Ottoman Cream',
        sku: 'EST-501',
        category: 'main_curtain',
        rollWidthCm: 280,
        retailPriceKes: 2100,
        wholesalePriceKes: 1250,
        rollLengthM: 45,
        rollCount: 4,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    expect(created.fabric.sku).toBe('EST-501');

    // 2. Inline price & roll length edit
    const patchRes = await fetch(`${baseUrl}/api/fabrics/${created.fabric.id}`, {
      method: 'PATCH',
      headers: authHeader,
      body: JSON.stringify({ retailPriceKes: 2250, wholesalePriceKes: 1300, rollLengthM: 50 }),
    });
    expect(patchRes.status).toBe(200);
    const patched = await patchRes.json();
    expect(patched.fabric.retailPriceKes).toBe(2250);
    expect(patched.fabric.wholesaleTiers.tier1_1_4).toBe(1300);

    // 3. 1-tap stock toggle
    const stockLowRes = await fetch(`${baseUrl}/api/fabrics/${created.fabric.id}/stock-toggle`, {
      method: 'PATCH',
      headers: authHeader,
      body: JSON.stringify({}),
    });
    expect(stockLowRes.status).toBe(200);
    expect((await stockLowRes.json()).status).toBe('low');

    // 4. Record M-Pesa payment
    const order = db.listOrders()[0];
    const beforePaid = order.depositPaidKes;
    const payRes = await fetch(`${baseUrl}/api/orders/${order.id}/mark-paid`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ amountKes: 5000, method: 'mpesa', receiptRef: 'SK99TEST1' }),
    });
    expect(payRes.status).toBe(200);
    const payJson = await payRes.json();
    expect(payJson.order.depositPaidKes).toBe(Math.min(order.totalAgreedKes, beforePaid + 5000));

    // 5. Staff desk disabled -> 404; enable via settings -> 200 and status updates
    const disabledDesk = await fetch(`${baseUrl}/api/staff/leads`, { headers: authHeader });
    expect(disabledDesk.status).toBe(404);

    const settingsRes = await fetch(`${baseUrl}/api/shop/settings`, {
      method: 'PATCH',
      headers: authHeader,
      body: JSON.stringify({
        name: 'Al-Noor Curtains Eastleigh',
        mpesaShortcode: '714222',
        whatsappOfficialNumber: '0722884100',
        featureFlags: { enableStaffDesk: true, enableWholesaleCredit: false },
      }),
    });
    expect(settingsRes.status).toBe(200);

    const leadsRes = await fetch(`${baseUrl}/api/staff/leads`, { headers: authHeader });
    expect(leadsRes.status).toBe(200);
    const leadsJson = await leadsRes.json();
    expect(leadsJson.leads.length).toBeGreaterThan(0);

    const firstLead = leadsJson.leads[0];
    const statusRes = await fetch(`${baseUrl}/api/staff/leads/${firstLead.id}/status`, {
      method: 'PATCH',
      headers: authHeader,
      body: JSON.stringify({ status: 'called' }),
    });
    expect(statusRes.status).toBe(200);
    expect((await statusRes.json()).lead.status).toBe('called');

    // 6. Staff email CRUD
    const inviteRes = await fetch(`${baseUrl}/api/admin/staff`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ email: 'fatuma@eastleigh.shop', fullName: 'Fatuma', role: 'staff' }),
    });
    expect(inviteRes.status).toBe(201);
    const invitedUser = (await inviteRes.json()).user;
    const delRes = await fetch(`${baseUrl}/api/admin/staff/${invitedUser.id}`, {
      method: 'DELETE',
      headers: authHeader,
    });
    expect(delRes.status).toBe(200);
  });

  it('preserves deterministic 280cm/140cm math including IEEE-754 boundary and double-height sheer', () => {
    const shop = db.getShop();
    const quote = calculateRoomQuote(
      [
        {
          id: 'w1',
          label: 'Narrow 140 Exact',
          fabricId: 'f1',
          fabricSku: 'LIN-140',
          rollWidthCm: 140,
          retailPriceKes: 1200,
          widthCm: 140,
          heightCm: 240,
          fullness: 2.0,
          pleatStyle: 'eyelet',
          hardwareType: 'double_rod',
          includeSheer: true,
          includeBlackoutLining: false,
        },
        {
          id: 'w2',
          label: 'Double Height Sheer',
          fabricId: 'f2',
          fabricSku: 'TRK-104',
          rollWidthCm: 280,
          retailPriceKes: 1850,
          widthCm: 300,
          heightCm: 320,
          fullness: 2.5,
          pleatStyle: 'ripple_wave',
          hardwareType: 'ceiling_track',
          includeSheer: true,
          includeBlackoutLining: false,
        },
      ],
      shop.pricingRules
    );
    expect(quote.perWindow[0].calculationMode).toBe('narrow_vertical_drops');
    expect(quote.perWindow[0].mainMeters).toBe(5.5);
    expect(quote.perWindow[1].sheerMeters).toBe(11.0);
  });
});
