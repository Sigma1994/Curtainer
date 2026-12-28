import type { ShopPricingRules } from '../curtain-math.ts';

export type UserRole = 'owner' | 'rep' | 'salesman' | 'fundi' | 'b2b_dealer';
export type SimplifiedRole = 'OWNER' | 'REP';
export type FabricCategory = 'main_curtain' | 'sheer' | 'blackout_lining' | 'blinds';
export type RollStatus = 'in_stock' | 'low' | 'depleted';
export type SourceChannel = 'tiktok' | 'google' | 'instagram' | 'whatsapp' | 'direct';
export type IntentScore = 'standard' | 'high_ticket' | 'b2b';
export type LeadStatus =
  | 'new'
  | 'contacted'
  | 'visit_booked'
  | 'converted'
  | 'lost'
  | 'needs_followup'
  | 'called'
  | 'booked';
export type LifecycleStage =
  | 'QUOTED'
  | 'DEPOSIT_PAID'
  | 'AT_FUNDI'
  | 'QC_CHECK'
  | 'READY_FOR_BALANCE'
  | 'DISPATCHED'
  | 'COMPLETED';
export type FulfillmentType = 'CUSTOM_SEWN' | 'FABRIC_ONLY';
export type FundiPaidFrom = 'MPESA' | 'CASH_DRAWER' | 'PENDING';
export type OrderPaymentMethod = 'MPESA' | 'CASH_DRAWER' | 'RTGS';
export type OrderStatus =
  | 'visit_booked'
  | 'measured'
  | 'cutting'
  | 'tailoring'
  | 'qc_ready'
  | 'dispatched'
  | 'installed'
  | 'cancelled';
export type PaymentMethod = 'mpesa' | 'rtgs' | 'credit_14d' | 'cash';
export type MpesaPurpose = 'visit_fee' | 'deposit' | 'balance' | 'b2b_invoice';
export type MpesaStatus = 'pending' | 'completed' | 'failed';

export interface ShopFeatureFlags {
  enableStaffDesk: boolean;
  enableStaffLeadLogging: boolean;
  enableDarajaStk: boolean;
  enableFundiWorkbench: boolean;
  enableWholesaleCredit: boolean;
  enableWhatsappAdminBot: boolean;
  enableExecutiveVault: boolean;
}

export interface Shop {
  id: string;
  slug: string;
  name: string;
  whatsappOfficialNumber: string;
  adminWhatsappPhones?: string[];
  mpesaShortcode: string;
  visitFeeKes: number;
  pricingRules: ShopPricingRules;
  featureFlags: ShopFeatureFlags;
  createdAt: string;
}

export type DealerAccessMode = 'otp' | 'password' | 'both';

export interface User {
  id: string;
  shopId: string;
  role: UserRole;
  fullName: string;
  companyOrTown?: string;
  phone: string;
  isActive: boolean;
  creditLimitKes: number;
  creditUsedKes: number;
  accessMode?: DealerAccessMode;
  passwordSalt?: string;
  passwordHash?: string;
  createdAt: string;
}

export interface WholesaleTiers {
  tier1_1_4: number;
  tier2_5_14: number;
  tier3_15_plus: number;
}

export type PhotoRole = 'hero' | 'macro' | 'light_test' | 'installation';

export interface FabricPhotoAsset {
  id: string;
  role: PhotoRole;
  url: string;
  altText: string;
  width?: number;
  height?: number;
  uploadedVia?: 'whatsapp' | 'admin' | 'external';
  qualityWarnings?: string[];
  uploadedAt: string;
}

export interface FabricMedia {
  swatchHex: string;
  secondaryHex: string;
  textureKind: 'velvet' | 'blackout' | 'linen' | 'sheer' | 'lining' | 'blinds';
  styleTag: string;
  torchTestNote: string;
  lightPassPercent: number;
  blurHash?: string;
  uploadedPhotoUrl?: string;
  installationPhotoUrls?: string[];
  photos?: FabricPhotoAsset[];
}

