import type {
  Fabric,
  FulfillmentType,
  FundiPaidFrom,
  LifecycleStage,
  Order,
  OrderItem,
  OrderPayment,
  OrderStatus,
  UserRole,
} from './db/types.ts';

export const LIFECYCLE_STAGES: readonly LifecycleStage[] = [
  'QUOTED',
  'DEPOSIT_PAID',
  'AT_FUNDI',
  'QC_CHECK',
  'READY_FOR_BALANCE',
  'DISPATCHED',
  'COMPLETED',
] as const;

export const LIFECYCLE_STAGE_LABELS: Record<LifecycleStage, string> = {
  QUOTED: 'Quoted',
  DEPOSIT_PAID: 'Deposit Paid',
  AT_FUNDI: 'At Fundi',
  QC_CHECK: 'QC Check',
  READY_FOR_BALANCE: 'Ready for Balance',
  DISPATCHED: 'Dispatched',
  COMPLETED: 'Completed',
};

export const LIFECYCLE_STAGE_HELPERS: Record<LifecycleStage, string> = {
  QUOTED: 'Price sent, waiting for deposit',
  DEPOSIT_PAID: 'Deposit logged, fabric ready to cut',
  AT_FUNDI: 'Sent to external fundi with spec sheet',
  QC_CHECK: 'Checking pleats, hems, drops & hardware',
  READY_FOR_BALANCE: 'Passed QC, waiting for balance settlement',
  DISPATCHED: 'Balance cleared or owner credit approved',
  COMPLETED: 'Handed over or installed cleanly',
};

export const LOST_REASON_OPTIONS = [
  'Price too high',
  'Chose another shop',
  'Postponed project',
  'No response after follow-up',
  'Out of stock / fabric mismatch',
  'Other',
] as const;

export type LostReason = (typeof LOST_REASON_OPTIONS)[number];

export const FUNDI_PAID_FROM_OPTIONS: Array<{
  value: FundiPaidFrom;
  label: string;
  helper: string;
}> = [
  { value: 'PENDING', label: 'Pending payout', helper: 'Not paid to external fundi yet' },
  { value: 'MPESA', label: 'M-Pesa payout', helper: 'Paid from shop M-Pesa / Till float' },
  { value: 'CASH_DRAWER', label: 'Cash Drawer', helper: 'Paid out of counter cash drawer' },
];

export type SimplifiedStaffRole = 'OWNER' | 'REP';

/**
 * Collapses legacy internal roles ('staff', 'salesman', 'fundi') to the 2-role generalist model.
 * Keeps 'owner' -> 'OWNER' and maps everything else (non-b2b) -> 'REP'.
 */
export function normalizeStaffRole(role: string | undefined | null): SimplifiedStaffRole {
  const clean = String(role ?? '').trim().toLowerCase();
  if (clean === 'owner') return 'OWNER';
  return 'REP';
}

export function isOwnerRole(role: string | undefined | null): boolean {
  return normalizeStaffRole(role) === 'OWNER';
}

export function formatRoleLabel(role: string | undefined | null): string {
  const clean = String(role ?? '').trim().toLowerCase();
  if (clean === 'owner') return 'OWNER';
  if (clean === 'pending') return 'Pending';
  if (clean === 'b2b_dealer') return 'B2B Dealer';
  return 'REP';
}

export function isUserRepOrOwner(role: UserRole | string): boolean {
  const clean = String(role).toLowerCase();
  return clean === 'owner' || clean === 'rep' || clean === 'staff' || clean === 'salesman' || clean === 'fundi';
}

/**
 * Deterministic mapping from legacy or canonical status strings to the 7-stage lifecycle.
 */
export function toLifecycleStage(status: OrderStatus | LifecycleStage | string | undefined): LifecycleStage {
  const raw = String(status ?? '').trim();
  const upper = raw.toUpperCase();
  if (
    upper === 'QUOTED' ||
    upper === 'DEPOSIT_PAID' ||
    upper === 'AT_FUNDI' ||
    upper === 'QC_CHECK' ||
    upper === 'READY_FOR_BALANCE' ||
    upper === 'DISPATCHED' ||
    upper === 'COMPLETED'
  ) {
    return upper;
  }

  switch (raw.toLowerCase()) {
    case 'visit_booked':
    case 'quoted':
      return 'QUOTED';
    case 'measured':
    case 'cutting':
    case 'deposit_paid':
      return 'DEPOSIT_PAID';
    case 'tailoring':
    case 'at_fundi':
      return 'AT_FUNDI';
    case 'qc_check':
      return 'QC_CHECK';
    case 'qc_ready':
    case 'ready_for_balance':
      return 'READY_FOR_BALANCE';
    case 'dispatched':
      return 'DISPATCHED';
    case 'installed':
    case 'completed':
      return 'COMPLETED';
    default:
      return 'QUOTED';
  }
}

