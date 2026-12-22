import crypto from 'node:crypto';
import { scoreLeadIntent } from './ai/intent-scorer.ts';
import { db, SHOP_ID, type AtelierRepository } from './db/repository.ts';
import type { Lead, MpesaTransaction, Order, SourceChannel } from './db/types.ts';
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
  const activeLeads = state.leads.filter((l) => l.status !== 'lost');
  const pipelineValueKes = activeLeads.reduce((sum, l) => sum + Math.round((l.estMinKes + l.estMaxKes) / 2), 0);
  const claimedCount = activeLeads.filter((l) => Boolean(l.claimedAt) || l.status !== 'new').length;
  const breachedCount = state.leads.filter(
    (l) => l.slaEscalatedAt || (l.status === 'new' && Date.now() - new Date(l.createdAt).getTime() > 15 * 60_000)
  ).length;
  const mpesaCollectedKes = state.mpesaTransactions
    .filter((t) => t.status === 'completed')
    .reduce((sum, t) => sum + t.amountKes, 0);
  const lowRolls = state.fabricRolls.filter((r) => r.availableMeters - r.reservedMeters < 6.0);

  return {
    timestampEat: '20:00 EAT',
    totalQuotes: activeLeads.length,
    pipelineValueKes,
    claimedCount,
    breachedCount,
    mpesaCollectedKes,
    lowRollsCount: lowRolls.length,
    lowRollCodes: lowRolls.map((r) => `${r.rollCode} (${(r.availableMeters - r.reservedMeters).toFixed(1)}m)`),
    whatsappDigestText: [
      `AL-NOOR ATELIER — 8:00 PM EAT OWNER PULSE`,
      `• Active Quotes: ${activeLeads.length} (Est. KES ${pipelineValueKes.toLocaleString()})`,
      `• Staff SLA: ${claimedCount} Claimed | ${breachedCount} Breached (>15m)`,
      `• M-Pesa Collected: KES ${mpesaCollectedKes.toLocaleString()}`,
      `• Low Stock Rolls (<6m): ${lowRolls.length} [${lowRolls.map((r) => r.rollCode).join(', ') || 'None'}]`,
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
  }

  return {
    ok: true,
    order,
    transaction,
    trackingUrl: `/track/${order.trackingToken}`,
  };
}
