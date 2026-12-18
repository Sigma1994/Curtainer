import { db, SHOP_ID, type AtelierRepository } from './db/repository.ts';
import type { Order, OrderStatus, WaybillInfo } from './db/types.ts';
import { reserveFabricMetersAtomic } from './inventory.ts';
import { normalizeEastAfricaPhone } from './phone.ts';

export interface WholesaleCartLine {
  fabricId: string;
  rollsCount: number;
  metersPerRoll?: number;
}

export interface SubmitWholesaleRfqInput {
  dealerUserId: string;
  lines: WholesaleCartLine[];
  carrierHub: string;
  paymentMethod: 'rtgs' | 'mpesa' | 'credit_14d';
  notes?: string;
}

export function getWholesaleTierForRolls(totalRolls: number): 'tier1_1_4' | 'tier2_5_14' | 'tier3_15_plus' {
  if (totalRolls >= 15) return 'tier3_15_plus';
  if (totalRolls >= 5) return 'tier2_5_14';
  return 'tier1_1_4';
}

export function calculateWholesaleCart(lines: WholesaleCartLine[], repo: AtelierRepository = db) {
  const totalRolls = lines.reduce((sum, l) => sum + Math.max(0, l.rollsCount), 0);
  const tierKey = getWholesaleTierForRolls(totalRolls);

  const items = lines
    .filter((l) => l.rollsCount > 0)
    .map((line) => {
      const fabric = repo.getFabricById(line.fabricId);
      if (!fabric) throw new Error(`Fabric ${line.fabricId} not found`);
      const metersPerRoll = line.metersPerRoll ?? 30;
      const totalMeters = line.rollsCount * metersPerRoll;
      const unitRateKes = fabric.wholesaleTiers[tierKey];
      const lineTotalKes = totalMeters * unitRateKes;
      return {
        fabricId: fabric.id,
        sku: fabric.sku,
        name: fabric.name,
        rollsCount: line.rollsCount,
        metersPerRoll,
        totalMeters,
        unitRateKes,
        lineTotalKes,
      };
    });

  const subtotalKes = items.reduce((sum, i) => sum + i.lineTotalKes, 0);
  return {
    totalRolls,
    tierKey,
    tierLabel:
      tierKey === 'tier3_15_plus'
        ? 'Tier 3 (15+ Rolls Container Rate)'
        : tierKey === 'tier2_5_14'
          ? 'Tier 2 (5–14 Rolls Bundle Rate)'
          : 'Tier 1 (1–4 Rolls Standard Trade)',
    items,
    subtotalKes,
  };
}

export function verifyDealerOtp(phone: string, otpCode: string, repo: AtelierRepository = db) {
  const normalized = normalizeEastAfricaPhone(phone);
  if (otpCode !== '4820' && otpCode !== '1234') {
    return { ok: false as const, message: 'Invalid OTP code. Use sandbox OTP 4820.' };
  }
  const dealer = repo.listUsers('b2b_dealer').find((u) => u.phone === normalized);
  if (!dealer) {
    return { ok: false as const, message: 'Phone not registered on Trade B2B ledger.' };
  }
  return { ok: true as const, dealer };
}

