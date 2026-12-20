import { db, type AtelierRepository } from './db/repository.ts';
import type { DailySummaryConfig, DailySummaryDispatchRecord, MpesaPurpose, OrderStatus, SourceChannel } from './db/types.ts';
import { normalizeEastAfricaPhone } from './phone.ts';

export interface EatClockParts {
  dateKey: string; // YYYY-MM-DD in EAT
  displayDate: string; // e.g. "Sat, 19 Dec 2026"
  displayTime: string; // e.g. "20:00 EAT"
  hour: number;
  minute: number;
}

export function getEatClock(now = new Date()): EatClockParts {
  const eatMs = now.getTime() + 3 * 60 * 60 * 1000;
  const eatDate = new Date(eatMs);
  const year = eatDate.getUTCFullYear();
  const month = String(eatDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(eatDate.getUTCDate()).padStart(2, '0');
  const hour = eatDate.getUTCHours();
  const minute = eatDate.getUTCMinutes();
  const displayDate = new Intl.DateTimeFormat('en-KE', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Africa/Nairobi',
  }).format(now);
  const displayTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} EAT`;

  return {
    dateKey: `${year}-${month}-${day}`,
    displayDate,
    displayTime,
    hour,
    minute,
  };
}

export interface ExecutiveStaffRow {
  userId: string;
  fullName: string;
  desk: string;
  phone: string;
  totalAssigned: number;
  claimedCount: number;
  claimRatePct: number;
  visitBookedCount: number;
  convertedCount: number;
  overdueCount: number;
  overdueLeadCodes: string[];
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
    lowStockRolls: ExecutiveLowRollRow[];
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

export function buildExecutiveDailySummary(
  repo: AtelierRepository = db,
  overrideConfig?: Partial<DailySummaryConfig>,
  now = new Date()
): ExecutiveDailySummary {
  const state = repo.getRawState();
  const baseConfig = repo.getDailySummaryConfig();
  const config: DailySummaryConfig = {
    ...baseConfig,
    ...overrideConfig,
    recipientPhones: overrideConfig?.recipientPhones ?? baseConfig.recipientPhones,
    includedSections: {
      ...baseConfig.includedSections,
      ...(overrideConfig?.includedSections ?? {}),
    },
  };
  const shop = repo.getShop();
  const eat = getEatClock(now);
  const nowMs = now.getTime();
  const slaThresholdMs = config.slaThresholdMinutes * 60_000;

  // --- 1. Revenue & M-Pesa ---
  const mpesaByPurpose: Record<MpesaPurpose, { amountKes: number; count: number }> = {
    visit_fee: { amountKes: 0, count: 0 },
    deposit: { amountKes: 0, count: 0 },
    balance: { amountKes: 0, count: 0 },
    b2b_invoice: { amountKes: 0, count: 0 },
  };
  let completedMpesaKes = 0;
  let completedTxCount = 0;
  let pendingTxCount = 0;
  let failedTxCount = 0;

  for (const tx of state.mpesaTransactions) {
    if (tx.status === 'completed') {
      completedMpesaKes += tx.amountKes;
      completedTxCount += 1;
      mpesaByPurpose[tx.purpose].amountKes += tx.amountKes;
      mpesaByPurpose[tx.purpose].count += 1;
    } else if (tx.status === 'pending') {
      pendingTxCount += 1;
    } else {
      failedTxCount += 1;
    }
  }

  const activeOrders = state.orders.filter((o) => o.status !== 'cancelled');
  const activeOrdersValueKes = activeOrders.reduce((s, o) => s + o.totalAgreedKes, 0);
  const retailOrdersValueKes = activeOrders
    .filter((o) => o.orderType === 'retail')
    .reduce((s, o) => s + o.totalAgreedKes, 0);
  const wholesaleOrdersValueKes = activeOrders
    .filter((o) => o.orderType === 'wholesale')
    .reduce((s, o) => s + o.totalAgreedKes, 0);
  const totalDepositsRecordedKes = activeOrders.reduce((s, o) => s + o.depositPaidKes, 0);
  const outstandingBalancesKes = activeOrders.reduce(
    (s, o) => s + Math.max(0, o.totalAgreedKes - o.depositPaidKes),
    0
  );

  const b2bDealers = state.users.filter((u) => u.role === 'b2b_dealer');
  const b2bCreditUsedKes = b2bDealers.reduce((s, u) => s + u.creditUsedKes, 0);
  const b2bCreditLimitKes = b2bDealers.reduce((s, u) => s + u.creditLimitKes, 0);

  // --- 2. Pipeline & Estates ---
  const activeLeads = state.leads.filter((l) => l.status !== 'lost');
  const lostLeads = state.leads.filter((l) => l.status === 'lost');
  const pipelineMidpointKes = activeLeads.reduce((s, l) => s + Math.round((l.estMinKes + l.estMaxKes) / 2), 0);
  const avgQuoteMidpointKes = activeLeads.length > 0 ? Math.round(pipelineMidpointKes / activeLeads.length) : 0;
  const highTicketCount = activeLeads.filter((l) => l.intentScore === 'high_ticket').length;
  const b2bIntentCount = activeLeads.filter((l) => l.intentScore === 'b2b').length;

  const byStatus = {
    new: state.leads.filter((l) => l.status === 'new').length,
    contacted: state.leads.filter((l) => l.status === 'contacted').length,
    visit_booked: state.leads.filter((l) => l.status === 'visit_booked').length,
    converted: state.leads.filter((l) => l.status === 'converted').length,
    lost: lostLeads.length,
  };

  const estateBuckets = new Map<string, { quotesCount: number; midpointKes: number }>();
  for (const lead of activeLeads) {
    const label = (lead.estate || 'Unspecified').trim();
    const cur = estateBuckets.get(label) ?? { quotesCount: 0, midpointKes: 0 };
    cur.quotesCount += 1;
    cur.midpointKes += Math.round((lead.estMinKes + lead.estMaxKes) / 2);
    estateBuckets.set(label, cur);
  }
  const topEstates = [...estateBuckets.entries()]
    .map(([estate, val]) => ({ estate, ...val }))
    .sort((a, b) => b.midpointKes - a.midpointKes)
    .slice(0, 5);

  // --- 3. Team & SLA Accountability ---
  const salesmenUsers = state.users.filter((u) => u.role === 'salesman');
  const claimedCount = activeLeads.filter((l) => Boolean(l.claimedAt) || l.status !== 'new').length;
  const activeBreachedLeads = state.leads.filter(
    (l) => l.status === 'new' && nowMs - new Date(l.createdAt).getTime() > slaThresholdMs
  );
  const historicalBreachedCount = state.leads.filter(
    (l) => Boolean(l.slaEscalatedAt) || (l.status === 'new' && nowMs - new Date(l.createdAt).getTime() > slaThresholdMs)
  ).length;

  const salesmen: ExecutiveStaffRow[] = salesmenUsers
    .map((u) => {
      const assigned = state.leads.filter((l) => l.assignedTo === u.id);
      const claimed = assigned.filter((l) => l.status !== 'new').length;
      const visitBooked = assigned.filter((l) => l.status === 'visit_booked').length;
      const converted = assigned.filter((l) => l.status === 'converted').length;
      const overdue = assigned.filter(
        (l) => l.status === 'new' && nowMs - new Date(l.createdAt).getTime() > slaThresholdMs
      );
      const escalated = assigned.filter((l) => Boolean(l.slaEscalatedAt)).length;
      const midpointSum = assigned.reduce((s, l) => s + Math.round((l.estMinKes + l.estMaxKes) / 2), 0);
      const claimRatePct = assigned.length > 0 ? Math.round((claimed / assigned.length) * 100) : 100;
      const status: ExecutiveStaffRow['status'] =
        overdue.length > 0 ? 'attention' : escalated > 0 || claimRatePct < 80 ? 'watch' : 'on_track';

      return {
        userId: u.id,
        fullName: u.fullName,
        desk: u.companyOrTown ?? 'Atelier Desk',
        phone: u.phone,
        totalAssigned: assigned.length,
        claimedCount: claimed,
        claimRatePct,
        visitBookedCount: visitBooked,
        convertedCount: converted,
        overdueCount: overdue.length,
        overdueLeadCodes: overdue.map((l) => l.leadCode),
        escalatedCount: escalated,
        avgQuoteKes: assigned.length > 0 ? Math.round(midpointSum / assigned.length) : 0,
        status,
      };
    })
    .sort((a, b) => b.overdueCount - a.overdueCount || a.claimRatePct - b.claimRatePct);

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

  // --- 6. Inventory & Low Stock ---
  const publishedFabricsCount = state.fabrics.filter((f) => f.isPublished).length;
  const draftFabrics = state.fabrics.filter((f) => !f.isPublished);
  const totalUnreservedMeters = state.fabricRolls.reduce(
    (s, r) => s + Math.max(0, r.availableMeters - r.reservedMeters),
    0
  );
  const lowStockRolls: ExecutiveLowRollRow[] = state.fabricRolls
    .filter((r) => r.availableMeters - r.reservedMeters < config.lowStockThresholdMeters)
    .map((r) => {
      const fab = state.fabrics.find((f) => f.id === r.fabricId);
      return {
        rollId: r.id,
        rollCode: r.rollCode,
        fabricSku: fab?.sku ?? 'N/A',
        fabricName: fab?.name ?? 'Unknown Fabric',
        dyeLot: r.dyeLot,
        availableMeters: r.availableMeters,
        reservedMeters: r.reservedMeters,
        unreservedMeters: Math.max(0, r.availableMeters - r.reservedMeters),
      };
    })
    .sort((a, b) => a.unreservedMeters - b.unreservedMeters);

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
  if (lowStockRolls.length > 0) {
    recommendations.push({
      severity: 'high',
      category: 'Inventory',
      title: `Reorder ${lowStockRolls.length} low-stock roll(s) below ${config.lowStockThresholdMeters}m`,
      detail: lowStockRolls
        .slice(0, 4)
        .map((r) => `${r.rollCode} (${r.unreservedMeters.toFixed(1)}m left)`)
        .join(', '),
      targetCode: lowStockRolls[0].rollCode,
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
      b2bCreditUsedKes,
      b2bCreditLimitKes,
    },
    pipeline: {
      activeQuotesCount: activeLeads.length,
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
      lowStockRolls,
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

export function formatDailySummaryForWhatsApp(summary: Omit<ExecutiveDailySummary, 'whatsappFormattedText'>): string {
  const { config, eat } = summary;
  const inc = config.includedSections;
  const lines: string[] = [
    `*${summary.shopName.toUpperCase()}*`,
    `*Daily Executive Summary · OWNER PULSE* · ${eat.displayDate} (${eat.displayTime})`,
    `────────────────────`,
  ];

  if (inc.revenue) {
    lines.push(
      `*1. Revenue & M-Pesa (Paybill ${summary.mpesaShortcode})*`,
      `• M-Pesa Collected: *${fmtKes(summary.revenue.completedMpesaKes)}* (${summary.revenue.completedTxCount} receipts)`,
      `• Visits: ${fmtKes(summary.revenue.mpesaByPurpose.visit_fee.amountKes)} | Deposits: ${fmtKes(summary.revenue.mpesaByPurpose.deposit.amountKes)}`,
      `• Balances: ${fmtKes(summary.revenue.mpesaByPurpose.balance.amountKes)} | B2B: ${fmtKes(summary.revenue.mpesaByPurpose.b2b_invoice.amountKes)}`,
      `• Open Order Balances: *${fmtKes(summary.revenue.outstandingBalancesKes)}*`,
      `• Active Orders Book: ${fmtKes(summary.revenue.activeOrdersValueKes)} (Retail ${fmtKes(summary.revenue.retailOrdersValueKes)} / B2B ${fmtKes(summary.revenue.wholesaleOrdersValueKes)})`,
      ``
    );
  }

  if (inc.pipeline) {
    lines.push(
      `*2. Quote Pipeline*`,
      `• Active Quotes: *${summary.pipeline.activeQuotesCount}* (Est. ${fmtKes(summary.pipeline.pipelineMidpointKes)})`,
      `• Funnel: ${summary.pipeline.byStatus.new} New · ${summary.pipeline.byStatus.contacted} Contacted · ${summary.pipeline.byStatus.visit_booked} Booked · ${summary.pipeline.byStatus.converted} Converted`,
      `• High-Ticket: ${summary.pipeline.highTicketCount} | B2B Inquiries: ${summary.pipeline.b2bIntentCount}`,
      ``
    );
  }

  if (inc.staffSla) {
    lines.push(
      `*3. Team & ${summary.staffSla.slaThresholdMinutes}m SLA Accountability*`,
      `• Summary: ${summary.staffSla.claimedCount} Claimed | ${summary.staffSla.historicalBreachedCount} Breached (>${summary.staffSla.slaThresholdMinutes}m) | ${summary.staffSla.activeBreachedCount} Open Overdue`
    );
    for (const s of summary.staffSla.salesmen) {
      const flag = s.overdueCount > 0 ? ` [${s.overdueLeadCodes.join(', ')} overdue]` : ' [On Track]';
      lines.push(`• ${s.fullName}: ${s.claimedCount}/${s.totalAssigned} claimed (${s.claimRatePct}%) · ${s.convertedCount + s.visitBookedCount} booked/won${flag}`);
    }
    lines.push(``);
  }

  if (inc.marketing) {
    lines.push(
      `*4. Marketing Attribution*`,
      `• Top Actual M-Pesa: *${summary.marketing.topByMpesaLabel}* (${fmtKes(summary.marketing.topByMpesaKes)})`,
      `• Top Order Book: *${summary.marketing.topByAgreedLabel}* (${fmtKes(summary.marketing.topByAgreedKes)})`
    );
    for (const ch of summary.marketing.channels.filter((c) => c.leadsCount > 0 || c.agreedOrderValueKes > 0)) {
      lines.push(`• ${ch.label}: ${fmtKes(ch.actualMpesaCollectedKes)} M-Pesa · ${fmtKes(ch.agreedOrderValueKes)} book · ${ch.leadsCount} quotes`);
    }
    lines.push(``);
  }

  if (inc.ordersLogistics) {
    const activeBreakdown = ORDER_STAGES.filter((st) => st !== 'cancelled' && summary.ordersLogistics.stageCounts[st] > 0)
      .map((st) => `${st.replace('_', ' ')}: ${summary.ordersLogistics.stageCounts[st]}`)
      .join(' · ');
    lines.push(
      `*5. Production & Dispatch*`,
      `• Active Orders: *${summary.ordersLogistics.totalActiveOrders}* | Pending Dispatch: ${summary.ordersLogistics.pendingDispatchCount}`,
      `• Stages: ${activeBreakdown || 'None'}`,
      ``
    );
  }

  if (inc.fundiFloor) {
    lines.push(
      `*6. Tailoring Floor (Fundi Tickets)*`,
      `• Completed: *${summary.fundiFloor.completedTickets}/${summary.fundiFloor.totalTickets}* (${summary.fundiFloor.completionPct}%)`,
      summary.fundiFloor.pendingTicketCodes.length > 0
        ? `• In Progress: ${summary.fundiFloor.pendingTicketCodes.join(', ')}`
        : `• All active tickets signed off.`,
      ``
    );
  }

  if (inc.inventory) {
    const lowCodes = summary.inventory.lowStockRolls.map((r) => `${r.rollCode} (${r.unreservedMeters.toFixed(1)}m)`).join(', ');
    lines.push(
      `*7. Fabric & Roll Inventory*`,
      `• Catalog: ${summary.inventory.publishedFabricsCount} live | ${summary.inventory.draftFabricsCount} drafts | ${summary.inventory.totalUnreservedMeters.toLocaleString()}m unreserved`,
      `• Low Stock (<${summary.inventory.lowStockThresholdMeters}m): *${summary.inventory.lowStockRolls.length}*${lowCodes ? ` [${lowCodes}]` : ''}`,
      ``
    );
  }

  if (inc.recommendations && summary.recommendations.length > 0) {
    lines.push(`*8. Action Priorities*`);
    for (const rec of summary.recommendations.slice(0, 4)) {
      lines.push(`• ${rec.title}`);
    }
    lines.push(``);
  }

  lines.push(
    `────────────────────`,
    `_Reply with "sla" to reassign overdue quotes, "stock" for roll checks, or open the private /executive portal for full analytics._`
  );

  return lines.join('\n');
}

export function dispatchDailySummaryToWhatsApp(
  options: {
    trigger: DailySummaryDispatchRecord['trigger'];
    recipientPhones?: string[];
  },
  repo: AtelierRepository = db,
  now = new Date()
): DailySummaryDispatchRecord {
  const summary = buildExecutiveDailySummary(repo, undefined, now);
  const rawRecipients = options.recipientPhones?.length ? options.recipientPhones : summary.config.recipientPhones;
  const recipients = [...new Set(rawRecipients.map((p) => {
    try {
      return normalizeEastAfricaPhone(p);
    } catch {
      return p.trim();
    }
  }).filter(Boolean))];

  const targets = recipients.length > 0 ? recipients : [repo.getShop().whatsappOfficialNumber];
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
  };

  repo.recordDailySummaryDispatch(record);
  if (options.trigger === 'scheduled_eat') {
    repo.updateDailySummaryConfig({ lastAutoSentDateEat: summary.eat.dateKey });
  }
  return record;
}

export async function dispatchDailySummaryToWhatsAppAsync(
  options: {
    trigger: DailySummaryDispatchRecord['trigger'];
    recipientPhones?: string[];
  },
  repo: AtelierRepository = db,
  now = new Date()
) {
  const { isMetaWhatsAppConfigured, sendWhatsAppMessageLive } = await import('./integrations/whatsapp-client.ts');
  const record = dispatchDailySummaryToWhatsApp(options, repo, now);
  const deliveries: Array<{ phone: string; provider: string; ok: boolean; error?: string }> = [];

  if (isMetaWhatsAppConfigured()) {
    for (const phone of record.recipients) {
      const sent = await sendWhatsAppMessageLive({
        toPhone: phone,
        text: record.messageFull,
      });
      deliveries.push({ phone, provider: sent.provider, ok: sent.ok, error: sent.error });
    }
  } else {
    for (const phone of record.recipients) {
      deliveries.push({ phone, provider: 'sandbox_outbox', ok: true });
    }
  }

  return { record, deliveries };
}

export function checkAndRunScheduledDailySummary(
  repo: AtelierRepository = db,
  now = new Date()
): DailySummaryDispatchRecord | null {
  const config = repo.getDailySummaryConfig();
  if (!config.autoSendEnabled) return null;

  const eat = getEatClock(now);
  if (config.lastAutoSentDateEat === eat.dateKey) return null;

  const currentMinutes = eat.hour * 60 + eat.minute;
  const scheduledMinutes = config.sendHourEat * 60 + config.sendMinuteEat;
  if (currentMinutes < scheduledMinutes) return null;

  return dispatchDailySummaryToWhatsApp({ trigger: 'scheduled_eat' }, repo, now);
}

let schedulerTimer: NodeJS.Timeout | null = null;

export function startDailySummaryScheduler(repo: AtelierRepository = db) {
  if (schedulerTimer || process.env.NODE_ENV === 'test' || process.env.VITEST) return;
  schedulerTimer = setInterval(() => {
    try {
      checkAndRunScheduledDailySummary(repo);
    } catch {
      // keep background scheduler resilient
    }
  }, 60_000);
  schedulerTimer.unref();
}
