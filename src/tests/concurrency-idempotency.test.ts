import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../lib/db/repository.ts';
import { reserveFabricMetersAtomic } from '../lib/inventory.ts';
import { initiateStkPush, processC2bPaybill, processDarajaCallback } from '../lib/mpesa.ts';
import { normalizeEastAfricaPhone, PhoneValidationError } from '../lib/phone.ts';

describe('Phase 2 — Atomic Roll Locking, Concurrency & M-Pesa Idempotency', () => {
  beforeEach(() => {
    db.reset(new Date('2026-06-15T10:00:00+03:00'));
  });

  it('1. Simultaneous Roll Depletion Race Test: 10 concurrent 10m requests on 15m roll -> strictly 1 succeeds, 9 reject', async () => {
    const fabId = 'fab-race-test';
    db.getRawState().fabrics.push({
      id: fabId,
      shopId: db.getShop().id,
      sku: 'RACE-100',
      name: 'Race Velvet',
      category: 'main_curtain',
      origin: 'Turkey',
      rollWidthCm: 280,
      blackoutRating: 100,
      retailPriceKes: 1900,
      wholesaleTiers: { tier1_1_4: 1100, tier2_5_14: 1000, tier3_15_plus: 900 },
      media: {
        swatchHex: '#333333',
        secondaryHex: '#111111',
        textureKind: 'velvet',
        styleTag: 'Velvet',
        torchTestNote: '0% pass',
        lightPassPercent: 0,
      },
      estateTags: ['Kilimani'],
      isPublished: true,
      isNewArrival: false,
      createdAt: new Date().toISOString(),
    });

    db.addRoll({
      id: 'roll-race-1',
      fabricId: fabId,
      rollCode: 'RACE-100-R01',
      dyeLot: 'LOT-RACE',
      initialMeters: 15.0,
      availableMeters: 15.0,
      reservedMeters: 0,
      status: 'in_stock',
      updatedAt: new Date().toISOString(),
    });

    const results = await Promise.all(
      Array.from({ length: 10 }, () => reserveFabricMetersAtomic({ fabricId: fabId, metersNeeded: 10.0 }))
    );

    const successes = results.filter((r) => r.ok);
    const failures = results.filter((r) => !r.ok);

    expect(successes.length).toBe(1);
    expect(failures.length).toBe(9);
    for (const fail of failures) {
      if (!fail.ok) expect(fail.code).toBe('INSUFFICIENT_DYELOT_STOCK');
    }

    const roll = db.listRolls(fabId)[0];
    expect(roll.reservedMeters).toBe(10.0);
    expect(roll.reservedMeters).toBeLessThanOrEqual(roll.availableMeters);
  });

  it('2. Low-Stock Alert Trigger: reserving 10.0m from 15.0m leaves 5.0m (<6.0m) -> status low & alert emitted once', async () => {
    const fabId = 'fab-low-test';
    db.addRoll({
      id: 'roll-low-1',
      fabricId: fabId,
      rollCode: 'LOW-100-R01',
      dyeLot: 'LOT-LOW',
      initialMeters: 15.0,
      availableMeters: 15.0,
      reservedMeters: 0,
      status: 'in_stock',
      updatedAt: new Date().toISOString(),
    });

    const res = await reserveFabricMetersAtomic({ fabricId: fabId, metersNeeded: 10.0 });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.lowStockTriggered.length).toBe(1);
      expect(res.lowStockTriggered[0].remainingMeters).toBe(5.0);
    }

    const roll = db.listRolls(fabId)[0];
    expect(roll.status).toBe('low');
  });

  it('3. Duplicate M-Pesa Webhook Replay Attack: 5 concurrent identical callbacks credit order & lock roll strictly once', async () => {
    const stk = initiateStkPush({
      phone: '0722109876',
      amountKes: 15000,
      purpose: 'deposit',
      orderId: 'ord-8821',
    });

    const orderBefore = db.getOrderById('ord-8821')!.depositPaidKes;
    const rollBefore = db.listRolls('fab-trk-104').find((r) => r.id === 'roll-1')!.reservedMeters;

    const payloads = Array.from({ length: 5 }, () =>
      processDarajaCallback({
        eventId: 'evt-replay-999',
        checkoutRequestId: stk.checkoutRequestId,
        resultCode: 0,
        mpesaReceipt: 'UA99REPLAY1',
        fabricIdToLock: 'fab-trk-104',
        metersToLock: 5.0,
      })
    );

    const results = await Promise.all(payloads);
    const nonDedup = results.filter((r) => 'deduplicated' in r && !r.deduplicated);
    const dedup = results.filter((r) => 'deduplicated' in r && r.deduplicated);

    expect(nonDedup.length).toBe(1);
    expect(dedup.length).toBe(4);
    expect(db.getOrderById('ord-8821')!.depositPaidKes).toBe(orderBefore + 15000);
    expect(db.listRolls('fab-trk-104').find((r) => r.id === 'roll-1')!.reservedMeters).toBe(rollBefore + 5.0);
  });

  it('4. STK Timeout -> C2B Paybill Reconciliation upgrades lead QT4091 to visit_booked', async () => {
    const lead = db.getLeadByCode('QT-4091')!;
    const stk = initiateStkPush({
      phone: lead.customerPhone,
      amountKes: 1000,
      purpose: 'visit_fee',
      leadId: lead.id,
    });

    expect(db.getMpesaByCheckoutId(stk.checkoutRequestId)?.status).toBe('pending');

    const c2bRes = await processC2bPaybill({
      eventId: 'c2b-qt4091',
      accountReference: 'QT4091',
      mpesaReceipt: 'UA77C2B100',
      phone: lead.customerPhone,
      amountKes: 1000,
    });

    expect(c2bRes.ok).toBe(true);
    expect(db.getMpesaByCheckoutId(stk.checkoutRequestId)?.status).toBe('completed');
    expect(db.getLeadById(lead.id)?.status).toBe('visit_booked');
  });

  it('5. Phone Normalization: 07XX, +2547XX, 01XX normalize accurately; malformed phones reject with 400', () => {
    expect(normalizeEastAfricaPhone('0712345678')).toBe('254712345678');
    expect(normalizeEastAfricaPhone('+254712345678')).toBe('254712345678');
    expect(normalizeEastAfricaPhone('0110123456')).toBe('254110123456');
    expect(normalizeEastAfricaPhone('+256772112233')).toBe('256772112233');
    expect(() => normalizeEastAfricaPhone('12345')).toThrowError(PhoneValidationError);
  });
});