export async function submitWholesaleRfq(input: SubmitWholesaleRfqInput, repo: AtelierRepository = db) {
  return repo.getWholesaleMutex().runExclusive(async () => {
    const dealer = repo.getUserById(input.dealerUserId);
    if (!dealer || dealer.role !== 'b2b_dealer') {
      return { ok: false as const, code: 'INVALID_DEALER', message: 'Verified B2B dealer account required.' };
    }

    const cart = calculateWholesaleCart(input.lines, repo);
    if (cart.items.length === 0) {
      return { ok: false as const, code: 'EMPTY_CART', message: 'Select at least 1 roll to submit an RFQ.' };
    }

    if (input.paymentMethod === 'credit_14d') {
      const remainingCredit = dealer.creditLimitKes - dealer.creditUsedKes;
      if (cart.subtotalKes > remainingCredit) {
        return {
          ok: false as const,
          code: 'CREDIT_LIMIT_EXCEEDED',
          message: `14-Day Credit limit exceeded. Order KES ${cart.subtotalKes.toLocaleString()} exceeds remaining credit KES ${remainingCredit.toLocaleString()}.`,
          remainingCreditKes: remainingCredit,
        };
      }
    }

    // Atomically lock inventory for every SKU requested
    for (const item of cart.items) {
      const lockRes = await reserveFabricMetersAtomic(
        { fabricId: item.fabricId, metersNeeded: item.totalMeters },
        repo
      );
      if (!lockRes.ok) {
        return {
          ok: false as const,
          code: lockRes.code,
          message: lockRes.message,
        };
      }
    }

    if (input.paymentMethod === 'credit_14d') {
      dealer.creditUsedKes += cart.subtotalKes;
    }

    const orderCode = repo.nextOrderCode();
    const townSlug = (dealer.companyOrTown || 'trade').split('—').pop()?.trim().toLowerCase().replace(/[^a-z0-9]/g, '') || 'b2b';
    const order: Order = {
      id: `ord-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      shopId: SHOP_ID,
      orderCode,
      trackingToken: `${townSlug}-${orderCode.replace('#ORD-', '')}`,
      orderType: 'wholesale',
      dealerUserId: dealer.id,
      customerName: `${dealer.companyOrTown ?? dealer.fullName}`,
      customerPhone: dealer.phone,
      estateOrTown: input.carrierHub,
      totalAgreedKes: cart.subtotalKes,
      visitFeeCreditedKes: 0,
      depositPaidKes: input.paymentMethod === 'credit_14d' ? 0 : 0,
      paymentMethod: input.paymentMethod,
      status: 'cutting',
      sourceChannel: 'direct',
      milestonePhotos: [
        {
          stage: 'cutting',
          label: `B2B Bulk RFQ (${cart.totalRolls} Rolls · ${cart.tierLabel})`,
          url: 'svg://bale-packed',
          timestamp: new Date().toISOString(),
          note: `Carrier: ${input.carrierHub}. ${input.notes || 'Pending bale strapping & bus loading.'}`,
        },
      ],
      createdAt: new Date().toISOString(),
    };

    repo.getRawState().orders.unshift(order);
    repo.pushOutboxMessage(
      dealer.phone,
      `Al-Noor Trade: RFQ ${order.orderCode} received (${cart.totalRolls} rolls, KES ${cart.subtotalKes.toLocaleString()}). Track cargo: /track/${order.trackingToken}`,
      'whatsapp'
    );

    return {
      ok: true as const,
      order,
      cart,
      dealerCreditRemainingKes: dealer.creditLimitKes - dealer.creditUsedKes,
    };
  });
}

export function overrideWholesaleOrderPrice(orderId: string, newTotalKes: number, note: string, repo: AtelierRepository = db) {
  const order = repo.getOrderById(orderId);
  if (!order) throw new Error('Order not found');
  if (newTotalKes <= 0) throw new Error('Price must be positive');

  const diff = newTotalKes - order.totalAgreedKes;
  if (order.paymentMethod === 'credit_14d' && order.dealerUserId) {
    const dealer = repo.getUserById(order.dealerUserId);
    if (dealer) {
      dealer.creditUsedKes = Math.max(0, dealer.creditUsedKes + diff);
    }
  }

  order.totalAgreedKes = Math.round(newTotalKes);
  order.milestonePhotos.push({
    stage: order.status,
    label: 'Owner Negotiated Price Approved',
    url: 'svg://price-override',
    timestamp: new Date().toISOString(),
    note: note || `Owner adjusted B2B proforma total to KES ${order.totalAgreedKes.toLocaleString()}.`,
  });

  return order;
}

export function attachCargoWaybill(
  orderId: string,
  waybill: Omit<WaybillInfo, 'dispatchedAt' | 'receiptUrl'> & { receiptUrl?: string },
  repo: AtelierRepository = db
) {
  const order = repo.getOrderById(orderId);
  if (!order) throw new Error('Order not found');

  const driverPhoneNormalized = normalizeEastAfricaPhone(waybill.driverPhone);
  order.waybillInfo = {
    busCompany: waybill.busCompany,
    destination: waybill.destination,
    plateNumber: waybill.plateNumber.toUpperCase(),
    driverPhone: driverPhoneNormalized,
    waybillCode: waybill.waybillCode.toUpperCase(),
    receiptUrl: waybill.receiptUrl || 'svg://waybill-tahmeed',
    dispatchedAt: new Date().toISOString(),
  };
  order.status = 'dispatched';
  order.milestonePhotos.push({
    stage: 'dispatched',
    label: `Cargo Bus Dispatched (${order.waybillInfo.waybillCode})`,
    url: order.waybillInfo.receiptUrl,
    timestamp: order.waybillInfo.dispatchedAt,
    note: `Loaded on ${order.waybillInfo.busCompany} (${order.waybillInfo.plateNumber}) to ${order.waybillInfo.destination}. Driver: ${order.waybillInfo.driverPhone}.`,
  });

  const msg = `CARGO DISPATCHED (${order.orderCode}): Loaded on ${order.waybillInfo.busCompany} (${order.waybillInfo.plateNumber}). Waybill: ${order.waybillInfo.waybillCode}. Driver: ${order.waybillInfo.driverPhone}. View photo receipt: /track/${order.trackingToken}`;
  repo.pushOutboxMessage(order.customerPhone, msg, 'whatsapp');
  repo.pushOutboxMessage(order.customerPhone, msg, 'sms');

  return order;
}

export function advanceOrderMilestone(
  orderId: string,
  stage: OrderStatus,
  label: string,
  note: string,
  photoUrl = 'svg://tailoring-pleats',
  repo: AtelierRepository = db
) {
  const order = repo.getOrderById(orderId);
  if (!order) throw new Error('Order not found');
  order.status = stage;
  order.milestonePhotos.push({
    stage,
    label,
    url: photoUrl,
    timestamp: new Date().toISOString(),
    note,
  });

  repo.pushOutboxMessage(
    order.customerPhone,
    `Al-Noor Update (${order.orderCode}): Stage moved to ${stage.toUpperCase()} — ${label}. Inspect live photo: /track/${order.trackingToken}`,
    'whatsapp'
  );
  return order;
}
