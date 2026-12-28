import { createSeedData, SHOP_ID } from './seed.ts';
import type {
  DailySummaryConfig,
  DailySummaryDispatchRecord,
  ExecutiveCredential,
  Fabric,
  FabricRoll,
  InstallationGalleryItem,
  Lead,
  LowStockAlert,
  MpesaTransaction,
  Order,
  OrderItem,
  OrderPayment,
  Shop,
  SlaEscalationLog,
  StockMovement,
  StockMovementType,
  User,
} from './types.ts';

export const DEFAULT_ROLL_METERS = 30;

/**
 * Returns the single-source-of-truth standard roll length (meters/roll) for a curtain.
 * Uses the fabric's explicit `standardRollMeters`, else the most common `initialMeters`
 * across its existing rolls, else falls back to 30m/roll default.
 */
export function getFabricStandardRollMeters(
  fabric: Pick<Fabric, 'standardRollMeters'>,
  rolls?: Array<Pick<FabricRoll, 'initialMeters'>>
): number {
  if (
    typeof fabric.standardRollMeters === 'number' &&
    Number.isFinite(fabric.standardRollMeters) &&
    fabric.standardRollMeters >= 5 &&
    fabric.standardRollMeters <= 200
  ) {
    return Number(fabric.standardRollMeters.toFixed(1));
  }
  if (rolls && rolls.length > 0) {
    const counts = new Map<number, number>();
    for (const r of rolls) {
      if (typeof r.initialMeters === 'number' && Number.isFinite(r.initialMeters) && r.initialMeters >= 5 && r.initialMeters <= 200) {
        const key = Number(r.initialMeters.toFixed(1));
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    let bestLen = DEFAULT_ROLL_METERS;
    let bestCount = 0;
    for (const [len, count] of counts.entries()) {
      if (count > bestCount || (count === bestCount && len > bestLen)) {
        bestLen = len;
        bestCount = count;
      }
    }
    if (bestCount > 0) return bestLen;
  }
  return DEFAULT_ROLL_METERS;
}

/**
 * Formats an honest roll summary that never falsely claims mixed/partial rolls all share one length.
 * E.g. "24 rolls × 50m" when uniform, or "4 rolls · std 30m/roll" when lengths differ.
 */
export function formatRollBreakdown(
  rolls: Array<Pick<FabricRoll, 'initialMeters'>>,
  standardRollMeters: number
): string {
  if (rolls.length === 0) return '0 rolls';
  const unitLabel = `${rolls.length} roll${rolls.length === 1 ? '' : 's'}`;
  const firstLen = Number((rolls[0]?.initialMeters ?? standardRollMeters).toFixed(1));
  const allSame = rolls.every((r) => Math.abs(Number((r.initialMeters ?? standardRollMeters).toFixed(1)) - firstLen) < 0.05);
  if (allSame && firstLen > 0) {
    return `${unitLabel} × ${firstLen}m`;
  }
  return `${unitLabel} · std ${Number(standardRollMeters.toFixed(1))}m/roll`;
}

class AsyncMutex {
  private queue: Promise<void> = Promise.resolve();

  async runExclusive<T>(fn: () => Promise<T> | T): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.queue;
    this.queue = prev.then(() => next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export interface StoreState {
  shops: Shop[];
  users: User[];
  fabrics: Fabric[];
  fabricRolls: FabricRoll[];
  installationGallery: InstallationGalleryItem[];
  leads: Lead[];
  orders: Order[];
  orderItems: OrderItem[];
  orderPayments: OrderPayment[];
  mpesaTransactions: MpesaTransaction[];
  webhookIdempotency: Map<string, string>;
  slaEscalationLogs: SlaEscalationLog[];
  lowStockAlerts: LowStockAlert[];
  stockMovements: StockMovement[];
  leadSeq: number;
  orderSeq: number;
  ticketSeq: number;
  salesmanRoundRobinIdx: number;
  smsOutbox: Array<{ id: string; to: string; message: string; channel: 'whatsapp' | 'sms'; createdAt: string }>;
  dailySummaryConfig: DailySummaryConfig;
  dailySummaryHistory: DailySummaryDispatchRecord[];
  executiveCredential: ExecutiveCredential | null;
}

export class AtelierRepository {
  private state: StoreState;
  private rollMutex = new AsyncMutex();
  private webhookMutex = new AsyncMutex();
  private leadMutex = new AsyncMutex();
  private wholesaleMutex = new AsyncMutex();

  constructor(now = new Date()) {
    this.state = this.buildInitialState(now);
  }

  private buildInitialState(now = new Date()): StoreState {
    const seed = createSeedData(now);
    return {
      ...seed,
      orderPayments: seed.orderPayments ?? [],
      webhookIdempotency: new Map<string, string>(),
      slaEscalationLogs: [],
      lowStockAlerts: [],
      stockMovements: [],
      leadSeq: 4092,
      orderSeq: 8823,
      ticketSeq: 103,
      salesmanRoundRobinIdx: 0,
      smsOutbox: [],
      dailySummaryConfig: {
        autoSendEnabled: true,
        sendHourEat: 20,
        sendMinuteEat: 0,
        recipientPhones: ['254722884100'],
        lowStockThresholdMeters: 6,
        slaThresholdMinutes: 15,
        includedSections: {
          revenue: true,
          pipeline: true,
          staffSla: true,
          marketing: true,
          ordersLogistics: true,
          inventory: true,
          fundiFloor: false,
          recommendations: true,
        },
        updatedAt: now.toISOString(),
      },
      dailySummaryHistory: [],
      executiveCredential: null,
    };
  }

  reset(now = new Date()) {
    this.state = this.buildInitialState(now);
  }

  getShop(shopId = SHOP_ID): Shop {
    const shop = this.state.shops.find((s) => s.id === shopId);
    if (!shop) throw new Error('Shop not found');
    return shop;
  }

  listUsers(role?: User['role']): User[] {
    return role ? this.state.users.filter((u) => u.role === role) : [...this.state.users];
  }

  getUserById(id: string): User | undefined {
    return this.state.users.find((u) => u.id === id);
  }

  getUserByPhone(phone: string): User | undefined {
    return this.state.users.find((u) => u.phone === phone);
  }

  private deduplicateFabrics() {
    const seen = new Map<string, string>();
    const uniqueFabrics: Fabric[] = [];
    for (const f of this.state.fabrics) {
      const key = f.sku.toUpperCase();
      if (!seen.has(key)) {
        seen.set(key, f.id);
        uniqueFabrics.push(f);
      } else {
        const canonicalId = seen.get(key)!;
        for (const r of this.state.fabricRolls) {
          if (r.fabricId === f.id) {
            r.fabricId = canonicalId;
          }
        }
      }
    }
    this.state.fabrics = uniqueFabrics;
  }

  listFabrics(includeUnpublished = false): Array<Fabric & { rolls: FabricRoll[]; totalAvailableMeters: number; totalUnreservedMeters: number }> {
    this.deduplicateFabrics();
    const categoryOrder: Record<Fabric['category'], number> = {
      main_curtain: 0,
      sheer: 1,
      blackout_lining: 2,
      blinds: 3,
    };
    return this.state.fabrics
      .filter((f) => includeUnpublished || f.isPublished)
      .slice()
      .sort((a, b) => {
        const catDiff = (categoryOrder[a.category] ?? 9) - (categoryOrder[b.category] ?? 9);
        if (catDiff !== 0) return catDiff;
        const timeDiff = a.createdAt.localeCompare(b.createdAt);
        if (timeDiff !== 0) return timeDiff;
        return a.sku.localeCompare(b.sku, undefined, { numeric: true, sensitivity: 'base' });
      })
      .map((fabric) => {
        const rolls = this.state.fabricRolls
          .filter((r) => r.fabricId === fabric.id)
          .slice()
          .sort((a, b) => a.rollCode.localeCompare(b.rollCode, undefined, { numeric: true, sensitivity: 'base' }));
        const totalAvailableMeters = rolls.reduce((sum, r) => sum + r.availableMeters, 0);
        const totalUnreservedMeters = rolls.reduce((sum, r) => sum + Math.max(0, r.availableMeters - r.reservedMeters), 0);
        return {
          ...fabric,
          rolls,
          totalAvailableMeters,
          totalUnreservedMeters,
        };
      });
  }

  getFabricById(id: string): Fabric | undefined {
    return this.state.fabrics.find((f) => f.id === id);
  }

  getFabricBySku(sku: string): Fabric | undefined {
    this.deduplicateFabrics();
    return this.state.fabrics.find((f) => f.sku.toUpperCase() === sku.toUpperCase());
  }

  addOrUpdateFabric(fabric: Fabric, rollCount = 10, metersPerRoll = 30): { fabric: Fabric; rollsCreated: number } {
    this.deduplicateFabrics();
    const existingIdx = this.state.fabrics.findIndex((f) => f.sku.toUpperCase() === fabric.sku.toUpperCase());
    if (existingIdx >= 0) {
      this.state.fabrics[existingIdx] = { ...this.state.fabrics[existingIdx], ...fabric };
      return { fabric: this.state.fabrics[existingIdx], rollsCreated: 0 };
    }
    this.state.fabrics.unshift(fabric);
    const lot = `LOT-${new Date().getFullYear().toString().slice(-2)}${String.fromCharCode(65 + (this.state.fabrics.length % 26))}`;
    const createdRolls: FabricRoll[] = [];
    for (let i = 1; i <= Math.min(rollCount, 50); i++) {
      const roll: FabricRoll = {
        id: `roll-${fabric.sku}-${i}-${Date.now()}`,
        fabricId: fabric.id,
        rollCode: `${fabric.sku}-R${String(i).padStart(2, '0')}`,
        dyeLot: lot,
        initialMeters: metersPerRoll,
        availableMeters: metersPerRoll,
        reservedMeters: 0,
        status: 'in_stock',
        updatedAt: new Date().toISOString(),
      };
      this.state.fabricRolls.push(roll);
      createdRolls.push(roll);
    }
    if (createdRolls.length > 0) {
      const totalAdded = Number((createdRolls.length * metersPerRoll).toFixed(1));
      this.recordStockMovement({
        fabricId: fabric.id,
        fabricSku: fabric.sku,
        dyeLot: lot,
        type: 'add_rolls',
        availableDelta: totalAdded,
        reservedDelta: 0,
        referenceType: 'admin_portal',
        referenceCode: fabric.sku,
        actor: 'Catalog Create',
        note: `Initial stock: ${createdRolls.length} roll(s) × ${metersPerRoll}m`,
      });
    }
    return { fabric, rollsCreated: createdRolls.length };
  }

  addRollsToFabric(
    fabricIdOrSku: string,
    rollCount: number,
    metersPerRoll = 30,
    dyeLot?: string
  ):
    | {
        ok: true;
        fabric: Fabric;
        addedRolls: FabricRoll[];
        totalAvailableMeters: number;
        totalUnreservedMeters: number;
        totalRollCount: number;
      }
    | { ok: false; error: string } {
    this.deduplicateFabrics();
    const target = fabricIdOrSku.trim().toUpperCase();
    const fabric = this.state.fabrics.find(
      (f) => f.id === fabricIdOrSku.trim() || f.sku.toUpperCase() === target
    );
    if (!fabric) {
      return { ok: false, error: `Curtain SKU or ID "${fabricIdOrSku}" was not found.` };
    }
    const count = Math.round(rollCount);
    if (!Number.isFinite(count) || count < 1 || count > 50) {
      return { ok: false, error: 'Roll count must be a whole number between 1 and 50.' };
    }
    const meters = Number(metersPerRoll.toFixed(1));
    if (!Number.isFinite(meters) || meters <= 0 || meters > 200) {
      return { ok: false, error: 'Meters per roll must be between 1 and 200m.' };
    }

    const existingRolls = this.state.fabricRolls.filter((r) => r.fabricId === fabric.id);
    let maxRollNum = 0;
    for (const r of existingRolls) {
      const m = r.rollCode.match(/-R(\d+)$/i);
      if (m) {
        maxRollNum = Math.max(maxRollNum, parseInt(m[1], 10));
      }
    }

    const now = new Date();
    const yy = now.getFullYear().toString().slice(-2);
    const monthLetter = String.fromCharCode(65 + (now.getMonth() % 26));
    const lotCode =
      dyeLot && dyeLot.trim().length > 0
        ? dyeLot.trim().toUpperCase()
        : `LOT-${yy}${monthLetter}${existingRolls.length + 1}`;

    const addedRolls: FabricRoll[] = [];
    for (let i = 1; i <= count; i++) {
      const seqNum = maxRollNum + i;
      const roll: FabricRoll = {
        id: `roll-${fabric.sku}-${seqNum}-${Date.now()}-${i}`,
        fabricId: fabric.id,
        rollCode: `${fabric.sku}-R${String(seqNum).padStart(2, '0')}`,
        dyeLot: lotCode,
        initialMeters: meters,
        availableMeters: meters,
        reservedMeters: 0,
        status: 'in_stock',
        updatedAt: now.toISOString(),
      };
      this.state.fabricRolls.push(roll);
      addedRolls.push(roll);
    }

    const allRolls = this.state.fabricRolls.filter((r) => r.fabricId === fabric.id);
    const allRollIds = new Set(allRolls.map((r) => r.id));
    const totalAvailableMeters = Number(allRolls.reduce((sum, r) => sum + r.availableMeters, 0).toFixed(1));
    const totalUnreservedMeters = Number(
      allRolls.reduce((sum, r) => sum + Math.max(0, r.availableMeters - r.reservedMeters), 0).toFixed(1)
    );

    // Clear low-stock alerts if a single dye lot now has healthy stock (>= 6m)
    const lotTotals = new Map<string, number>();
    for (const r of allRolls) {
      const free = Math.max(0, r.availableMeters - r.reservedMeters);
      lotTotals.set(r.dyeLot, (lotTotals.get(r.dyeLot) ?? 0) + free);
    }
    const maxLotMeters = Math.max(0, ...lotTotals.values());
    if (maxLotMeters >= 6) {
      this.state.lowStockAlerts = this.state.lowStockAlerts.filter((a) => !allRollIds.has(a.rollId));
    }

    const totalAddedMeters = Number((addedRolls.length * meters).toFixed(1));
    this.recordStockMovement({
      fabricId: fabric.id,
      fabricSku: fabric.sku,
      dyeLot: lotCode,
      rollCode: addedRolls.length === 1 ? addedRolls[0].rollCode : `${addedRolls[0].rollCode}..${addedRolls[addedRolls.length - 1].rollCode}`,
      type: 'add_rolls',
      availableDelta: totalAddedMeters,
      reservedDelta: 0,
      referenceType: 'whatsapp_admin',
      referenceCode: fabric.sku,
      actor: 'Inventory Restock',
      note: `Added ${addedRolls.length} roll(s) × ${meters}m (Lot ${lotCode})`,
    });

    return {
      ok: true,
      fabric,
      addedRolls,
      totalAvailableMeters,
      totalUnreservedMeters,
      totalRollCount: allRolls.length,
    };
  }

  deleteFabric(id: string): { ok: true; fabric: Fabric } | { ok: false; code: 'NOT_FOUND' | 'IN_USE'; error: string } {
    const idx = this.state.fabrics.findIndex((f) => f.id === id);
    if (idx < 0) {
      return { ok: false, code: 'NOT_FOUND', error: 'Fabric not found.' };
    }
    const fabric = this.state.fabrics[idx];
    const inUse = this.state.orderItems.some((item) => item.fabricId === id);
    if (inUse) {
      return {
        ok: false,
        code: 'IN_USE',
        error: `${fabric.sku} is linked to existing order measurements. Hide it from the storefront instead.`,
      };
    }
    const removedRollIds = new Set(
      this.state.fabricRolls.filter((r) => r.fabricId === id).map((r) => r.id)
    );
    this.state.fabrics.splice(idx, 1);
    this.state.fabricRolls = this.state.fabricRolls.filter((r) => r.fabricId !== id);
    this.state.lowStockAlerts = this.state.lowStockAlerts.filter((a) => !removedRollIds.has(a.rollId));
    return { ok: true, fabric };
  }

  publishFabric(id: string, retailPriceKes?: number): Fabric | undefined {
    const fab = this.state.fabrics.find((f) => f.id === id);
    if (!fab) return undefined;
    fab.isPublished = true;
    if (retailPriceKes && retailPriceKes > 0) {
      fab.retailPriceKes = retailPriceKes;
    }
    return fab;
  }

  listRolls(fabricId?: string): FabricRoll[] {
    return fabricId
      ? this.state.fabricRolls.filter((r) => r.fabricId === fabricId)
      : [...this.state.fabricRolls];
  }

  addRoll(roll: FabricRoll) {
    this.state.fabricRolls.push(roll);
  }

  getRollMutex() {
    return this.rollMutex;
  }

  getWebhookMutex() {
    return this.webhookMutex;
  }

  getLeadMutex() {
    return this.leadMutex;
  }

  getWholesaleMutex() {
    return this.wholesaleMutex;
  }

  getRawState(): StoreState {
    return this.state;
  }

  listGallery(): InstallationGalleryItem[] {
    return [...this.state.installationGallery];
  }

  listLeads(): Lead[] {
    return [...this.state.leads].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getLeadByCode(leadCode: string): Lead | undefined {
    const normalized = leadCode.startsWith('#') ? leadCode : `#${leadCode}`;
    const bare = leadCode.replace(/^#/, '');
    return this.state.leads.find(
      (l) => l.leadCode.toUpperCase() === normalized.toUpperCase() || l.leadCode.replace(/^#/, '').toUpperCase() === bare.toUpperCase()
    );
  }

  getLeadById(id: string): Lead | undefined {
    return this.state.leads.find((l) => l.id === id);
  }

  nextLeadCode(): string {
    this.state.leadSeq += 1;
    return `#QT-${this.state.leadSeq}`;
  }

  nextOrderCode(): string {
    this.state.orderSeq += 1;
    return `#ORD-${this.state.orderSeq}`;
  }

  nextTicketCode(): string {
    this.state.ticketSeq += 1;
    return `TKT-${this.state.ticketSeq}`;
  }

  listOrders(): Order[] {
    return [...this.state.orders].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getOrderByToken(token: string): (Order & { items: Array<OrderItem & { fabric?: Fabric; roll?: FabricRoll }> }) | undefined {
    const clean = token.trim().replace(/^#/, '').toLowerCase();
    const order = this.state.orders.find(
      (o) => o.trackingToken.toLowerCase() === clean || o.orderCode.replace(/^#/, '').toLowerCase() === clean
    );
    if (!order) return undefined;
    const items = this.state.orderItems
      .filter((oi) => oi.orderId === order.id)
      .map((oi) => ({
        ...oi,
        fabric: this.getFabricById(oi.fabricId),
        roll: oi.rollId ? this.state.fabricRolls.find((r) => r.id === oi.rollId) : undefined,
      }));
    return { ...order, items };
  }

  getOrderByTrackingTokenOnly(
    token: string
  ): (Order & { items: Array<OrderItem & { fabric?: Fabric; roll?: FabricRoll }> }) | undefined {
    const normalized = token.trim().toLowerCase();
    if (!normalized) return undefined;
    const order = this.state.orders.find((o) => o.trackingToken.toLowerCase() === normalized);
    if (!order) return undefined;
    const items = this.state.orderItems
      .filter((oi) => oi.orderId === order.id)
      .map((oi) => ({
        ...oi,
        fabric: this.getFabricById(oi.fabricId),
        roll: oi.rollId ? this.state.fabricRolls.find((r) => r.id === oi.rollId) : undefined,
      }));
    return { ...order, items };
  }

  getOrderById(id: string): Order | undefined {
    return this.state.orders.find((o) => o.id === id);
  }

  getOrderItemByTicket(ticketCode: string): (OrderItem & { order?: Order; fabric?: Fabric; roll?: FabricRoll; fundi?: User }) | undefined {
    const item = this.state.orderItems.find((oi) => oi.ticketCode.toUpperCase() === ticketCode.toUpperCase());
    if (!item) return undefined;
    return {
      ...item,
      order: this.getOrderById(item.orderId),
      fabric: this.getFabricById(item.fabricId),
      roll: item.rollId ? this.state.fabricRolls.find((r) => r.id === item.rollId) : undefined,
      fundi: item.assignedFundi ? this.getUserById(item.assignedFundi) : undefined,
    };
  }

  listOrderItems(): OrderItem[] {
    return [...this.state.orderItems];
  }

  listOrderPayments(orderId?: string): OrderPayment[] {
    const items = orderId
      ? this.state.orderPayments.filter((p) => p.orderId === orderId)
      : this.state.orderPayments;
    return [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  addOrderPayment(payment: OrderPayment): OrderPayment {
    this.state.orderPayments.unshift(payment);
    return payment;
  }

  listMpesaTransactions(): MpesaTransaction[] {
    return [...this.state.mpesaTransactions].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getMpesaByCheckoutId(checkoutRequestId: string): MpesaTransaction | undefined {
    return this.state.mpesaTransactions.find((m) => m.checkoutRequestId === checkoutRequestId);
  }

  pushOutboxMessage(to: string, message: string, channel: 'whatsapp' | 'sms' = 'whatsapp') {
    this.state.smsOutbox.unshift({
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      to,
      message,
      channel,
      createdAt: new Date().toISOString(),
    });
  }

  listLowStockAlerts(): LowStockAlert[] {
    return [...this.state.lowStockAlerts];
  }

  recordStockMovement(
    entry: Omit<StockMovement, 'id' | 'freeDelta' | 'createdAt'> & { freeDelta?: number; createdAt?: string }
  ): StockMovement {
    const availDelta = Number(entry.availableDelta.toFixed(2));
    const resDelta = Number(entry.reservedDelta.toFixed(2));
    const freeDelta =
      typeof entry.freeDelta === 'number'
        ? Number(entry.freeDelta.toFixed(2))
        : Number((availDelta - resDelta).toFixed(2));
    const movement: StockMovement = {
      id: `sm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      fabricId: entry.fabricId,
      fabricSku: entry.fabricSku,
      rollId: entry.rollId,
      rollCode: entry.rollCode,
      dyeLot: entry.dyeLot,
      type: entry.type,
      availableDelta: availDelta,
      reservedDelta: resDelta,
      freeDelta,
      referenceType: entry.referenceType,
      referenceCode: entry.referenceCode,
      actor: entry.actor,
      note: entry.note,
      createdAt: entry.createdAt ?? new Date().toISOString(),
    };
    this.state.stockMovements.unshift(movement);
    if (this.state.stockMovements.length > 500) {
      this.state.stockMovements.length = 500;
    }
    return movement;
  }

  listStockMovements(options?: {
    fabricId?: string;
    fabricSku?: string;
    type?: StockMovementType;
    limit?: number;
  }): StockMovement[] {
    let items = this.state.stockMovements;
    if (options?.fabricId) {
      items = items.filter((m) => m.fabricId === options.fabricId);
    }
    if (options?.fabricSku) {
      const target = options.fabricSku.trim().toUpperCase();
      items = items.filter((m) => m.fabricSku.toUpperCase() === target);
    }
    if (options?.type) {
      items = items.filter((m) => m.type === options.type);
    }
    const limit = options?.limit ?? 100;
    return items.slice(0, Math.max(1, Math.min(500, limit)));
  }

  listSlaLogs(): SlaEscalationLog[] {
    return [...this.state.slaEscalationLogs];
  }

  listOutbox() {
    return [...this.state.smsOutbox];
  }

  getDailySummaryConfig(): DailySummaryConfig {
    return {
      ...this.state.dailySummaryConfig,
      recipientPhones: [...this.state.dailySummaryConfig.recipientPhones],
      includedSections: { ...this.state.dailySummaryConfig.includedSections },
    };
  }

  updateDailySummaryConfig(patch: Partial<DailySummaryConfig>): DailySummaryConfig {
    const current = this.state.dailySummaryConfig;
    this.state.dailySummaryConfig = {
      ...current,
      ...patch,
      recipientPhones: patch.recipientPhones ? [...patch.recipientPhones] : [...current.recipientPhones],
      includedSections: patch.includedSections
        ? { ...current.includedSections, ...patch.includedSections }
        : { ...current.includedSections },
      updatedAt: new Date().toISOString(),
    };
    return this.getDailySummaryConfig();
  }

  listDailySummaryHistory(): DailySummaryDispatchRecord[] {
    return [...this.state.dailySummaryHistory];
  }

  recordDailySummaryDispatch(entry: DailySummaryDispatchRecord) {
    this.state.dailySummaryHistory.unshift(entry);
    if (this.state.dailySummaryHistory.length > 50) {
      this.state.dailySummaryHistory.length = 50;
    }
  }

  getExecutiveCredential(): ExecutiveCredential | null {
    return this.state.executiveCredential ? { ...this.state.executiveCredential } : null;
  }

  setExecutiveCredential(cred: ExecutiveCredential) {
    this.state.executiveCredential = { ...cred };
  }
}

export const db = new AtelierRepository();
export { SHOP_ID };
