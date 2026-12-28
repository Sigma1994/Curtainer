import { db, type AtelierRepository, type StoreState } from './db/repository.ts';
import type { Fabric, FabricRoll, OrderRollAllocation, StockMovement } from './db/types.ts';
import { getFabricDyeLotStock, getFabricLowStockState, LOW_STOCK_THRESHOLD_METERS } from './metrics.ts';

export interface RollReservationRequest {
  fabricId: string;
  metersNeeded: number;
  preferredRollId?: string;
  orderId?: string;
  referenceType?: StockMovement['referenceType'];
  referenceCode?: string;
  actor?: string;
  note?: string;
}

export type RollReservationResult =
  | {
      ok: true;
      allocations: Array<{
        rollId: string;
        rollCode: string;
        dyeLot: string;
        metersReserved: number;
        remainingUnreserved: number;
        status: FabricRoll['status'];
      }>;
      lowStockTriggered: Array<{
        rollId: string;
        rollCode: string;
        remainingMeters: number;
      }>;
    }
  | {
      ok: false;
      code: 'INSUFFICIENT_DYELOT_STOCK';
      message: string;
      availableMaxMeters: number;
      suggestedFabricIds: string[];
    };

export interface ManualSaleRequest {
  fabricIdOrSku: string;
  metersSold: number;
  preferredRollId?: string;
  rollCode?: string;
  referenceType?: StockMovement['referenceType'];
  referenceCode?: string;
  actor?: string;
  note?: string;
  paymentMethod?: 'cash' | 'mpesa' | 'rtgs' | 'other';
}

export type ManualSaleResult =
  | {
      ok: true;
      fabric: Fabric;
      deductedMeters: number;
      allocations: Array<{
        rollId: string;
        rollCode: string;
        dyeLot: string;
        metersDeducted: number;
        remainingAvailable: number;
        remainingUnreserved: number;
        status: FabricRoll['status'];
      }>;
      totalAvailableMeters: number;
      totalUnreservedMeters: number;
      lowStockTriggered: Array<{
        rollId: string;
        rollCode: string;
        remainingMeters: number;
      }>;
      movementIds: string[];
    }
  | {
      ok: false;
      code: 'NOT_FOUND' | 'INVALID_METERS' | 'INSUFFICIENT_DYELOT_STOCK';
      message: string;
      availableMaxMeters: number;
    };

export interface SettleOrderStockResult {
  ok: true;
  alreadySettled: boolean;
  deductedMeters: number;
  allocationsUpdated: number;
  movementIds: string[];
}

export interface ReleaseOrderStockResult {
  ok: true;
  alreadyReleased: boolean;
  releasedMeters: number;
  allocationsUpdated: number;
  movementIds: string[];
}

function computeRollStatus(roll: FabricRoll): FabricRoll['status'] {
  const remainingUnreserved = Number((roll.availableMeters - roll.reservedMeters).toFixed(2));
  if (remainingUnreserved <= 0) return 'depleted';
  if (remainingUnreserved < LOW_STOCK_THRESHOLD_METERS) return 'low';
  return 'in_stock';
}

