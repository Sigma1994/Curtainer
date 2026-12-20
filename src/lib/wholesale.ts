import { hashPasswordScrypt, verifyPasswordScrypt } from './admin-auth.ts';
import { db, SHOP_ID, type AtelierRepository } from './db/repository.ts';
import type { DealerAccessMode, Order, OrderStatus, User, WaybillInfo } from './db/types.ts';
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

export interface PublicDealerView {
  id: string;
  shopId: string;
  role: User['role'];
  fullName: string;
  companyOrTown?: string;
  phone: string;
  isActive: boolean;
  creditLimitKes: number;
  creditUsedKes: number;
  remainingCreditKes: number;
  accessMode: DealerAccessMode;
  hasPassword: boolean;
  orderCount: number;
  totalOrderedKes: number;
  createdAt: string;
}

export function serializeDealerPublic(user: User, repo: AtelierRepository = db): PublicDealerView {
  const dealerOrders = repo
    .getRawState()
    .orders.filter((o) => o.dealerUserId === user.id && o.status !== 'cancelled');
  return {
    id: user.id,
    shopId: user.shopId,
    role: user.role,
    fullName: user.fullName,
    companyOrTown: user.companyOrTown,
    phone: user.phone,
    isActive: user.isActive,
    creditLimitKes: user.creditLimitKes,
    creditUsedKes: user.creditUsedKes,
    remainingCreditKes: Math.max(0, user.creditLimitKes - user.creditUsedKes),
    accessMode: user.accessMode ?? 'both',
    hasPassword: Boolean(user.passwordHash && user.passwordSalt),
    orderCount: dealerOrders.length,
    totalOrderedKes: dealerOrders.reduce((sum, o) => sum + o.totalAgreedKes, 0),
    createdAt: user.createdAt,
  };
}

export function listWholesaleDealersSummary(repo: AtelierRepository = db): {
  dealers: PublicDealerView[];
  totals: {
    totalCount: number;
    activeCount: number;
    suspendedCount: number;
    passwordEnabledCount: number;
    totalCreditLimitKes: number;
    totalCreditUsedKes: number;
    totalCreditRemainingKes: number;
  };
} {
  const dealers = repo
    .listUsers('b2b_dealer')
    .map((u) => serializeDealerPublic(u, repo))
    .sort((a, b) => Number(b.isActive) - Number(a.isActive) || b.createdAt.localeCompare(a.createdAt));

  return {
    dealers,
    totals: {
      totalCount: dealers.length,
      activeCount: dealers.filter((d) => d.isActive).length,
      suspendedCount: dealers.filter((d) => !d.isActive).length,
      passwordEnabledCount: dealers.filter((d) => d.hasPassword).length,
      totalCreditLimitKes: dealers.reduce((s, d) => s + d.creditLimitKes, 0),
      totalCreditUsedKes: dealers.reduce((s, d) => s + d.creditUsedKes, 0),
      totalCreditRemainingKes: dealers.reduce((s, d) => s + d.remainingCreditKes, 0),
    },
  };
}

export interface CreateDealerInput {
  fullName: string;
  companyOrTown: string;
  phone: string;
  creditLimitKes: number;
  accessMode?: DealerAccessMode;
  password?: string;
}

