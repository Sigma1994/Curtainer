import React, { useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardCopy,
  ClipboardEdit,
  ExternalLink,
  Lock,
  MessageSquare,
  Printer,
  Search,
  ShieldCheck,
  Truck,
} from 'lucide-react';
import type { FundiPaidFrom, LifecycleStage, Order } from '../../lib/db/types.ts';
import {
  FUNDI_PAID_FROM_OPTIONS,
  getDispatchGuardStatus,
  getStageProgressIndex,
  getVisibleStages,
  LIFECYCLE_STAGES,
  LIFECYCLE_STAGE_HELPERS,
  LIFECYCLE_STAGE_LABELS,
  resolveFulfillmentType,
  resolveOrderLifecycleStage,
} from '../../lib/order-lifecycle.ts';
import { formatKes } from '../../lib/router.ts';
import type { PaginatedState } from '../../hooks/useAdminData.ts';
import { buildFundiCutNoteUrl } from './adminConstants.ts';

interface OrdersPipelineTabProps {
  state: PaginatedState<Order>;
  statusFilter: string;
  query: string;
  staffNamesById?: Record<string, string>;
  onStatusChange: (status: string) => void;
  onQueryChange: (q: string) => void;
  onPageChange: (page: number) => void;
  onEditOrder: (order: Order) => void;
  onMarkPaid: (order: Order) => void;
  onWaybill: (order: Order) => void;
  onNavigateTrack: (token: string) => void;
  onLifecycleUpdate?: (
    order: Order,
    body: {
      lifecycleStage?: LifecycleStage;
      externalFundiCost?: number;
      fundiPaidFrom?: FundiPaidFrom;
    }
  ) => void;
  onApproveCredit?: (order: Order, approved: boolean) => void;
  onCopySpecSheet?: (order: Order) => void;
  onVoidOrder?: (order: Order) => void;
}

const ORDER_STAGE_TABS: Array<{ value: string; label: string }> = [
  { value: 'all', label: 'All Stages' },
  ...LIFECYCLE_STAGES.map((st) => ({
    value: st,
    label: LIFECYCLE_STAGE_LABELS[st],
  })),
];

function resolveStaffName(idOrName: string | undefined, map?: Record<string, string>): string {
  const clean = (idOrName || '').trim();
  if (!clean) return '';
  if (map?.[clean]) return map[clean];
  if (clean === 'u-owner-1') return 'Owner Desk';
  if (clean.startsWith('u-sales-')) return `Sales Rep ${clean.replace('u-sales-', '#')}`;
  return clean;
}