export function syncSkuLowStockAlerts(
  fabric: Fabric | undefined,
  state: StoreState,
  candidateRolls: FabricRoll[] = []
): Array<{ rollId: string; rollCode: string; remainingMeters: number }> {
  if (!fabric) {
    if (candidateRolls.length === 0) return [];
    const triggered: Array<{ rollId: string; rollCode: string; remainingMeters: number }> = [];
    const nowIso = new Date().toISOString();
    for (const roll of candidateRolls) {
      const remainingUnreserved = Number(Math.max(0, roll.availableMeters - roll.reservedMeters).toFixed(2));
      if (remainingUnreserved >= LOW_STOCK_THRESHOLD_METERS) continue;
      const alreadyExists = state.lowStockAlerts.some((a) => a.rollId === roll.id);
      if (!alreadyExists) {
        state.lowStockAlerts.unshift({
          id: `lsa-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          rollId: roll.id,
          rollCode: roll.rollCode,
          fabricSku: roll.rollCode.replace(/-R\d+$/i, '') || 'UNKNOWN',
          remainingMeters: remainingUnreserved,
          createdAt: nowIso,
        });
      }
      triggered.push({
        rollId: roll.id,
        rollCode: roll.rollCode,
        remainingMeters: remainingUnreserved,
      });
    }
    return triggered;
  }
  const fabricRolls = state.fabricRolls.filter((r) => r.fabricId === fabric.id);
  const fabricRollIds = new Set(fabricRolls.map((r) => r.id));
  const fabState = getFabricLowStockState(fabric, fabricRolls, LOW_STOCK_THRESHOLD_METERS);
  const triggered: Array<{ rollId: string; rollCode: string; remainingMeters: number }> = [];

  if (!fabState.physicallyLow) {
    state.lowStockAlerts = state.lowStockAlerts.filter((a) => !fabricRollIds.has(a.rollId));
    return triggered;
  }

  const nowIso = new Date().toISOString();
  const sources = candidateRolls.length > 0 ? candidateRolls : fabricRolls;
  for (const roll of sources) {
    const remainingUnreserved = Number(Math.max(0, roll.availableMeters - roll.reservedMeters).toFixed(2));
    if (remainingUnreserved >= LOW_STOCK_THRESHOLD_METERS) continue;
    const alreadyExists = state.lowStockAlerts.some((a) => a.rollId === roll.id);
    if (!alreadyExists) {
      state.lowStockAlerts.unshift({
        id: `lsa-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        rollId: roll.id,
        rollCode: roll.rollCode,
        fabricSku: fabric.sku,
        remainingMeters: remainingUnreserved,
        createdAt: nowIso,
      });
    }
    triggered.push({
      rollId: roll.id,
      rollCode: roll.rollCode,
      remainingMeters: remainingUnreserved,
    });
  }
  return triggered;
}

/**
 * Atomic roll locking & dye-lot uniform allocation.
 * Acquires the repository mutex (mirrors PostgreSQL SELECT ... FOR UPDATE)
 * so concurrent requests can never double-sell the same physical meters.
 */
export async function reserveFabricMetersAtomic(
  req: RollReservationRequest,
  repo: AtelierRepository = db
): Promise<RollReservationResult> {
  if (!Number.isFinite(req.metersNeeded) || req.metersNeeded <= 0) {
    return {
      ok: false,
      code: 'INSUFFICIENT_DYELOT_STOCK',
      message: 'Requested meters must be greater than zero.',
      availableMaxMeters: 0,
      suggestedFabricIds: [],
    };
  }

  return repo.getRollMutex().runExclusive(() => {
    const state = repo.getRawState();
    const fabric = state.fabrics.find((f) => f.id === req.fabricId);
    const fabricRolls = state.fabricRolls.filter((r) => r.fabricId === req.fabricId);

    // Group unreserved meters by dye_lot to preserve color shade uniformity
    const byLot = new Map<string, { totalUnreserved: number; rolls: FabricRoll[] }>();
    for (const roll of fabricRolls) {
      const unreserved = Number((roll.availableMeters - roll.reservedMeters).toFixed(2));
      if (unreserved <= 0) continue;
      const entry = byLot.get(roll.dyeLot) ?? { totalUnreserved: 0, rolls: [] };
      entry.totalUnreserved = Number((entry.totalUnreserved + unreserved).toFixed(2));
      entry.rolls.push(roll);
      byLot.set(roll.dyeLot, entry);
    }

    // Prioritize dye lot containing preferredRollId if specified and sufficient
    const lotEntries = Array.from(byLot.entries()).sort((a, b) => {
      if (req.preferredRollId) {
        const aHas = a[1].rolls.some((r) => r.id === req.preferredRollId);
        const bHas = b[1].rolls.some((r) => r.id === req.preferredRollId);
        if (aHas && !bHas) return -1;
        if (bHas && !aHas) return 1;
      }
      return b[1].totalUnreserved - a[1].totalUnreserved;
    });

    const eligibleLot = lotEntries.find(([, info]) => info.totalUnreserved >= req.metersNeeded);

    if (!eligibleLot) {
      const maxAvailable = lotEntries.reduce((max, [, info]) => Math.max(max, info.totalUnreserved), 0);
      const suggestedFabricIds = state.fabrics
        .filter((f) => f.id !== req.fabricId && f.isPublished && (!fabric || f.category === fabric.category))
        .filter((f) => {
          const rolls = state.fabricRolls.filter((r) => r.fabricId === f.id);
          const unreservedSum = rolls.reduce((s, r) => s + Math.max(0, r.availableMeters - r.reservedMeters), 0);
          return unreservedSum >= req.metersNeeded;
        })
        .slice(0, 3)
        .map((f) => f.id);

      return {
        ok: false,
        code: 'INSUFFICIENT_DYELOT_STOCK',
        message: `Insufficient single dye-lot stock for ${fabric?.sku ?? req.fabricId}. Needed ${req.metersNeeded}m, max available in one dye lot is ${maxAvailable}m.`,
        availableMaxMeters: maxAvailable,
        suggestedFabricIds,
      };
    }

    const [, lotInfo] = eligibleLot;
    // Sort rolls within the selected dye lot (preferred roll first, then largest unreserved first)
    const sortedRolls = [...lotInfo.rolls].sort((a, b) => {
      if (req.preferredRollId) {
        if (a.id === req.preferredRollId) return -1;
        if (b.id === req.preferredRollId) return 1;
      }
      return b.availableMeters - b.reservedMeters - (a.availableMeters - a.reservedMeters);
    });

    // Stage allocations in memory before mutating so any violation rolls back atomically
    let remainingToAllocate = req.metersNeeded;
    const planned: Array<{ roll: FabricRoll; take: number }> = [];

    for (const roll of sortedRolls) {
      if (remainingToAllocate <= 0) break;
      const unreserved = Number((roll.availableMeters - roll.reservedMeters).toFixed(2));
      if (unreserved <= 0) continue;
      const take = Math.min(unreserved, remainingToAllocate);
      planned.push({ roll, take: Number(take.toFixed(2)) });
      remainingToAllocate = Number((remainingToAllocate - take).toFixed(2));
    }

    if (remainingToAllocate > 0) {
      return {
        ok: false,
        code: 'INSUFFICIENT_DYELOT_STOCK',
        message: 'Could not complete atomic allocation across rolls.',
        availableMaxMeters: lotInfo.totalUnreserved,
        suggestedFabricIds: [],
      };
    }

    const nowIso = new Date().toISOString();
    const order = req.orderId ? state.orders.find((o) => o.id === req.orderId) : undefined;
    const allocations: Array<{
      rollId: string;
      rollCode: string;
      dyeLot: string;
      metersReserved: number;
      remainingUnreserved: number;
      status: FabricRoll['status'];
    }> = [];
    const candidateShortRolls: FabricRoll[] = [];

    for (const { roll, take } of planned) {
      const prevStatus = roll.status;
      roll.reservedMeters = Number((roll.reservedMeters + take).toFixed(2));
      const remainingUnreserved = Number((roll.availableMeters - roll.reservedMeters).toFixed(2));
      roll.status = computeRollStatus(roll);
      roll.updatedAt = nowIso;

      if (roll.status === 'low' && prevStatus !== 'low') {
        candidateShortRolls.push(roll);
      }

      allocations.push({
        rollId: roll.id,
        rollCode: roll.rollCode,
        dyeLot: roll.dyeLot,
        metersReserved: take,
        remainingUnreserved,
        status: roll.status,
      });

      if (order) {
        const entry: OrderRollAllocation = {
          rollId: roll.id,
          rollCode: roll.rollCode,
          dyeLot: roll.dyeLot,
          fabricId: roll.fabricId,
          fabricSku: fabric?.sku ?? 'UNKNOWN',
          meters: take,
          status: 'reserved',
          updatedAt: nowIso,
        };
        order.stockAllocations = [...(order.stockAllocations ?? []), entry];
      }

      repo.recordStockMovement({
        fabricId: roll.fabricId,
        fabricSku: fabric?.sku ?? 'UNKNOWN',
        rollId: roll.id,
        rollCode: roll.rollCode,
        dyeLot: roll.dyeLot,
        type: 'reserve',
        availableDelta: 0,
        reservedDelta: take,
        freeDelta: -take,
        referenceType: req.referenceType ?? (order ? 'order' : undefined),
        referenceCode: req.referenceCode ?? order?.orderCode,
        actor: req.actor ?? 'Order Reservation',
        note: req.note ?? `Reserved ${take}m on ${roll.rollCode}`,
        createdAt: nowIso,
      });
    }

    const postLotStock = getFabricDyeLotStock(fabricRolls);
    const skuLowAfterAllocation =
      postLotStock.totalUnreservedMeters < LOW_STOCK_THRESHOLD_METERS ||
      postLotStock.maxDyeLotMeters < LOW_STOCK_THRESHOLD_METERS;
    const lowStockTriggered = skuLowAfterAllocation
      ? syncSkuLowStockAlerts(fabric, state, candidateShortRolls)
      : [];

    return {
      ok: true,
      allocations,
      lowStockTriggered,
    };
  });
}

/**
 * Permanently deducts reserved meters when an order moves into cutting/tailoring/installed.
 * Decrements BOTH availableMeters and reservedMeters so free stock stays accurate with ZERO double-counting.
 * Strictly idempotent.
 */
export async function settleOrderStockDeductionAtomic(
  orderId: string,
  actor = 'Production Floor',
  repo: AtelierRepository = db
): Promise<SettleOrderStockResult> {
  return repo.getRollMutex().runExclusive(() => {
    const state = repo.getRawState();
    const order = state.orders.find((o) => o.id === orderId);
    if (!order || !order.stockAllocations || order.stockAllocations.length === 0) {
      return {
        ok: true,
        alreadySettled: true,
        deductedMeters: 0,
        allocationsUpdated: 0,
        movementIds: [],
      };
    }

    const pending = order.stockAllocations.filter((a) => a.status === 'reserved');
    if (pending.length === 0) {
      return {
        ok: true,
        alreadySettled: true,
        deductedMeters: 0,
        allocationsUpdated: 0,
        movementIds: [],
      };
    }

    const nowIso = new Date().toISOString();
    let deductedMeters = 0;
    const movementIds: string[] = [];
    const affectedFabricIds = new Set<string>();

    for (const alloc of pending) {
      const roll = state.fabricRolls.find((r) => r.id === alloc.rollId);
      if (!roll) {
        alloc.status = 'deducted';
        alloc.updatedAt = nowIso;
        continue;
      }
      const deductRes = Math.min(roll.reservedMeters, alloc.meters);
      const deductAvail = Math.min(roll.availableMeters, alloc.meters);
      roll.reservedMeters = Number(Math.max(0, roll.reservedMeters - deductRes).toFixed(2));
      roll.availableMeters = Number(Math.max(0, roll.availableMeters - deductAvail).toFixed(2));
      roll.status = computeRollStatus(roll);
      roll.updatedAt = nowIso;

      alloc.status = 'deducted';
      alloc.updatedAt = nowIso;
      deductedMeters = Number((deductedMeters + deductAvail).toFixed(2));
      affectedFabricIds.add(roll.fabricId);

      const m = repo.recordStockMovement({
        fabricId: roll.fabricId,
        fabricSku: alloc.fabricSku,
        rollId: roll.id,
        rollCode: roll.rollCode,
        dyeLot: roll.dyeLot,
        type: 'cut_deduct',
        availableDelta: -deductAvail,
        reservedDelta: -deductRes,
        freeDelta: Number((deductRes - deductAvail).toFixed(2)),
        referenceType: 'order',
        referenceCode: order.orderCode,
        actor,
        note: `Cut & settled ${deductAvail}m for ${order.orderCode}`,
        createdAt: nowIso,
      });
      movementIds.push(m.id);
    }

    order.stockSettledAt = nowIso;
    for (const fid of affectedFabricIds) {
      syncSkuLowStockAlerts(state.fabrics.find((f) => f.id === fid), state);
    }

    return {
      ok: true,
      alreadySettled: false,
      deductedMeters,
      allocationsUpdated: pending.length,
      movementIds,
    };
  });
}

/**
 * Releases un-cut reserved meters back into free stock when an order is voided/cancelled
 * or when a multi-item checkout rolls back. Strictly idempotent; never alters already-cut fabric.
 */
export async function releaseOrderStockReservationAtomic(
  orderId: string,
  actor = 'Owner Cancel',
  reason = 'Order cancelled — reservation released',
  repo: AtelierRepository = db
): Promise<ReleaseOrderStockResult> {
  return repo.getRollMutex().runExclusive(() => {
    const state = repo.getRawState();
    const order = state.orders.find((o) => o.id === orderId);
    if (!order || !order.stockAllocations || order.stockAllocations.length === 0) {
      return {
        ok: true,
        alreadyReleased: true,
        releasedMeters: 0,
        allocationsUpdated: 0,
        movementIds: [],
      };
    }

    const pending = order.stockAllocations.filter((a) => a.status === 'reserved');
    if (pending.length === 0) {
      return {
        ok: true,
        alreadyReleased: true,
        releasedMeters: 0,
        allocationsUpdated: 0,
        movementIds: [],
      };
    }

    const nowIso = new Date().toISOString();
    let releasedMeters = 0;
    const movementIds: string[] = [];
    const affectedFabricIds = new Set<string>();

    for (const alloc of pending) {
      const roll = state.fabricRolls.find((r) => r.id === alloc.rollId);
      if (roll) {
        const releaseAmt = Math.min(roll.reservedMeters, alloc.meters);
        roll.reservedMeters = Number(Math.max(0, roll.reservedMeters - releaseAmt).toFixed(2));
        roll.status = computeRollStatus(roll);
        roll.updatedAt = nowIso;
        releasedMeters = Number((releasedMeters + releaseAmt).toFixed(2));
        affectedFabricIds.add(roll.fabricId);

        const m = repo.recordStockMovement({
          fabricId: roll.fabricId,
          fabricSku: alloc.fabricSku,
          rollId: roll.id,
          rollCode: roll.rollCode,
          dyeLot: roll.dyeLot,
          type: 'cancel_release',
          availableDelta: 0,
          reservedDelta: -releaseAmt,
          freeDelta: releaseAmt,
          referenceType: 'order',
          referenceCode: order.orderCode,
          actor,
          note: reason,
          createdAt: nowIso,
        });
        movementIds.push(m.id);
      }

      alloc.status = 'released';
      alloc.updatedAt = nowIso;
    }

    for (const fid of affectedFabricIds) {
      syncSkuLowStockAlerts(state.fabrics.find((f) => f.id === fid), state);
    }

    return {
      ok: true,
      alreadyReleased: false,
      releasedMeters,
      allocationsUpdated: pending.length,
      movementIds,
    };
  });
}

/**
 * Releases raw roll reservations (used for atomic rollback inside multi-SKU wholesale checkout
 * before an Order object is created).
 */
export async function rollbackRollReservationsAtomic(
  items: Array<{ rollId: string; fabricId: string; fabricSku: string; meters: number }>,
  actor = 'Checkout Rollback',
  repo: AtelierRepository = db
): Promise<void> {
  if (items.length === 0) return;
  await repo.getRollMutex().runExclusive(() => {
    const state = repo.getRawState();
    const nowIso = new Date().toISOString();
    const affectedFabricIds = new Set<string>();
    for (const item of items) {
      const roll = state.fabricRolls.find((r) => r.id === item.rollId);
      if (!roll) continue;
      const releaseAmt = Math.min(roll.reservedMeters, item.meters);
      roll.reservedMeters = Number(Math.max(0, roll.reservedMeters - releaseAmt).toFixed(2));
      roll.status = computeRollStatus(roll);
      roll.updatedAt = nowIso;
      affectedFabricIds.add(roll.fabricId);

      repo.recordStockMovement({
        fabricId: roll.fabricId,
        fabricSku: item.fabricSku,
        rollId: roll.id,
        rollCode: roll.rollCode,
        dyeLot: roll.dyeLot,
        type: 'cancel_release',
        availableDelta: 0,
        reservedDelta: -releaseAmt,
        freeDelta: releaseAmt,
        referenceType: 'wholesale_checkout',
        actor,
        note: 'Rolled back partial checkout allocation',
        createdAt: nowIso,
      });
    }
    for (const fid of affectedFabricIds) {
      syncSkuLowStockAlerts(state.fabrics.find((f) => f.id === fid), state);
    }
  });
}

/**
 * Atomic manual / walk-in / offline counter sale deduction.
 * Immediately decreases roll.availableMeters WITHOUT ever touching roll.reservedMeters,
 * ensuring online/B2B reservations can never be double-sold at the counter.
 */
export async function recordManualSaleAtomic(
  req: ManualSaleRequest,
  repo: AtelierRepository = db
): Promise<ManualSaleResult> {
  const metersSold = Number(Number(req.metersSold).toFixed(2));
  if (!Number.isFinite(metersSold) || metersSold <= 0 || metersSold > 2000) {
    return {
      ok: false,
      code: 'INVALID_METERS',
      message: 'Meters sold must be between 0.1m and 2000m.',
      availableMaxMeters: 0,
    };
  }

  return repo.getRollMutex().runExclusive(() => {
    const state = repo.getRawState();
    const lookup = req.fabricIdOrSku.trim().toUpperCase();
    const fabric = state.fabrics.find(
      (f) => f.id === req.fabricIdOrSku.trim() || f.sku.toUpperCase() === lookup
    );
    if (!fabric) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        message: `Curtain SKU or ID "${req.fabricIdOrSku}" was not found.`,
        availableMaxMeters: 0,
      };
    }

    const fabricRolls = state.fabricRolls.filter((r) => r.fabricId === fabric.id);
    const explicitRoll = req.preferredRollId
      ? fabricRolls.find((r) => r.id === req.preferredRollId)
      : req.rollCode
        ? fabricRolls.find((r) => r.rollCode.toUpperCase() === req.rollCode!.trim().toUpperCase())
        : undefined;

    if ((req.preferredRollId || req.rollCode) && !explicitRoll) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        message: `Roll "${req.rollCode ?? req.preferredRollId}" was not found for ${fabric.sku}.`,
        availableMaxMeters: 0,
      };
    }

    const planned: Array<{ roll: FabricRoll; take: number }> = [];
    if (explicitRoll) {
      const freeOnRoll = Number(Math.max(0, explicitRoll.availableMeters - explicitRoll.reservedMeters).toFixed(2));
      if (freeOnRoll < metersSold) {
        return {
          ok: false,
          code: 'INSUFFICIENT_DYELOT_STOCK',
          message: `Insufficient free stock on ${explicitRoll.rollCode}. Requested ${metersSold}m, available unreserved is ${freeOnRoll}m (${explicitRoll.reservedMeters.toFixed(1)}m reserved by orders).`,
          availableMaxMeters: freeOnRoll,
        };
      }
      planned.push({ roll: explicitRoll, take: metersSold });
    } else {
      // Group unreserved meters by dye_lot to preserve color shade uniformity
      const byLot = new Map<string, { totalUnreserved: number; rolls: FabricRoll[] }>();
      for (const roll of fabricRolls) {
        const unreserved = Number(Math.max(0, roll.availableMeters - roll.reservedMeters).toFixed(2));
        if (unreserved <= 0) continue;
        const entry = byLot.get(roll.dyeLot) ?? { totalUnreserved: 0, rolls: [] };
        entry.totalUnreserved = Number((entry.totalUnreserved + unreserved).toFixed(2));
        entry.rolls.push(roll);
        byLot.set(roll.dyeLot, entry);
      }

      const lotEntries = Array.from(byLot.entries()).sort((a, b) => b[1].totalUnreserved - a[1].totalUnreserved);
      const eligibleLot = lotEntries.find(([, info]) => info.totalUnreserved >= metersSold);

      if (!eligibleLot) {
        const maxAvailable = lotEntries.reduce((max, [, info]) => Math.max(max, info.totalUnreserved), 0);
        return {
          ok: false,
          code: 'INSUFFICIENT_DYELOT_STOCK',
          message: `Insufficient free stock in a single dye lot for ${fabric.sku}. Requested ${metersSold}m, max free in one dye lot is ${maxAvailable.toFixed(1)}m.`,
          availableMaxMeters: maxAvailable,
        };
      }

      // Take from smallest sufficient unreserved roll first or largest first? Largest keeps continuous lengths clean.
      const sortedRolls = [...eligibleLot[1].rolls].sort(
        (a, b) => b.availableMeters - b.reservedMeters - (a.availableMeters - a.reservedMeters)
      );

      let remaining = metersSold;
      for (const roll of sortedRolls) {
        if (remaining <= 0) break;
        const free = Number(Math.max(0, roll.availableMeters - roll.reservedMeters).toFixed(2));
        if (free <= 0) continue;
        const take = Number(Math.min(free, remaining).toFixed(2));
        planned.push({ roll, take });
        remaining = Number((remaining - take).toFixed(2));
      }
    }

    const nowIso = new Date().toISOString();
    const saleRef = req.referenceCode?.trim() || `SALE-${Date.now().toString().slice(-6)}`;
    const methodSuffix = req.paymentMethod ? ` (${req.paymentMethod.toUpperCase()})` : '';
    const movementIds: string[] = [];
    const allocations: Array<{
      rollId: string;
      rollCode: string;
      dyeLot: string;
      metersDeducted: number;
      remainingAvailable: number;
      remainingUnreserved: number;
      status: FabricRoll['status'];
    }> = [];

    for (const { roll, take } of planned) {
      roll.availableMeters = Number(Math.max(roll.reservedMeters, roll.availableMeters - take).toFixed(2));
      roll.status = computeRollStatus(roll);
      roll.updatedAt = nowIso;
      const remainingUnreserved = Number(Math.max(0, roll.availableMeters - roll.reservedMeters).toFixed(2));

      allocations.push({
        rollId: roll.id,
        rollCode: roll.rollCode,
        dyeLot: roll.dyeLot,
        metersDeducted: take,
        remainingAvailable: roll.availableMeters,
        remainingUnreserved,
        status: roll.status,
      });

      const m = repo.recordStockMovement({
        fabricId: fabric.id,
        fabricSku: fabric.sku,
        rollId: roll.id,
        rollCode: roll.rollCode,
        dyeLot: roll.dyeLot,
        type: 'manual_sale',
        availableDelta: -take,
        reservedDelta: 0,
        freeDelta: -take,
        referenceType: req.referenceType ?? 'admin_portal',
        referenceCode: saleRef,
        actor: req.actor ?? 'Counter Sale',
        note: req.note?.trim() || `Manual walk-in sale${methodSuffix}`,
        createdAt: nowIso,
      });
      movementIds.push(m.id);
    }

    const lowStockTriggered = syncSkuLowStockAlerts(fabric, state);
    const totalAvailableMeters = Number(fabricRolls.reduce((s, r) => s + r.availableMeters, 0).toFixed(1));
    const totalUnreservedMeters = Number(
      fabricRolls.reduce((s, r) => s + Math.max(0, r.availableMeters - r.reservedMeters), 0).toFixed(1)
    );

    return {
      ok: true,
      fabric,
      deductedMeters: metersSold,
      allocations,
      totalAvailableMeters,
      totalUnreservedMeters,
      lowStockTriggered,
      movementIds,
    };
  });
}
