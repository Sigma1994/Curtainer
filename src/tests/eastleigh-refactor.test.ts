import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.ts';
import { addOrApproveStaffEmail, resetLocalStaffEmails } from '../db/users.ts';
import { db } from '../lib/db/repository.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import { computePaymentAndFundiSummary, computeRepAttribution } from '../lib/metrics.ts';
import {
  formatExternalFundiSpecSheet,
  formatRoleLabel,
  getDispatchGuardStatus,
  getFloorPriceKes,
  getStageProgressIndex,
  getVisibleStages,
  isOwnerRole,
  normalizeStaffRole,
  summarizeOrderPayments,
  toLegacyOrderStatus,
  toLifecycleStage,
} from '../lib/order-lifecycle.ts';

describe('Eastleigh 2-Role Generalist Atelier Refactor', () => {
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

  beforeEach(async () => {
    db.reset(new Date('2026-06-15T10:00:00+03:00'));
    resetLocalStaffEmails();
    process.env.OWNER_EMAILS = 'owner@eastleigh.shop';
    vi.restoreAllMocks();

    await addOrApproveStaffEmail({ email: 'rep@eastleigh.shop', role: 'rep', fullName: 'Hassan Rep' });
    vi.spyOn(adminAuth, 'verifyIdToken').mockImplementation(async (token: string) => {
      if (token === 'owner-tok') {
        return { uid: 'uid-owner', email: 'owner@eastleigh.shop', name: 'Shop Owner' } as never;
      }
      if (token === 'rep-tok') {
        return { uid: 'uid-rep', email: 'rep@eastleigh.shop', name: 'Hassan Rep' } as never;
      }
      throw new Error('Invalid token');
    });
  });

  afterAll(async () => {
    if (origOwners === undefined) delete process.env.OWNER_EMAILS;
    else process.env.OWNER_EMAILS = origOwners;
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  });

  it('flattens legacy roles to OWNER or REP cleanly', () => {
    expect(normalizeStaffRole('owner')).toBe('OWNER');
    expect(normalizeStaffRole('rep')).toBe('REP');
    expect(normalizeStaffRole('staff')).toBe('REP');
    expect(normalizeStaffRole('salesman')).toBe('REP');
    expect(normalizeStaffRole('fundi')).toBe('REP');
    expect(isOwnerRole('owner')).toBe(true);
    expect(isOwnerRole('rep')).toBe(false);
    expect(formatRoleLabel('owner')).toBe('OWNER');
    expect(formatRoleLabel('staff')).toBe('REP');
    expect(formatRoleLabel('fundi')).toBe('REP');
    expect(formatRoleLabel('pending')).toBe('Pending');
  });

  it('maps 7-stage lifecycle deterministically to and from legacy statuses', () => {
    expect(toLifecycleStage('visit_booked')).toBe('QUOTED');
    expect(toLifecycleStage('measured')).toBe('DEPOSIT_PAID');
    expect(toLifecycleStage('cutting')).toBe('DEPOSIT_PAID');
    expect(toLifecycleStage('tailoring')).toBe('AT_FUNDI');
    expect(toLifecycleStage('qc_ready')).toBe('READY_FOR_BALANCE');
    expect(toLifecycleStage('dispatched')).toBe('DISPATCHED');
    expect(toLifecycleStage('installed')).toBe('COMPLETED');

    expect(toLegacyOrderStatus('QUOTED')).toBe('visit_booked');
    expect(toLegacyOrderStatus('DEPOSIT_PAID')).toBe('measured');
    expect(toLegacyOrderStatus('AT_FUNDI')).toBe('tailoring');
    expect(toLegacyOrderStatus('QC_CHECK')).toBe('tailoring');
    expect(toLegacyOrderStatus('READY_FOR_BALANCE')).toBe('qc_ready');
    expect(toLegacyOrderStatus('DISPATCHED')).toBe('dispatched');
    expect(toLegacyOrderStatus('COMPLETED')).toBe('installed');
  });

  it('skips AT_FUNDI and QC_CHECK stages for FABRIC_ONLY orders', () => {
    const customStages = getVisibleStages('CUSTOM_SEWN');
    expect(customStages).toEqual([
      'QUOTED',
      'DEPOSIT_PAID',
      'AT_FUNDI',
      'QC_CHECK',
      'READY_FOR_BALANCE',
      'DISPATCHED',
      'COMPLETED',
    ]);

    const fabricOnlyStages = getVisibleStages('FABRIC_ONLY');
    expect(fabricOnlyStages).not.toContain('AT_FUNDI');
    expect(fabricOnlyStages).not.toContain('QC_CHECK');
    expect(fabricOnlyStages).toEqual([
      'QUOTED',
      'DEPOSIT_PAID',
      'READY_FOR_BALANCE',
      'DISPATCHED',
      'COMPLETED',
    ]);
    expect(getStageProgressIndex('AT_FUNDI', 'FABRIC_ONLY')).toBe(1);
    expect(getStageProgressIndex('DISPATCHED', 'FABRIC_ONLY')).toBe(3);
  });

  it('calculates floor price and formats external fundi spec sheet without prices or phone', () => {
    expect(getFloorPriceKes(2000, 1500)).toBe(1800);
    expect(getFloorPriceKes(2000, 1800)).toBe(1980);

    const spec = formatExternalFundiSpecSheet(
      {
        orderCode: '#ORD-9001',
        estateOrTown: 'Kilimani',
        measuredSummary: 'Lounge 300x260cm',
        fulfillmentType: 'CUSTOM_SEWN',
      },
      [
        {
          id: 'oi-test',
          ticketCode: 'TKT-9001',
          orderId: 'ord-test',
          windowLabel: 'Lounge Balcony',
          fabricId: 'fab-1',
          rollId: 'roll-1',
          widthCm: 300,
          heightCm: 260,
          fullness: 2.5,
          pleatStyle: 'french_pleat',
          hardwareType: 'double_rod',
          includeSheer: true,
          includeBlackoutLining: true,
          metersAllocated: 9.5,
          fundiDone: false,
        },
      ],
      {}
    );
    expect(spec).toContain('300cm W x 260cm Drop');
    expect(spec).toContain('french pleat');
    expect(spec).toContain('Blackout lining');
    expect(spec).toContain('9.5m');
    expect(spec).not.toContain('26600');
    expect(spec).not.toContain('2800');
    expect(spec).not.toContain('2547');
  });

  it('enforces DISPATCH_LOCKED (409) until balance is settled OR owner approves credit', async () => {
    const order = db.listOrders().find((o) => o.totalAgreedKes > o.depositPaidKes && !o.creditApprovedByOwner);
    expect(order).toBeDefined();
    const orderId = order!.id;

    // 1. Rep blocked from dispatching unpaid order
    const blockedRes = await fetch(`${baseUrl}/api/orders/${orderId}/lifecycle`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer rep-tok' },
      body: JSON.stringify({ lifecycleStage: 'DISPATCHED' }),
    });
    expect(blockedRes.status).toBe(409);
    const blockedJson = await blockedRes.json();
    expect(blockedJson.code).toBe('DISPATCH_LOCKED');

    // 2. Rep blocked from approving credit
    const repCreditRes = await fetch(`${baseUrl}/api/orders/${orderId}/approve-credit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer rep-tok' },
      body: JSON.stringify({ approved: true }),
    });
    expect(repCreditRes.status).toBe(403);

    // 3. Owner approves credit -> dispatch unlocks
    const ownerCreditRes = await fetch(`${baseUrl}/api/orders/${orderId}/approve-credit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-tok' },
      body: JSON.stringify({ approved: true }),
    });
    expect(ownerCreditRes.status).toBe(200);

    const allowedRes = await fetch(`${baseUrl}/api/orders/${orderId}/lifecycle`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer rep-tok' },
      body: JSON.stringify({ lifecycleStage: 'DISPATCHED' }),
    });
    expect(allowedRes.status).toBe(200);
    const allowedJson = await allowedRes.json();
    expect(allowedJson.order.lifecycleStage).toBe('DISPATCHED');
    expect(getDispatchGuardStatus(allowedJson.order).allowed).toBe(true);
  });

  it('blocks REP from price-lowering spec amendments and voids, while allowing OWNER', async () => {
    const order = db.listOrders()[0];
    const lowerTotal = Math.max(1000, order.totalAgreedKes - 5000);

    const repAmend = await fetch(`${baseUrl}/api/orders/${order.id}/amend-spec`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer rep-tok' },
      body: JSON.stringify({ summary: 'Customer asked for discount', newTotalAgreedKes: lowerTotal }),
    });
    expect(repAmend.status).toBe(403);

    const repVoid = await fetch(`${baseUrl}/api/orders/${order.id}/void`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer rep-tok' },
      body: JSON.stringify({ reason: 'Try void' }),
    });
    expect(repVoid.status).toBe(403);

    const ownerAmend = await fetch(`${baseUrl}/api/orders/${order.id}/amend-spec`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-tok' },
      body: JSON.stringify({ summary: 'Approved owner discount', newTotalAgreedKes: lowerTotal }),
    });
    expect(ownerAmend.status).toBe(200);
    const ownerAmendJson = await ownerAmend.json();
    expect(ownerAmendJson.order.totalAgreedKes).toBe(lowerTotal);
    expect(ownerAmendJson.order.specVersion).toBeGreaterThanOrEqual(2);
  });

  it('sums multi-entry order payments across MPESA, CASH_DRAWER, and RTGS and reconciles fundi cost', async () => {
    const order = db.listOrders()[0];
    const existing = db.listOrderPayments(order.id);
    const sumBefore = summarizeOrderPayments(existing, order);

    const postCash = await fetch(`${baseUrl}/api/orders/${order.id}/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer rep-tok' },
      body: JSON.stringify({ amountKes: 2500, method: 'CASH_DRAWER', reference: 'CASH-101' }),
    });
    expect(postCash.status).toBe(201);
    const cashJson = await postCash.json();
    expect(cashJson.summary.cashDrawerTotalKes).toBe(sumBefore.cashDrawerTotalKes + 2500);

    const summary = computePaymentAndFundiSummary(db.listOrderPayments(), db.listOrders());
    expect(summary.totalLedgerCollectedKes).toBe(
      summary.mpesaCollectedKes + summary.cashDrawerCollectedKes + summary.rtgsCollectedKes
    );
    expect(summary.netAfterFundiPayoutsKes).toBe(
      summary.totalLedgerCollectedKes - summary.externalFundiCostTotalKes
    );

    const attr = computeRepAttribution(db.listLeads(), db.listOrders());
    expect(attr.length).toBeGreaterThan(0);
  });

  it('strips internal fundi cost, rework notes, attribution, and amendments from buyer tracker', async () => {
    const order = db.listOrders()[0];
    order.externalFundiCost = 4800;
    order.fundiPaidFrom = 'CASH_DRAWER';
    order.qcReworkFlag = true;
    order.qcReworkNote = 'Hem crooked by 2cm — fix';
    order.ownerId = 'Hassan Ali';
    order.closedById = 'Abdi Noor';
    order.specAmendments = [
      {
        version: 2,
        changedBy: 'Shop Owner',
        changedAt: new Date().toISOString(),
        summary: 'Internal margin adjustment',
      },
    ];
    order.milestonePhotos.push({
      stage: 'tailoring',
      label: 'Internal QC Rework',
      url: 'svg://order-update',
      timestamp: new Date().toISOString(),
      note: 'Rework payout 500 KES to external fundi',
    });

    const last4 = order.customerPhone.replace(/\D/g, '').slice(-4);
    const verifyRes = await fetch(`${baseUrl}/api/orders/track/${encodeURIComponent(order.trackingToken)}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ last4 }),
    });
    expect(verifyRes.status).toBe(200);
    const json = await verifyRes.json();
    expect(json.order.externalFundiCost).toBeUndefined();
    expect(json.order.fundiPaidFrom).toBeUndefined();
    expect(json.order.qcReworkFlag).toBeUndefined();
    expect(json.order.qcReworkNote).toBeUndefined();
    expect(json.order.ownerId).toBeUndefined();
    expect(json.order.closedById).toBeUndefined();
    expect(json.order.specAmendments).toBeUndefined();
    const notesJoined = (json.order.milestonePhotos ?? []).map((p: { note: string }) => p.note).join(' ');
    expect(notesJoined.toLowerCase()).not.toContain('rework');
    expect(notesJoined.toLowerCase()).not.toContain('payout');
  });

  it('keeps lifecycleStage and orderPayments consistent across convertLeadToOrder and WhatsApp Admin', async () => {
    const { convertLeadToOrder } = await import('../lib/leads.ts');
    const { handleWhatsAppAdminMessage } = await import('../lib/ai/whatsapp-admin-router.ts');
    const openLead = db.listLeads().find((l) => l.status !== 'converted' && l.status !== 'lost');
    expect(openLead).toBeDefined();

    const conv = convertLeadToOrder({
      leadId: openLead!.id,
      depositPaidKes: 12000,
      paymentMethod: 'cash',
      receiptRef: 'CASH-CONV-1',
    });
    expect(conv.ok).toBe(true);
    if (!conv.ok) return;
    expect(conv.order.lifecycleStage).toBe('DEPOSIT_PAID');
    expect(conv.order.fulfillmentType).toBe('CUSTOM_SEWN');
    const convPayments = db.listOrderPayments(conv.order.id);
    expect(convPayments.some((p) => p.method === 'CASH_DRAWER' && p.amountKes === 12000)).toBe(true);

    const ownerPhone = db.getShop().adminWhatsappPhones?.[0] || db.getShop().whatsappOfficialNumber;
    const waPaid = await handleWhatsAppAdminMessage({
      senderPhone: ownerPhone,
      text: `paid ${conv.order.orderCode} 5000 mpesa REFWA55`,
      timeoutMs: 500,
    });
    expect(waPaid.authorized).toBe(true);
    const afterWaPayments = db.listOrderPayments(conv.order.id);
    expect(afterWaPayments.some((p) => p.method === 'MPESA' && p.amountKes === 5000)).toBe(true);

    const waProgress = await handleWhatsAppAdminMessage({
      senderPhone: ownerPhone,
      text: `${conv.order.orderCode} ready for installation`,
      timeoutMs: 500,
    });
    expect(waProgress.authorized).toBe(true);
    expect(db.getOrderById(conv.order.id)?.lifecycleStage).toBe('READY_FOR_BALANCE');
  });

  it('sorts fabrics cleanly by category and deterministic catalog order, rejects duplicate SKUs, and enforces safe owner delete', async () => {
    const listed = db.listFabrics(true);
    expect(listed.length).toBeGreaterThanOrEqual(12);
    expect(listed[0].sku).toBe('TRK-104');
    const catOrder: Record<string, number> = {
      main_curtain: 0,
      sheer: 1,
      blackout_lining: 2,
      blinds: 3,
    };
    for (let i = 1; i < listed.length; i++) {
      const prev = listed[i - 1];
      const curr = listed[i];
      expect(catOrder[prev.category]).toBeLessThanOrEqual(catOrder[curr.category]);
    }

    // Duplicate SKU rejected
    const dupRes = await fetch(`${baseUrl}/api/fabrics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-tok' },
      body: JSON.stringify({
        name: 'Duplicate Velvet',
        sku: 'TRK-104',
        category: 'main_curtain',
        rollWidthCm: 280,
        retailPriceKes: 1850,
      }),
    });
    expect(dupRes.status).toBe(409);

    // Used fabric (TRK-104 on oi-1) cannot be deleted
    const delUsed = await fetch(`${baseUrl}/api/fabrics/fab-trk-104`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer owner-tok' },
    });
    expect(delUsed.status).toBe(409);

    // Create + REP forbidden + OWNER deletes temporary fabric cleanly
    const addRes = await fetch(`${baseUrl}/api/fabrics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-tok' },
      body: JSON.stringify({
        name: 'Temporary Test Sheer',
        sku: 'TMP-999',
        category: 'sheer',
        rollWidthCm: 280,
        retailPriceKes: 850,
        rollCount: 2,
        rollLengthM: 30,
      }),
    });
    expect(addRes.status).toBe(201);
    const added = await addRes.json();

    const repDel = await fetch(`${baseUrl}/api/fabrics/${added.fabric.id}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer rep-tok' },
    });
    expect(repDel.status).toBe(403);

    const ownerDel = await fetch(`${baseUrl}/api/fabrics/${added.fabric.id}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer owner-tok' },
    });
    expect(ownerDel.status).toBe(200);
    expect(db.getFabricById(added.fabric.id)).toBeUndefined();
  });

  it('routes "Who is the most appropriate staff to handle the pending unconverted inquiries to sales" to GENERAL_INQUIRY and omits retired Tailoring from OWNER PULSE', async () => {
    const { handleWhatsAppAdminMessage } = await import('../lib/ai/whatsapp-admin-router.ts');
    const ownerPhone = db.getShop().adminWhatsappPhones?.[0] || db.getShop().whatsappOfficialNumber;

    const inquiryRes = await handleWhatsAppAdminMessage({
      senderPhone: ownerPhone,
      text: 'Who is the most appropriate staff to handle the pending unconverted inquiries to sales',
      simulateFault: 'timeout',
    });
    expect(inquiryRes.authorized).toBe(true);
    expect(inquiryRes.commandType).toBe('GENERAL_INQUIRY');
    expect(inquiryRes.replyText).toContain('Staff Assignment for Pending Inquiries');
    expect(inquiryRes.replyText).not.toContain('OWNER PULSE');

    const pulseRes = await handleWhatsAppAdminMessage({
      senderPhone: ownerPhone,
      text: 'pulse',
      simulateFault: 'timeout',
    });
    expect(pulseRes.commandType).toBe('OWNER_PULSE');
    expect(pulseRes.replyText).not.toContain('6. Tailoring');
  });

  it('calculates low stock at SKU/single-dye-lot level so end-of-roll remnants on stocked items never trigger false reorder alerts', async () => {
    const { handleWhatsAppAdminMessage } = await import('../lib/ai/whatsapp-admin-router.ts');
    const { computeMerchantMetrics, getFabricLowStockState } = await import('../lib/metrics.ts');
    const ownerPhone = db.getShop().adminWhatsappPhones?.[0] || db.getShop().whatsappOfficialNumber;

    // 1. Seed catalog has BLK-201-R02 (4.5m) + BLK-201-R01 (27.0m) in LOT-19C (31.5m total), and LIN-140 (36.5m total).
    // Neither SKU is low stock!
    const raw = db.getRawState();
    const blk201 = db.getFabricBySku('BLK-201')!;
    const blkState = getFabricLowStockState(blk201, db.listRolls(blk201.id));
    expect(blkState.physicallyLow).toBe(false);
    expect(blkState.remnantRolls.length).toBe(1);
    expect(blkState.totalUnreservedMeters).toBe(31.5);

    const baselineMetrics = computeMerchantMetrics({
      txs: raw.mpesaTransactions,
      leads: raw.leads,
      orders: raw.orders,
      fabrics: raw.fabrics,
      rolls: raw.fabricRolls,
    });
    expect(baselineMetrics.lowStockCount).toBe(0);
    expect(baselineMetrics.remnantRollCount).toBe(2);

    const urgentHealthy = await handleWhatsAppAdminMessage({
      senderPhone: ownerPhone,
      text: 'What is the most urgent low stock item',
      simulateFault: 'timeout',
    });
    expect(['STOCK_CHECK', 'GENERAL_INQUIRY']).toContain(urgentHealthy.commandType);
    expect(urgentHealthy.replyText).toContain('Stock Healthy');
    expect(urgentHealthy.replyText).toContain('BLD-601');
    expect(urgentHealthy.replyText).toContain('End-of-Roll Remnants');

    // 2. Fragmented dye-lots (4.0m in LOT-A + 4.0m in LOT-B = 8.0m total, but max single lot 4.0m < 6.0m) IS low stock
    db.addOrUpdateFabric(
      {
        ...blk201,
        id: 'fab-frag-test',
        sku: 'FRG-701',
        name: 'Fragmented Dye Lot Velvet',
      },
      0,
      30
    );
    db.addRoll({
      id: 'roll-frag-a',
      fabricId: 'fab-frag-test',
      rollCode: 'FRG-701-R01',
      dyeLot: 'LOT-A',
      initialMeters: 30,
      availableMeters: 4.0,
      reservedMeters: 0,
      status: 'low',
      updatedAt: new Date().toISOString(),
    });
    db.addRoll({
      id: 'roll-frag-b',
      fabricId: 'fab-frag-test',
      rollCode: 'FRG-701-R02',
      dyeLot: 'LOT-B',
      initialMeters: 30,
      availableMeters: 4.0,
      reservedMeters: 0,
      status: 'low',
      updatedAt: new Date().toISOString(),
    });

    const urgentAfterFrag = await handleWhatsAppAdminMessage({
      senderPhone: ownerPhone,
      text: 'What is the most urgent low stock item',
      simulateFault: 'timeout',
    });
    expect(urgentAfterFrag.replyText).toContain('Low Stock Items');
    expect(urgentAfterFrag.replyText).toContain('FRG-701');
    expect(urgentAfterFrag.replyText).toContain('End-of-Roll Remnants');
  });
});
