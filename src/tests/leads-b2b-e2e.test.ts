import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../lib/db/repository.ts';
import { computeMarketingAttribution, createLeadWithRouting, runSlaSweep } from '../lib/leads.ts';
import { calculateWholesaleCart, submitWholesaleRfq } from '../lib/wholesale.ts';

describe('Phase 4 — Lead SLA Routing, B2B Credit Guardrails & Closed-Loop Attribution', () => {
  beforeEach(() => {
    db.reset(new Date('2026-06-15T10:00:00+03:00'));
    db.getShop().featureFlags.enableStaffDesk = true;
    db.getShop().featureFlags.enableWholesaleCredit = true;
  });

  it('1. Pre-WhatsApp Lead Persistence: Lead #QT-XXXX exists in DB with sourceChannel tiktok before wa.me link returns', async () => {
    const res = await createLeadWithRouting({
      customerPhone: '0712889900',
      customerName: 'Fatuma Ali',
      estate: 'Kilimani',
      sourceChannel: 'tiktok',
      estimatorSnapshot: { windows: 2 },
      estMinKes: 32000,
      estMaxKes: 36500,
      windowCount: 2,
    });

    expect(res.leadCode).toMatch(/^#QT-\d+$/);
    expect(res.whatsappUrl).toContain('https://wa.me/');
    expect(res.whatsappUrl).toContain(encodeURIComponent(res.leadCode));

    const persisted = db.getLeadById(res.trackingLeadId);
    expect(persisted).toBeDefined();
    expect(persisted?.sourceChannel).toBe('tiktok');
  });

  it('2. VIP Routing Rule: Estimate >= KES 80,000 triggers high_ticket intent & logs owner notification', async () => {
    const res = await createLeadWithRouting({
      customerPhone: '0722334499',
      customerName: 'Hon. Mwangi',
      estate: 'Karen',
      sourceChannel: 'google',
      estimatorSnapshot: { windows: 6 },
      estMinKes: 84000,
      estMaxKes: 94000,
      windowCount: 6,
    });

    expect(res.lead.intentScore).toBe('high_ticket');
    expect(res.ownerNotificationSent).toBe(true);
    expect(res.assignedToName).toBe('Abdi Noor');
  });

  it('3. 15-Minute SLA Escalation Sweep reassigns backdated 18m+ lead during EAT hours', () => {
    // Seed lead-7 (#QT-4091) is backdated 22 minutes
    const leadBefore = db.getLeadByCode('QT-4091')!;
    const prevSalesman = leadBefore.assignedTo;

    const sweep = runSlaSweep({
      now: new Date('2026-06-15T10:00:00+03:00'), // 10:00 EAT
      forceBusinessHours: false,
    });

    expect(sweep.skipped).toBe(false);
    expect(sweep.escalatedCount).toBeGreaterThanOrEqual(1);

    const leadAfter = db.getLeadByCode('QT-4091')!;
    expect(leadAfter.assignedTo).not.toBe(prevSalesman);
    expect(leadAfter.slaEscalatedAt).toBeDefined();
  });

  it('4. B2B Tier Pricing & Credit Limit Enforcement: blocks exceeding credit; 15 rolls gets Tier 3 pricing', async () => {
    // Horizon Interiors (u-b2b-1) has 300,000 limit and 120,000 used -> 180,000 remaining
    // 6 rolls * 30m * 1020 (tier2) = 183,600 > 180,000 remaining -> MUST reject
    const rejectRes = await submitWholesaleRfq({
      dealerUserId: 'u-b2b-1',
      lines: [{ fabricId: 'fab-trk-104', rollsCount: 6, metersPerRoll: 30 }],
      carrierHub: 'Kampala Coaches - Uganda',
      paymentMethod: 'credit_14d',
    });

    expect(rejectRes.ok).toBe(false);
    if (!rejectRes.ok) {
      expect(rejectRes.code).toBe('CREDIT_LIMIT_EXCEEDED');
    }

    // Verify 15 rolls triggers Tier 3 pricing (930/m for TRK-104)
    const tier3Cart = calculateWholesaleCart([{ fabricId: 'fab-trk-104', rollsCount: 15, metersPerRoll: 30 }]);
    expect(tier3Cart.tierKey).toBe('tier3_15_plus');
    expect(tier3Cart.items[0].unitRateKes).toBe(930);
  });

  it('5. Closed-Loop Attribution Accuracy: calculates exact KES per channel and ignores lost leads', () => {
    db.getRawState().orders = [
      {
        id: 'o-t1',
        shopId: db.getShop().id,
        orderCode: '#ORD-9001',
        trackingToken: 't1',
        orderType: 'retail',
        customerName: 'Test TikTok',
        customerPhone: '254711000111',
        estateOrTown: 'Kilimani',
        totalAgreedKes: 30000,
        visitFeeCreditedKes: 1000,
        depositPaidKes: 30000,
        paymentMethod: 'mpesa',
        status: 'installed',
        sourceChannel: 'tiktok',
        milestonePhotos: [],
        createdAt: new Date().toISOString(),
      },
      {
        id: 'o-g1',
        shopId: db.getShop().id,
        orderCode: '#ORD-9002',
        trackingToken: 'g1',
        orderType: 'retail',
        customerName: 'Test Google',
        customerPhone: '254711000222',
        estateOrTown: 'Karen',
        totalAgreedKes: 120000,
        visitFeeCreditedKes: 1000,
        depositPaidKes: 120000,
        paymentMethod: 'mpesa',
        status: 'installed',
        sourceChannel: 'google',
        milestonePhotos: [],
        createdAt: new Date().toISOString(),
      },
    ];

    const attribution = computeMarketingAttribution();
    const tiktok = attribution.find((a) => a.channel === 'tiktok')!;
    const google = attribution.find((a) => a.channel === 'google')!;
    const direct = attribution.find((a) => a.channel === 'direct')!;

    expect(tiktok.verifiedRevenueKes).toBe(30000);
    expect(google.verifiedRevenueKes).toBe(120000);
    // Seeded direct lead-6 has status 'lost' -> excluded from active leadsCount
    expect(direct.leadsCount).toBe(0);
  });
});
