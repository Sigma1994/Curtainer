import type { Fabric, FabricRoll, LeadStatus, OrderStatus, ShopFeatureFlags } from '../../lib/db/types.ts';

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  visit_booked: 'Visit Booked',
  measured: 'Measured',
  cutting: 'Cutting',
  tailoring: 'Tailoring',
  qc_ready: 'Ready for Installation',
  dispatched: 'Dispatched',
  installed: 'Installed',
  cancelled: 'Cancelled',
};

export const ORDER_EDIT_STAGES: OrderStatus[] = [
  'visit_booked',
  'measured',
  'cutting',
  'tailoring',
  'qc_ready',
  'dispatched',
  'installed',
];

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  new: 'Needs Reply',
  needs_followup: 'Needs Reply',
  contacted: 'Called',
  called: 'Called',
  visit_booked: 'Visit Booked',
  booked: 'Visit Booked',
  converted: 'Converted',
  lost: 'Lost',
};

export const SOURCE_CHANNEL_LABELS: Record<string, string> = {
  tiktok: 'TikTok',
  google: 'Google Search',
  instagram: 'Instagram',
  whatsapp: 'WhatsApp',
  walk_in: 'Walk-In',
  b2b: 'B2B',
  referral: 'Referral',
  direct: 'Walk-In',
};

export interface LinkedOrderSummary {
  orderId: string;
  orderCode: string;
  status: string;
  trackingToken: string;
}

export interface LeadsFilterCounts {
  open: number;
  needs_followup: number;
  called: number;
  visit_booked: number;
  converted: number;
  lost: number;
  all: number;
  overdueCount: number;
  openEstKes: number;
}

export interface LeadsResponseMeta {
  period: '7d' | '30d' | 'month' | 'all';
  periodLabel: string;
  slaThresholdMinutes: number;
  searchOverrodeFilters: boolean;
}

export type AdminFabric = Fabric & {
  rolls?: FabricRoll[];
  totalAvailableMeters?: number;
  totalUnreservedMeters?: number;
};

export interface AdminShop {
  id: string;
  name: string;
  mpesaShortcode: string;
  whatsappOfficialNumber: string;
  adminWhatsappPhones: string[];
  visitFeeKes: number;
  featureFlags: ShopFeatureFlags;
}

export interface AdminKpis {
  paidTodayEatKes: number;
  paidTodayKes: number;
  paidTodayTxCount: number;
  paidThisMonthEatKes: number;
  paidThisMonthTxCount: number;
  displayMonth: string;
  totalCollectedKes: number;
  outstandingBalancesKes: number;
  ordersWithBalanceCount: number;
  readyToCollectKes: number;
  readyToCollectCount: number;
  openPipelineKes: number;
  openQuotesCount: number;
  unansweredCount: number;
  lowStockCount: number;
  todayMpesaKes: number;
  openQuotesKes: number;
  slaBreachesCount: number;
}

export interface AdminCounts {
  quotesTotal: number;
  quotesNeedsReply: number;
  ordersTotal: number;
  fabricsTotal: number;
  lowStockCount: number;
}

export interface AdminSummaryResponse {
  shop: AdminShop;
  kpis: AdminKpis;
  counts: AdminCounts;
}

export interface AdminStaffMember {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  role: 'owner' | 'rep' | 'staff' | 'fundi' | 'pending';
  isActive: boolean;
}

export interface AttributionRow {
  channel: string;
  label: string;
  leadsCount: number;
  visitsBooked: number;
  paidOrders: number;
  verifiedRevenueKes: number;
  actualMpesaCollectedKes: number;
}

export function buildFundiCutNoteUrl(order: {
  orderCode: string;
  estateOrTown: string;
  measuredSummary?: string;
  fulfillmentType?: 'CUSTOM_SEWN' | 'FABRIC_ONLY';
}): string {
  const header = `AL-NOOR ATELIER — EXTERNAL FUNDI SPEC SHEET`;
  const text = `${header}\nOrder: ${order.orderCode} | Area: ${order.estateOrTown}\nType: ${
    order.fulfillmentType === 'FABRIC_ONLY' ? 'Fabric Only' : 'Custom Sewn'
  }\nSpecs (Width x Drop / Heading / Lining / Yardage):\n${
    order.measuredSummary?.trim() || 'Confirm window sizes, heading/pleat, lining, and yardage before cutting.'
  }`;
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}