export interface Fabric {
  id: string;
  shopId: string;
  sku: string;
  name: string;
  category: FabricCategory;
  origin: string;
  rollWidthCm: 140 | 280 | 300;
  blackoutRating: number;
  retailPriceKes: number;
  wholesaleTiers: WholesaleTiers;
  media: FabricMedia;
  estateTags: string[];
  isPublished: boolean;
  isNewArrival: boolean;
  lowStockManual?: boolean;
  standardRollMeters?: number;
  createdAt: string;
}

export interface FabricRoll {
  id: string;
  fabricId: string;
  rollCode: string;
  dyeLot: string;
  initialMeters: number;
  availableMeters: number;
  reservedMeters: number;
  status: RollStatus;
  updatedAt: string;
}

export type StockMovementType =
  | 'add_rolls'
  | 'reserve'
  | 'cut_deduct'
  | 'manual_sale'
  | 'cancel_release'
  | 'stocktake_adjust';

export interface StockMovement {
  id: string;
  fabricId: string;
  fabricSku: string;
  rollId?: string;
  rollCode?: string;
  dyeLot?: string;
  type: StockMovementType;
  availableDelta: number;
  reservedDelta: number;
  freeDelta: number;
  referenceType?: 'order' | 'lead' | 'whatsapp_admin' | 'admin_portal' | 'wholesale_checkout' | 'mpesa';
  referenceCode?: string;
  actor: string;
  note?: string;
  createdAt: string;
}

export interface OrderRollAllocation {
  rollId: string;
  rollCode: string;
  dyeLot: string;
  fabricId: string;
  fabricSku: string;
  meters: number;
  status: 'reserved' | 'deducted' | 'released';
  updatedAt: string;
}

export interface Lead {
  id: string;
  shopId: string;
  leadCode: string;
  sourceChannel: SourceChannel;
  customerPhone: string;
  customerName?: string;
  estate?: string;
  estimatorSnapshot: Record<string, unknown>;
  estMinKes: number;
  estMaxKes: number;
  intentScore: IntentScore;
  intentReason?: string;
  assignedTo?: string;
  ownerId?: string;
  closedById?: string;
  nextActionAt?: string;
  lostReason?: string;
  status: LeadStatus;
  measuredSummary?: string;
  createdAt: string;
  claimedAt?: string;
  slaEscalatedAt?: string;
}

export interface MilestonePhoto {
  stage: OrderStatus;
  label: string;
  url: string;
  timestamp: string;
  note: string;
}

export interface WaybillInfo {
  busCompany: string;
  destination: string;
  plateNumber: string;
  driverPhone: string;
  waybillCode: string;
  receiptUrl: string;
  dispatchedAt: string;
}

export interface Order {
  id: string;
  shopId: string;
  orderCode: string;
  trackingToken: string;
  orderType: 'retail' | 'wholesale';
  leadId?: string;
  dealerUserId?: string;
  customerName: string;
  customerPhone: string;
  estateOrTown: string;
  totalAgreedKes: number;
  visitFeeCreditedKes: number;
  depositPaidKes: number;
  paymentMethod: PaymentMethod;
  status: OrderStatus;
  lifecycleStage?: LifecycleStage;
  fulfillmentType?: FulfillmentType;
  qcReworkFlag?: boolean;
  qcReworkNote?: string;
  ownerId?: string;
  closedById?: string;
  externalFundiCost?: number;
  fundiPaidFrom?: FundiPaidFrom;
  creditApprovedByOwner?: boolean;
  creditApprovedBy?: string;
  creditApprovedAt?: string;
  specVersion?: number;
  specAmendments?: OrderSpecAmendment[];
  measuredSummary?: string;
  measuredWindows?: Array<{ label: string; widthCm: number; heightCm: number; mainMeters?: number }>;
  deliveryNote?: string;
  milestonePhotos: MilestonePhoto[];
  waybillInfo?: WaybillInfo;
  sourceChannel?: SourceChannel;
  stockAllocations?: OrderRollAllocation[];
  stockSettledAt?: string;
  createdAt: string;
}

