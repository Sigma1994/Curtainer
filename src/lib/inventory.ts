import { db, type AtelierRepository } from './db/repository.ts';
import type { FabricRoll } from './db/types.ts';

export interface RollReservationRequest {
  fabricId: string;
  metersNeeded: number;
  preferredRollId?: string;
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

/**
 * Atomic roll locking & dye-lot uniform allocation.
 * Acquires the repository mutex (mirrors PostgreSQL SELECT ... FOR UPDATE)
 * so concurrent requests can never double-sell the same physical meters.
 */
export async function reserveFabricMetersAtomic(
  req: RollReservationRequest,
  repo: AtelierRepository = db
): Promise<RollReservationResult> {
  if (req.metersNeeded <= 0) {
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

    const allocations: Array<{
      rollId: string;
      rollCode: string;
      dyeLot: string;
      metersReserved: number;
      remainingUnreserved: number;
      status: FabricRoll['status'];
    }> = [];
    const lowStockTriggered: Array<{ rollId: string; rollCode: string; remainingMeters: number }> = [];

    for (const { roll, take } of planned) {
      const prevStatus = roll.status;
      roll.reservedMeters = Number((roll.reservedMeters + take).toFixed(2));
      const remainingUnreserved = Number((roll.availableMeters - roll.reservedMeters).toFixed(2));

      if (remainingUnreserved <= 0) {
        roll.status = 'depleted';
      } else if (remainingUnreserved < 6.0) {
        roll.status = 'low';
        if (prevStatus !== 'low') {
          const alert = {
            id: `lsa-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            rollId: roll.id,
            rollCode: roll.rollCode,
            fabricSku: fabric?.sku ?? 'UNKNOWN',
            remainingMeters: remainingUnreserved,
            createdAt: new Date().toISOString(),
          };
          state.lowStockAlerts.unshift(alert);
          lowStockTriggered.push({
            rollId: roll.id,
            rollCode: roll.rollCode,
            remainingMeters: remainingUnreserved,
          });
        }
      } else {
        roll.status = 'in_stock';
      }
      roll.updatedAt = new Date().toISOString();

      allocations.push({
        rollId: roll.id,
        rollCode: roll.rollCode,
        dyeLot: roll.dyeLot,
        metersReserved: take,
        remainingUnreserved,
        status: roll.status,
      });
    }

    return {
      ok: true,
      allocations,
      lowStockTriggered,
    };
  });
}
