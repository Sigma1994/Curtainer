import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AtelierRepository, db } from '../lib/db/repository.ts';
import {
  recordManualSaleAtomic,
  releaseOrderStockReservationAtomic,
  reserveFabricMetersAtomic,
  settleOrderStockDeductionAtomic,
} from '../lib/inventory.ts';
import { createLeadWithRouting, reserveStockForConvertedOrder, convertLeadToOrder } from '../lib/leads.ts';
import { initiateStkPushAsync, processDarajaCallback } from '../lib/mpesa.ts';
import { submitWholesaleRfq } from '../lib/wholesale.ts';
import { clearWhatsAppAdminSessions, handleWhatsAppAdminMessage } from '../lib/ai/whatsapp-admin-router.ts';
import { issueExecutiveSessionToken } from '../lib/admin-auth.ts';
import { createApp } from '../../server.ts';

let ownerBearerToken = '';
const authHeaders = (json = false) => ({
  Authorization: `Bearer ${ownerBearerToken}`,
  ...(json ? { 'Content-Type': 'application/json' } : {}),
});

describe('Harmonized Inventory Lifecycle, Manual Sales & Stock Movement Ledger', () => {
  beforeEach(() => {
    db.reset(new Date('2026-06-15T10:00:00+03:00'));
    clearWhatsAppAdminSessions(db);
  });

  it('1. Reserve -> Cut/Settle deducts availableMeters & reservedMeters with ZERO double-counting and is strictly idempotent', async () => {
    const trk = db.getFabricBySku('TRK-104')!;
    const beforeAvail = db.listRolls(trk.id).reduce((s, r) => s + r.availableMeters, 0);
    const beforeRes = db.listRolls(trk.id).reduce((s, r) => s + r.reservedMeters, 0);
    const beforeFree = beforeAvail - beforeRes;

    const order = db.listOrders()[0];
    order.stockAllocations = [];

    const lock = await reserveFabricMetersAtomic(
      {
        fabricId: trk.id,
        metersNeeded: 15,
        orderId: order.id,
        referenceCode: order.orderCode,
        actor: 'Test Order',
      },
      db
    );
    expect(lock.ok).toBe(true);
    const afterResAvail = db.listRolls(trk.id).reduce((s, r) => s + r.availableMeters, 0);
    const afterResRes = db.listRolls(trk.id).reduce((s, r) => s + r.reservedMeters, 0);
    expect(afterResAvail).toBeCloseTo(beforeAvail, 1);
    expect(afterResRes).toBeCloseTo(beforeRes + 15, 1);
    expect(afterResAvail - afterResRes).toBeCloseTo(beforeFree - 15, 1);

    // First settle -> converts reservation into permanent deduction
    const settled1 = await settleOrderStockDeductionAtomic(order.id, 'Fundi Cut', db);
    expect(settled1.alreadySettled).toBe(false);
    expect(settled1.deductedMeters).toBeCloseTo(15, 1);
    const afterCutAvail = db.listRolls(trk.id).reduce((s, r) => s + r.availableMeters, 0);
    const afterCutRes = db.listRolls(trk.id).reduce((s, r) => s + r.reservedMeters, 0);
    expect(afterCutAvail).toBeCloseTo(beforeAvail - 15, 1);
    expect(afterCutRes).toBeCloseTo(beforeRes, 1);
    expect(afterCutAvail - afterCutRes).toBeCloseTo(beforeFree - 15, 1); // No double deduction!

    // Second settle -> strictly idempotent
    const settled2 = await settleOrderStockDeductionAtomic(order.id, 'Fundi Cut Again', db);
    expect(settled2.alreadySettled).toBe(true);
    expect(settled2.deductedMeters).toBe(0);
    expect(db.listRolls(trk.id).reduce((s, r) => s + r.availableMeters, 0)).toBeCloseTo(beforeAvail - 15, 1);

    const types = db.listStockMovements({ fabricId: trk.id }).map((m) => m.type);
    expect(types).toContain('reserve');
    expect(types).toContain('cut_deduct');
  });

  it('2. Release on cancel restores un-cut reserved stock, is idempotent, and NEVER restores already-cut fabric', async () => {
    const blk = db.getFabricBySku('BLK-201')!;
    const beforeAvail = db.listRolls(blk.id).reduce((s, r) => s + r.availableMeters, 0);
    const beforeRes = db.listRolls(blk.id).reduce((s, r) => s + r.reservedMeters, 0);
    const order = db.listOrders()[0];
    order.stockAllocations = [];

    const lock = await reserveFabricMetersAtomic(
      { fabricId: blk.id, metersNeeded: 10, orderId: order.id, referenceCode: order.orderCode },
      db
    );
    expect(lock.ok).toBe(true);

    const rel1 = await releaseOrderStockReservationAtomic(order.id, 'Owner', 'Client withdrew', db);
    expect(rel1.alreadyReleased).toBe(false);
    expect(rel1.releasedMeters).toBeCloseTo(10, 1);
    expect(db.listRolls(blk.id).reduce((s, r) => s + r.reservedMeters, 0)).toBeCloseTo(beforeRes, 1);

    // Idempotent second release
    const rel2 = await releaseOrderStockReservationAtomic(order.id, 'Owner', 'Duplicate void', db);
    expect(rel2.alreadyReleased).toBe(true);
    expect(rel2.releasedMeters).toBe(0);

    // Now reserve + cut + attempt release -> must NOT restore already-cut meters!
    await reserveFabricMetersAtomic(
      { fabricId: blk.id, metersNeeded: 8, orderId: order.id, referenceCode: order.orderCode },
      db
    );
    await settleOrderStockDeductionAtomic(order.id, 'Fundi Cut', db);
    const availAfterCut = db.listRolls(blk.id).reduce((s, r) => s + r.availableMeters, 0);
    expect(availAfterCut).toBeCloseTo(beforeAvail - 8, 1);

    const relAfterCut = await releaseOrderStockReservationAtomic(order.id, 'Owner', 'Cancel after cut', db);
    expect(relAfterCut.releasedMeters).toBe(0);
    expect(db.listRolls(blk.id).reduce((s, r) => s + r.availableMeters, 0)).toBeCloseTo(beforeAvail - 8, 1);
  });

  it('3. Manual counter sale protects active reservations and deducts exact unreserved meters from target roll or single dye lot', async () => {
    const repo = new AtelierRepository(new Date('2026-06-15T10:00:00+03:00'));
    const raw = repo.getRawState();
    raw.fabrics.push({
      ...raw.fabrics[0],
      id: 'test-fab-1',
      sku: 'TST-901',
      name: 'Test Velvet',
    });
    repo.addRoll({
      id: 'test-roll-1',
      fabricId: 'test-fab-1',
      rollCode: 'TST-901-R01',
      dyeLot: 'LOT-A',
      initialMeters: 20,
      availableMeters: 20,
      reservedMeters: 12, // Only 8m free!
      status: 'in_stock',
      updatedAt: new Date().toISOString(),
    });

    // Attempting to sell 10m when only 8m is free MUST fail without touching reserved 12m
    const blocked = await recordManualSaleAtomic(
      { fabricIdOrSku: 'TST-901', metersSold: 10, paymentMethod: 'cash' },
      repo
    );
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.code).toBe('INSUFFICIENT_DYELOT_STOCK');
      expect(blocked.availableMaxMeters).toBeCloseTo(8, 1);
    }

    // Selling 6m succeeds -> available becomes 14m, reserved stays 12m, free becomes 2m -> triggers low stock alert!
    const okSale = await recordManualSaleAtomic(
      { fabricIdOrSku: 'TST-901', metersSold: 6, rollCode: 'TST-901-R01', paymentMethod: 'cash', actor: 'Counter Rep' },
      repo
    );
    expect(okSale.ok).toBe(true);
    const roll = repo.listRolls('test-fab-1')[0];
    expect(roll.availableMeters).toBeCloseTo(14, 1);
    expect(roll.reservedMeters).toBeCloseTo(12, 1);
    expect(roll.status).toBe('low');
    expect(okSale.ok && okSale.lowStockTriggered.length).toBe(1);
    const mv = repo.listStockMovements({ fabricId: 'test-fab-1' })[0];
    expect(mv.type).toBe('manual_sale');
    expect(mv.availableDelta).toBe(-6);
    expect(mv.reservedDelta).toBe(0);
    expect(mv.freeDelta).toBe(-6);
  });

  it('4. Concurrent online reservations + manual counter sales never double-sell or create negative stock', async () => {
    const repo = new AtelierRepository(new Date('2026-06-15T10:00:00+03:00'));
    const raw = repo.getRawState();
    raw.fabrics.push({ ...raw.fabrics[0], id: 'race-fab', sku: 'RAC-100', name: 'Race Linen' });
    repo.addRoll({
      id: 'race-r1',
      fabricId: 'race-fab',
      rollCode: 'RAC-100-R01',
      dyeLot: 'LOT-R',
      initialMeters: 24,
      availableMeters: 24,
      reservedMeters: 0,
      status: 'in_stock',
      updatedAt: new Date().toISOString(),
    });

    // 5 concurrent online reservations (8m each) + 5 concurrent manual sales (8m each) against 24m total!
    const ops = [
      ...Array.from({ length: 5 }, (_, i) =>
        reserveFabricMetersAtomic({ fabricId: 'race-fab', metersNeeded: 8, referenceCode: `ONL-${i}` }, repo)
      ),
      ...Array.from({ length: 5 }, (_, i) =>
        recordManualSaleAtomic({ fabricIdOrSku: 'race-fab', metersSold: 8, referenceCode: `MAN-${i}` }, repo)
      ),
    ];
    const results = await Promise.all(ops);
    const succeeded = results.filter((r) => r.ok);
    expect(succeeded.length).toBe(3); // Exactly 3 × 8m = 24m!

    const roll = repo.listRolls('race-fab')[0];
    expect(roll.availableMeters).toBeGreaterThanOrEqual(roll.reservedMeters);
    expect(roll.availableMeters - roll.reservedMeters).toBeCloseTo(0, 1);
    expect(roll.status).toBe('depleted');
  });

  it('5. Multi-SKU B2B checkout rolls back prior line reservation if a later line lacks dye-lot stock', async () => {
    const dealer = db.listUsers('b2b_dealer')[0];
    const trk = db.getFabricBySku('TRK-104')!;
    const blk = db.getFabricBySku('BLK-201')!;
    const beforeTrkReserved = db.listRolls(trk.id).reduce((s, r) => s + r.reservedMeters, 0);

    const res = await submitWholesaleRfq(
      {
        dealerUserId: dealer.id,
        lines: [
          { fabricId: trk.id, rollsCount: 1, metersPerRoll: 30 }, // valid!
          { fabricId: blk.id, rollsCount: 40, metersPerRoll: 30 }, // impossible (1200m)!
        ],
        carrierHub: 'Tahmeed Mombasa',
        paymentMethod: 'rtgs',
      },
      db
    );
    expect(res.ok).toBe(false);
    // TRK-104 reservation MUST be completely rolled back!
    const afterTrkReserved = db.listRolls(trk.id).reduce((s, r) => s + r.reservedMeters, 0);
    expect(afterTrkReserved).toBeCloseTo(beforeTrkReserved, 1);
    expect(db.listStockMovements({ fabricId: trk.id }).some((m) => m.type === 'cancel_release')).toBe(true);
  });

  it('6. M-Pesa deposit callback links stockAllocations to created order so cut/cancel works later', async () => {
    const trk = db.getFabricBySku('TRK-104')!;
    const beforeAvail = db.listRolls(trk.id).reduce((s, r) => s + r.availableMeters, 0);
    const leadRes = await createLeadWithRouting(
      {
        customerPhone: '0722111222',
        customerName: 'Mpesa Sync Test',
        estate: 'Kilimani',
        estimatorSnapshot: {},
        estMinKes: 45000,
        estMaxKes: 55000,
        windowCount: 3,
      },
      db
    );
    const stk = await initiateStkPushAsync(
      { phone: '0722111222', amountKes: 20000, purpose: 'deposit', leadId: leadRes.lead.id },
      db
    );
    const cb = await processDarajaCallback(
      {
        eventId: 'evt-inv-sync-1',
        checkoutRequestId: stk.checkoutRequestId,
        resultCode: 0,
        mpesaReceipt: 'SYNC1234AB',
        fabricIdToLock: trk.id,
        metersToLock: 14,
      },
      db
    );
    expect(cb.ok).toBe(true);
    const order = db.getOrderByToken((cb as { trackingToken?: string }).trackingToken!)!;
    expect(order.stockAllocations?.length).toBeGreaterThan(0);
    expect(order.stockAllocations?.reduce((s, a) => s + a.meters, 0)).toBeCloseTo(14, 1);

    await settleOrderStockDeductionAtomic(order.id, 'Fundi', db);
    expect(db.listRolls(trk.id).reduce((s, r) => s + r.availableMeters, 0)).toBeCloseTo(beforeAvail - 14, 1);
  });

  it('7. Manual quote conversion reserves estimatorSnapshot window meters automatically', async () => {
    const trk = db.getFabricBySku('TRK-104')!;
    const beforeRes = db.listRolls(trk.id).reduce((s, r) => s + r.reservedMeters, 0);
    const leadRes = await createLeadWithRouting(
      {
        customerPhone: '0711222333',
        customerName: 'Walkin Quote',
        estate: 'Runda',
        estimatorSnapshot: {
          windows: [
            { label: 'Lounge', fabricId: trk.id, fabricSku: trk.sku, mainMeters: 9.5 },
            { label: 'Dining', fabricId: trk.id, fabricSku: trk.sku, mainMeters: 6.5 },
          ],
        },
        estMinKes: 30000,
        estMaxKes: 38000,
        windowCount: 2,
      },
      db
    );

    const wa = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: `paid ${leadRes.lead.leadCode} 20000 cash`,
      simulateFault: 'timeout',
    });
    expect(wa.commandType).toBe('MARK_PAID');
    expect(wa.replyText).toContain('Reserved: 16m TRK-104');
    expect(db.listRolls(trk.id).reduce((s, r) => s + r.reservedMeters, 0)).toBeCloseTo(beforeRes + 16, 1);
  });

  it('8. WhatsApp RECORD_SALE supports confirm-before-write, change qty loop, reserved protection, restock stocktake_adjust, and ledger readout', async () => {
    const trk = db.getFabricBySku('TRK-104')!;
    const beforeAvail = db.listRolls(trk.id).reduce((s, r) => s + r.availableMeters, 0);

    // Reject impossible over-sell upfront
    const tooHigh = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'sold 500m TRK-104 cash',
      simulateFault: 'timeout',
    });
    expect(tooHigh.commandType).toBe('RECORD_SALE');
    expect(tooHigh.awaitingFollowUp).toBe(false);
    expect(tooHigh.replyText).toContain('Cannot deduct');

    // Start valid manual sale -> confirm card (zero writes!)
    const p1 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'sold 12m TRK-104 cash',
      simulateFault: 'timeout',
    });
    expect(p1.commandType).toBe('RECORD_SALE');
    expect(p1.awaitingFollowUp).toBe(true);
    expect(p1.interactive?.kind).toBe('buttons');
    expect(p1.replyText).toContain('Confirm Manual Sale Deduction');
    expect(db.listRolls(trk.id).reduce((s, r) => s + r.availableMeters, 0)).toBeCloseTo(beforeAvail, 1);

    // Change qty loop -> 15m -> still zero writes!
    const edit = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Change Qty',
      interactiveReplyId: 'sale_change_qty',
      simulateFault: 'timeout',
    });
    expect(edit.awaitingFollowUp).toBe(true);

    const p2 = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: '15m',
      simulateFault: 'timeout',
    });
    expect(p2.replyText).toContain('-15m');
    expect(db.listRolls(trk.id).reduce((s, r) => s + r.availableMeters, 0)).toBeCloseTo(beforeAvail, 1);

    // Confirm deduction via native button ID
    const done = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'Confirm Deduction',
      interactiveReplyId: 'sale_confirm',
      simulateFault: 'timeout',
    });
    expect(done.awaitingFollowUp).toBe(false);
    expect(done.replyText).toContain('Manual Sale Deducted');
    expect(done.replyText).toContain('-15m');
    expect(db.listRolls(trk.id).reduce((s, r) => s + r.availableMeters, 0)).toBeCloseTo(beforeAvail - 15, 1);

    // Restock direct edit logs stocktake_adjust
    await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'restock TRK-104-R01 25m',
      simulateFault: 'timeout',
    });

    // Ledger readout shows unified history
    const ledger = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: 'ledger TRK-104',
      simulateFault: 'timeout',
    });
    expect(ledger.replyText).toContain('Stock Movement Ledger — TRK-104');
    expect(ledger.replyText).toContain('Manual Sale');
    expect(ledger.replyText).toContain('Stocktake');
  });

  it('9. WhatsApp UPDATE_ORDER_PROGRESS settles reserved order stock on sewing done', async () => {
    const trk = db.getFabricBySku('TRK-104')!;
    const beforeAvail = db.listRolls(trk.id).reduce((s, r) => s + r.availableMeters, 0);
    const order = db.listOrders()[0];
    order.stockAllocations = [];

    await reserveFabricMetersAtomic(
      { fabricId: trk.id, metersNeeded: 11, orderId: order.id, referenceCode: order.orderCode },
      db
    );
    const res = await handleWhatsAppAdminMessage({
      senderPhone: '0722884100',
      text: `${order.orderCode} finished sewing`,
      simulateFault: 'timeout',
    });
    expect(res.commandType).toBe('UPDATE_ORDER_PROGRESS');
    expect(res.replyText).toContain('Permanently deducted 11m');
    expect(db.listRolls(trk.id).reduce((s, r) => s + r.availableMeters, 0)).toBeCloseTo(beforeAvail - 11, 1);
  });

  describe('Live Express HTTP endpoints', () => {
    let server: Server;
    let baseUrl = '';

    beforeAll(async () => {
      ownerBearerToken = issueExecutiveSessionToken().token;
      const app = createApp();
      server = app.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
    });

    afterAll(async () => {
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    it('10. POST /api/fabrics/:id/manual-sale, PATCH /api/fabrics/:id/meters, lifecycle settle, void release, manual-convert reserve & GET /api/inventory/movements', async () => {
      const trk = db.getFabricBySku('TRK-104')!;
      const beforeAvail = db.listRolls(trk.id).reduce((s, r) => s + r.availableMeters, 0);

      // Unauthenticated ledger access blocked
      const unauth = await fetch(`${baseUrl}/api/inventory/movements`);
      expect(unauth.status).toBe(401);

      // Manual sale via HTTP
      const saleRes = await fetch(`${baseUrl}/api/fabrics/${trk.id}/manual-sale`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ metersSold: 7.5, paymentMethod: 'cash', note: 'Counter walk-in' }),
      });
      expect(saleRes.status).toBe(201);
      const saleJson = await saleRes.json();
      expect(saleJson.deductedMeters).toBe(7.5);
      expect(db.listRolls(trk.id).reduce((s, r) => s + r.availableMeters, 0)).toBeCloseTo(beforeAvail - 7.5, 1);

      // Over-sell returns 409
      const overRes = await fetch(`${baseUrl}/api/fabrics/${trk.id}/manual-sale`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ metersSold: 999 }),
      });
      expect(overRes.status).toBe(409);

      // Stocktake edit via PATCH /api/fabrics/:id/meters logs stocktake_adjust
      const roll = db.listRolls(trk.id)[0];
      const patchRes = await fetch(`${baseUrl}/api/fabrics/${trk.id}/meters`, {
        method: 'PATCH',
        headers: authHeaders(true),
        body: JSON.stringify({ rollId: roll.id, availableMeters: 28 }),
      });
      expect(patchRes.status).toBe(200);

      // Manual convert auto-reserves linked quote stock
      const leadRes = await createLeadWithRouting(
        {
          customerPhone: '0722999888',
          customerName: 'HTTP Quote',
          estate: 'Westlands',
          estimatorSnapshot: {
            windows: [{ label: 'Master', fabricId: trk.id, fabricSku: trk.sku, mainMeters: 9 }],
          },
          estMinKes: 20000,
          estMaxKes: 25000,
          windowCount: 1,
        },
        db
      );
      const convRes = await fetch(`${baseUrl}/api/orders/manual-convert`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ leadId: leadRes.lead.id, depositPaidKes: 10000, paymentMethod: 'cash' }),
      });
      expect(convRes.status).toBe(201);
      const convJson = await convRes.json();
      expect(convJson.stockReservation.reserved[0].meters).toBe(9);

      // Voiding that order releases the 9m reservation
      const voidRes = await fetch(`${baseUrl}/api/orders/${convJson.order.id}/void`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ reason: 'Customer changed mind' }),
      });
      expect(voidRes.status).toBe(200);
      const voidJson = await voidRes.json();
      expect(voidJson.stockRelease.releasedMeters).toBe(9);

      // Verify full movement ledger endpoint
      const ledgerRes = await fetch(`${baseUrl}/api/inventory/movements?sku=TRK-104`, {
        headers: authHeaders(),
      });
      expect(ledgerRes.status).toBe(200);
      const ledgerJson = await ledgerRes.json();
      const types = new Set(ledgerJson.movements.map((m: { type: string }) => m.type));
      expect(types.has('manual_sale')).toBe(true);
      expect(types.has('stocktake_adjust')).toBe(true);
      expect(types.has('reserve')).toBe(true);
      expect(types.has('cancel_release')).toBe(true);

      // Also verify lifecycle settle endpoint via PATCH /api/orders/:id/lifecycle
      const conv2Lead = await createLeadWithRouting(
        {
          customerPhone: '0722777666',
          customerName: 'HTTP Cut Test',
          estate: 'Karen',
          estimatorSnapshot: {},
          estMinKes: 18000,
          estMaxKes: 22000,
          windowCount: 1,
        },
        db
      );
      const conv2 = convertLeadToOrder({ leadId: conv2Lead.lead.id, depositPaidKes: 10000, paymentMethod: 'mpesa' }, db);
      expect(conv2.ok).toBe(true);
      if (conv2.ok) {
        const resBeforeSettle = await reserveStockForConvertedOrder(
          conv2.order,
          { ...conv2Lead.lead, estimatorSnapshot: { windows: [{ fabricId: trk.id, mainMeters: 5 }] } },
          'Test',
          db
        );
        expect(resBeforeSettle.reserved[0].meters).toBe(5);
        const lcRes = await fetch(`${baseUrl}/api/orders/${conv2.order.id}/lifecycle`, {
          method: 'PATCH',
          headers: authHeaders(true),
          body: JSON.stringify({ lifecycleStage: 'AT_FUNDI' }),
        });
        expect(lcRes.status).toBe(200);
        const lcJson = await lcRes.json();
        expect(lcJson.stockSettlement.deductedMeters).toBe(5);
      }
    });
  });
});