export interface OrderSpecAmendment {
  version: number;
  changedBy: string;
  changedAt: string;
  summary: string;
  previousTotalKes?: number;
  newTotalKes?: number;
  previousFabricSku?: string;
  newFabricSku?: string;
}

export interface OrderPayment {
  id: string;
  orderId: string;
  amountKes: number;
  method: OrderPaymentMethod;
  purpose: MpesaPurpose;
  reference?: string;
  payerPhone?: string;
  recordedBy?: string;
  createdAt: string;
}

export interface OrderItem {
  id: string;
  ticketCode: string;
  orderId: string;
  fabricId: string;
  rollId?: string;
  windowLabel: string;
  widthCm: number;
  heightCm: number;
  fullness: 1.5 | 2.0 | 2.5 | 3.0;
  pleatStyle: 'eyelet' | 'ripple_wave' | 'french_pleat';
  hardwareType: 'double_rod' | 'ceiling_track' | 'motorized_rail';
  includeSheer: boolean;
  includeBlackoutLining: boolean;
  metersAllocated: number;
  assignedFundi?: string;
  fundiDone: boolean;
  fundiPhotoUrl?: string;
}

export interface MpesaTransaction {
  id: string;
  shopId: string;
  orderId?: string;
  leadId?: string;
  checkoutRequestId?: string;
  merchantRequestId?: string;
  mpesaReceipt?: string;
  phone: string;
  amountKes: number;
  purpose: MpesaPurpose;
  status: MpesaStatus;
  rawPayload?: Record<string, unknown>;
  createdAt: string;
}

export interface InstallationHotspot {
  id: string;
  xPercent: number;
  yPercent: number;
  label: string;
  fabricId: string;
  fabricSku: string;
  pricePerM: number;
  fullness: 1.5 | 2.0 | 2.5 | 3.0;
  pleatStyle: 'eyelet' | 'ripple_wave' | 'french_pleat';
  includeSheer: boolean;
}

export interface InstallationGalleryItem {
  id: string;
  shopId: string;
  title: string;
  estate: string;
  propertyType: string;
  windowCount: number;
  turnaroundHours: number;
  palettePrimary: string;
  paletteSecondary: string;
  paletteAccent: string;
  uploadedImageUrl?: string;
  hotspots: InstallationHotspot[];
  createdAt: string;
}

export interface SlaEscalationLog {
  id: string;
  leadCode: string;
  fromUserId?: string;
  toUserId?: string;
  reason: string;
  createdAt: string;
}

export interface LowStockAlert {
  id: string;
  rollId: string;
  rollCode: string;
  fabricSku: string;
  remainingMeters: number;
  createdAt: string;
}

export type DailySummarySectionKey =
  | 'revenue'
  | 'pipeline'
  | 'staffSla'
  | 'marketing'
  | 'ordersLogistics'
  | 'inventory'
  | 'fundiFloor'
  | 'recommendations';

export interface DailySummaryConfig {
  autoSendEnabled: boolean;
  sendHourEat: number;
  sendMinuteEat: number;
  recipientPhones: string[];
  lowStockThresholdMeters: number;
  slaThresholdMinutes: number;
  includedSections: Record<DailySummarySectionKey, boolean>;
  pausedUntilIso?: string | null;
  pausedIndefinitely?: boolean;
  lastAutoSentDateEat?: string;
  lastDeliveryAttemptAt?: string | null;
  lastDeliveryStatus?: 'ok' | 'failed' | 'sandbox' | null;
  lastDeliveryError?: string | null;
  updatedAt: string;
}

export interface DailySummaryDispatchRecord {
  id: string;
  trigger: 'scheduled_eat' | 'manual_portal' | 'whatsapp_command';
  recipients: string[];
  summaryDateEat: string;
  messagePreview: string;
  messageFull: string;
  sentAt: string;
  deliveryStatus?: 'ok' | 'partial' | 'failed' | 'sandbox';
  deliveries?: Array<{ phone: string; provider: string; ok: boolean; error?: string; externalMessageId?: string }>;
}

export interface ExecutiveCredential {
  salt: string;
  hash: string;
  claimedAt: string;
  updatedAt: string;
}

