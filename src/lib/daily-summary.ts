import { db, type AtelierRepository } from './db/repository.ts';
import type {
  DailySummaryConfig,
  DailySummaryDispatchRecord,
  Lead,
  MpesaPurpose,
  OrderStatus,
  SourceChannel,
  User,
} from './db/types.ts';
import { normalizeEastAfricaPhone } from './phone.ts';
import type { WhatsAppInteractivePayload } from './integrations/whatsapp-client.ts';

import {
  computeMerchantMetrics,
  getEatClock,
  getFabricLowStockState,
  getLeadMidpointKes,
  getRollUnreservedMeters,
  isLeadCalledStatus,
  isLeadNeedingReply,
  isLeadVisitBookedStatus,
  isOpenQuoteLead,
  type EatClockParts,
} from './metrics.ts';

export { getEatClock, type EatClockParts };

export interface ExecutiveOverdueLeadDetail {
  leadCode: string;
  customerName: string;
  ageLabel: string;
  estMidKes: number;
}

export interface ExecutiveStaffRow {
  userId: string;
  fullName: string;
  role: User['role'];
  desk: string;
  phone: string;
  totalAssigned: number;
  claimedCount: number;
  claimRatePct: number;
  visitBookedCount: number;
  convertedCount: number;
  wonRevenueKes: number;
  openFollowUpCount: number;
  waitingReplyCount: number;
  lostCount: number;
  overdueCount: number;
  overdueLeadCodes: string[];
  overdueLeads: ExecutiveOverdueLeadDetail[];
  escalatedCount: number;
  avgQuoteKes: number;
  status: 'on_track' | 'watch' | 'attention';
}

export interface ExecutiveChannelRow {
  channel: SourceChannel;
  label: string;
  leadsCount: number;
  visitsBooked: number;
  paidOrders: number;
  conversionPct: number;
  agreedOrderValueKes: number;
  actualMpesaCollectedKes: number;
}

export interface ExecutiveLowRollRow {
  rollId: string;
  rollCode: string;
  fabricSku: string;
  fabricName: string;
  dyeLot: string;
  availableMeters: number;
  reservedMeters: number;
  unreservedMeters: number;
  skuTotalMeters?: number;
  otherHealthyMeters?: number;
}

export interface ExecutiveLowFabricRow {
  fabricId: string;
  fabricSku: string;
  fabricName: string;
  totalUnreservedMeters: number;
  maxDyeLotMeters: number;
  bestDyeLot: string | null;
  rollCount: number;
  reason: 'sku_total_low' | 'dye_lot_fragmented';
}

export interface ExecutiveOrderSummaryRow {
  id: string;
  orderCode: string;
  trackingToken: string;
  orderType: 'retail' | 'wholesale';
  customerName: string;
  customerPhone: string;
  estateOrTown: string;
  status: OrderStatus;
  paymentMethod: string;
  totalAgreedKes: number;
  depositPaidKes: number;
  balanceKes: number;
  sourceChannel: SourceChannel;
  waybillCode?: string;
  busCompany?: string;
  plateNumber?: string;
  createdAt: string;
}

export interface ExecutivePriorityItem {
  severity: 'high' | 'medium' | 'info';
  category: 'SLA' | 'Inventory' | 'Finance' | 'Catalog' | 'Logistics';
  title: string;
  detail: string;
  targetCode?: string;
}

export interface ExecutiveDailySummary {
  generatedAt: string;
  eat: EatClockParts;
  shopName: string;
  mpesaShortcode: string;
  config: DailySummaryConfig;
  revenue: {
    paidTodayEatKes: number;
    paidTodayTxCount: number;
    paidThisMonthEatKes: number;
    paidThisMonthTxCount: number;
    completedMpesaKes: number;
    completedTxCount: number;
    pendingTxCount: number;
    failedTxCount: number;
    mpesaByPurpose: Record<MpesaPurpose, { amountKes: number; count: number }>;
    activeOrdersValueKes: number;
    retailOrdersValueKes: number;
    wholesaleOrdersValueKes: number;
    totalDepositsRecordedKes: number;
    outstandingBalancesKes: number;
    ordersWithBalanceCount: number;
    readyToCollectKes: number;
    readyToCollectCount: number;
    b2bCreditUsedKes: number;
    b2bCreditLimitKes: number;
  };
  pipeline: {
    activeQuotesCount: number;
    lostQuotesCount: number;
    pipelineMidpointKes: number;
    avgQuoteMidpointKes: number;
    highTicketCount: number;
    b2bIntentCount: number;
    byStatus: {
      new: number;
      contacted: number;
      visit_booked: number;
      converted: number;
      lost: number;
    };
    topEstates: Array<{ estate: string; quotesCount: number; midpointKes: number }>;
  };
  staffSla: {
    slaThresholdMinutes: number;
    claimedCount: number;
    activeBreachedCount: number;
    historicalBreachedCount: number;
    escalationEventsCount: number;
    unassignedOverdueLeads: ExecutiveOverdueLeadDetail[];
    salesmen: ExecutiveStaffRow[];
  };
  marketing: {
    topByMpesaLabel: string;
    topByMpesaKes: number;
    topByAgreedLabel: string;
    topByAgreedKes: number;
    attributionNote: string;
    channels: ExecutiveChannelRow[];
  };
  ordersLogistics: {
    totalActiveOrders: number;
    dispatchedCount: number;
    installedCount: number;
    cancelledCount: number;
    pendingDispatchCount: number;
    stageCounts: Record<OrderStatus, number>;
    orders: ExecutiveOrderSummaryRow[];
  };
  inventory: {
    publishedFabricsCount: number;
    draftFabricsCount: number;
    draftSkus: string[];
    totalRollsCount: number;
    totalUnreservedMeters: number;
    lowStockThresholdMeters: number;
    lowStockFabrics: ExecutiveLowFabricRow[];
    lowStockRolls: ExecutiveLowRollRow[];
    remnantRolls: Array<ExecutiveLowRollRow & { skuTotalMeters: number; otherHealthyMeters: number }>;
    flaggedLowFabrics: Array<{ fabricId: string; fabricSku: string; fabricName: string; unreservedMeters: number }>;
  };
  fundiFloor: {
    totalTickets: number;
    completedTickets: number;
    pendingTickets: number;
    completionPct: number;
    pendingTicketCodes: string[];
  };
  recommendations: ExecutivePriorityItem[];
  whatsappFormattedText: string;
}

const CHANNEL_LABELS: Record<SourceChannel, string> = {
  tiktok: 'TikTok',
  google: 'Google Search',
  instagram: 'Instagram',
  whatsapp: 'WhatsApp Direct',
  direct: 'Walk-In / Direct',
};

const ORDER_STAGES: OrderStatus[] = [
  'visit_booked',
  'measured',
  'cutting',
  'tailoring',
  'qc_ready',
  'dispatched',
  'installed',
  'cancelled',
];

function fmtKes(amount: number): string {
  return `KES ${Math.round(amount).toLocaleString('en-KE')}`;
}