/**
 * Deterministic compatibility shim back to legacy status strings stored by existing tests/rows.
 */
export function toLegacyOrderStatus(stage: LifecycleStage | OrderStatus | string): OrderStatus {
  const upper = String(stage).trim().toUpperCase();
  switch (upper) {
    case 'QUOTED':
      return 'visit_booked';
    case 'DEPOSIT_PAID':
      return 'measured';
    case 'AT_FUNDI':
      return 'tailoring';
    case 'QC_CHECK':
      return 'tailoring';
    case 'READY_FOR_BALANCE':
      return 'qc_ready';
    case 'DISPATCHED':
      return 'dispatched';
    case 'COMPLETED':
      return 'installed';
    default: {
      const lower = String(stage).trim().toLowerCase() as OrderStatus;
      if (
        lower === 'visit_booked' ||
        lower === 'measured' ||
        lower === 'cutting' ||
        lower === 'tailoring' ||
        lower === 'qc_ready' ||
        lower === 'dispatched' ||
        lower === 'installed' ||
        lower === 'cancelled'
      ) {
        return lower;
      }
      return 'visit_booked';
    }
  }
}

export function resolveOrderLifecycleStage(order: Pick<Order, 'status' | 'lifecycleStage'>): LifecycleStage {
  if (order.lifecycleStage) return toLifecycleStage(order.lifecycleStage);
  return toLifecycleStage(order.status);
}

export function resolveFulfillmentType(order: Pick<Order, 'fulfillmentType' | 'orderType'>): FulfillmentType {
  if (order.fulfillmentType === 'FABRIC_ONLY' || order.fulfillmentType === 'CUSTOM_SEWN') {
    return order.fulfillmentType;
  }
  return order.orderType === 'wholesale' ? 'FABRIC_ONLY' : 'CUSTOM_SEWN';
}

/**
 * Returns the ordered stepper stages for an order.
 * FABRIC_ONLY orders skip AT_FUNDI and QC_CHECK (and visually move DEPOSIT_PAID -> READY_FOR_BALANCE -> DISPATCHED -> COMPLETED).
 */
export function getVisibleStages(fulfillmentType: FulfillmentType): LifecycleStage[] {
  if (fulfillmentType === 'FABRIC_ONLY') {
    return ['QUOTED', 'DEPOSIT_PAID', 'READY_FOR_BALANCE', 'DISPATCHED', 'COMPLETED'];
  }
  return [...LIFECYCLE_STAGES];
}

export function getDispatchGuardStatus(order: Pick<Order, 'totalAgreedKes' | 'depositPaidKes' | 'creditApprovedByOwner' | 'status'>): {
  allowed: boolean;
  balanceKes: number;
  reason: string;
} {
  if (order.status === 'cancelled') {
    return { allowed: false, balanceKes: 0, reason: 'Order is cancelled and cannot be dispatched.' };
  }
  const balanceKes = Math.max(0, Math.round(order.totalAgreedKes - order.depositPaidKes));
  if (balanceKes <= 0) {
    return { allowed: true, balanceKes: 0, reason: 'Balance settled in full — ready to dispatch.' };
  }
  if (order.creditApprovedByOwner) {
    return {
      allowed: true,
      balanceKes,
      reason: `Owner credit approved — dispatch unlocked (KES ${balanceKes.toLocaleString('en-KE')} balance due).`,
    };
  }
  return {
    allowed: false,
    balanceKes,
    reason: `Locked: KES ${balanceKes.toLocaleString('en-KE')} balance due before dispatch`,
  };
}