export function OrdersPipelineTab({
  state,
  statusFilter,
  query,
  staffNamesById,
  onStatusChange,
  onQueryChange,
  onPageChange,
  onEditOrder,
  onMarkPaid,
  onWaybill,
  onNavigateTrack,
  onLifecycleUpdate,
  onApproveCredit,
  onCopySpecSheet,
  onVoidOrder,
}: OrdersPipelineTabProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [costDrafts, setCostDrafts] = useState<Record<string, { cost: string; from: FundiPaidFrom }>>({});

  return (
    <div role="tabpanel" aria-label="Orders Pipeline" className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">Orders Pipeline</h2>
          <p className="text-xs text-[var(--ink-muted)] tabular-nums">
            {state.total} order{state.total === 1 ? '' : 's'} · 7-stage lifecycle (fabric-only orders skip external fundi &amp; QC).
          </p>
        </div>
        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Search #ORD, name, phone, estate..."
            aria-label="Search orders"
            className="w-full min-h-[44px] sm:min-h-[38px] pl-9 pr-3 py-2 text-sm rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
          />
        </div>
      </div>

      {/* Unified Underline Stage Tabs */}
      <div
        role="tablist"
        aria-label="Filter orders by lifecycle stage"
        className="flex items-center gap-5 overflow-x-auto border-b border-[var(--border-hairline)]"
      >
        {ORDER_STAGE_TABS.map((tab) => {
          const active = statusFilter.toLowerCase() === tab.value.toLowerCase();
          return (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onStatusChange(tab.value)}
              className={`min-h-[44px] sm:min-h-[38px] px-0.5 text-xs whitespace-nowrap shrink-0 border-b-2 -mb-px cursor-pointer transition-colors ${
                active
                  ? 'border-[var(--ink-primary)] text-[var(--ink-primary)] font-semibold'
                  : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)] font-medium'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {state.error && (
        <p role="alert" className="rounded-lg bg-[var(--status-crimson-bg)] text-[var(--status-crimson)] px-4 py-3 text-sm">
          {state.error}
        </p>
      )}

      {state.loading && state.items.length === 0 ? (
        <div className="space-y-3" aria-busy="true">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-28 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
          ))}
        </div>
      ) : state.items.length === 0 ? (
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-8 text-center text-sm text-[var(--ink-muted)]">
          No orders match this stage.
        </div>
      ) : (
        <div className="space-y-3">
          {state.items.map((order) => {
            const fulfillment = resolveFulfillmentType(order);
            const visibleStages = getVisibleStages(fulfillment);
            const currentStage = resolveOrderLifecycleStage(order);
            const currentIdx = getStageProgressIndex(currentStage, fulfillment);
            const guard = getDispatchGuardStatus(order);
            const balance = guard.balanceKes;
            const isExpanded = expandedId === order.id;
            const ownerName = resolveStaffName(order.ownerId, staffNamesById);
            const closedName = resolveStaffName(order.closedById, staffNamesById);
            const draft = costDrafts[order.id] ?? {
              cost: order.externalFundiCost ? String(order.externalFundiCost) : '',
              from: order.fundiPaidFrom ?? 'PENDING',
            };

            return (
              <article
                key={order.id}
                className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-4 sm:p-5 space-y-3"
              >
                <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                      <span className="font-mono-code font-bold text-[var(--ink-primary)]">{order.orderCode}</span>
                      <span aria-hidden="true" className="text-[var(--ink-muted)]">·</span>
                      <span className="font-semibold text-[var(--accent-brass-hover)]">
                        {LIFECYCLE_STAGE_LABELS[currentStage]}
                      </span>
                      <span aria-hidden="true" className="text-[var(--ink-muted)]">·</span>
                      <span className="text-[var(--ink-muted)]">
                        {fulfillment === 'FABRIC_ONLY' ? 'Fabric Only (skips tailoring)' : 'Custom Sewn'}
                      </span>
                      <span aria-hidden="true" className="text-[var(--ink-muted)]">·</span>
                      <span className="text-[var(--ink-muted)]">{order.estateOrTown}</span>
                    </div>
                    <p className="text-base font-semibold text-[var(--ink-primary)]">{order.customerName}</p>
                    <p className="text-xs font-mono-code text-[var(--ink-secondary)] tabular-nums">
                      +{order.customerPhone}
                      {ownerName ? ` · Rep: ${ownerName}` : ''}
                      {closedName && closedName !== ownerName ? ` · Closed: ${closedName}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center gap-3 shrink-0">
                    <div className="text-left sm:text-right text-xs tabular-nums">
                      <p className="font-semibold text-[var(--ink-primary)]">Total: {formatKes(order.totalAgreedKes)}</p>
                      <p className="text-[var(--cta-emerald)]">Paid: {formatKes(order.depositPaidKes)}</p>
                      {balance > 0 ? (
                        <p className="text-[var(--status-amber)] font-semibold">Balance: {formatKes(balance)}</p>
                      ) : (
                        <p className="text-[var(--cta-emerald)] font-medium">Settled</p>
                      )}
                    </div>

                    {/* Clean Action Pair: 1 Primary CTA + Details toggle */}
                    <div className="flex flex-wrap items-center gap-2">
                      {balance > 0 ? (
                        <button
                          type="button"
                          onClick={() => onMarkPaid(order)}
                          className="min-h-[44px] sm:min-h-[36px] px-4 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Mark Paid
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onEditOrder(order)}
                          className="min-h-[44px] sm:min-h-[36px] px-4 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:opacity-90 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <ClipboardEdit className="w-3.5 h-3.5" />
                          Update Order
                        </button>
                      )}

                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() => setExpandedId(isExpanded ? null : order.id)}
                        className="min-h-[44px] sm:min-h-[36px] px-3 rounded-lg text-xs font-medium border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        {isExpanded ? 'Hide Details' : 'Stage & Details'}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Calm Hairline Progress Track + Guard Note (replaces 7 boxed pills on collapsed cards) */}
                <div className="border-t border-[var(--border-hairline)] pt-2.5 space-y-1.5">
                  <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${visibleStages.length}, minmax(0, 1fr))` }}>
                    {visibleStages.map((st, idx) => {
                      const done = idx < currentIdx;
                      const active = idx === currentIdx;
                      return (
                        <div
                          key={st}
                          title={`${LIFECYCLE_STAGE_LABELS[st]} — ${LIFECYCLE_STAGE_HELPERS[st]}`}
                          className={`h-1.5 rounded-full transition-colors ${
                            active
                              ? 'bg-[var(--ink-primary)]'
                              : done
                              ? 'bg-[var(--cta-emerald)]'
                              : 'bg-[var(--border-strong)]/40'
                          }`}
                        />
                      );
                    })}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="text-[var(--ink-secondary)] tabular-nums">
                      Step {currentIdx + 1} of {visibleStages.length}:{' '}
                      <strong className="text-[var(--ink-primary)]">{LIFECYCLE_STAGE_LABELS[currentStage]}</strong>
                      <span className="text-[var(--ink-muted)]"> — {LIFECYCLE_STAGE_HELPERS[currentStage]}</span>
                    </span>

                    {!guard.allowed && order.status !== 'cancelled' && (
                      <span className="text-[var(--status-amber)] inline-flex items-center gap-1">
                        <Lock className="w-3 h-3 shrink-0" />
                        {guard.reason}
                      </span>
                    )}
                    {order.creditApprovedByOwner && balance > 0 && (
                      <span className="text-[var(--cta-emerald)] inline-flex items-center gap-1">
                        <ShieldCheck className="w-3 h-3 shrink-0" />
                        Credit approved{order.creditApprovedBy ? ` by ${order.creditApprovedBy}` : ''} — dispatch unlocked
                      </span>
                    )}
                  </div>
                </div>

                {/* Progressive Disclosure Details Drawer (flat hairline separation, no card-within-card border) */}
                {isExpanded && (
                  <div className="border-t border-[var(--border-hairline)] pt-3.5 space-y-3.5 text-xs">
                    {onLifecycleUpdate && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-medium text-[var(--ink-muted)]">Jump Lifecycle Stage</p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {visibleStages.map((st, idx) => {
                            const done = idx < currentIdx;
                            const active = idx === currentIdx;
                            const locked = st === 'DISPATCHED' && !guard.allowed;
                            return (
                              <button
                                key={st}
                                type="button"
                                disabled={locked}
                                title={locked ? guard.reason : LIFECYCLE_STAGE_HELPERS[st]}
                                onClick={() => onLifecycleUpdate(order, { lifecycleStage: st })}
                                className={`min-h-[34px] px-2.5 rounded-md text-[11px] font-medium whitespace-nowrap border inline-flex items-center gap-1 ${
                                  locked ? 'cursor-not-allowed opacity-55' : 'cursor-pointer'
                                } ${
                                  active
                                    ? 'bg-[var(--ink-primary)] text-[var(--ink-on-dark)] border-[var(--ink-primary)]'
                                    : done
                                    ? 'bg-[var(--cta-emerald-soft)] text-[var(--cta-emerald)] border-[var(--cta-emerald)]/30'
                                    : 'bg-[var(--bg-alabaster)] text-[var(--ink-secondary)] border-[var(--border-hairline)] hover:border-[var(--border-strong)]'
                                }`}
                              >
                                {done && <Check className="w-3 h-3" />}
                                {locked && <Lock className="w-3 h-3" />}
                                {LIFECYCLE_STAGE_LABELS[st]}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {order.measuredSummary && (
                      <p className="text-[var(--ink-secondary)]">
                        <strong className="text-[var(--ink-primary)]">Measures:</strong> {order.measuredSummary}
                      </p>
                    )}
                    {order.deliveryNote && (
                      <p className="text-[var(--ink-secondary)]">
                        <strong className="text-[var(--ink-primary)]">Delivery Note:</strong> {order.deliveryNote}
                      </p>
                    )}
                    {order.waybillInfo && (
                      <p className="text-[var(--cta-emerald)] inline-flex items-center gap-1.5">
                        <Truck className="w-3.5 h-3.5" />
                        {order.waybillInfo.busCompany} ({order.waybillInfo.plateNumber}), Waybill {order.waybillInfo.waybillCode}
                      </p>
                    )}

                    {/* External Fundi Cost & Paid From */}
                    {fulfillment !== 'FABRIC_ONLY' && onLifecycleUpdate && (
                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end border-t border-[var(--border-hairline)] pt-3">
                        <label className="text-[11px] font-medium text-[var(--ink-muted)]">
                          External Fundi Cost (KES)
                          <input
                            type="number"
                            min={0}
                            value={draft.cost}
                            onChange={(e) =>
                              setCostDrafts((prev) => ({
                                ...prev,
                                [order.id]: { ...draft, cost: e.target.value },
                              }))
                            }
                            placeholder="e.g. 4200"
                            className="mt-1 w-full min-h-[36px] px-2.5 text-xs rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] tabular-nums"
                          />
                        </label>
                        <label className="text-[11px] font-medium text-[var(--ink-muted)]">
                          Paid From
                          <select
                            value={draft.from}
                            onChange={(e) =>
                              setCostDrafts((prev) => ({
                                ...prev,
                                [order.id]: { ...draft, from: e.target.value as FundiPaidFrom },
                              }))
                            }
                            className="mt-1 w-full min-h-[36px] px-2 text-xs rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                          >
                            {FUNDI_PAID_FROM_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            onLifecycleUpdate(order, {
                              externalFundiCost: Math.max(0, Math.round(Number(draft.cost || 0))),
                              fundiPaidFrom: draft.from,
                            })
                          }
                          className="min-h-[36px] px-3 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] cursor-pointer"
                        >
                          Save Fundi Cost
                        </button>
                      </div>
                    )}

                    {(order.specAmendments?.length ?? 0) > 0 && (
                      <div className="border-t border-[var(--border-hairline)] pt-2.5 space-y-1">
                        <p className="font-semibold text-[var(--ink-primary)]">Spec Amendments (v{order.specVersion ?? 1})</p>
                        {order.specAmendments!.slice(0, 3).map((am) => (
                          <p key={am.version} className="text-[11px] text-[var(--ink-secondary)]">
                            v{am.version}: {am.summary} ({am.changedBy})
                          </p>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2 border-t border-[var(--border-hairline)] pt-3">
                      {balance > 0 && (
                        <button
                          type="button"
                          onClick={() => onEditOrder(order)}
                          className="min-h-[36px] px-3 rounded-lg text-xs font-semibold border border-[var(--accent-brass)] text-[var(--ink-primary)] bg-[var(--bg-alabaster)] inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <ClipboardEdit className="w-3.5 h-3.5" />
                          Update Order
                        </button>
                      )}
                      {balance <= 0 && (
                        <button
                          type="button"
                          onClick={() => onMarkPaid(order)}
                          className="min-h-[36px] px-3 rounded-lg text-xs font-semibold border border-[var(--cta-emerald)]/60 text-[var(--cta-emerald)] bg-[var(--bg-alabaster)] inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Record Payment
                        </button>
                      )}
                      {onCopySpecSheet && (
                        <button
                          type="button"
                          onClick={() => onCopySpecSheet(order)}
                          className="min-h-[36px] px-3 rounded-lg text-xs font-semibold border border-[var(--cta-emerald)]/60 text-[var(--cta-emerald)] bg-[var(--bg-alabaster)] inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <ClipboardCopy className="w-3.5 h-3.5" />
                          Copy Spec Sheet
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => window.print()}
                        className="min-h-[36px] px-3 rounded-lg text-xs font-medium border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        Print
                      </button>
                      <a
                        href={buildFundiCutNoteUrl(order)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="min-h-[36px] px-3 rounded-lg text-xs font-semibold border border-[var(--cta-emerald)]/60 text-[var(--cta-emerald)] bg-[var(--bg-alabaster)] inline-flex items-center gap-1.5"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        WhatsApp Fundi
                      </a>
                      <button
                        type="button"
                        onClick={() => onWaybill(order)}
                        className="min-h-[36px] px-3 rounded-lg text-xs font-semibold border border-[var(--border-strong)] bg-[var(--bg-alabaster)] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Truck className="w-3.5 h-3.5" />
                        Waybill
                      </button>
                      <button
                        type="button"
                        onClick={() => onNavigateTrack(order.trackingToken)}
                        className="min-h-[36px] px-3 rounded-lg text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Buyer Tracker
                      </button>
                      {onApproveCredit && balance > 0 && order.status !== 'cancelled' && (
                        <button
                          type="button"
                          onClick={() => onApproveCredit(order, !order.creditApprovedByOwner)}
                          className="min-h-[36px] px-3 rounded-lg text-xs font-semibold border border-[var(--accent-brass)] text-[var(--ink-primary)] bg-[var(--bg-alabaster)] inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          {order.creditApprovedByOwner ? 'Revoke Credit' : 'Approve Credit (Owner)'}
                        </button>
                      )}
                      {onVoidOrder && order.status !== 'cancelled' && (
                        <button
                          type="button"
                          onClick={() => onVoidOrder(order)}
                          className="min-h-[36px] px-3 rounded-lg text-xs font-medium border border-[var(--status-crimson)]/40 text-[var(--status-crimson)] inline-flex items-center gap-1 cursor-pointer"
                        >
                          Void Order
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {state.totalPages > 1 && (
        <div className="flex items-center justify-between pt-2 text-xs text-[var(--ink-muted)]">
          <span>
            Page {state.page} of {state.totalPages} ({state.total} orders)
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={state.page <= 1}
              onClick={() => onPageChange(state.page - 1)}
              className="min-h-[44px] sm:min-h-[34px] px-3 rounded-lg border border-[var(--border-strong)] disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
              Prev
            </button>
            <button
              type="button"
              disabled={state.page >= state.totalPages}
              onClick={() => onPageChange(state.page + 1)}
              className="min-h-[44px] sm:min-h-[34px] px-3 rounded-lg border border-[var(--border-strong)] disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
            >
              Next
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
