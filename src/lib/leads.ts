import crypto from 'node:crypto';
import { scoreLeadIntent } from './ai/intent-scorer.ts';
import { db, SHOP_ID, type AtelierRepository } from './db/repository.ts';
import type { Lead, MpesaTransaction, Order, SourceChannel } from './db/types.ts';
import {
  computeMerchantMetrics,
  getFabricLowStockState,
  LOW_STOCK_THRESHOLD_METERS,
} from './metrics.ts';
import { reserveFabricMetersAtomic } from './inventory.ts';
import { normalizeEastAfricaPhone } from './phone.ts';

export interface CreateLeadInput {
  customerPhone: string;
  customerName?: string;
  estate?: string;
  sourceChannel?: SourceChannel;
  estimatorSnapshot: Record<string, unknown>;
  estMinKes: number;
  estMaxKes: number;
  windowCount: number;
  maxHeightCm?: number;
  notes?: string;
}

export async function createLeadWithRouting(input: CreateLeadInput, repo: AtelierRepository = db) {
  const normalizedPhone = normalizeEastAfricaPhone(input.customerPhone);
  const intent = scoreLeadIntent({
    notes: input.notes,
    estate: input.estate,
    estMaxKes: input.estMaxKes,
    windowCount: input.windowCount,
    maxHeightCm: input.maxHeightCm,
  });

  return repo.getLeadMutex().runExclusive(() => {
    const state = repo.getRawState();
    const shop = repo.getShop();
    const salesmen = state.users.filter((u) => u.role === 'salesman' && u.isActive);
    const owner = state.users.find((u) => u.role === 'owner' && u.isActive);

    const staffDeskEnabled = Boolean(shop.featureFlags?.enableStaffDesk);
    let assignedUser = staffDeskEnabled ? salesmen[0] ?? owner : undefined;
    if (staffDeskEnabled) {
      if (intent.routeToOwnerVip && owner) {
        assignedUser = owner;
      } else if (salesmen.length > 0) {
        assignedUser = salesmen[state.salesmanRoundRobinIdx % salesmen.length];
        state.salesmanRoundRobinIdx += 1;
      }
    }

    const leadCode = repo.nextLeadCode();
    const lead: Lead = {
      id: `lead-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      shopId: SHOP_ID,
      leadCode,
      sourceChannel: input.sourceChannel ?? 'direct',
      customerPhone: normalizedPhone,
      customerName: input.customerName?.trim() || 'Website Prospect',
      estate: input.estate?.trim() || 'Nairobi',
      estimatorSnapshot: input.estimatorSnapshot,
      estMinKes: Math.round(input.estMinKes),
      estMaxKes: Math.round(input.estMaxKes),
      intentScore: intent.intentScore,
      intentReason: intent.intentReason,
      assignedTo: staffDeskEnabled ? assignedUser?.id : undefined,
      status: staffDeskEnabled ? 'new' : 'needs_followup',
      createdAt: new Date().toISOString(),
    };

    // Persist in centralized ledger BEFORE generating wa.me link
    state.leads.unshift(lead);

    let ownerNotificationSent = false;
    if (intent.routeToOwnerVip && owner) {
      ownerNotificationSent = true;
      repo.pushOutboxMessage(
        owner.phone,
        `VIP LEAD ${leadCode} (${intent.intentScore.toUpperCase()}): ${lead.customerName} in ${lead.estate} — Est KES ${lead.estMinKes.toLocaleString()}–${lead.estMaxKes.toLocaleString()}. Reason: ${intent.intentReason}`,
        'whatsapp'
      );
    }

    const summaryText = `Habari Al-Noor Atelier! Quote ${leadCode} (${lead.estate}): ${input.windowCount} windows, Est KES ${lead.estMinKes.toLocaleString()}–${lead.estMaxKes.toLocaleString()}. Name: ${lead.customerName}`;
    const whatsappUrl = `https://wa.me/${shop.whatsappOfficialNumber}?text=${encodeURIComponent(summaryText)}`;

    return {
      lead,
      leadCode: lead.leadCode,
      trackingLeadId: lead.id,
      whatsappUrl,
      assignedToName: staffDeskEnabled ? (assignedUser?.fullName ?? shop.name) : shop.name,
      ownerNotificationSent,
    };
  });
}

export function isWithinEatBusinessHours(now = new Date()): boolean {
  // EAT is UTC+3
  const eatHour = (now.getUTCHours() + 3) % 24;
  return eatHour >= 8 && eatHour < 20;
}

export function runSlaSweep(
  options?: { now?: Date; forceBusinessHours?: boolean; slaMinutes?: number },
  repo: AtelierRepository = db
) {
  const now = options?.now ?? new Date();
  const slaMinutes = options?.slaMinutes ?? 15;
  const inHours = options?.forceBusinessHours || isWithinEatBusinessHours(now);

  if (!inHours) {
    return { skipped: true, reason: 'Outside 08:00-20:00 EAT business hours', escalatedCount: 0, escalatedLeads: [] };
  }

  const state = repo.getRawState();
  const salesmen = state.users.filter((u) => u.role === 'salesman' && u.isActive);
  const owner = state.users.find((u) => u.role === 'owner');
  const escalatedLeads: Lead[] = [];

  for (const lead of state.leads) {
    if (lead.status !== 'new' || lead.slaEscalatedAt) continue;
    const ageMinutes = (now.getTime() - new Date(lead.createdAt).getTime()) / 60_000;
    if (ageMinutes >= slaMinutes) {
      const prevAssignee = lead.assignedTo;
      const nextAssignee = salesmen.find((s) => s.id !== prevAssignee) ?? owner ?? salesmen[0];
      lead.assignedTo = nextAssignee?.id;
      lead.slaEscalatedAt = now.toISOString();

      state.slaEscalationLogs.unshift({
        id: `sla-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        leadCode: lead.leadCode,
        fromUserId: prevAssignee,
        toUserId: nextAssignee?.id,
        reason: `Unclaimed for ${Math.round(ageMinutes)}m (> ${slaMinutes}m SLA)`,
        createdAt: now.toISOString(),
      });

      if (owner) {
        repo.pushOutboxMessage(
          owner.phone,
          `SLA ALERT: Lead ${lead.leadCode} (${lead.estate}) unclaimed for ${Math.round(ageMinutes)}m. Reassigned to ${nextAssignee?.fullName ?? 'Owner'}.`,
          'whatsapp'
        );
      }
      escalatedLeads.push(lead);
    }
  }

  return {
    skipped: false,
    escalatedCount: escalatedLeads.length,
    escalatedLeads,
  };
}

export interface ChannelAttributionRow {
  channel: SourceChannel;
  label: string;
  leadsCount: number;
  visitsBooked: number;
  paidOrders: number;
  verifiedRevenueKes: number;
  actualMpesaCollectedKes: number;
}

export function computeMarketingAttribution(repo: AtelierRepository = db): ChannelAttributionRow[] {
  const state = repo.getRawState();
  const channels: Array<{ channel: SourceChannel; label: string }> = [
    { channel: 'tiktok', label: 'TikTok' },
    { channel: 'google', label: 'Google Search' },
    { channel: 'instagram', label: 'Instagram' },
    { channel: 'whatsapp', label: 'WhatsApp Direct' },
    { channel: 'direct', label: 'Walk-In / Direct' },
  ];

  return channels.map(({ channel, label }) => {
    const channelLeads = state.leads.filter((l) => l.sourceChannel === channel && l.status !== 'lost');
    const visitsBooked = channelLeads.filter((l) => l.status === 'visit_booked' || l.status === 'converted').length;

    const channelOrders = state.orders.filter((o) => {
      if (o.status === 'cancelled') return false;
      const linkedLead = o.leadId ? state.leads.find((l) => l.id === o.leadId) : undefined;
      const resolvedChannel = o.sourceChannel ?? linkedLead?.sourceChannel ?? 'direct';
      return resolvedChannel === channel;
    });

    const paidOrders = channelOrders.filter((o) => o.depositPaidKes > 0 || o.paymentMethod === 'credit_14d').length;
    const verifiedRevenueKes = channelOrders.reduce((sum, o) => sum + o.totalAgreedKes, 0);

    // Strict completed M-Pesa receipts attributed via linked order or lead (matches daily-summary.ts)
    const actualMpesaCollectedKes = state.mpesaTransactions
      .filter((tx) => tx.status === 'completed')
      .filter((tx) => {
        const linkedOrder = tx.orderId ? state.orders.find((o) => o.id === tx.orderId) : undefined;
        const linkedLead = tx.leadId
          ? state.leads.find((l) => l.id === tx.leadId)
          : linkedOrder?.leadId
            ? state.leads.find((l) => l.id === linkedOrder.leadId)
            : undefined;
        const resolved = linkedOrder?.sourceChannel ?? linkedLead?.sourceChannel ?? 'direct';
        return resolved === channel;
      })
      .reduce((sum, tx) => sum + tx.amountKes, 0);

    return {
      channel,
      label,
      leadsCount: channelLeads.length,
      visitsBooked,
      paidOrders,
      verifiedRevenueKes,
      actualMpesaCollectedKes,
    };
  });
}

export function buildDailyOwnerPulseDigest(repo: AtelierRepository = db) {
  const state = repo.getRawState();
  const metrics = computeMerchantMetrics({
    txs: state.mpesaTransactions,
    leads: state.leads,
    orders: state.orders,
    fabrics: state.fabrics,
    rolls: state.fabricRolls,
  });
  const nonLostLeads = state.leads.filter((l) => l.status !== 'lost');
  const claimedCount = nonLostLeads.filter((l) => Boolean(l.claimedAt) || l.status !== 'new').length;
  const breachedCount = state.leads.filter(
    (l) => l.slaEscalatedAt || (l.status === 'new' && Date.now() - new Date(l.createdAt).getTime() > 15 * 60_000)
  ).length;
  const lowSkuStates = state.fabrics
    .map((f) => ({ fab: f, st: getFabricLowStockState(f, state.fabricRolls, LOW_STOCK_THRESHOLD_METERS) }))
    .filter((x) => x.st.physicallyLow);
  const lowSkuIds = new Set(lowSkuStates.map((x) => x.fab.id));
  const flaggedFabrics = state.fabrics.filter((f) => f.lowStockManual && !lowSkuIds.has(f.id));
  const remnantRolls = state.fabrics.flatMap(
    (f) => getFabricLowStockState(f, state.fabricRolls, LOW_STOCK_THRESHOLD_METERS).remnantRolls
  );

  return {
    timestampEat: '20:00 EAT',
    totalQuotes: metrics.openQuotesCount,
    pipelineValueKes: metrics.openQuotesValueKes,
    paidTodayEatKes: metrics.paidTodayEatKes,
    paidThisMonthEatKes: metrics.paidThisMonthEatKes,
    outstandingBalancesKes: metrics.outstandingBalancesKes,
    ordersWithBalanceCount: metrics.ordersWithBalanceCount,
    claimedCount,
    breachedCount,
    mpesaCollectedKes: metrics.totalCollectedKes,
    lowRollsCount: metrics.lowStockCount,
    lowRollCodes: lowSkuStates.map((x) => `${x.fab.sku} (${x.st.totalUnreservedMeters.toFixed(1)}m)`),
    remnantRollCodes: remnantRolls.map((r) => `${r.rollCode} (${(r.availableMeters - r.reservedMeters).toFixed(1)}m)`),
    flaggedLowSkus: flaggedFabrics.map((f) => f.sku),
    whatsappDigestText: [
      `AL-NOOR ATELIER — 8:00 PM EAT OWNER PULSE`,
      `• Cash Collected Today: KES ${metrics.paidTodayEatKes.toLocaleString()} (This Month: KES ${metrics.paidThisMonthEatKes.toLocaleString()})`,
      `• Owed on Active Orders: KES ${metrics.outstandingBalancesKes.toLocaleString()} (${metrics.ordersWithBalanceCount} orders)`,
      `• Open Quotes: ${metrics.openQuotesCount} (Est. KES ${metrics.openQuotesValueKes.toLocaleString()} · ${metrics.unansweredCount} needing reply)`,
      `• Staff SLA: ${claimedCount} Claimed | ${breachedCount} Breached (>15m)`,
      `• Low Stock: ${lowSkuStates.length} item(s) under ${LOW_STOCK_THRESHOLD_METERS}m [${lowSkuStates.map((x) => x.fab.sku).join(', ') || 'All in stock'}]${flaggedFabrics.length > 0 ? ` · ${flaggedFabrics.length} flagged [${flaggedFabrics.map((f) => f.sku).join(', ')}]` : ''}`,
    ].join('\n'),
  };
}

export interface ConvertLeadToOrderInput {
  leadId?: string;
  leadCode?: string;
  depositPaidKes: number;
  totalAgreedKes?: number;
  paymentMethod?: 'mpesa' | 'cash' | 'rtgs';
  receiptRef?: string;
}

export function convertLeadToOrder(
  input: ConvertLeadToOrderInput,
  repo: AtelierRepository = db
): { ok: true; order: Order; transaction: MpesaTransaction | null; trackingUrl: string } | { ok: false; error: string } {
  const lead = input.leadId
    ? repo.getLeadById(input.leadId)
    : input.leadCode
      ? repo.getLeadByCode(input.leadCode)
      : undefined;

  if (!lead) {
    return { ok: false, error: 'Quote lead not found.' };
  }

  const rawState = repo.getRawState();
  const depositPaidKes = Math.max(0, Math.round(Number(input.depositPaidKes) || 0));
  const fallbackTotal =
    lead.estMaxKes > 0
      ? Math.round((lead.estMinKes + lead.estMaxKes) / 2)
      : Math.max(depositPaidKes, 1000);
  const totalAgreedKes =
    input.totalAgreedKes && Number.isFinite(Number(input.totalAgreedKes)) && Number(input.totalAgreedKes) > 0
      ? Math.round(Number(input.totalAgreedKes))
      : Math.max(fallbackTotal, depositPaidKes);

  const method: 'mpesa' | 'cash' | 'rtgs' =
    input.paymentMethod === 'cash' || input.paymentMethod === 'rtgs' ? input.paymentMethod : 'mpesa';
  const receiptRef = (input.receiptRef || '').trim().toUpperCase();
  const nowIso = new Date().toISOString();

  // Check if already converted to an order
  const existingOrder = rawState.orders.find((o) => o.leadId === lead.id);
  if (existingOrder) {
    if (depositPaidKes > 0) {
      existingOrder.depositPaidKes = Math.min(
        existingOrder.totalAgreedKes,
        existingOrder.depositPaidKes + depositPaidKes
      );
      existingOrder.paymentMethod = method;
      const tx: MpesaTransaction = {
        id: `mp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        shopId: repo.getShop().id,
        orderId: existingOrder.id,
        leadId: lead.id,
        mpesaReceipt: receiptRef || `${method.toUpperCase()}-${Date.now().toString().slice(-6)}`,
        phone: existingOrder.customerPhone,
        amountKes: depositPaidKes,
        purpose: 'deposit',
        status: 'completed',
        createdAt: nowIso,
      };
      rawState.mpesaTransactions.unshift(tx);
      repo.addOrderPayment({
        id: `op-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        orderId: existingOrder.id,
        amountKes: depositPaidKes,
        method: method === 'cash' ? 'CASH_DRAWER' : method === 'rtgs' ? 'RTGS' : 'MPESA',
        purpose: 'deposit',
        reference: tx.mpesaReceipt,
        payerPhone: existingOrder.customerPhone,
        recordedBy: lead.ownerId || lead.assignedTo || 'Team',
        createdAt: nowIso,
      });
      if (existingOrder.depositPaidKes > 0 && existingOrder.lifecycleStage === 'QUOTED') {
        existingOrder.lifecycleStage = 'DEPOSIT_PAID';
      }
      existingOrder.milestonePhotos.push({
        stage: existingOrder.status,
        label: `Payment Recorded (${method.toUpperCase()})`,
        url: 'svg://mpesa-receipt',
        timestamp: nowIso,
        note: `Recorded KES ${depositPaidKes.toLocaleString()} via ${method.toUpperCase()}${receiptRef ? ` (Ref: ${receiptRef})` : ''}.`,
      });
      return {
        ok: true,
        order: existingOrder,
        transaction: tx,
        trackingUrl: `/track/${existingOrder.trackingToken}`,
      };
    }
    return {
      ok: true,
      order: existingOrder,
      transaction: null,
      trackingUrl: `/track/${existingOrder.trackingToken}`,
    };
  }

  const orderCode = repo.nextOrderCode();
  const trackingToken = crypto.randomBytes(6).toString('base64url');
  const order: Order = {
    id: `ord-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    shopId: repo.getShop().id,
    orderCode,
    trackingToken,
    orderType: 'retail',
    leadId: lead.id,
    customerName: lead.customerName || 'Atelier Client',
    customerPhone: lead.customerPhone,
    estateOrTown: lead.estate || 'Nairobi',
    totalAgreedKes,
    visitFeeCreditedKes: 0,
    depositPaidKes: Math.min(totalAgreedKes, depositPaidKes),
    paymentMethod: method,
    status: lead.measuredSummary ? 'measured' : 'visit_booked',
    lifecycleStage: depositPaidKes > 0 ? 'DEPOSIT_PAID' : 'QUOTED',
    fulfillmentType: 'CUSTOM_SEWN',
    ownerId: lead.ownerId || lead.assignedTo,
    measuredSummary: lead.measuredSummary,
    sourceChannel: lead.sourceChannel,
    milestonePhotos: [
      {
        stage: lead.measuredSummary ? 'measured' : 'visit_booked',
        label: `Order Created from ${lead.leadCode}`,
        url: 'svg://mpesa-receipt',
        timestamp: nowIso,
        note:
          depositPaidKes > 0
            ? `Deposit KES ${depositPaidKes.toLocaleString()} recorded via ${method.toUpperCase()}${receiptRef ? ` (Ref: ${receiptRef})` : ''}.`
            : `Order opened from quote ${lead.leadCode}.`,
      },
    ],
    createdAt: nowIso,
  };

  rawState.orders.unshift(order);
  lead.status = 'converted';

  let transaction: MpesaTransaction | null = null;
  if (depositPaidKes > 0) {
    transaction = {
      id: `mp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      shopId: repo.getShop().id,
      orderId: order.id,
      leadId: lead.id,
      mpesaReceipt: receiptRef || `${method.toUpperCase()}-${Date.now().toString().slice(-6)}`,
      phone: order.customerPhone,
      amountKes: depositPaidKes,
      purpose: 'deposit',
      status: 'completed',
      createdAt: nowIso,
    };
    rawState.mpesaTransactions.unshift(transaction);
    repo.addOrderPayment({
      id: `op-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      orderId: order.id,
      amountKes: depositPaidKes,
      method: method === 'cash' ? 'CASH_DRAWER' : method === 'rtgs' ? 'RTGS' : 'MPESA',
      purpose: 'deposit',
      reference: transaction.mpesaReceipt,
      payerPhone: order.customerPhone,
      recordedBy: lead.ownerId || lead.assignedTo || 'Team',
      createdAt: nowIso,
    });
  }

  return {
    ok: true,
    order,
    transaction,
    trackingUrl: `/track/${order.trackingToken}`,
  };
}

export async function reserveStockForConvertedOrder(
  order: Order,
  lead: Lead,
  actor: string,
  repo: AtelierRepository = db
): Promise<{
  reserved: Array<{ fabricSku: string; meters: number; dyeLot: string }>;
  shortages: Array<{ fabricSku: string; metersNeeded: number; message: string }>;
}> {
  const reserved: Array<{ fabricSku: string; meters: number; dyeLot: string }> = [];
  const shortages: Array<{ fabricSku: string; metersNeeded: number; message: string }> = [];

  // Skip if this order already has active/settled stock allocations
  if (order.stockAllocations && order.stockAllocations.some((a) => a.status !== 'released')) {
    return { reserved, shortages };
  }

  const snapWindows = (lead.estimatorSnapshot as { windows?: Array<{ fabricId?: string; fabricSku?: string; mainMeters?: number }> } | undefined)?.windows;
  if (!Array.isArray(snapWindows) || snapWindows.length === 0) {
    return { reserved, shortages };
  }

  // Group total meters needed per fabric SKU so dye-lot allocation stays uniform
  const byFabric = new Map<string, { fabricId: string; fabricSku: string; meters: number }>();
  for (const w of snapWindows) {
    const meters = Number(w.mainMeters ?? 0);
    if (!Number.isFinite(meters) || meters <= 0) continue;
    const fab =
      (w.fabricId ? repo.getFabricById(w.fabricId) : undefined) ??
      (w.fabricSku ? repo.getFabricBySku(w.fabricSku) : undefined);
    if (!fab) continue;
    const existing = byFabric.get(fab.id) ?? { fabricId: fab.id, fabricSku: fab.sku, meters: 0 };
    existing.meters = Number((existing.meters + meters).toFixed(2));
    byFabric.set(fab.id, existing);
  }

  for (const req of byFabric.values()) {
    const lockRes = await reserveFabricMetersAtomic(
      {
        fabricId: req.fabricId,
        metersNeeded: req.meters,
        orderId: order.id,
        referenceType: 'order',
        referenceCode: order.orderCode,
        actor,
        note: `Auto-reserved on quote conversion (${lead.leadCode})`,
      },
      repo
    );
    if (lockRes.ok) {
      reserved.push({
        fabricSku: req.fabricSku,
        meters: req.meters,
        dyeLot: lockRes.allocations[0]?.dyeLot ?? 'LOT',
      });
    } else {
      shortages.push({
        fabricSku: req.fabricSku,
        metersNeeded: req.meters,
        message: lockRes.message,
      });
    }
  }

  return { reserved, shortages };
}