export function summarizeOrderPayments(
  payments: OrderPayment[],
  order: Pick<Order, 'totalAgreedKes' | 'depositPaidKes'>
): {
  recordedTotalKes: number;
  mpesaTotalKes: number;
  cashDrawerTotalKes: number;
  rtgsTotalKes: number;
  balanceKes: number;
  effectivePaidKes: number;
} {
  let mpesaTotalKes = 0;
  let cashDrawerTotalKes = 0;
  let rtgsTotalKes = 0;
  for (const p of payments) {
    if (p.method === 'MPESA') mpesaTotalKes += p.amountKes;
    else if (p.method === 'CASH_DRAWER') cashDrawerTotalKes += p.amountKes;
    else if (p.method === 'RTGS') rtgsTotalKes += p.amountKes;
  }
  const recordedTotalKes = mpesaTotalKes + cashDrawerTotalKes + rtgsTotalKes;
  const effectivePaidKes = Math.max(order.depositPaidKes, recordedTotalKes);
  const balanceKes = Math.max(0, Math.round(order.totalAgreedKes - effectivePaidKes));
  return {
    recordedTotalKes,
    mpesaTotalKes,
    cashDrawerTotalKes,
    rtgsTotalKes,
    balanceKes,
    effectivePaidKes,
  };
}

/**
 * Generates a plain-text WhatsApp-ready spec sheet for external fundi handoff.
 * Intentionally omits customer phone, shop prices, margins, and internal payment notes.
 */
export function formatExternalFundiSpecSheet(
  order: Pick<Order, 'orderCode' | 'estateOrTown' | 'measuredSummary' | 'measuredWindows' | 'fulfillmentType'>,
  items: OrderItem[],
  fabricsById: Record<string, Fabric | undefined> = {}
): string {
  const lines: string[] = [
    `AL-NOOR ATELIER — EXTERNAL FUNDI SPEC SHEET`,
    `Order: ${order.orderCode} | Area: ${order.estateOrTown}`,
    `Type: ${order.fulfillmentType === 'FABRIC_ONLY' ? 'Fabric Only (no sewing)' : 'Custom Sewn'}`,
    ``,
  ];

  if (items.length > 0) {
    lines.push(`WINDOWS (${items.length}):`);
    items.forEach((item, idx) => {
      const fab = fabricsById[item.fabricId];
      const pleat = item.pleatStyle.replace(/_/g, ' ');
      const lining = item.includeBlackoutLining ? ' + Blackout lining' : '';
      const sheer = item.includeSheer ? ' + Sheer layer' : '';
      lines.push(
        `${idx + 1}. ${item.windowLabel} — ${item.widthCm}cm W x ${item.heightCm}cm Drop`,
        `   Heading: ${pleat} (${item.fullness}x fullness)${sheer}${lining}`,
        `   Fabric: ${fab ? `${fab.sku} ${fab.name}` : item.fabricId} | Yardage: ${item.metersAllocated.toFixed(1)}m`
      );
    });
  } else if (order.measuredWindows && order.measuredWindows.length > 0) {
    lines.push(`WINDOWS (${order.measuredWindows.length}):`);
    order.measuredWindows.forEach((mw, idx) => {
      lines.push(
        `${idx + 1}. ${mw.label} — ${mw.widthCm}cm W x ${mw.heightCm}cm Drop${
          typeof mw.mainMeters === 'number' && mw.mainMeters > 0 ? ` | ${mw.mainMeters.toFixed(1)}m` : ''
        }`
      );
    });
  } else if (order.measuredSummary) {
    lines.push(`MEASUREMENTS:`, order.measuredSummary);
  } else {
    lines.push(`MEASUREMENTS: Confirm window widths, drops, heading style, and lining before cutting.`);
  }

  lines.push(``, `Confirm seam allowance, lead hem, and completion time on WhatsApp.`);
  return lines.join('\n');
}

export function getStageProgressIndex(stage: LifecycleStage, fulfillmentType: FulfillmentType): number {
  const visible = getVisibleStages(fulfillmentType);
  const exact = visible.indexOf(stage);
  if (exact >= 0) return exact;
  // For FABRIC_ONLY orders carrying legacy AT_FUNDI or QC_CHECK, snap cleanly to DEPOSIT_PAID
  if (fulfillmentType === 'FABRIC_ONLY' && (stage === 'AT_FUNDI' || stage === 'QC_CHECK')) {
    return visible.indexOf('DEPOSIT_PAID');
  }
  return 0;
}

export function getFloorPriceKes(retailPricePerM: number, wholesaleTier1PerM?: number): number {
  // Floor price is 90% of retail or 110% of wholesale tier 1 (whichever is higher), keeping healthy Eastleigh margins.
  const retailFloor = Math.round(retailPricePerM * 0.9);
  const wholesaleFloor = wholesaleTier1PerM ? Math.round(wholesaleTier1PerM * 1.1) : 0;
  return Math.max(retailFloor, wholesaleFloor, 0);
}
