import React, { useCallback, useEffect, useState } from 'react';
import { History, MinusCircle, PackageCheck } from 'lucide-react';
import { authFetch } from '../../lib/firebase.ts';
import type { StockMovement } from '../../lib/db/types.ts';
import { getFabricLowStockState, LOW_STOCK_THRESHOLD_METERS } from '../../lib/metrics.ts';
import type { AdminFabric } from './adminConstants.ts';
import { AdminModal } from './AdminModal.tsx';

interface RestockRollsModalProps {
  fabric: AdminFabric | null;
  onClose: () => void;
  onFabricUpdated: (fabric: AdminFabric) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

const MOVEMENT_LABELS: Record<StockMovement['type'], string> = {
  add_rolls: 'Restock',
  reserve: 'Reserved',
  cut_deduct: 'Cut & Settled',
  manual_sale: 'Manual Sale',
  cancel_release: 'Released',
  stocktake_adjust: 'Stocktake',
};

export function RestockRollsModal({
  fabric,
  onClose,
  onFabricUpdated,
  onNotify,
}: RestockRollsModalProps) {
  const [meterInputs, setMeterInputs] = useState<Record<string, string>>({});
  const [savingRollId, setSavingRollId] = useState<string | null>(null);
  const [clearingFlag, setClearingFlag] = useState(false);

  // Manual walk-in sale state
  const [saleMeters, setSaleMeters] = useState('');
  const [saleRollId, setSaleRollId] = useState('');
  const [salePaymentMethod, setSalePaymentMethod] = useState<'cash' | 'mpesa' | 'rtgs'>('cash');
  const [saleNote, setSaleNote] = useState('');
  const [recordingSale, setRecordingSale] = useState(false);

  // Stock Movement Ledger state
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [loadingMovements, setLoadingMovements] = useState(false);
  const [showLedger, setShowLedger] = useState(false);

  const loadMovements = useCallback(async (fabricId: string) => {
    setLoadingMovements(true);
    try {
      const res = await authFetch(`/api/inventory/movements?fabricId=${encodeURIComponent(fabricId)}&limit=20`);
      const data = await res.json();
      if (res.ok && Array.isArray(data.movements)) {
        setMovements(data.movements);
      }
    } catch {
      // ignore transient fetch errors in ledger preview
    } finally {
      setLoadingMovements(false);
    }
  }, []);

  useEffect(() => {
    if (!fabric) {
      setMeterInputs({});
      setSaleMeters('');
      setSaleRollId('');
      setSaleNote('');
      setMovements([]);
      setShowLedger(false);
      return;
    }
    const initial: Record<string, string> = {};
    for (const r of fabric.rolls ?? []) {
      initial[r.id] = String(r.availableMeters);
    }
    setMeterInputs(initial);
    void loadMovements(fabric.id);
  }, [fabric, loadMovements]);

  const handleSaveRoll = async (rollId: string, rollCode: string) => {
    if (!fabric) return;
    const rawVal = Number(meterInputs[rollId]);
    if (!Number.isFinite(rawVal) || rawVal < 0 || rawVal > 500) {
      onNotify('Enter valid meters between 0 and 500.', true);
      return;
    }
    setSavingRollId(rollId);
    try {
      const res = await authFetch(`/api/fabrics/${fabric.id}/meters`, {
        method: 'PATCH',
        body: JSON.stringify({ rollId, availableMeters: rawVal }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not update roll meters.');
      onFabricUpdated(data.fabric);
      void loadMovements(fabric.id);
      onNotify(
        `Stocktake saved ${rollCode} to ${rawVal.toFixed(1)}m (${data.physicallyLow ? `SKU total/lot still under ${LOW_STOCK_THRESHOLD_METERS}m` : 'SKU in stock'}).`
      );
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setSavingRollId(null);
    }
  };

  const handleRecordManualSale = async () => {
    if (!fabric) return;
    const qty = Number(saleMeters);
    if (!Number.isFinite(qty) || qty <= 0 || qty > 2000) {
      onNotify('Enter valid meters sold (greater than 0).', true);
      return;
    }
    setRecordingSale(true);
    try {
      const res = await authFetch(`/api/fabrics/${fabric.id}/manual-sale`, {
        method: 'POST',
        body: JSON.stringify({
          metersSold: qty,
          rollId: saleRollId || undefined,
          paymentMethod: salePaymentMethod,
          note: saleNote.trim() || `Walk-in ${salePaymentMethod.toUpperCase()} sale`,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not deduct manual sale.');
      onFabricUpdated(data.fabric);
      setSaleMeters('');
      setSaleNote('');
      void loadMovements(fabric.id);
      onNotify(
        `Deducted ${qty.toFixed(1)}m from ${fabric.sku} (${data.totalUnreservedMeters.toFixed(1)}m in stock remaining).`
      );
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setRecordingSale(false);
    }
  };

  const handleClearManualFlag = async () => {
    if (!fabric) return;
    setClearingFlag(true);
    try {
      const res = await authFetch(`/api/fabrics/${fabric.id}/stock-toggle`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'in_stock' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not clear manual flag.');
      onFabricUpdated(data.fabric);
      onNotify(`Cleared manual Flagged Low on ${fabric.sku}.`);
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setClearingFlag(false);
    }
  };

  const rolls = fabric?.rolls ?? [];
  const stdRollM = fabric?.standardRollMeters ?? rolls[0]?.initialMeters ?? 30;
  const skuStock = fabric ? getFabricLowStockState(fabric, rolls, LOW_STOCK_THRESHOLD_METERS) : null;

  return (
    <AdminModal
      open={Boolean(fabric)}
      onClose={onClose}
      title={fabric ? `Manage Rolls & Sales — ${fabric.sku}` : 'Edit Roll Meters'}
      subtitle={
        fabric && skuStock
          ? `${fabric.name} · ${skuStock.totalUnreservedMeters.toFixed(1)}m in stock (${rolls.length} roll${rolls.length === 1 ? '' : 's'} · std ${stdRollM}m/roll · Best lot ${skuStock.bestDyeLot ?? 'N/A'}: ${skuStock.maxDyeLotMeters.toFixed(1)}m)`
          : undefined
      }
    >
      {fabric && (
        <div className="space-y-4">
          {fabric.lowStockManual && (
            <div className="rounded-lg border border-[var(--status-amber)]/40 bg-[var(--bg-linen)] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="text-xs">
                <p className="font-semibold text-[var(--status-amber)]">Manually Flagged Low</p>
                <p className="text-[var(--ink-muted)]">This flag stays on even after restocking until cleared.</p>
              </div>
              <button
                type="button"
                disabled={clearingFlag}
                onClick={handleClearManualFlag}
                className="min-h-[44px] sm:min-h-[34px] px-3 rounded-lg text-xs font-semibold border border-[var(--status-amber)] text-[var(--status-amber)] bg-[var(--bg-alabaster)] cursor-pointer shrink-0 disabled:opacity-50"
              >
                {clearingFlag ? 'Clearing...' : 'Clear Flag'}
              </button>
            </div>
          )}

          {/* Record Walk-In / Manual Sale (protects reserved order stock) */}
          <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-alabaster)] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-xs font-semibold text-[var(--ink-primary)]">Record Manual / Walk-In Sale</p>
                <p className="text-[11px] text-[var(--ink-muted)]">
                  Deducts available stock only — active order reservations stay protected.
                </p>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <input
                type="number"
                min={0.5}
                max={2000}
                step="0.5"
                placeholder="Meters sold"
                value={saleMeters}
                onChange={(e) => setSaleMeters(e.target.value)}
                className="min-h-[40px] sm:min-h-[36px] px-2.5 text-sm rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] tabular-nums"
              />
              <select
                value={saleRollId}
                onChange={(e) => setSaleRollId(e.target.value)}
                className="min-h-[40px] sm:min-h-[36px] px-2 text-xs rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
              >
                <option value="">Auto dye-lot</option>
                {rolls.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.rollCode} ({Math.max(0, r.availableMeters - r.reservedMeters).toFixed(1)}m in stock)
                  </option>
                ))}
              </select>
              <select
                value={salePaymentMethod}
                onChange={(e) => setSalePaymentMethod(e.target.value as 'cash' | 'mpesa' | 'rtgs')}
                className="min-h-[40px] sm:min-h-[36px] px-2 text-xs rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
              >
                <option value="cash">Cash</option>
                <option value="mpesa">M-Pesa</option>
                <option value="rtgs">RTGS / Bank</option>
              </select>
              <button
                type="button"
                disabled={recordingSale || !saleMeters}
                onClick={handleRecordManualSale}
                className="min-h-[40px] sm:min-h-[36px] px-3 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-[var(--ink-on-dark)] inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <MinusCircle className="w-3.5 h-3.5" />
                {recordingSale ? 'Deducting...' : 'Deduct Sale'}
              </button>
            </div>
            <input
              type="text"
              placeholder="Optional note (e.g. walk-in customer, receipt ref)"
              value={saleNote}
              onChange={(e) => setSaleNote(e.target.value)}
              className="w-full min-h-[36px] px-2.5 text-xs rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
            />
          </div>

          {rolls.length === 0 ? (
            <p className="text-sm text-[var(--ink-muted)]">No warehouse rolls found for this fabric.</p>
          ) : (
            <div className="space-y-2.5">
              {rolls.map((r) => {
                const unreserved = Math.max(0, r.availableMeters - r.reservedMeters);
                const isUnder = unreserved < LOW_STOCK_THRESHOLD_METERS;
                const skuPhysicallyLow = Boolean(skuStock?.physicallyLow);
                const isCriticalLow = isUnder && skuPhysicallyLow;
                const isFullRoll = unreserved >= 25;
                const totalOnRoll = Math.max(r.availableMeters, r.reservedMeters, 1);
                const displayScale = Math.max(totalOnRoll, 30);
                const reservedPct = Math.min(100, Math.round((r.reservedMeters / displayScale) * 100));
                const unreservedPct = Math.min(100 - reservedPct, Math.round((unreserved / displayScale) * 100));
                const stockLabel =
                  unreserved <= 0
                    ? 'Empty / All Reserved'
                    : isCriticalLow
                    ? `Low Stock (<${LOW_STOCK_THRESHOLD_METERS}m)`
                    : isUnder
                    ? `Cut-First Remnant (<${LOW_STOCK_THRESHOLD_METERS}m)`
                    : isFullRoll
                    ? 'Full Roll'
                    : 'Partial Roll';

                return (
                  <div
                    key={r.id}
                    className={`rounded-xl border p-3.5 space-y-2.5 ${
                      isCriticalLow
                        ? 'border-[var(--status-crimson)]/40 bg-[var(--status-crimson-bg)]/40'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-linen)]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono-code font-bold text-[var(--ink-primary)]">{r.rollCode}</span>
                        <span className="font-mono-code text-[var(--ink-muted)]">Lot {r.dyeLot}</span>
                      </div>
                      <span
                        className={`font-semibold tabular-nums ${
                          isCriticalLow
                            ? 'text-[var(--status-crimson)]'
                            : isUnder
                            ? 'text-[var(--ink-secondary)]'
                            : 'text-[var(--cta-emerald)]'
                        }`}
                      >
                        {stockLabel} · {unreserved.toFixed(1)}m free
                        {r.reservedMeters > 0 ? ` · ${r.reservedMeters.toFixed(1)}m reserved` : ''}
                      </span>
                    </div>

                    {/* Visual Full Roll vs. Split Remnant meter bar */}
                    <div className="space-y-1">
                      <div
                        className="h-2 w-full rounded-full bg-[var(--bg-stone-elevated)] overflow-hidden flex"
                        role="img"
                        aria-label={`${r.rollCode}: ${unreserved.toFixed(1)} meters free, ${r.reservedMeters.toFixed(1)} meters reserved`}
                      >
                        {reservedPct > 0 && (
                          <div
                            className="h-full bg-[var(--accent-brass)] transition-all"
                            style={{ width: `${reservedPct}%` }}
                          />
                        )}
                        {unreservedPct > 0 && (
                          <div
                            className={`h-full transition-all ${
                              isUnder ? 'bg-[var(--status-crimson)]' : 'bg-[var(--cta-emerald)]'
                            }`}
                            style={{ width: `${unreservedPct}%` }}
                          />
                        )}
                      </div>
                      <p className="text-[10px] text-[var(--ink-muted)]">
                        {isUnder
                          ? 'Best for single small windows or valances — verify drop before cutting.'
                          : isFullRoll
                          ? 'Ready for continuous multi-window cuts on one matching dye lot.'
                          : 'Check continuous meters per drop before reserving for tall curtains.'}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <label className="flex-1 min-w-[140px] text-[11px] font-medium text-[var(--ink-muted)]">
                        Stocktake meters on roll
                        <input
                          type="number"
                          min={0}
                          max={500}
                          step="0.5"
                          value={meterInputs[r.id] ?? String(r.availableMeters)}
                          onChange={(e) => setMeterInputs((prev) => ({ ...prev, [r.id]: e.target.value }))}
                          className="mt-1 w-full min-h-[44px] sm:min-h-[36px] px-2.5 text-sm rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] tabular-nums"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          setMeterInputs((prev) => ({
                            ...prev,
                            [r.id]: String(Number((r.availableMeters + (r.initialMeters || stdRollM)).toFixed(1))),
                          }))
                        }
                        className="mt-4 min-h-[44px] sm:min-h-[36px] px-3 rounded-lg text-xs font-semibold border border-[var(--border-strong)] bg-[var(--bg-alabaster)] cursor-pointer"
                      >
                        +{Number((r.initialMeters || stdRollM).toFixed(1))}m
                      </button>
                      <button
                        type="button"
                        disabled={savingRollId === r.id}
                        onClick={() => handleSaveRoll(r.id, r.rollCode)}
                        className="mt-4 min-h-[44px] sm:min-h-[36px] px-3.5 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <PackageCheck className="w-3.5 h-3.5" />
                        {savingRollId === r.id ? 'Saving...' : 'Save Meters'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Unified Stock Movement Ledger */}
          <div className="border-t border-[var(--border-hairline)] pt-3 space-y-2">
            <button
              type="button"
              onClick={() => setShowLedger((prev) => !prev)}
              className="text-xs font-semibold text-[var(--ink-primary)] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <History className="w-3.5 h-3.5 text-[var(--accent-brass)]" />
              {showLedger ? 'Hide' : 'Show'} Stock Movement Ledger ({movements.length})
            </button>

            {showLedger && (
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] divide-y divide-[var(--border-hairline)] max-h-56 overflow-y-auto">
                {loadingMovements ? (
                  <p className="p-3 text-xs text-[var(--ink-muted)]">Loading movements...</p>
                ) : movements.length === 0 ? (
                  <p className="p-3 text-xs text-[var(--ink-muted)]">
                    No stock movements logged yet for {fabric.sku}.
                  </p>
                ) : (
                  movements.map((m) => (
                    <div key={m.id} className="px-3 py-2 flex items-start justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <p className="font-medium text-[var(--ink-primary)]">
                          {MOVEMENT_LABELS[m.type]}
                          {m.referenceCode ? ` · ${m.referenceCode}` : ''}
                        </p>
                        <p className="text-[11px] text-[var(--ink-muted)] truncate">
                          {m.rollCode ? `${m.rollCode} · ` : ''}
                          {m.actor}
                          {m.note ? ` — ${m.note}` : ''}
                        </p>
                      </div>
                      <span
                        className={`font-mono-code font-semibold tabular-nums shrink-0 ${
                          m.freeDelta > 0
                            ? 'text-[var(--cta-emerald)]'
                            : m.freeDelta < 0
                              ? 'text-[var(--status-crimson)]'
                              : 'text-[var(--ink-muted)]'
                        }`}
                      >
                        {m.freeDelta > 0 ? `+${m.freeDelta}` : m.freeDelta}m
                      </span>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          <p className="text-[11px] text-[var(--ink-muted)]">
            WhatsApp Admin: <span className="font-mono-code">sold 12m {fabric.sku} cash</span> ·{' '}
            <span className="font-mono-code">restock {rolls[0]?.rollCode ?? `${fabric.sku}-R01`} 30m</span> ·{' '}
            <span className="font-mono-code">ledger {fabric.sku}</span>
          </p>
        </div>
      )}
    </AdminModal>
  );
}
