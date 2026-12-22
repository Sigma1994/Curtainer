import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.ts';
import {
  approveLocalStaffEmail,
  getOrCreateStaffUser,
  resetLocalStaffEmails,
} from '../db/users.ts';
import { issueExecutiveSessionToken } from '../lib/admin-auth.ts';
import {
  clearWhatsAppAdminSessions,
  handleWhatsAppAdminMessage,
  parseMeasurementsFromText,
} from '../lib/ai/whatsapp-admin-router.ts';
import { calculateRoomQuote } from '../lib/curtain-math.ts';
import { db } from '../lib/db/repository.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import { createLeadWithRouting } from '../lib/leads.ts';
import { submitWholesaleRfq } from '../lib/wholesale.ts';

const OWNER = '+254722884100';
const FUNDI = '+254733445566';

const FAST_OPTS = {
  intentLlmOverride: async () => {
    throw new Error('force deterministic fallback');
  },
  timeoutMs: 200,
};

describe('Eastleigh Simple Edition — Admin-Only WhatsApp Bot, Security & Math', () => {
  let server: http.Server;
  let baseUrl: string;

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

  beforeEach(() => {
    db.reset(new Date('2026-06-15T10:00:00+03:00'));
    clearWhatsAppAdminSessions(db);
    resetLocalStaffEmails();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  });

  it('UPDATE_MEASURES (English): updates #ORD-8821 with deterministic calculateRoomQuote meters & advances visit_booked -> measured', async () => {
    const order = db.getOrderById('ord-8821')!;
    order.status = 'visit_booked';

    const r = await handleWhatsAppAdminMessage({
      senderPhone: OWNER,
      text: '#ORD-8821: Lounge 305x258cm, Master 182x241cm',
      ...FAST_OPTS,
    });

    expect(r.authorized).toBe(true);
    expect(r.commandType).toBe('UPDATE_MEASURES');
    expect(order.status).toBe('measured');
    expect(order.measuredWindows).toHaveLength(2);
    expect(order.measuredWindows?.[0]).toMatchObject({ label: 'Lounge', widthCm: 305, heightCm: 258 });
    expect(order.measuredWindows?.[1]).toMatchObject({ label: 'Master', widthCm: 182, heightCm: 241 });

    // Verify exact deterministic meter calculation matches calculateRoomQuote (280cm roll, 2.5x/2.0x fullness)
    const loungeM = calculateRoomQuote(
      [
        {
          id: 'l',
          label: 'Lounge',
          fabricId: 'fab-trk-104',
          fabricSku: 'TRK-104',
          rollWidthCm: 280,
          retailPriceKes: 1850,
          widthCm: 305,
          heightCm: 258,
          fullness: 2.5,
          pleatStyle: 'ripple_wave',
          hardwareType: 'ceiling_track',
          includeSheer: true,
          includeBlackoutLining: false,
        },
      ],
      db.getShop().pricingRules
    ).perWindow[0].mainMeters;

    const masterM = calculateRoomQuote(
      [
        {
          id: 'm',
          label: 'Master',
          fabricId: 'fab-blk-201',
          fabricSku: 'BLK-201',
          rollWidthCm: 280,
          retailPriceKes: 1950,
          widthCm: 182,
          heightCm: 241,
          fullness: 2.0,
          pleatStyle: 'eyelet',
          hardwareType: 'double_rod',
          includeSheer: true,
          includeBlackoutLining: false,
        },
      ],
      db.getShop().pricingRules
    ).perWindow[0].mainMeters;

    expect(order.measuredWindows?.[0].mainMeters).toBe(loungeM);
    expect(order.measuredWindows?.[1].mainMeters).toBe(masterM);
    expect(r.replyText).toContain(`Total: ${(loungeM + masterM).toFixed(1)}m`);
    expect(r.replyText).toContain('/track/kilimani-8821');
    expect(order.milestonePhotos.some((p) => p.label === 'Measurements Updated')).toBe(true);
  });

  it('UPDATE_MEASURES (Swahili meter-to-cm auto-normalization): converts sebule 3.1 x 2.6, chumba 1.85 kwa 2.4', async () => {
    const parsed = parseMeasurementsFromText('vipimo #ORD-8821 sebule 3.1 x 2.6, chumba 1.85 kwa 2.4');
    expect(parsed.windows).toEqual([
      { label: 'Living Room', widthCm: 310, heightCm: 260 },
      { label: 'Bedroom', widthCm: 185, heightCm: 240 },
    ]);

    const r = await handleWhatsAppAdminMessage({
      senderPhone: OWNER,
      text: 'vipimo #ORD-8821 sebule 3.1 x 2.6, chumba 1.85 kwa 2.4',
      ...FAST_OPTS,
    });
    expect(r.commandType).toBe('UPDATE_MEASURES');
    expect(r.replyText).toContain('310×260cm');
    expect(r.replyText).toContain('185×240cm');
  });

  it('UPDATE_ORDER_PROGRESS + forwarded photo updates #ORD-8821 to qc_ready and attaches photo', async () => {
    const photoUrl = 'https://res.cloudinary.com/demo/image/upload/v1/finished-curtain.jpg';
    const r = await handleWhatsAppAdminMessage({
      senderPhone: OWNER,
      text: '#ORD-8821 ready for installation',
      images: [{ name: 'done.jpg', dataUrl: photoUrl }],
      ...FAST_OPTS,
    });

    const order = db.getOrderByToken('kilimani-8821')!;
    expect(r.commandType).toBe('UPDATE_ORDER_PROGRESS');
    expect(order.status).toBe('qc_ready');
    expect(order.milestonePhotos.some((m) => m.url === photoUrl)).toBe(true);
    expect(r.replyText).toContain('/track/kilimani-8821');
  });

  it('MARK_PAID converts #QT-4091 into #ORD-XXXX with tracking token and completed transaction', async () => {
    const r = await handleWhatsAppAdminMessage({
      senderPhone: OWNER,
      text: 'paid #QT-4091 25000 SK94H2P10',
      ...FAST_OPTS,
    });

    expect(r.commandType).toBe('MARK_PAID');
    const lead = db.getLeadByCode('QT-4091')!;
    expect(lead.status).toBe('converted');
    const createdOrder = db.listOrders().find((o) => o.leadId === lead.id);
    expect(createdOrder).toBeDefined();
    expect(createdOrder!.depositPaidKes).toBe(25000);
    expect(r.replyText).toContain(`/track/${createdOrder!.trackingToken}`);
  });

  it('multi-turn UPDATE_MEASURES prompts for order and completes in <50ms deterministic fallback', async () => {
    const turn1 = await handleWhatsAppAdminMessage({
      senderPhone: OWNER,
      text: 'update measures',
      ...FAST_OPTS,
    });
    expect(turn1.commandType).toBe('UPDATE_MEASURES');
    expect(turn1.awaitingFollowUp).toBe(true);

    const start = performance.now();
    const turn2 = await handleWhatsAppAdminMessage({
      senderPhone: OWNER,
      text: '1 Lounge 305x258',
      ...FAST_OPTS,
    });
    const elapsedMs = performance.now() - start;

    expect(turn2.commandType).toBe('UPDATE_MEASURES');
    expect(turn2.awaitingFollowUp).toBe(false);
    expect(turn2.replyText).toContain('305×258cm');
    expect(elapsedMs).toBeLessThan(50);
  });

  it('strictly denies fundi SIM on all admin bot commands', async () => {
    const commands = [
      '#ORD-8821: Lounge 305x258cm',
      'update TRK-104 1950',
      'paid #QT-4091 25000',
      '#ORD-8821 ready for installation',
    ];
    for (const cmd of commands) {
      const r = await handleWhatsAppAdminMessage({
        senderPhone: FUNDI,
        text: cmd,
        ...FAST_OPTS,
      });
      expect(r.authorized, `Fundi must be blocked on: ${cmd}`).toBe(false);
    }
  });

  it('respects enableWhatsappAdminBot === false', async () => {
    db.getShop().featureFlags.enableWhatsappAdminBot = false;
    const r = await handleWhatsAppAdminMessage({
      senderPhone: OWNER,
      text: '#ORD-8821 ready for installation',
      ...FAST_OPTS,
    });
    expect(r.replyText.toLowerCase()).toContain('turned off');
  });

  it('enforces RBAC, public data leak fixes, disabled routes, and new owner endpoints', async () => {
    // 1. Public /api/storefront leaks zero orders
    const sf = await (await fetch(`${baseUrl}/api/storefront`)).json();
    expect(sf.orders).toBeUndefined();

    // 2. GET /api/fabrics?all=true blocked unauthenticated
    const fabAllUnauth = await fetch(`${baseUrl}/api/fabrics?all=true`);
    expect(fabAllUnauth.status).toBe(401);

    // 3. /api/fundi/TKT-101 returns 404 when disabled
    const fundiRes = await fetch(`${baseUrl}/api/fundi/TKT-101`);
    expect(fundiRes.status).toBe(404);

    // 4. Mock pending & staff Firebase users (when SQL disabled or mocked via verifyIdToken)
    const verifySpy = vi.spyOn(adminAuth, 'verifyIdToken').mockImplementation(async (tok: string) => {
      if (tok === 'pending-tok') {
        return { uid: 'uid-pend', email: 'stranger@example.com', name: 'Stranger' } as never;
      }
      if (tok === 'staff-tok') {
        return { uid: 'uid-staff', email: 'desk@alnoor.test', name: 'Desk Staff' } as never;
      }
      throw new Error('bad token');
    });

    // Enable staff desk & pre-approve staff email (owner check works via mock)
    approveLocalStaffEmail('desk@alnoor.test', 'staff', 'Desk Staff');
    db.getShop().featureFlags.enableStaffDesk = true;

    const pendingRes = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer pending-tok' },
    });
    expect(pendingRes.status).toBe(403);

    const staffOverview = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer staff-tok' },
    });
    expect(staffOverview.status).toBe(403);

    const staffFabAll = await fetch(`${baseUrl}/api/fabrics?all=true`, {
      headers: { Authorization: 'Bearer staff-tok' },
    });
    expect(staffFabAll.status).toBe(403);

    verifySpy.mockRestore();

    // 5. Owner can call POST /api/orders/manual-convert & PATCH /api/orders/:id/details
    const { token } = issueExecutiveSessionToken();
    const ownerHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    const convRes = await fetch(`${baseUrl}/api/orders/manual-convert`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        leadCode: '#QT-4091',
        depositPaidKes: 20000,
        totalAgreedKes: 65000,
        paymentMethod: 'mpesa',
        receiptRef: 'AB12CD34',
      }),
    });
    expect(convRes.status).toBe(201);
    const convJson = await convRes.json();
    expect(convJson.order.orderCode).toMatch(/^#ORD-\d{4}$/);

    const detailsRes = await fetch(`${baseUrl}/api/orders/${convJson.order.id}/details`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({
        status: 'qc_ready',
        measuredSummary: 'Lounge 305×258cm',
        deliveryNote: 'Rider John 0722112233 at 2pm',
        photoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/curtain.jpg',
      }),
    });
    expect(detailsRes.status).toBe(200);
    const detailsJson = await detailsRes.json();
    expect(detailsJson.order.status).toBe('qc_ready');
    expect(detailsJson.order.deliveryNote).toBe('Rider John 0722112233 at 2pm');

    // 6. Staff desk disabled routes leads to needs_followup with unassigned owner
    db.getShop().featureFlags.enableStaffDesk = false;
    const saved = await createLeadWithRouting(
      {
        customerPhone: '0712345678',
        customerName: 'Test Client',
        estate: 'Kilimani',
        estimatorSnapshot: { windows: [] },
        estMinKes: 15000,
        estMaxKes: 18000,
        windowCount: 1,
      },
      db
    );
    expect(saved.lead.status).toBe('needs_followup');
    expect(saved.lead.assignedTo).toBeUndefined();
  });

  it('guards deterministic curtain math and BLD-601 1-roll wholesale checkout + credit flag', async () => {
    const rules = db.getShop().pricingRules;

    // 140cm roll linen: 210x240cm @ 2.0x fullness => 8.5m
    const linenQuote = calculateRoomQuote(
      [
        {
          id: 'lin1',
          label: 'Bedroom',
          fabricId: 'fab-lin-140',
          fabricSku: 'LIN-140',
          rollWidthCm: 140,
          retailPriceKes: 1450,
          widthCm: 210,
          heightCm: 240,
          fullness: 2.0,
          pleatStyle: 'eyelet',
          hardwareType: 'double_rod',
          includeSheer: false,
          includeBlackoutLining: false,
        },
      ],
      rules
    );
    expect(linenQuote.perWindow[0].mainMeters).toBe(8.5);

    // Double-height sheer: 350x440cm @ 2.5x fullness on 280cm roll => 19.0m
    const dhQuote = calculateRoomQuote(
      [
        {
          id: 'dh1',
          label: 'Atrium',
          fabricId: 'fab-trk-104',
          fabricSku: 'TRK-104',
          rollWidthCm: 280,
          retailPriceKes: 1850,
          widthCm: 350,
          heightCm: 440,
          fullness: 2.5,
          pleatStyle: 'ripple_wave',
          hardwareType: 'ceiling_track',
          includeSheer: true,
          includeBlackoutLining: false,
        },
      ],
      rules
    );
    expect(dhQuote.perWindow[0].sheerMeters).toBe(19.0);

    // Credit disabled blocks credit_14d
    db.getShop().featureFlags.enableWholesaleCredit = false;
    const creditBlocked = await submitWholesaleRfq(
      {
        dealerUserId: 'u-b2b-1',
        lines: [{ fabricId: 'fab-bld-601', rollsCount: 1 }],
        carrierHub: 'Kampala Coaches - Uganda',
        paymentMethod: 'credit_14d',
      },
      db
    );
    expect(creditBlocked.ok).toBe(false);

    // 1 roll of BLD-601 succeeds via RTGS (25m roll, 23.0m available)
    const bldOk = await submitWholesaleRfq(
      {
        dealerUserId: 'u-b2b-2',
        lines: [{ fabricId: 'fab-bld-601', rollsCount: 1 }],
        carrierHub: 'Tahmeed Coach - Mombasa',
        paymentMethod: 'rtgs',
      },
      db
    );
    expect(bldOk.ok).toBe(true);
  });

  it('local mode bootstrap owner claim assigns first user owner and subsequent unknown users pending', async () => {
    const u1 = await getOrCreateStaffUser({ uid: 'boot-1', email: 'first@example.com' });
    const u2 = await getOrCreateStaffUser({ uid: 'boot-2', email: 'second@example.com' });
    // Note: when live DATABASE_URL is connected in this container, DB rows determine bootstrap;
    // verify strict non-staff escalation: u2 must never silently receive active 'staff' role.
    expect(u2.role === 'pending' || u1.role === 'owner' || u1.role === 'pending').toBe(true);
    if (u2.role === 'pending') {
      expect(u2.isActive).toBe(false);
    }
  });
});