export function createWholesaleDealer(
  input: CreateDealerInput,
  repo: AtelierRepository = db
): { ok: true; dealer: PublicDealerView } | { ok: false; status: number; error: string } {
  const fullName = String(input.fullName ?? '').trim();
  const companyOrTown = String(input.companyOrTown ?? '').trim();
  if (fullName.length < 2) {
    return { ok: false, status: 400, error: 'Dealer contact name must be at least 2 characters.' };
  }
  if (companyOrTown.length < 2) {
    return { ok: false, status: 400, error: 'Company & town name is required.' };
  }

  let normalizedPhone: string;
  try {
    normalizedPhone = normalizeEastAfricaPhone(String(input.phone ?? ''));
  } catch (err) {
    return { ok: false, status: 400, error: (err as Error).message };
  }

  const existing = repo.listUsers().find((u) => u.phone === normalizedPhone);
  if (existing) {
    return { ok: false, status: 409, error: `Phone ${normalizedPhone} is already registered to ${existing.fullName}.` };
  }

  const creditLimitKes = Math.round(Number(input.creditLimitKes ?? 0));
  if (!Number.isFinite(creditLimitKes) || creditLimitKes < 0) {
    return { ok: false, status: 400, error: 'Credit limit must be a non-negative KES amount.' };
  }

  const accessMode: DealerAccessMode =
    input.accessMode === 'otp' || input.accessMode === 'password' || input.accessMode === 'both'
      ? input.accessMode
      : 'both';

  let passwordSalt: string | undefined;
  let passwordHash: string | undefined;
  const rawPassword = typeof input.password === 'string' ? input.password : '';

  if (accessMode === 'password' && rawPassword.trim().length < 8) {
    return { ok: false, status: 400, error: 'Password-only dealers require an initial password of at least 8 characters.' };
  }
  if (rawPassword.length > 0) {
    if (rawPassword.trim().length < 8) {
      return { ok: false, status: 400, error: 'Initial password must be at least 8 characters.' };
    }
    const hashed = hashPasswordScrypt(rawPassword);
    passwordSalt = hashed.salt;
    passwordHash = hashed.hash;
  }

  const user: User = {
    id: `u-b2b-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    shopId: SHOP_ID,
    role: 'b2b_dealer',
    fullName,
    companyOrTown,
    phone: normalizedPhone,
    isActive: true,
    creditLimitKes,
    creditUsedKes: 0,
    accessMode,
    passwordSalt,
    passwordHash,
    createdAt: new Date().toISOString(),
  };

  repo.getRawState().users.push(user);
  repo.pushOutboxMessage(
    normalizedPhone,
    `Welcome to Al-Noor Trade B2B (${companyOrTown}). Sign in at /wholesale using ${normalizedPhone} (${
      accessMode === 'password' ? 'password login' : accessMode === 'otp' ? 'SMS OTP' : 'SMS OTP or password'
    }). Approved 14-day credit limit: KES ${creditLimitKes.toLocaleString()}.`,
    'whatsapp'
  );

  return { ok: true, dealer: serializeDealerPublic(user, repo) };
}

export interface UpdateDealerPatch {
  fullName?: string;
  companyOrTown?: string;
  phone?: string;
  creditLimitKes?: number;
  creditUsedKes?: number;
  isActive?: boolean;
  accessMode?: DealerAccessMode;
}

export function updateWholesaleDealer(
  dealerId: string,
  patch: UpdateDealerPatch,
  repo: AtelierRepository = db
): { ok: true; dealer: PublicDealerView } | { ok: false; status: number; error: string } {
  const dealer = repo.getRawState().users.find((u) => u.id === dealerId && u.role === 'b2b_dealer');
  if (!dealer) {
    return { ok: false, status: 404, error: 'Wholesale dealer not found.' };
  }

  if (patch.fullName !== undefined) {
    const clean = String(patch.fullName).trim();
    if (clean.length < 2) return { ok: false, status: 400, error: 'Contact name must be at least 2 characters.' };
    dealer.fullName = clean;
  }

  if (patch.companyOrTown !== undefined) {
    const clean = String(patch.companyOrTown).trim();
    if (clean.length < 2) return { ok: false, status: 400, error: 'Company & town name is required.' };
    dealer.companyOrTown = clean;
  }

  if (patch.phone !== undefined) {
    let normalized: string;
    try {
      normalized = normalizeEastAfricaPhone(String(patch.phone));
    } catch (err) {
      return { ok: false, status: 400, error: (err as Error).message };
    }
    const conflict = repo.listUsers().find((u) => u.phone === normalized && u.id !== dealer.id);
    if (conflict) {
      return { ok: false, status: 409, error: `Phone ${normalized} is already used by ${conflict.fullName}.` };
    }
    dealer.phone = normalized;
  }

  if (patch.creditLimitKes !== undefined) {
    const limit = Math.round(Number(patch.creditLimitKes));
    if (!Number.isFinite(limit) || limit < 0) {
      return { ok: false, status: 400, error: 'Credit limit must be a non-negative KES amount.' };
    }
    dealer.creditLimitKes = limit;
  }

  if (patch.creditUsedKes !== undefined) {
    const used = Math.round(Number(patch.creditUsedKes));
    if (!Number.isFinite(used) || used < 0) {
      return { ok: false, status: 400, error: 'Credit used must be a non-negative KES amount.' };
    }
    dealer.creditUsedKes = used;
  }

  if (typeof patch.isActive === 'boolean') {
    dealer.isActive = patch.isActive;
  }

  if (patch.accessMode !== undefined) {
    if (patch.accessMode !== 'otp' && patch.accessMode !== 'password' && patch.accessMode !== 'both') {
      return { ok: false, status: 400, error: 'Invalid access mode.' };
    }
    if (patch.accessMode === 'password' && (!dealer.passwordHash || !dealer.passwordSalt)) {
      return {
        ok: false,
        status: 400,
        error: 'Set a dealer password before switching this account to password-only login.',
      };
    }
    dealer.accessMode = patch.accessMode;
  }

  return { ok: true, dealer: serializeDealerPublic(dealer, repo) };
}

export function setWholesaleDealerPassword(
  dealerId: string,
  newPassword: string,
  repo: AtelierRepository = db
): { ok: true; dealer: PublicDealerView } | { ok: false; status: number; error: string } {
  const dealer = repo.getRawState().users.find((u) => u.id === dealerId && u.role === 'b2b_dealer');
  if (!dealer) {
    return { ok: false, status: 404, error: 'Wholesale dealer not found.' };
  }
  if (typeof newPassword !== 'string' || newPassword.trim().length < 8) {
    return { ok: false, status: 400, error: 'Dealer password must be at least 8 characters.' };
  }
  const hashed = hashPasswordScrypt(newPassword);
  dealer.passwordSalt = hashed.salt;
  dealer.passwordHash = hashed.hash;
  if (dealer.accessMode === 'otp') {
    dealer.accessMode = 'both';
  }
  repo.pushOutboxMessage(
    dealer.phone,
    `Al-Noor Trade B2B: Your portal password has been updated by the administrator. Sign in at /wholesale using ${dealer.phone}.`,
    'whatsapp'
  );
  return { ok: true, dealer: serializeDealerPublic(dealer, repo) };
}

export function verifyDealerOtp(phone: string, otpCode: string, repo: AtelierRepository = db) {
  const normalized = normalizeEastAfricaPhone(phone);
  if (otpCode !== '4820' && otpCode !== '1234') {
    return { ok: false as const, status: 401, message: 'Invalid OTP code. Use sandbox OTP 4820.' };
  }
  const dealer = repo.listUsers('b2b_dealer').find((u) => u.phone === normalized);
  if (!dealer) {
    return { ok: false as const, status: 401, message: 'Phone not registered on Trade B2B ledger.' };
  }
  if (!dealer.isActive) {
    return { ok: false as const, status: 403, message: 'This dealer account is suspended. Contact Al-Noor Trade admin.' };
  }
  if (dealer.accessMode === 'password') {
    return {
      ok: false as const,
      status: 403,
      message: 'This account uses password login. Switch to the Password tab to sign in.',
    };
  }
  return { ok: true as const, dealer: serializeDealerPublic(dealer, repo) };
}

export function verifyDealerPassword(phone: string, password: string, repo: AtelierRepository = db) {
  const normalized = normalizeEastAfricaPhone(phone);
  if (typeof password !== 'string' || password.length === 0) {
    return { ok: false as const, status: 400, message: 'Enter your dealer password.' };
  }
  const dealer = repo.listUsers('b2b_dealer').find((u) => u.phone === normalized);
  if (!dealer) {
    return { ok: false as const, status: 401, message: 'Invalid phone number or password.' };
  }
  if (!dealer.isActive) {
    return { ok: false as const, status: 403, message: 'This dealer account is suspended. Contact Al-Noor Trade admin.' };
  }
  if (dealer.accessMode === 'otp') {
    return {
      ok: false as const,
      status: 403,
      message: 'This account uses SMS OTP login. Switch to the SMS OTP tab to sign in.',
    };
  }
  if (!dealer.passwordHash || !dealer.passwordSalt) {
    return {
      ok: false as const,
      status: 403,
      message: 'No password has been set for this account yet. Use SMS OTP or ask the admin to issue a password.',
    };
  }
  const valid = verifyPasswordScrypt(password, dealer.passwordSalt, dealer.passwordHash);
  if (!valid) {
    return { ok: false as const, status: 401, message: 'Invalid phone number or password.' };
  }
  return { ok: true as const, dealer: serializeDealerPublic(dealer, repo) };
}

export async function submitWholesaleRfq(input: SubmitWholesaleRfqInput, repo: AtelierRepository = db) {
  return repo.getWholesaleMutex().runExclusive(async () => {
    const dealer = repo.getUserById(input.dealerUserId);
    if (!dealer || dealer.role !== 'b2b_dealer') {
      return { ok: false as const, code: 'INVALID_DEALER', message: 'Verified B2B dealer account required.' };
    }
    if (!dealer.isActive) {
      return {
        ok: false as const,
        code: 'DEALER_SUSPENDED',
        message: 'This dealer account is suspended and cannot submit new RFQs.',
      };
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
