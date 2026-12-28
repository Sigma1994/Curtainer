import type { Fabric, FabricRoll, Lead, MpesaTransaction, Order, OrderPayment } from './db/types.ts';

export interface EatClockParts {
  dateKey: string; // YYYY-MM-DD in Africa/Nairobi (EAT)
  monthKey: string; // YYYY-MM in Africa/Nairobi (EAT)
  displayDate: string; // e.g. "Sat, 19 Dec 2026"
  displayMonth: string; // e.g. "Dec 2026"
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
  const displayMonth = new Intl.DateTimeFormat('en-KE', {
    month: 'short',
    year: 'numeric',
    timeZone: 'Africa/Nairobi',
  }).format(now);
  const displayTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} EAT`;

  return {
    dateKey: `${year}-${month}-${day}`,
    monthKey: `${year}-${month}`,
    displayDate,
    displayMonth,
    displayTime,
    hour,
    minute,
  };
}

/**
 * Single source of truth for whether a quote lead is still open (unconverted, not booked, not lost).
 * Keeps /admin KPIs, Executive Vault, Daily Summary, and WhatsApp OWNER_PULSE strictly aligned.
 */
export function isOpenQuoteLead(lead: Pick<Lead, 'status'>): boolean {
  return lead.status !== 'lost' && lead.status !== 'converted' && lead.status !== 'booked';
}

export function isLeadNeedingReply(lead: Pick<Lead, 'status'>): boolean {
  return lead.status === 'new' || lead.status === 'needs_followup';
}

export function getLeadMidpointKes(lead: Pick<Lead, 'estMinKes' | 'estMaxKes'>): number {
  return Math.round((lead.estMinKes + lead.estMaxKes) / 2);
}

export type LeadPeriodFilter = '7d' | '30d' | 'month' | 'all';

export function isLeadCalledStatus(lead: Pick<Lead, 'status'>): boolean {
  return lead.status === 'called' || lead.status === 'contacted';
}

export function isLeadVisitBookedStatus(lead: Pick<Lead, 'status'>): boolean {
  return lead.status === 'visit_booked' || lead.status === 'booked';
}

export function isLeadClosedStatus(lead: Pick<Lead, 'status'>): boolean {
  return lead.status === 'converted' || lead.status === 'lost';
}

export function isLeadOverdue(
  lead: Pick<Lead, 'status' | 'createdAt' | 'slaEscalatedAt'>,
  slaThresholdMinutes = 15,
  now = new Date()
): boolean {
  if (!isLeadNeedingReply(lead)) return false;
  if (lead.slaEscalatedAt) return true;
  const createdMs = new Date(lead.createdAt).getTime();
  if (!Number.isFinite(createdMs)) return false;
  return now.getTime() - createdMs > slaThresholdMinutes * 60_000;
}

export function normalizeLeadPeriod(raw: unknown): LeadPeriodFilter {
  const value = String(raw ?? '30d').trim().toLowerCase();
  if (value === '7d' || value === '30d' || value === 'month' || value === 'all') return value;
  return '30d';
}

export function getLeadPeriodLabel(period: LeadPeriodFilter, now = new Date()): string {
  if (period === '7d') return 'Last 7 days';
  if (period === 'month') return getEatClock(now).displayMonth;
  if (period === 'all') return 'All time';
  return 'Last 30 days';
}

export function isLeadInPeriod(
  lead: Pick<Lead, 'createdAt'>,
  period: LeadPeriodFilter,
  now = new Date()
): boolean {
  if (period === 'all') return true;
  const createdDate = new Date(lead.createdAt);
  const createdMs = createdDate.getTime();
  if (!Number.isFinite(createdMs)) return true;
  if (period === 'month') {
    return getEatClock(createdDate).monthKey === getEatClock(now).monthKey;
  }
  const windowDays = period === '7d' ? 7 : 30;
  return now.getTime() - createdMs <= windowDays * 24 * 60 * 60 * 1000;
}

export function getOrderBalanceKes(order: Pick<Order, 'status' | 'totalAgreedKes' | 'depositPaidKes'>): number {
  if (order.status === 'cancelled') return 0;
  return Math.max(0, order.totalAgreedKes - order.depositPaidKes);
}

export interface MerchantMetricsSnapshot {
  eat: EatClockParts;
  /** Verified payments received today in EAT */
  paidTodayEatKes: number;
  paidTodayTxCount: number;
  /** Verified payments received this calendar month in EAT */
  paidThisMonthEatKes: number;
  paidThisMonthTxCount: number;
  /** Cumulative all-time completed receipts (kept for ledger reconciliation & legacy compatibility) */
  totalCollectedKes: number;
  completedTxCount: number;
  /** Confirmed, non-cancelled orders with money still owed (accounts receivable) */
  outstandingBalancesKes: number;
  ordersWithBalanceCount: number;
  /** Subset of active orders ready for installation / dispatched that still have balance due */
  readyToCollectKes: number;
  readyToCollectCount: number;
  /** Unconverted, non-booked, non-lost quotes estimated at midpoint */
  openQuotesValueKes: number;
  openQuotesCount: number;
  /** Quotes waiting for first reply / follow-up */
  unansweredCount: number;
  /** True low-stock fabric SKUs (total or best single-dye-lot unreserved < threshold, plus manual flags) */
  lowStockCount: number;
  /** Count of physically low-stock fabric SKUs (< threshold in best dye lot) */
  lowStockRollCount: number;
  /** Count of short end-of-roll remnant bolts (< threshold) whose parent SKU still has healthy stock */
  remnantRollCount: number;
}

export const LOW_STOCK_THRESHOLD_METERS = 6.0;

export function getRollUnreservedMeters(roll: Pick<FabricRoll, 'availableMeters' | 'reservedMeters'>): number {
  return Math.max(0, Number((roll.availableMeters - roll.reservedMeters).toFixed(1)));
}

export function isRollLowStock(
  roll: Pick<FabricRoll, 'availableMeters' | 'reservedMeters'>,
  thresholdMeters = LOW_STOCK_THRESHOLD_METERS
): boolean {
  return roll.availableMeters - roll.reservedMeters < thresholdMeters;
}

export interface FabricDyeLotSummary {
  totalUnreservedMeters: number;
  maxDyeLotMeters: number;
  bestDyeLot: string | null;
  dyeLotTotals: Record<string, number>;
}

export function getFabricDyeLotStock(rolls: FabricRoll[]): FabricDyeLotSummary {
  const dyeLotTotals: Record<string, number> = {};
  let totalUnreservedMeters = 0;
  for (const r of rolls) {
    const free = Math.max(0, Number((r.availableMeters - r.reservedMeters).toFixed(2)));
    totalUnreservedMeters += free;
    const lot = (r.dyeLot || 'DEFAULT').trim();
    dyeLotTotals[lot] = Number(((dyeLotTotals[lot] ?? 0) + free).toFixed(2));
  }
  let maxDyeLotMeters = 0;
  let bestDyeLot: string | null = null;
  for (const [lot, meters] of Object.entries(dyeLotTotals)) {
    if (meters > maxDyeLotMeters) {
      maxDyeLotMeters = meters;
      bestDyeLot = lot;
    }
  }
  return {
    totalUnreservedMeters: Number(totalUnreservedMeters.toFixed(1)),
    maxDyeLotMeters: Number(maxDyeLotMeters.toFixed(1)),
    bestDyeLot,
    dyeLotTotals,
  };
}

export function getFabricLowStockState(
  fabric: Pick<Fabric, 'id' | 'lowStockManual'>,
  rolls: FabricRoll[],
  thresholdMeters = LOW_STOCK_THRESHOLD_METERS
) {
  const fabricRolls = rolls.filter((r) => r.fabricId === fabric.id);
  const { totalUnreservedMeters, maxDyeLotMeters, bestDyeLot } = getFabricDyeLotStock(fabricRolls);
  const shortRolls = fabricRolls.filter((r) => isRollLowStock(r, thresholdMeters));
  const flaggedLow = Boolean(fabric.lowStockManual);
  // Real-world textile inventory rule:
  // A fabric SKU is ONLY physically low when total available OR best single-dye-lot stock falls below threshold.
  // A single short/remnant bolt while sibling bolts of the SKU have healthy meters is an end-of-roll remnant, not low stock.
  const physicallyLow =
    fabricRolls.length > 0 && (totalUnreservedMeters < thresholdMeters || maxDyeLotMeters < thresholdMeters);
  const lowRolls = physicallyLow ? shortRolls : [];
  const remnantRolls = !physicallyLow ? shortRolls.filter((r) => getRollUnreservedMeters(r) > 0) : [];
  return {
    flaggedLow,
    physicallyLow,
    totalUnreservedMeters,
    maxDyeLotMeters,
    bestDyeLot,
    lowRolls,
    remnantRolls,
    isLow: flaggedLow || physicallyLow,
  };
}

export function computeMerchantMetrics(input: {
  txs: MpesaTransaction[];
  leads: Lead[];
  orders: Order[];
  fabrics: Fabric[];
  rolls: FabricRoll[];
  lowStockThresholdMeters?: number;
  now?: Date;
}): MerchantMetricsSnapshot {
  const now = input.now ?? new Date();
  const threshold = input.lowStockThresholdMeters ?? LOW_STOCK_THRESHOLD_METERS;
  const eat = getEatClock(now);

  const completedTxs = input.txs.filter((t) => t.status === 'completed');
  let totalCollectedKes = 0;
  let paidTodayEatKes = 0;
  let paidTodayTxCount = 0;
  let paidThisMonthEatKes = 0;
  let paidThisMonthTxCount = 0;

  for (const tx of completedTxs) {
    totalCollectedKes += tx.amountKes;
    const txEat = getEatClock(new Date(tx.createdAt));
    if (txEat.monthKey === eat.monthKey) {
      paidThisMonthEatKes += tx.amountKes;
      paidThisMonthTxCount += 1;
      if (txEat.dateKey === eat.dateKey) {
        paidTodayEatKes += tx.amountKes;
        paidTodayTxCount += 1;
      }
    }
  }

  const activeOrders = input.orders.filter((o) => o.status !== 'cancelled');
  let outstandingBalancesKes = 0;
  let ordersWithBalanceCount = 0;
  let readyToCollectKes = 0;
  let readyToCollectCount = 0;

  for (const o of activeOrders) {
    const bal = getOrderBalanceKes(o);
    if (bal > 0) {
      outstandingBalancesKes += bal;
      ordersWithBalanceCount += 1;
      if (o.status === 'qc_ready' || o.status === 'dispatched') {
        readyToCollectKes += bal;
        readyToCollectCount += 1;
      }
    }
  }

  const openLeads = input.leads.filter(isOpenQuoteLead);
  const openQuotesValueKes = openLeads.reduce((s, l) => s + getLeadMidpointKes(l), 0);
  const unansweredCount = input.leads.filter(isLeadNeedingReply).length;

  const seenLowSkus = new Set<string>();
  let lowStockRollCount = 0;
  let manualLowFabricCount = 0;
  let remnantRollCount = 0;

  for (const f of input.fabrics) {
    const st = getFabricLowStockState(f, input.rolls, threshold);
    remnantRollCount += st.remnantRolls.length;
    const skuKey = f.sku.toUpperCase();
    if (st.physicallyLow) {
      if (!seenLowSkus.has(skuKey)) {
        seenLowSkus.add(skuKey);
        lowStockRollCount += 1;
      }
    } else if (st.flaggedLow) {
      if (!seenLowSkus.has(skuKey)) {
        seenLowSkus.add(skuKey);
        manualLowFabricCount += 1;
      }
    }
  }

  return {
    eat,
    paidTodayEatKes,
    paidTodayTxCount,
    paidThisMonthEatKes,
    paidThisMonthTxCount,
    totalCollectedKes,
    completedTxCount: completedTxs.length,
    outstandingBalancesKes,
    ordersWithBalanceCount,
    readyToCollectKes,
    readyToCollectCount,
    openQuotesValueKes,
    openQuotesCount: openLeads.length,
    unansweredCount,
    lowStockCount: lowStockRollCount + manualLowFabricCount,
    lowStockRollCount,
    remnantRollCount,
  };
}

export interface PaymentAndFundiSummary {
  mpesaCollectedKes: number;
  cashDrawerCollectedKes: number;
  rtgsCollectedKes: number;
  totalLedgerCollectedKes: number;
  externalFundiCostTotalKes: number;
  externalFundiPaidMpesaKes: number;
  externalFundiPaidCashKes: number;
  externalFundiPendingKes: number;
  netAfterFundiPayoutsKes: number;
  paymentCount: number;
}

export function computePaymentAndFundiSummary(
  payments: OrderPayment[],
  orders: Order[]
): PaymentAndFundiSummary {
  let mpesaCollectedKes = 0;
  let cashDrawerCollectedKes = 0;
  let rtgsCollectedKes = 0;
  for (const p of payments) {
    if (p.method === 'MPESA') mpesaCollectedKes += p.amountKes;
    else if (p.method === 'CASH_DRAWER') cashDrawerCollectedKes += p.amountKes;
    else if (p.method === 'RTGS') rtgsCollectedKes += p.amountKes;
  }
  const totalLedgerCollectedKes = mpesaCollectedKes + cashDrawerCollectedKes + rtgsCollectedKes;

  let externalFundiCostTotalKes = 0;
  let externalFundiPaidMpesaKes = 0;
  let externalFundiPaidCashKes = 0;
  let externalFundiPendingKes = 0;
  for (const o of orders) {
    if (o.status === 'cancelled') continue;
    const cost = Math.max(0, Math.round(o.externalFundiCost ?? 0));
    if (cost <= 0) continue;
    externalFundiCostTotalKes += cost;
    if (o.fundiPaidFrom === 'MPESA') externalFundiPaidMpesaKes += cost;
    else if (o.fundiPaidFrom === 'CASH_DRAWER') externalFundiPaidCashKes += cost;
    else externalFundiPendingKes += cost;
  }

  return {
    mpesaCollectedKes,
    cashDrawerCollectedKes,
    rtgsCollectedKes,
    totalLedgerCollectedKes,
    externalFundiCostTotalKes,
    externalFundiPaidMpesaKes,
    externalFundiPaidCashKes,
    externalFundiPendingKes,
    netAfterFundiPayoutsKes: totalLedgerCollectedKes - externalFundiCostTotalKes,
    paymentCount: payments.length,
  };
}

export interface RepAttributionRow {
  repName: string;
  leadsOwned: number;
  ordersOwned: number;
  ordersClosed: number;
  collectedClosedKes: number;
}

export function computeRepAttribution(leads: Lead[], orders: Order[]): RepAttributionRow[] {
  const map = new Map<string, RepAttributionRow>();
  const ensure = (raw?: string) => {
    const name = (raw || 'Unassigned').trim() || 'Unassigned';
    let row = map.get(name);
    if (!row) {
      row = { repName: name, leadsOwned: 0, ordersOwned: 0, ordersClosed: 0, collectedClosedKes: 0 };
      map.set(name, row);
    }
    return row;
  };

  for (const lead of leads) {
    ensure(lead.ownerId || lead.assignedTo).leadsOwned += 1;
  }
  for (const order of orders) {
    if (order.status === 'cancelled') continue;
    if (order.ownerId) {
      ensure(order.ownerId).ordersOwned += 1;
    }
    if (order.closedById) {
      const closedRow = ensure(order.closedById);
      closedRow.ordersClosed += 1;
      closedRow.collectedClosedKes += Math.max(0, Math.round(order.depositPaidKes));
    }
  }

  return Array.from(map.values()).sort(
    (a, b) => b.collectedClosedKes - a.collectedClosedKes || b.ordersClosed - a.ordersClosed || b.leadsOwned - a.leadsOwned
  );
}

