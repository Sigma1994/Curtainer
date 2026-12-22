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
  Shop,
  SlaEscalationLog,
  User,
} from './types.ts';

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
  mpesaTransactions: MpesaTransaction[];
  webhookIdempotency: Map<string, string>;
  slaEscalationLogs: SlaEscalationLog[];
  lowStockAlerts: LowStockAlert[];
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
      webhookIdempotency: new Map<string, string>(),
      slaEscalationLogs: [],
      lowStockAlerts: [
        {
          id: 'lsa-seed-1',
          rollId: 'roll-5',
          rollCode: 'BLK-201-R02',
          fabricSku: 'BLK-201',
          remainingMeters: 4.5,
          createdAt: now.toISOString(),
        },
        {
          id: 'lsa-seed-2',
          rollId: 'roll-9',
          rollCode: 'LIN-140-R02',
          fabricSku: 'LIN-140',
          remainingMeters: 5.0,
          createdAt: now.toISOString(),
        },
      ],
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
          fundiFloor: true,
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

  listFabrics(includeUnpublished = false): Array<Fabric & { rolls: FabricRoll[]; totalAvailableMeters: number; totalUnreservedMeters: number }> {
    return this.state.fabrics
      .filter((f) => includeUnpublished || f.isPublished)
      .map((fabric) => {
        const rolls = this.state.fabricRolls.filter((r) => r.fabricId === fabric.id);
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
    return this.state.fabrics.find((f) => f.sku.toUpperCase() === sku.toUpperCase());
  }

  addOrUpdateFabric(fabric: Fabric, rollCount = 10, metersPerRoll = 30): { fabric: Fabric; rollsCreated: number } {
    const existingIdx = this.state.fabrics.findIndex((f) => f.sku.toUpperCase() === fabric.sku.toUpperCase());
    if (existingIdx >= 0) {
      this.state.fabrics[existingIdx] = { ...this.state.fabrics[existingIdx], ...fabric };
      return { fabric: this.state.fabrics[existingIdx], rollsCreated: 0 };
    }
    this.state.fabrics.unshift(fabric);
    const lot = `LOT-${new Date().getFullYear().toString().slice(-2)}${String.fromCharCode(65 + (this.state.fabrics.length % 26))}`;
    for (let i = 1; i <= Math.min(rollCount, 50); i++) {
      this.state.fabricRolls.push({
        id: `roll-${fabric.sku}-${i}-${Date.now()}`,
        fabricId: fabric.id,
        rollCode: `${fabric.sku}-R${String(i).padStart(2, '0')}`,
        dyeLot: lot,
        initialMeters: metersPerRoll,
        availableMeters: metersPerRoll,
        reservedMeters: 0,
        status: 'in_stock',
        updatedAt: new Date().toISOString(),
      });
    }
    return { fabric, rollsCreated: Math.min(rollCount, 50) };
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
    const order = this.state.orders.find(
      (o) => o.trackingToken.toLowerCase() === token.toLowerCase() || o.orderCode.replace('#', '').toLowerCase() === token.toLowerCase()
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