function formatAgeShort(createdAt: string, nowMs: number): string {
  const createdMs = new Date(createdAt).getTime();
  if (!Number.isFinite(createdMs)) return 'overdue';
  const mins = Math.max(0, Math.floor((nowMs - createdMs) / 60_000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function resolveLeadHandlerUserId(lead: Pick<Lead, 'assignedTo' | 'ownerId'>, users: User[]): string | undefined {
  const byKey = new Map<string, string>();
  for (const u of users) {
    byKey.set(u.id.toLowerCase(), u.id);
    if (u.fullName) {
      byKey.set(u.fullName.trim().toLowerCase(), u.id);
    }
  }
  const tryResolve = (raw?: string): string | undefined => {
    const trimmed = raw?.trim();
    if (!trimmed) return undefined;
    return byKey.get(trimmed.toLowerCase());
  };
  return tryResolve(lead.assignedTo) ?? tryResolve(lead.ownerId);
}

export function buildExecutiveDailySummary(
  repo: AtelierRepository = db,
  overrideConfig?: Partial<DailySummaryConfig>,
  now = new Date()
): ExecutiveDailySummary {
  const state = repo.getRawState();
  const shop = repo.getShop();
  const baseConfig = repo.getDailySummaryConfig();
  const config: DailySummaryConfig = {
    ...baseConfig,
    ...overrideConfig,
    recipientPhones: overrideConfig?.recipientPhones ?? baseConfig.recipientPhones,
    includedSections: {
      ...baseConfig.includedSections,
      ...(overrideConfig?.includedSections ?? {}),
      fundiFloor: Boolean(
        shop.featureFlags.enableFundiWorkbench &&
          (overrideConfig?.includedSections?.fundiFloor ?? baseConfig.includedSections.fundiFloor)
      ),
    },
  };
  const eat = getEatClock(now);
  const nowMs = now.getTime();
  const slaThresholdMs = config.slaThresholdMinutes * 60_000;

  const metrics = computeMerchantMetrics({
    txs: state.mpesaTransactions,
    leads: state.leads,
    orders: state.orders,
    fabrics: state.fabrics,
    rolls: state.fabricRolls,
    lowStockThresholdMeters: config.lowStockThresholdMeters,
    now,
  });

  // --- 1. Revenue & M-Pesa ---
  const mpesaByPurpose: Record<MpesaPurpose, { amountKes: number; count: number }> = {
    visit_fee: { amountKes: 0, count: 0 },
    deposit: { amountKes: 0, count: 0 },
    balance: { amountKes: 0, count: 0 },
    b2b_invoice: { amountKes: 0, count: 0 },
  };
  let pendingTxCount = 0;
  let failedTxCount = 0;

  for (const tx of state.mpesaTransactions) {
    if (tx.status === 'completed') {
      mpesaByPurpose[tx.purpose].amountKes += tx.amountKes;
      mpesaByPurpose[tx.purpose].count += 1;
    } else if (tx.status === 'pending') {
      pendingTxCount += 1;
    } else {
      failedTxCount += 1;
    }
  }
  const completedMpesaKes = metrics.totalCollectedKes;
  const completedTxCount = metrics.completedTxCount;

  const activeOrders = state.orders.filter((o) => o.status !== 'cancelled');
  const activeOrdersValueKes = activeOrders.reduce((s, o) => s + o.totalAgreedKes, 0);
  const retailOrdersValueKes = activeOrders
    .filter((o) => o.orderType === 'retail')
    .reduce((s, o) => s + o.totalAgreedKes, 0);
  const wholesaleOrdersValueKes = activeOrders
    .filter((o) => o.orderType === 'wholesale')
    .reduce((s, o) => s + o.totalAgreedKes, 0);
  const totalDepositsRecordedKes = activeOrders.reduce((s, o) => s + o.depositPaidKes, 0);
  const outstandingBalancesKes = metrics.outstandingBalancesKes;

  const b2bDealers = state.users.filter((u) => u.role === 'b2b_dealer');
  const b2bCreditUsedKes = b2bDealers.reduce((s, u) => s + u.creditUsedKes, 0);
  const b2bCreditLimitKes = b2bDealers.reduce((s, u) => s + u.creditLimitKes, 0);

  // --- 2. Pipeline & Estates (strictly open quotes — excludes converted, booked, and lost) ---
  const nonLostLeads = state.leads.filter((l) => l.status !== 'lost');
  const openLeads = state.leads.filter(isOpenQuoteLead);
  const lostLeads = state.leads.filter((l) => l.status === 'lost');
  const pipelineMidpointKes = metrics.openQuotesValueKes;
  const avgQuoteMidpointKes = openLeads.length > 0 ? Math.round(pipelineMidpointKes / openLeads.length) : 0;
  const highTicketCount = openLeads.filter((l) => l.intentScore === 'high_ticket').length;
  const b2bIntentCount = openLeads.filter((l) => l.intentScore === 'b2b').length;

  const byStatus = {
    new: state.leads.filter((l) => l.status === 'new').length,
    contacted: state.leads.filter((l) => l.status === 'contacted').length,
    visit_booked: state.leads.filter((l) => l.status === 'visit_booked').length,
    converted: state.leads.filter((l) => l.status === 'converted').length,
    lost: lostLeads.length,
  };

  const estateBuckets = new Map<string, { quotesCount: number; midpointKes: number }>();
  for (const lead of openLeads) {
    const label = (lead.estate || 'Unspecified').trim();
    const cur = estateBuckets.get(label) ?? { quotesCount: 0, midpointKes: 0 };
    cur.quotesCount += 1;
    cur.midpointKes += getLeadMidpointKes(lead);
    estateBuckets.set(label, cur);
  }
  const topEstates = [...estateBuckets.entries()]
    .map(([estate, val]) => ({ estate, ...val }))
    .sort((a, b) => b.midpointKes - a.midpointKes)
    .slice(0, 5);

  // --- 3. Team & SLA Accountability ---
  const resolveRef = (raw?: string): string | undefined => {
    const trimmed = raw?.trim().toLowerCase();
    if (!trimmed) return undefined;
    const found = state.users.find(
      (u) => u.id.toLowerCase() === trimmed || u.fullName.trim().toLowerCase() === trimmed
    );
    return found?.id;
  };

  const leadHandlerIds = new Map<string, string | undefined>();
  for (const l of state.leads) {
    leadHandlerIds.set(l.id, resolveLeadHandlerUserId(l, state.users));
  }

  const teamUsers = state.users.filter((u) => {
    if (u.role === 'salesman') return true;
    if (u.role === 'owner') {
      const hasLead = state.leads.some((l) => leadHandlerIds.get(l.id) === u.id);
      const hasOrder = activeOrders.some((o) => resolveRef(o.ownerId) === u.id);
      return hasLead || hasOrder;
    }
    return false;
  });

  const claimedCount = nonLostLeads.filter((l) => Boolean(l.claimedAt) || !isLeadNeedingReply(l)).length;
  const activeBreachedLeads = state.leads.filter(
    (l) => isLeadNeedingReply(l) && nowMs - new Date(l.createdAt).getTime() > slaThresholdMs
  );
  const historicalBreachedCount = state.leads.filter(
    (l) =>
      Boolean(l.slaEscalatedAt) ||
      (isLeadNeedingReply(l) && nowMs - new Date(l.createdAt).getTime() > slaThresholdMs)
  ).length;

  const unassignedOverdueLeads: ExecutiveOverdueLeadDetail[] = activeBreachedLeads
    .filter((l) => !leadHandlerIds.get(l.id))
    .map((l) => ({
      leadCode: l.leadCode,
      customerName: l.customerName || 'Client',
      ageLabel: formatAgeShort(l.createdAt, nowMs),
      estMidKes: getLeadMidpointKes(l),
    }));

  const salesmen: ExecutiveStaffRow[] = teamUsers
    .map((u) => {
      const assigned = state.leads.filter((l) => leadHandlerIds.get(l.id) === u.id);
      const claimed = assigned.filter((l) => !isLeadNeedingReply(l)).length;
      const visitBooked = assigned.filter(isLeadVisitBookedStatus).length;
      const convertedLeads = assigned.filter((l) => l.status === 'converted');
      const converted = convertedLeads.length;
      const openFollowUpCount = assigned.filter(isLeadCalledStatus).length;
      const waitingReplyCount = assigned.filter(isLeadNeedingReply).length;
      const lostCount = assigned.filter((l) => l.status === 'lost').length;
      const overdue = assigned.filter(
        (l) => isLeadNeedingReply(l) && nowMs - new Date(l.createdAt).getTime() > slaThresholdMs
      );
      const overdueLeads: ExecutiveOverdueLeadDetail[] = overdue.map((l) => ({
        leadCode: l.leadCode,
        customerName: l.customerName || 'Client',
        ageLabel: formatAgeShort(l.createdAt, nowMs),
        estMidKes: getLeadMidpointKes(l),
      }));

      const convertedLeadIds = new Set(convertedLeads.map((l) => l.id));
      let wonRevenueKes = 0;
      const matchedLeadIds = new Set<string>();
      for (const ord of activeOrders) {
        if (ord.leadId && convertedLeadIds.has(ord.leadId)) {
          wonRevenueKes += ord.totalAgreedKes;
          matchedLeadIds.add(ord.leadId);
        } else if (!ord.leadId && resolveRef(ord.ownerId) === u.id) {
          wonRevenueKes += ord.totalAgreedKes;
        }
      }
      for (const cl of convertedLeads) {
        if (!matchedLeadIds.has(cl.id)) {
          wonRevenueKes += getLeadMidpointKes(cl);
        }
      }

      const escalated = assigned.filter((l) => Boolean(l.slaEscalatedAt)).length;
      const midpointSum = assigned.reduce((s, l) => s + getLeadMidpointKes(l), 0);
      const claimRatePct = assigned.length > 0 ? Math.round((claimed / assigned.length) * 100) : 100;
      const status: ExecutiveStaffRow['status'] =
        overdue.length > 0
          ? 'attention'
          : escalated > 0 || (u.role !== 'owner' && assigned.length > 0 && converted === 0 && visitBooked === 0)
            ? 'watch'
            : 'on_track';

      return {
        userId: u.id,
        fullName: u.fullName,
        role: u.role,
        desk: u.role === 'owner' ? 'Owner Desk' : u.companyOrTown ?? 'Sales Desk',
        phone: u.phone,
        totalAssigned: assigned.length,
        claimedCount: claimed,
        claimRatePct,
        visitBookedCount: visitBooked,
        convertedCount: converted,
        wonRevenueKes,
        openFollowUpCount,
        waitingReplyCount,
        lostCount,
        overdueCount: overdue.length,
        overdueLeadCodes: overdue.map((l) => l.leadCode),
        overdueLeads,
        escalatedCount: escalated,
        avgQuoteKes: assigned.length > 0 ? Math.round(midpointSum / assigned.length) : 0,
        status,
      };
    })
    .sort(
      (a, b) =>
        b.overdueCount - a.overdueCount ||
        b.escalatedCount - a.escalatedCount ||
        a.convertedCount - b.convertedCount ||
        b.lostCount - a.lostCount ||
        a.claimRatePct - b.claimRatePct
    );

  // --- 4. Marketing Channel Attribution (Agreed Value + Strict Completed M-Pesa) ---
  const channels: ExecutiveChannelRow[] = (['tiktok', 'google', 'instagram', 'whatsapp', 'direct'] as SourceChannel[])
    .map((channel) => {
      const chLeads = state.leads.filter((l) => l.sourceChannel === channel && l.status !== 'lost');
      const visitsBooked = chLeads.filter((l) => l.status === 'visit_booked' || l.status === 'converted').length;
      const chOrders = activeOrders.filter((o) => {
        const linkedLead = o.leadId ? state.leads.find((l) => l.id === o.leadId) : undefined;
        return (o.sourceChannel ?? linkedLead?.sourceChannel ?? 'direct') === channel;
      });
      const paidOrders = chOrders.filter((o) => o.depositPaidKes > 0 || o.paymentMethod === 'credit_14d').length;
      const agreedOrderValueKes = chOrders.reduce((s, o) => s + o.totalAgreedKes, 0);

      // Strict completed M-Pesa receipts attributed via linked order or lead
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
        .reduce((s, tx) => s + tx.amountKes, 0);

      const conversionPct = chLeads.length > 0 ? Math.round((visitsBooked / chLeads.length) * 100) : 0;

      return {
        channel,
        label: CHANNEL_LABELS[channel],
        leadsCount: chLeads.length,
        visitsBooked,
        paidOrders,
        conversionPct,
        agreedOrderValueKes,
        actualMpesaCollectedKes,
      };
    })
    .sort((a, b) => b.actualMpesaCollectedKes - a.actualMpesaCollectedKes || b.agreedOrderValueKes - a.agreedOrderValueKes);

  const topByMpesa = [...channels].sort((a, b) => b.actualMpesaCollectedKes - a.actualMpesaCollectedKes)[0];
  const topByAgreed = [...channels].sort((a, b) => b.agreedOrderValueKes - a.agreedOrderValueKes)[0];

  // --- 5. Orders & Logistics ---
  const stageCounts: Record<OrderStatus, number> = {
    visit_booked: 0,
    measured: 0,
    cutting: 0,
    tailoring: 0,
    qc_ready: 0,
    dispatched: 0,
    installed: 0,
    cancelled: 0,
  };
  for (const o of state.orders) {
    stageCounts[o.status] = (stageCounts[o.status] ?? 0) + 1;
  }

  const orderRows: ExecutiveOrderSummaryRow[] = [...state.orders]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((o) => {
      const linkedLead = o.leadId ? state.leads.find((l) => l.id === o.leadId) : undefined;
      return {
        id: o.id,
        orderCode: o.orderCode,
        trackingToken: o.trackingToken,
        orderType: o.orderType,
        customerName: o.customerName,
        customerPhone: o.customerPhone,
        estateOrTown: o.estateOrTown,
        status: o.status,
        paymentMethod: o.paymentMethod,
        totalAgreedKes: o.totalAgreedKes,
        depositPaidKes: o.depositPaidKes,
        balanceKes: Math.max(0, o.totalAgreedKes - o.depositPaidKes),
        sourceChannel: o.sourceChannel ?? linkedLead?.sourceChannel ?? 'direct',
        waybillCode: o.waybillInfo?.waybillCode,
        busCompany: o.waybillInfo?.busCompany,
        plateNumber: o.waybillInfo?.plateNumber,
        createdAt: o.createdAt,
      };
    });

  const pendingDispatchCount = activeOrders.filter((o) => o.status === 'qc_ready' && !o.waybillInfo).length;

  // --- 6. Inventory & Low Stock (Industry SKU & Single-Dye-Lot Level) ---
  const publishedFabricsCount = state.fabrics.filter((f) => f.isPublished).length;
  const draftFabrics = state.fabrics.filter((f) => !f.isPublished);
  const totalUnreservedMeters = state.fabricRolls.reduce(
    (s, r) => s + Math.max(0, r.availableMeters - r.reservedMeters),
    0
  );

  const lowStockFabrics: ExecutiveLowFabricRow[] = [];
  const lowStockRolls: ExecutiveLowRollRow[] = [];
  const remnantRolls: Array<ExecutiveLowRollRow & { skuTotalMeters: number; otherHealthyMeters: number }> = [];
  const lowSkuKeys = new Set<string>();
  const flaggedBySku = new Map<string, { fabricId: string; fabricSku: string; fabricName: string; unreservedMeters: number }>();

  for (const fab of state.fabrics) {
    const fabRolls = state.fabricRolls.filter((r) => r.fabricId === fab.id);
    const st = getFabricLowStockState(fab, fabRolls, config.lowStockThresholdMeters);
    const skuKey = fab.sku.toUpperCase();

    if (st.physicallyLow) {
      if (!lowSkuKeys.has(skuKey)) {
        lowSkuKeys.add(skuKey);
        lowStockFabrics.push({
          fabricId: fab.id,
          fabricSku: fab.sku,
          fabricName: fab.name,
          totalUnreservedMeters: st.totalUnreservedMeters,
          maxDyeLotMeters: st.maxDyeLotMeters,
          bestDyeLot: st.bestDyeLot,
          rollCount: fabRolls.length,
          reason: st.totalUnreservedMeters < config.lowStockThresholdMeters ? 'sku_total_low' : 'dye_lot_fragmented',
        });
      }
      for (const r of st.lowRolls) {
        lowStockRolls.push({
          rollId: r.id,
          rollCode: r.rollCode,
          fabricSku: fab.sku,
          fabricName: fab.name,
          dyeLot: r.dyeLot,
          availableMeters: r.availableMeters,
          reservedMeters: r.reservedMeters,
          unreservedMeters: getRollUnreservedMeters(r),
          skuTotalMeters: st.totalUnreservedMeters,
        });
      }
    } else {
      for (const r of st.remnantRolls) {
        const unres = getRollUnreservedMeters(r);
        remnantRolls.push({
          rollId: r.id,
          rollCode: r.rollCode,
          fabricSku: fab.sku,
          fabricName: fab.name,
          dyeLot: r.dyeLot,
          availableMeters: r.availableMeters,
          reservedMeters: r.reservedMeters,
          unreservedMeters: unres,
          skuTotalMeters: st.totalUnreservedMeters,
          otherHealthyMeters: Number(Math.max(0, st.totalUnreservedMeters - unres).toFixed(1)),
        });
      }
      if (st.flaggedLow && !flaggedBySku.has(skuKey)) {
        flaggedBySku.set(skuKey, {
          fabricId: fab.id,
          fabricSku: fab.sku,
          fabricName: fab.name,
          unreservedMeters: st.totalUnreservedMeters,
        });
      }
    }
  }

  lowStockFabrics.sort((a, b) => a.totalUnreservedMeters - b.totalUnreservedMeters || a.maxDyeLotMeters - b.maxDyeLotMeters);
  lowStockRolls.sort((a, b) => a.unreservedMeters - b.unreservedMeters);
  remnantRolls.sort((a, b) => a.unreservedMeters - b.unreservedMeters);
  const flaggedLowFabrics = [...flaggedBySku.values()].filter((f) => !lowSkuKeys.has(f.fabricSku.toUpperCase()));

  // --- 7. Fundi Floor ---
  const totalTickets = state.orderItems.length;
  const completedTickets = state.orderItems.filter((oi) => oi.fundiDone).length;
  const pendingTicketCodes = state.orderItems.filter((oi) => !oi.fundiDone).map((oi) => oi.ticketCode);
  const completionPct = totalTickets > 0 ? Math.round((completedTickets / totalTickets) * 100) : 100;

  // --- 8. Actionable Priorities ---
  const recommendations: ExecutivePriorityItem[] = [];
  for (const s of salesmen) {
    if (s.overdueCount > 0) {
      recommendations.push({
        severity: 'high',
        category: 'SLA',
        title: `Follow up with ${s.fullName} on ${s.overdueCount} overdue quote(s)`,
        detail: `${s.overdueLeadCodes.join(', ')} unanswered beyond ${config.slaThresholdMinutes} min SLA. Reassign or run SLA sweep.`,
        targetCode: s.overdueLeadCodes[0],
      });
    }
  }
  if (lowStockFabrics.length > 0) {
    recommendations.push({
      severity: 'high',
      category: 'Inventory',
      title: `Reorder ${lowStockFabrics.length} low-stock fabric(s) below ${config.lowStockThresholdMeters}m`,
      detail: lowStockFabrics
        .slice(0, 4)
        .map((f) => `${f.fabricSku} (${f.totalUnreservedMeters.toFixed(1)}m free)`)
        .join(', '),
      targetCode: lowStockFabrics[0].fabricSku,
    });
  }
  if (flaggedLowFabrics.length > 0) {
    recommendations.push({
      severity: 'medium',
      category: 'Inventory',
      title: `Review ${flaggedLowFabrics.length} manually flagged low fabric(s)`,
      detail: flaggedLowFabrics.map((f) => `${f.fabricSku} (${f.unreservedMeters.toFixed(1)}m free)`).join(', '),
      targetCode: flaggedLowFabrics[0].fabricSku,
    });
  }
  if (pendingDispatchCount > 0) {
    recommendations.push({
      severity: 'medium',
      category: 'Logistics',
      title: `Dispatch ${pendingDispatchCount} QC-ready order(s)`,
      detail: 'Orders passed quality check and are awaiting bus/cargo waybill assignment.',
    });
  }
  if (draftFabrics.length > 0) {
    recommendations.push({
      severity: 'info',
      category: 'Catalog',
      title: `Review & publish ${draftFabrics.length} draft fabric(s)`,
      detail: `Awaiting retail KES pricing confirmation: ${draftFabrics.map((f) => f.sku).join(', ')}.`,
      targetCode: draftFabrics[0].sku,
    });
  }
  if (outstandingBalancesKes > 0) {
    recommendations.push({
      severity: 'medium',
      category: 'Finance',
      title: `Collect ${fmtKes(outstandingBalancesKes)} in open order balances`,
      detail: `${activeOrders.filter((o) => o.totalAgreedKes > o.depositPaidKes).length} active order(s) have balances remaining prior to final handover.`,
    });
  }

  const partialSummary: Omit<ExecutiveDailySummary, 'whatsappFormattedText'> = {
    generatedAt: now.toISOString(),
    eat,
    shopName: shop.name,
    mpesaShortcode: shop.mpesaShortcode,
    config,
    revenue: {
      paidTodayEatKes: metrics.paidTodayEatKes,
      paidTodayTxCount: metrics.paidTodayTxCount,
      paidThisMonthEatKes: metrics.paidThisMonthEatKes,
      paidThisMonthTxCount: metrics.paidThisMonthTxCount,
      completedMpesaKes,
      completedTxCount,
      pendingTxCount,
      failedTxCount,
      mpesaByPurpose,
      activeOrdersValueKes,
      retailOrdersValueKes,
      wholesaleOrdersValueKes,
      totalDepositsRecordedKes,
      outstandingBalancesKes,
      ordersWithBalanceCount: metrics.ordersWithBalanceCount,
      readyToCollectKes: metrics.readyToCollectKes,
      readyToCollectCount: metrics.readyToCollectCount,
      b2bCreditUsedKes,
      b2bCreditLimitKes,
    },
    pipeline: {
      activeQuotesCount: openLeads.length,
      lostQuotesCount: lostLeads.length,
      pipelineMidpointKes,
      avgQuoteMidpointKes,
      highTicketCount,
      b2bIntentCount,
      byStatus,
      topEstates,
    },
    staffSla: {
      slaThresholdMinutes: config.slaThresholdMinutes,
      claimedCount,
      activeBreachedCount: activeBreachedLeads.length,
      historicalBreachedCount,
      escalationEventsCount: state.slaEscalationLogs.length,
      unassignedOverdueLeads,
      salesmen,
    },
    marketing: {
      topByMpesaLabel: topByMpesa?.label ?? 'Walk-In / Direct',
      topByMpesaKes: topByMpesa?.actualMpesaCollectedKes ?? 0,
      topByAgreedLabel: topByAgreed?.label ?? 'Walk-In / Direct',
      topByAgreedKes: topByAgreed?.agreedOrderValueKes ?? 0,
      attributionNote: 'Tracked via ?src= referral parameter stored on leads and carried to M-Pesa orders.',
      channels,
    },
    ordersLogistics: {
      totalActiveOrders: activeOrders.length,
      dispatchedCount: stageCounts.dispatched,
      installedCount: stageCounts.installed,
      cancelledCount: stageCounts.cancelled,
      pendingDispatchCount,
      stageCounts,
      orders: orderRows,
    },
    inventory: {
      publishedFabricsCount,
      draftFabricsCount: draftFabrics.length,
      draftSkus: draftFabrics.map((f) => f.sku),
      totalRollsCount: state.fabricRolls.length,
      totalUnreservedMeters: Number(totalUnreservedMeters.toFixed(1)),
      lowStockThresholdMeters: config.lowStockThresholdMeters,
      lowStockFabrics,
      lowStockRolls,
      remnantRolls,
      flaggedLowFabrics,
    },
    fundiFloor: {
      totalTickets,
      completedTickets,
      pendingTickets: Math.max(0, totalTickets - completedTickets),
      completionPct,
      pendingTicketCodes,
    },
    recommendations,
  };

  return {
    ...partialSummary,
    whatsappFormattedText: formatDailySummaryForWhatsApp(partialSummary),
  };
}

const STAGE_DISPLAY_LABELS: Record<OrderStatus, string> = {
  visit_booked: 'Visit Booked',
  measured: 'Measured',
  cutting: 'Cutting',
  tailoring: 'Tailoring',
  qc_ready: 'Ready to Install',
  dispatched: 'Dispatched',
  installed: 'Installed',
  cancelled: 'Cancelled',
};

export function formatTeamScorecardForWhatsApp(
  staffSla: ExecutiveDailySummary['staffSla']
): { text: string; hasOverdue: boolean } {
  const overdueMembers = staffSla.salesmen.filter((s) => s.overdueCount > 0);
  const escalatedMembers = staffSla.salesmen.filter((s) => s.escalatedCount > 0 && s.overdueCount === 0);
  const zeroWinReps = staffSla.salesmen.filter(
    (s) => s.role !== 'owner' && s.totalAssigned > 0 && s.convertedCount === 0
  );
  const unassignedOverdue = staffSla.unassignedOverdueLeads;
  const hasOverdue = overdueMembers.length > 0 || unassignedOverdue.length > 0;

  const attentionLines: string[] = [];
  for (const m of overdueMembers) {
    const details = m.overdueLeads
      .map((l) => `*${l.leadCode}* (${l.customerName}, ${l.ageLabel})`)
      .join(', ');
    const roleTag = m.role === 'owner' ? ' (Owner)' : '';
    attentionLines.push(
      `• *${m.fullName}${roleTag}* — *${m.overdueCount}* quote${m.overdueCount === 1 ? '' : 's'} waiting over ${staffSla.slaThresholdMinutes}m: ${details}`
    );
  }
  if (unassignedOverdue.length > 0) {
    const details = unassignedOverdue
      .map((l) => `*${l.leadCode}* (${l.customerName}, ${l.ageLabel})`)
      .join(', ');
    attentionLines.push(
      `• *Unassigned* — *${unassignedOverdue.length}* quote${unassignedOverdue.length === 1 ? '' : 's'} waiting over ${staffSla.slaThresholdMinutes}m: ${details}`
    );
  }
  for (const m of escalatedMembers) {
    const roleTag = m.role === 'owner' ? ' (Owner)' : '';
    attentionLines.push(
      `• *${m.fullName}${roleTag}* — *${m.escalatedCount}* quote${m.escalatedCount === 1 ? '' : 's'} escalated after missing ${staffSla.slaThresholdMinutes}m SLA`
    );
  }
  if (attentionLines.length === 0) {
    attentionLines.push(
      `• All team members are within the ${staffSla.slaThresholdMinutes}-minute response SLA.`
    );
  }
  for (const rep of zeroWinReps) {
    const visitNote =
      rep.visitBookedCount > 0
        ? `${rep.visitBookedCount} visit${rep.visitBookedCount === 1 ? '' : 's'} booked`
        : `${rep.openFollowUpCount} calling`;
    attentionLines.push(
      `• *Sales watch:* *${rep.fullName}* has 0 won orders yet (${visitNote}).`
    );
  }

  const scorecardLines = staffSla.salesmen.map((s) => {
    const roleTag = s.role === 'owner' ? ' (Owner)' : '';
    const escalatedTag = s.escalatedCount > 0 ? ` · ${s.escalatedCount} escalated` : '';
    const statusBadge =
      s.overdueCount > 0
        ? `*${s.overdueCount} overdue* (${s.overdueLeadCodes.join(', ')}${escalatedTag})`
        : s.escalatedCount > 0
          ? `*${s.escalatedCount} escalated*`
          : 'On track';

    const wonStr = s.wonRevenueKes > 0 ? `Won: ${s.convertedCount} (${fmtKes(s.wonRevenueKes)})` : `Won: ${s.convertedCount}`;
    const metricParts = [wonStr];
    if (s.visitBookedCount > 0) metricParts.push(`Visits booked: ${s.visitBookedCount}`);
    if (s.openFollowUpCount > 0) metricParts.push(`Follow-up: ${s.openFollowUpCount}`);
    if (s.lostCount > 0) metricParts.push(`Lost: ${s.lostCount}`);
    if (s.waitingReplyCount > 0 && s.overdueCount === 0) metricParts.push(`Waiting: ${s.waitingReplyCount}`);
    if (s.overdueCount === 0) metricParts.push('0 overdue');

    return `• *${s.fullName}${roleTag}* — ${statusBadge}\n  ${metricParts.join(' · ')}`;
  });

  const headerSection =
    overdueMembers.length > 0 || unassignedOverdue.length > 0 || escalatedMembers.length > 0
      ? `*Needs Attention*\n${attentionLines.join('\n')}`
      : attentionLines.join('\n');

  return {
    hasOverdue,
    text: `*Team Performance & SLA*\n\n${headerSection}\n\n*Scorecard*\n${scorecardLines.join('\n')}`,
  };
}

export function formatDailySummaryForWhatsApp(summary: Omit<ExecutiveDailySummary, 'whatsappFormattedText'>): string {
  const { config, eat } = summary;
  const inc = config.includedSections;
  const lines: string[] = [
    `*${summary.shopName.toUpperCase()}*`,
    `*Daily Executive Summary · OWNER PULSE* · ${eat.displayDate}, ${eat.displayTime}`,
    ``,
  ];

  if (inc.revenue) {
    const p = summary.revenue.mpesaByPurpose;
    const readySuffix =
      summary.revenue.readyToCollectCount > 0
        ? ` · ${fmtKes(summary.revenue.readyToCollectKes)} ready now`
        : '';
    lines.push(
      `*1. Revenue & M-Pesa*`,
      `• Paid Today: *${fmtKes(summary.revenue.paidTodayEatKes)}* (${summary.revenue.paidTodayTxCount} receipt${summary.revenue.paidTodayTxCount === 1 ? '' : 's'})`,
      `• This Month (${eat.displayMonth}): *${fmtKes(summary.revenue.paidThisMonthEatKes)}* (${summary.revenue.paidThisMonthTxCount} receipts)`,
      `• Owed on Active Orders: *${fmtKes(summary.revenue.outstandingBalancesKes)}* (${summary.revenue.ordersWithBalanceCount} order${summary.revenue.ordersWithBalanceCount === 1 ? '' : 's'}${readySuffix})`,
      `• M-Pesa Collected: *${fmtKes(summary.revenue.completedMpesaKes)}* all-time (Deposits ${fmtKes(p.deposit.amountKes)} · Visits ${fmtKes(p.visit_fee.amountKes)} · Balances ${fmtKes(p.balance.amountKes)} · Wholesale ${fmtKes(p.b2b_invoice.amountKes)})`,
      ``
    );
  }

  if (inc.pipeline) {
    const needsReply = summary.pipeline.byStatus.new;
    lines.push(
      `*2. Open Quotes*`,
      `• *${needsReply}* waiting for reply · *${summary.pipeline.activeQuotesCount}* open (est. ${fmtKes(summary.pipeline.pipelineMidpointKes)})`,
      `• ${summary.pipeline.byStatus.new} New · ${summary.pipeline.byStatus.contacted} Called · ${summary.pipeline.byStatus.visit_booked} Booked · ${summary.pipeline.byStatus.converted} Won`,
      ``
    );
  }

  if (inc.staffSla) {
    const overdue = summary.staffSla.activeBreachedCount;
    const breached = summary.staffSla.historicalBreachedCount;
    lines.push(
      `*3. Team*`,
      breached > 0 || overdue > 0
        ? `• *${breached} Breached (>${summary.staffSla.slaThresholdMinutes}m)*${overdue > 0 ? ` · ${overdue} still awaiting reply` : ''}`
        : `• All quotes answered on time`,
      ...summary.staffSla.salesmen.map((s) => {
        const nameLabel = s.role === 'owner' ? `${s.fullName} (Owner)` : s.fullName;
        const parts: string[] = [`${s.convertedCount} won`];
        if (s.visitBookedCount > 0) parts.push(`${s.visitBookedCount} visit${s.visitBookedCount === 1 ? '' : 's'} booked`);
        if (s.openFollowUpCount > 0) parts.push(`${s.openFollowUpCount} calling`);
        if (s.lostCount > 0) parts.push(`${s.lostCount} lost`);
        if (s.overdueCount > 0) {
          parts.push(`*${s.overdueCount} overdue (${s.overdueLeadCodes.join(', ')})*`);
        }
        return `• ${nameLabel}: ${parts.join(' · ')}`;
      }),
      ``
    );
  }

  if (inc.marketing) {
    const activeChannels = summary.marketing.channels.filter(
      (c) => c.actualMpesaCollectedKes > 0 || c.leadsCount > 0
    );
    const channelSummary = activeChannels
      .slice(0, 4)
      .map((c) => `${c.label} ${fmtKes(c.actualMpesaCollectedKes)}`)
      .join(' · ');
    lines.push(
      `*4. Marketing Attribution*`,
      `• Top cash: *${summary.marketing.topByMpesaLabel}* (${fmtKes(summary.marketing.topByMpesaKes)})`,
      ...(channelSummary ? [`• ${channelSummary}`] : []),
      ``
    );
  }

  if (inc.ordersLogistics) {
    const stageLine = ORDER_STAGES.filter(
      (st) => st !== 'cancelled' && summary.ordersLogistics.stageCounts[st] > 0
    )
      .map((st) => `${summary.ordersLogistics.stageCounts[st]} ${STAGE_DISPLAY_LABELS[st]}`)
      .join(' · ');
    lines.push(
      `*5. Orders (${summary.ordersLogistics.totalActiveOrders} Active)*`,
      `• ${stageLine || 'No active orders'}`,
      ...(summary.ordersLogistics.pendingDispatchCount > 0
        ? [`• *${summary.ordersLogistics.pendingDispatchCount}* ready for installation / dispatch`]
        : []),
      ``
    );
  }

  if (inc.fundiFloor && summary.fundiFloor.totalTickets > 0) {
    lines.push(
      `*6. Tailoring*`,
      summary.fundiFloor.pendingTicketCodes.length > 0
        ? `• ${summary.fundiFloor.completedTickets}/${summary.fundiFloor.totalTickets} done · Working on ${summary.fundiFloor.pendingTicketCodes.join(', ')}`
        : `• All ${summary.fundiFloor.totalTickets} job tickets done`,
      ``
    );
  }

  if (inc.inventory) {
    const lowFabricList = summary.inventory.lowStockFabrics
      .map((f) => `${f.fabricSku} (${f.totalUnreservedMeters.toFixed(1)}m left)`)
      .join(', ');
    const remnantList = summary.inventory.remnantRolls
      .map((r) => `${r.rollCode} (${r.unreservedMeters.toFixed(1)}m left · ${r.skuTotalMeters.toFixed(1)}m in SKU)`)
      .join(', ');
    const flaggedCodes = summary.inventory.flaggedLowFabrics
      .map((f) => `${f.fabricSku} (${f.unreservedMeters.toFixed(1)}m free)`)
      .join(', ');
    lines.push(
      `*7. Stock Alerts*`,
      summary.inventory.lowStockFabrics.length > 0
        ? `• *${summary.inventory.lowStockFabrics.length} item(s) low* (<${summary.inventory.lowStockThresholdMeters}m in best dye lot): ${lowFabricList}`
        : `• All *${summary.inventory.publishedFabricsCount}* items in stock (≥${summary.inventory.lowStockThresholdMeters}m per dye lot · ${summary.inventory.totalUnreservedMeters.toLocaleString()}m total)`,
      ...(summary.inventory.remnantRolls.length > 0
        ? [`• Cut-first remnants (SKU healthy): ${remnantList}`]
        : []),
      ...(summary.inventory.flaggedLowFabrics.length > 0
        ? [`• Flagged low: ${flaggedCodes}`]
        : []),
      ``
    );
  }

  if (inc.recommendations) {
    const actions: string[] = [];
    if (summary.revenue.readyToCollectCount > 0) {
      actions.push(`Collect ${fmtKes(summary.revenue.readyToCollectKes)} on ${summary.revenue.readyToCollectCount} QC-ready order(s) before handover.`);
    } else if (summary.revenue.outstandingBalancesKes > 0) {
      actions.push(`Follow up on ${fmtKes(summary.revenue.outstandingBalancesKes)} in open order balances (${summary.revenue.ordersWithBalanceCount} orders).`);
    } else {
      actions.push(`Keep 50% cutting deposit enforced before moving measured orders to Cutting.`);
    }
    if (summary.staffSla.activeBreachedCount > 0) {
      actions.push(`Run SLA Sweep and answer ${summary.staffSla.activeBreachedCount} overdue quote(s) beyond ${summary.staffSla.slaThresholdMinutes}m.`);
    } else if (summary.inventory.lowStockFabrics.length > 0) {
      actions.push(`Reorder ${summary.inventory.lowStockFabrics.slice(0, 3).map((f) => f.fabricSku).join(', ')} (below ${summary.inventory.lowStockThresholdMeters}m in best dye lot).`);
    } else {
      actions.push(`Protect the ${summary.staffSla.slaThresholdMinutes}-minute quote reply SLA during business hours.`);
    }
    if (summary.ordersLogistics.pendingDispatchCount > 0) {
      actions.push(`Dispatch ${summary.ordersLogistics.pendingDispatchCount} QC-ready order(s) with driver/waybill details today.`);
    } else if (summary.inventory.remnantRolls.length > 0) {
      actions.push(`Cut from ${summary.inventory.remnantRolls.length} remnant roll(s) first on small-window orders to reduce waste.`);
    } else {
      actions.push(`Invest more content in ${summary.marketing.topByMpesaLabel} (${fmtKes(summary.marketing.topByMpesaKes)} verified M-Pesa).`);
    }
    const top3 = actions.slice(0, 3);
    lines.push(
      `*3 Main Recommendations*`,
      ...top3.map((a, idx) => `${idx + 1}. ${a}`),
      ``
    );
  }

  const hh = String(config.sendHourEat).padStart(2, '0');
  const mm = String(config.sendMinuteEat).padStart(2, '0');
  lines.push(`_Scheduled daily at ${hh}:${mm} EAT · Use buttons below to change time, pause, or turn off._`);

  return lines.join('\n');
}

export function buildDailyReportControlsInteractive(
  config?: Pick<DailySummaryConfig, 'sendHourEat' | 'sendMinuteEat'>
): WhatsAppInteractivePayload {
  const hh = config ? String(config.sendHourEat).padStart(2, '0') : '20';
  const mm = config ? String(config.sendMinuteEat).padStart(2, '0') : '00';
  return {
    kind: 'buttons',
    footer: `Daily text: ${hh}:${mm} EAT · PDF & Full Report on demand`,
    buttons: [
      { id: 'rep_change_time', title: 'Change Time' },
      { id: 'rep_pause_menu', title: 'Pause Report' },
      { id: 'rep_turn_off', title: 'Turn Off' },
    ],
  };
}

export function buildDailyReportScheduleTimeListInteractive(): WhatsAppInteractivePayload {
  return {
    kind: 'list',
    buttonLabel: 'Pick Time',
    footer: 'All times are East Africa Time (EAT)',
    sections: [
      {
        title: 'Evening (Recommended)',
        rows: [
          { id: 'rep_set_time:18:00', title: '6:00 PM (18:00)', description: 'Send right at closing time' },
          { id: 'rep_set_time:19:00', title: '7:00 PM (19:00)', description: 'Early evening briefing' },
          { id: 'rep_set_time:20:00', title: '8:00 PM (20:00)', description: 'Default daily report time' },
          { id: 'rep_set_time:21:00', title: '9:00 PM (21:00)', description: 'Late evening wrap-up' },
        ],
      },
      {
        title: 'Morning / Midday',
        rows: [
          { id: 'rep_set_time:07:00', title: '7:00 AM (07:00)', description: 'Start-of-day snapshot' },
          { id: 'rep_set_time:08:00', title: '8:00 AM (08:00)', description: 'Morning opening briefing' },
          { id: 'rep_set_time:12:00', title: '12:00 PM (12:00)', description: 'Midday check-in' },
          { id: 'rep_set_time:17:00', title: '5:00 PM (17:00)', description: 'Pre-close operational check' },
        ],
      },
      {
        title: 'Custom',
        rows: [
          { id: 'rep_custom_time', title: 'Custom Time', description: 'Type any exact time e.g. 21:30 or 7:30am' },
          { id: 'inv_cancel', title: 'Cancel', description: 'Keep current schedule unchanged' },
        ],
      },
    ],
  };
}

export function buildDailyReportPauseListInteractive(): WhatsAppInteractivePayload {
  return {
    kind: 'list',
    buttonLabel: 'Pause Duration',
    footer: 'Reply START or RESUME anytime to re-enable',
    sections: [
      {
        title: 'Pause Temporarily',
        rows: [
          { id: 'rep_pause:1d', title: 'Pause 1 day', description: 'Skips 1 day then resumes automatically' },
          { id: 'rep_pause:3d', title: 'Pause 3 days', description: 'Skips 3 days then resumes automatically' },
          { id: 'rep_pause:7d', title: 'Pause 1 week', description: 'Skips 7 days then resumes automatically' },
          { id: 'rep_pause:14d', title: 'Pause 2 weeks', description: 'Skips 14 days then resumes automatically' },
          { id: 'rep_pause:30d', title: 'Pause 1 month', description: 'Skips 30 days then resumes automatically' },
        ],
      },
      {
        title: 'More Options',
        rows: [
          { id: 'rep_pause_custom', title: 'Custom Duration', description: 'Type any duration e.g. "2 days" or "10d"' },
          { id: 'rep_turn_off', title: 'Turn Off Forever', description: 'Switch off until you reply START or RESUME' },
          { id: 'inv_cancel', title: 'Cancel', description: 'Keep daily reports active' },
        ],
      },
    ],
  };
}

export function formatDailyReportPauseConfirmation(params: {
  mode: 'paused' | 'off';
  config: Pick<DailySummaryConfig, 'sendHourEat' | 'sendMinuteEat'>;
  pauseDays?: number;
  resumesAtIso?: string;
}): string {
  const hh = String(params.config.sendHourEat).padStart(2, '0');
  const mm = String(params.config.sendMinuteEat).padStart(2, '0');
  const h12 = params.config.sendHourEat % 12 === 0 ? 12 : params.config.sendHourEat % 12;
  const ampm = params.config.sendHourEat >= 12 ? 'PM' : 'AM';
  const timeLabel = `${h12}:${mm} ${ampm} EAT (${hh}:${mm})`;

  if (params.mode === 'paused' && params.resumesAtIso) {
    const resumeEat = getEatClock(new Date(params.resumesAtIso));
    const daysLabel = params.pauseDays === 1 ? '1 day' : `${params.pauseDays ?? ''} days`;
    return [
      `⏸ *Daily Report Paused (${daysLabel})*`,
      `Your automated *${timeLabel}* daily text report is paused and will resume automatically on *${resumeEat.displayDate}* at *${hh}:${mm} EAT*.`,
      ``,
      `*To turn it back on earlier:*`,
      `Reply *START*, *RESUME*, or send a natural message like *"turn daily ${h12}:${mm} ${ampm} reports back on"*.`,
    ].join('\n');
  }

  return [
    `🔕 *Daily Report Switched Off Indefinitely*`,
    `Your automated *${timeLabel}* daily text report is now turned off.`,
    ``,
    `*To turn it back on anytime:*`,
    `Reply *START*, *RESUME*, or send a natural message like *"turn daily ${h12}:${mm} ${ampm} reports back on"*.`,
  ].join('\n');
}

export function isDailyReportPausedNow(config: DailySummaryConfig, now = new Date()): {
  blocked: boolean;
  reason?: 'disabled' | 'indefinite' | 'paused_until';
  expiredPauseToClear?: boolean;
} {
  if (config.pausedIndefinitely) {
    return { blocked: true, reason: 'indefinite' };
  }
  if (!config.autoSendEnabled) {
    return { blocked: true, reason: 'disabled' };
  }
  if (config.pausedUntilIso) {
    const untilMs = new Date(config.pausedUntilIso).getTime();
    if (Number.isFinite(untilMs) && now.getTime() < untilMs) {
      return { blocked: true, reason: 'paused_until' };
    }
    return { blocked: false, expiredPauseToClear: true };
  }
  return { blocked: false };
}

function resolveDailySummaryRecipients(config: DailySummaryConfig, repo: AtelierRepository): string[] {
  const envAdmins = (process.env.WHATSAPP_ADMIN_PHONES ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const rawRecipients = config.recipientPhones.length > 0 ? config.recipientPhones : envAdmins;
  const normalized = [...new Set(rawRecipients.map((p) => {
    try {
      return normalizeEastAfricaPhone(p);
    } catch {
      return p.trim();
    }
  }).filter(Boolean))];
  return normalized.length > 0 ? normalized : [repo.getShop().whatsappOfficialNumber];
}

export function dispatchDailySummaryToWhatsApp(
  options: {
    trigger: DailySummaryDispatchRecord['trigger'];
    recipientPhones?: string[];
    skipAutoMarkSent?: boolean;
  },
  repo: AtelierRepository = db,
  now = new Date()
): DailySummaryDispatchRecord {
  const summary = buildExecutiveDailySummary(repo, undefined, now);
  const targets = options.recipientPhones?.length
    ? [...new Set(options.recipientPhones.map((p) => {
        try {
          return normalizeEastAfricaPhone(p);
        } catch {
          return p.trim();
        }
      }).filter(Boolean))]
    : resolveDailySummaryRecipients(summary.config, repo);

  for (const phone of targets) {
    repo.pushOutboxMessage(phone, summary.whatsappFormattedText, 'whatsapp');
  }

  const record: DailySummaryDispatchRecord = {
    id: `ds-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    trigger: options.trigger,
    recipients: targets,
    summaryDateEat: summary.eat.dateKey,
    messagePreview: summary.whatsappFormattedText.slice(0, 220),
    messageFull: summary.whatsappFormattedText,
    sentAt: now.toISOString(),
    deliveryStatus: 'sandbox',
  };

  repo.recordDailySummaryDispatch(record);
  if (options.trigger === 'scheduled_eat' && !options.skipAutoMarkSent) {
    repo.updateDailySummaryConfig({ lastAutoSentDateEat: summary.eat.dateKey });
  }
  return record;
}

export async function dispatchDailySummaryToWhatsAppAsync(
  options: {
    trigger: DailySummaryDispatchRecord['trigger'];
    recipientPhones?: string[];
    includeInteractiveControls?: boolean;
  },
  repo: AtelierRepository = db,
  now = new Date()
) {
  const { isMetaWhatsAppConfigured, sendWhatsAppMessageLive } = await import('./integrations/whatsapp-client.ts');
  const summary = buildExecutiveDailySummary(repo, undefined, now);
  // Defer marking lastAutoSentDateEat until we confirm live delivery succeeded
  const record = dispatchDailySummaryToWhatsApp(
    { ...options, skipAutoMarkSent: true },
    repo,
    now
  );
  const deliveries: Array<{ phone: string; provider: string; ok: boolean; error?: string; externalMessageId?: string }> = [];
  const shouldAttachControls = options.includeInteractiveControls ?? true;
  const interactive = shouldAttachControls ? buildDailyReportControlsInteractive(summary.config) : undefined;
  const fallbackTemplate = process.env.WHATSAPP_DAILY_REPORT_TEMPLATE?.trim();

  if (isMetaWhatsAppConfigured()) {
    for (const phone of record.recipients) {
      let sent = await sendWhatsAppMessageLive({
        toPhone: phone,
        text: record.messageFull,
        interactive,
      });
      // If Meta rejected due to the 24h customer-service window (code 131047) and a template is configured, fallback cleanly
      if (!sent.ok && fallbackTemplate && /131047|24\s*hours?|re-?engagement/i.test(sent.error ?? '')) {
        sent = await sendWhatsAppMessageLive({
          toPhone: phone,
          text: record.messageFull,
          templateName: fallbackTemplate,
          templateLanguage: process.env.WHATSAPP_DAILY_REPORT_TEMPLATE_LANG?.trim() || 'en',
        });
      }
      deliveries.push({
        phone,
        provider: sent.provider,
        ok: sent.ok,
        error: sent.error,
        externalMessageId: sent.externalMessageId,
      });
    }
    const okCount = deliveries.filter((d) => d.ok).length;
    const status: DailySummaryDispatchRecord['deliveryStatus'] =
      okCount === deliveries.length ? 'ok' : okCount > 0 ? 'partial' : 'failed';
    const firstError = deliveries.find((d) => !d.ok)?.error ?? null;
    record.deliveryStatus = status;
    record.deliveries = deliveries;

    repo.updateDailySummaryConfig({
      lastDeliveryAttemptAt: now.toISOString(),
      lastDeliveryStatus: okCount > 0 ? 'ok' : 'failed',
      lastDeliveryError: firstError,
      ...(options.trigger === 'scheduled_eat' && okCount > 0
        ? { lastAutoSentDateEat: summary.eat.dateKey }
        : {}),
    });
  } else {
    for (const phone of record.recipients) {
      deliveries.push({ phone, provider: 'sandbox_outbox', ok: true });
    }
    record.deliveryStatus = 'sandbox';
    record.deliveries = deliveries;
    repo.updateDailySummaryConfig({
      lastDeliveryAttemptAt: now.toISOString(),
      lastDeliveryStatus: 'sandbox',
      lastDeliveryError: null,
      ...(options.trigger === 'scheduled_eat'
        ? { lastAutoSentDateEat: summary.eat.dateKey }
        : {}),
    });
  }

  return { record, deliveries };
}

export function checkAndRunScheduledDailySummary(
  repo: AtelierRepository = db,
  now = new Date()
): DailySummaryDispatchRecord | null {
  const config = repo.getDailySummaryConfig();
  const pauseCheck = isDailyReportPausedNow(config, now);
  if (pauseCheck.blocked) return null;
  if (pauseCheck.expiredPauseToClear) {
    repo.updateDailySummaryConfig({ pausedUntilIso: null, autoSendEnabled: true });
  }

  const eat = getEatClock(now);
  if (config.lastAutoSentDateEat === eat.dateKey) return null;

  const currentMinutes = eat.hour * 60 + eat.minute;
  const scheduledMinutes = config.sendHourEat * 60 + config.sendMinuteEat;
  if (currentMinutes < scheduledMinutes) return null;

  return dispatchDailySummaryToWhatsApp({ trigger: 'scheduled_eat' }, repo, now);
}

let schedulerTimer: NodeJS.Timeout | null = null;
let schedulerInFlight = false;
let lastFailedAttemptMs = 0;
const RETRY_BACKOFF_MS = 10 * 60_000; // Wait 10 min before retrying a failed live Meta send

export async function checkAndRunScheduledDailySummaryAsync(
  repo: AtelierRepository = db,
  now = new Date(),
  options?: { force?: boolean; onAfterDispatch?: () => Promise<void> | void }
): Promise<{
  skippedReason?: string;
  record?: DailySummaryDispatchRecord;
  deliveries?: Array<{ phone: string; provider: string; ok: boolean; error?: string; externalMessageId?: string }>;
}> {
  const config = repo.getDailySummaryConfig();
  if (!options?.force) {
    const pauseCheck = isDailyReportPausedNow(config, now);
    if (pauseCheck.blocked) {
      return { skippedReason: `report_${pauseCheck.reason}` };
    }
    if (pauseCheck.expiredPauseToClear) {
      repo.updateDailySummaryConfig({ pausedUntilIso: null, autoSendEnabled: true });
    }

    const eat = getEatClock(now);
    if (config.lastAutoSentDateEat === eat.dateKey) {
      return { skippedReason: 'already_sent_today' };
    }

    const currentMinutes = eat.hour * 60 + eat.minute;
    const scheduledMinutes = config.sendHourEat * 60 + config.sendMinuteEat;
    if (currentMinutes < scheduledMinutes) {
      return { skippedReason: 'before_scheduled_time' };
    }

    if (
      config.lastDeliveryStatus === 'failed' &&
      now.getTime() - lastFailedAttemptMs < RETRY_BACKOFF_MS
    ) {
      return { skippedReason: 'retry_backoff' };
    }
  }

  const result = await dispatchDailySummaryToWhatsAppAsync(
    { trigger: 'scheduled_eat', includeInteractiveControls: true },
    repo,
    now
  );

  if (result.record.deliveryStatus === 'failed') {
    lastFailedAttemptMs = now.getTime();
    console.error(
      JSON.stringify({
        level: 'error',
        ts: now.toISOString(),
        event: 'daily_summary_broadcast_failed',
        summaryDateEat: result.record.summaryDateEat,
        deliveries: result.deliveries,
      })
    );
  } else {
    lastFailedAttemptMs = 0;
    console.log(
      JSON.stringify({
        level: 'info',
        ts: now.toISOString(),
        event: 'daily_summary_broadcast_sent',
        summaryDateEat: result.record.summaryDateEat,
        status: result.record.deliveryStatus,
        recipients: result.record.recipients,
      })
    );
  }

  if (options?.onAfterDispatch) {
    await options.onAfterDispatch();
  }
  return result;
}

export function startDailySummaryScheduler(
  repo: AtelierRepository = db,
  options?: { onAfterDispatch?: () => Promise<void> | void }
) {
  if (schedulerTimer || process.env.NODE_ENV === 'test' || process.env.VITEST) return;
  const tick = async () => {
    if (schedulerInFlight) return;
    schedulerInFlight = true;
    try {
      await checkAndRunScheduledDailySummaryAsync(repo, new Date(), {
        onAfterDispatch: options?.onAfterDispatch,
      });
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          ts: new Date().toISOString(),
          event: 'daily_summary_scheduler_error',
          error: (err as Error).message,
        })
      );
    } finally {
      schedulerInFlight = false;
    }
  };
  // Check quickly on startup (handles missed 8 PM broadcasts after restart/sleep), then every 60s
  const bootTimer = setTimeout(() => {
    void tick();
  }, 15_000);
  bootTimer.unref();

  schedulerTimer = setInterval(() => {
    void tick();
  }, 60_000);
  schedulerTimer.unref();
}
