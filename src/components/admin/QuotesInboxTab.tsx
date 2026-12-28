import React, { useMemo, useState } from 'react';
import {
  CalendarCheck,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  MessageSquare,
  MoreHorizontal,
  PhoneCall,
  Plus,
  RotateCcw,
  Search,
  UserCheck,
  XCircle,
} from 'lucide-react';
import type { Lead, LeadStatus } from '../../lib/db/types.ts';
import { LOST_REASON_OPTIONS } from '../../lib/order-lifecycle.ts';
import {
  getEatClock,
  isLeadCalledStatus,
  isLeadNeedingReply,
  isLeadOverdue,
  isLeadVisitBookedStatus,
  type LeadPeriodFilter,
} from '../../lib/metrics.ts';
import { formatKes } from '../../lib/router.ts';
import type { PaginatedState } from '../../hooks/useAdminData.ts';
import {
  LEAD_STATUS_LABELS,
  SOURCE_CHANNEL_LABELS,
  type LeadsFilterCounts,
  type LeadsResponseMeta,
  type LinkedOrderSummary,
} from './adminConstants.ts';

interface QuotesInboxTabProps {
  state: PaginatedState<Lead>;
  statusFilter: string;
  periodFilter: LeadPeriodFilter;
  query: string;
  counts: LeadsFilterCounts | null;
  meta: LeadsResponseMeta;
  linkedOrdersByLeadId: Record<string, LinkedOrderSummary>;
  staffNamesById?: Record<string, string>;
  onStatusChange: (status: string) => void;
  onPeriodChange: (period: LeadPeriodFilter) => void;
  onQueryChange: (q: string) => void;
  onPageChange: (page: number) => void;
  onConvertLead: (lead: Lead) => void;
  onUpdateLeadStatus: (lead: Lead, status: LeadStatus, extra?: { lostReason?: string }) => void;
  onTakeOverLead?: (lead: Lead) => void;
  onViewOrder: (orderCode: string) => void;
}

const FILTER_OPTIONS: Array<{ value: string; label: string; countKey: keyof LeadsFilterCounts }> = [
  { value: 'open', label: 'Open', countKey: 'open' },
  { value: 'needs_followup', label: 'Needs Reply', countKey: 'needs_followup' },
  { value: 'called', label: 'Called', countKey: 'called' },
  { value: 'visit_booked', label: 'Visit Booked', countKey: 'visit_booked' },
  { value: 'converted', label: 'Converted', countKey: 'converted' },
  { value: 'lost', label: 'Lost', countKey: 'lost' },
  { value: 'all', label: 'All', countKey: 'all' },
];

const PERIOD_OPTIONS: Array<{ value: LeadPeriodFilter; label: string }> = [
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'month', label: 'This month' },
  { value: 'all', label: 'All time' },
];

function formatRelativeAge(isoDate: string, nowMs: number): string {
  const createdMs = new Date(isoDate).getTime();
  if (!Number.isFinite(createdMs)) return '';
  const diffMin = Math.max(0, Math.floor((nowMs - createdMs) / 60_000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHrs = Math.floor(diffMin / 60);
  if (diffHrs < 24) return `${diffHrs}h ago`;
  const diffDays = Math.floor(diffHrs / 24);
  if (diffDays === 1) return '1d ago';
  if (diffDays < 30) return `${diffDays}d ago`;
  return new Intl.DateTimeFormat('en-KE', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Africa/Nairobi',
  }).format(new Date(createdMs));
}

function getDateGroupLabel(
  lead: Lead,
  statusFilter: string,
  slaThresholdMinutes: number,
  now: Date
): string {
  if ((statusFilter === 'open' || statusFilter === 'needs_followup') && isLeadOverdue(lead, slaThresholdMinutes, now)) {
    return `Waiting Over ${slaThresholdMinutes}m`;
  }
  const createdDate = new Date(lead.createdAt);
  if (!Number.isFinite(createdDate.getTime())) return 'Earlier';
  const todayKey = getEatClock(now).dateKey;
  const leadKey = getEatClock(createdDate).dateKey;
  if (leadKey === todayKey) return 'Today';
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  if (leadKey === getEatClock(yesterday).dateKey) return 'Yesterday';
  const diffDays = (now.getTime() - createdDate.getTime()) / (24 * 60 * 60 * 1000);
  if (diffDays <= 7) return 'This Week';
  return 'Earlier';
}

function getEmptyMessage(statusFilter: string, query: string, periodLabel: string): string {
  if (query.trim()) return `No quotes found matching "${query.trim()}".`;
  if (statusFilter === 'needs_followup') return 'All caught up — no quotes are waiting for a reply.';
  if (statusFilter === 'open') return 'No open quotes right now. New curtain calculator estimates will appear here.';
  if (statusFilter === 'called') return 'No called quotes waiting for follow-up.';
  if (statusFilter === 'visit_booked') return 'No upcoming home visits booked from quotes yet.';
  if (statusFilter === 'converted') return `No converted quotes in ${periodLabel}.`;
  if (statusFilter === 'lost') return `No lost quotes in ${periodLabel}.`;
  return 'No quotes match this view.';
}

function resolveStaffName(idOrName: string | undefined, map?: Record<string, string>): string {
  const clean = (idOrName || '').trim();
  if (!clean) return 'Unassigned';
  if (map?.[clean]) return map[clean];
  if (clean === 'u-owner-1') return 'Owner Desk';
  if (clean.startsWith('u-sales-')) return `Sales Rep ${clean.replace('u-sales-', '#')}`;
  return clean;
}

export function QuotesInboxTab({
  state,
  statusFilter,
  periodFilter,
  query,
  counts,
  meta,
  linkedOrdersByLeadId,
  staffNamesById,
  onStatusChange,
  onPeriodChange,
  onQueryChange,
  onPageChange,
  onConvertLead,
  onUpdateLeadStatus,
  onTakeOverLead,
  onViewOrder,
}: QuotesInboxTabProps) {
  const [losingLeadId, setLosingLeadId] = useState<string | null>(null);
  const [moreLeadId, setMoreLeadId] = useState<string | null>(null);
  const [selectedLostReason, setSelectedLostReason] = useState<string>(LOST_REASON_OPTIONS[0]);
  const isSearching = Boolean(query.trim());
  const showPeriodControl = !isSearching && (statusFilter === 'converted' || statusFilter === 'lost' || statusFilter === 'all');
  const now = useMemo(() => new Date(), [state.items]); // eslint-disable-line react-hooks/exhaustive-deps
  const nowMs = now.getTime();
  const slaThreshold = meta.slaThresholdMinutes || 15;

  const groupedItems = useMemo(() => {
    const groups: Array<{ label: string; leads: Lead[] }> = [];
    for (const lead of state.items) {
      const label = isSearching
        ? 'Search Results'
        : getDateGroupLabel(lead, statusFilter, slaThreshold, now);
      const last = groups[groups.length - 1];
      if (last && last.label === label) {
        last.leads.push(lead);
      } else {
        groups.push({ label, leads: [lead] });
      }
    }
    return groups;
  }, [isSearching, now, slaThreshold, state.items, statusFilter]);

  return (
    <div role="tabpanel" aria-label="Customer Quotes" className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div className="space-y-1">
          <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">Customer Quotes</h2>
          {counts ? (
            <p className="text-xs text-[var(--ink-secondary)] tabular-nums">
              <span className="font-semibold text-[var(--ink-primary)]">{counts.open} open</span>
              {' '}(est. {formatKes(counts.openEstKes)})
              {counts.overdueCount > 0 && (
                <>
                  {' · '}
                  <span className="font-semibold text-[var(--status-crimson)]">
                    {counts.overdueCount} overdue (&gt;{slaThreshold}m)
                  </span>
                </>
              )}
              {' · '}
              <span>
                {counts.converted} converted ({meta.periodLabel})
              </span>
            </p>
          ) : (
            <p className="text-xs text-[var(--ink-muted)]">{state.total} saved estimates from the curtain calculator.</p>
          )}
        </div>

        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Search #QT, name, phone, estate..."
            aria-label="Search customer quotes"
            className="w-full min-h-[44px] sm:min-h-[38px] pl-9 pr-3 py-2 text-sm rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
          />
        </div>
      </div>

      {isSearching && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] px-3.5 py-2 text-xs text-[var(--ink-secondary)]">
          <span>
            Searching <strong className="text-[var(--ink-primary)]">all statuses and dates</strong> for “{query.trim()}” ({state.total} found).
          </span>
          <button
            type="button"
            onClick={() => onQueryChange('')}
            className="font-semibold text-[var(--ink-primary)] underline underline-offset-2 cursor-pointer shrink-0"
          >
            Clear search
          </button>
        </div>
      )}

      {/* Clean Underline Tab Strip + Optional Closed Period Selector */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2 border-b border-[var(--border-hairline)]">
        <div className="flex items-center gap-5 overflow-x-auto" role="tablist" aria-label="Filter quotes by status">
          {FILTER_OPTIONS.map((opt) => {
            const active = !isSearching && statusFilter === opt.value;
            const count = counts ? counts[opt.countKey] : undefined;
            const highlightNeedsReply = opt.value === 'needs_followup' && (count ?? 0) > 0 && !active;
            return (
              <button
                key={opt.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  if (isSearching) onQueryChange('');
                  onStatusChange(opt.value);
                }}
                className={`min-h-[44px] sm:min-h-[38px] px-0.5 text-xs whitespace-nowrap shrink-0 border-b-2 -mb-px cursor-pointer transition-colors inline-flex items-center gap-1.5 ${
                  active
                    ? 'border-[var(--ink-primary)] text-[var(--ink-primary)] font-semibold'
                    : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)] font-medium'
                }`}
              >
                <span>{opt.label}</span>
                {typeof count === 'number' && (
                  <span
                    className={`tabular-nums text-[11px] ${
                      active
                        ? 'text-[var(--ink-primary)]'
                        : highlightNeedsReply
                        ? 'text-[var(--status-amber)] font-semibold'
                        : 'text-[var(--ink-muted)]'
                    }`}
                  >
                    ({count})
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {showPeriodControl && (
          <div className="flex items-center gap-1 pb-1.5 lg:pb-0 shrink-0" aria-label="Closed quotes period">
            <span className="text-[11px] font-medium text-[var(--ink-muted)] mr-1">
              {statusFilter === 'all' ? 'Closed:' : 'Period:'}
            </span>
            {PERIOD_OPTIONS.map((p) => {
              const active = periodFilter === p.value;
              return (
                <button
                  key={p.value}
                  type="button"
                  onClick={() => onPeriodChange(p.value)}
                  className={`min-h-[36px] sm:min-h-[30px] px-2.5 rounded-md text-[11px] font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                    active
                      ? 'bg-[var(--bg-stone-elevated)] text-[var(--ink-primary)]'
                      : 'bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {state.error && (
        <p role="alert" className="rounded-lg bg-[var(--status-crimson-bg)] text-[var(--status-crimson)] px-4 py-3 text-sm">
          {state.error}
        </p>
      )}

      {state.loading && state.items.length === 0 ? (
        <div className="space-y-3" aria-busy="true">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-24 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
          ))}
        </div>
      ) : state.items.length === 0 ? (
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-8 text-center text-sm text-[var(--ink-muted)]">
          {getEmptyMessage(statusFilter, query, meta.periodLabel)}
        </div>
      ) : (
        <div className="space-y-5">
          {groupedItems.map((group) => (
            <section key={group.label} className="space-y-2.5">
              {!isSearching && (
                <div className="flex items-center gap-2 px-0.5">
                  <h3
                    className={`text-[11px] font-semibold uppercase tracking-wider ${
                      group.label.startsWith('Waiting Over')
                        ? 'text-[var(--status-crimson)]'
                        : 'text-[var(--ink-muted)]'
                    }`}
                  >
                    {group.label}
                  </h3>
                  <div className="h-px flex-1 bg-[var(--border-hairline)]" />
                </div>
              )}

              <div className="space-y-3">
                {group.leads.map((lead) => {
                  const digits = lead.customerPhone.replace(/\D/g, '');
                  const waText = `Habari ${lead.customerName || 'Client'}, regarding your Al-Noor quote ${lead.leadCode} (${lead.estate || 'Nairobi'}).`;
                  const statusLabel = LEAD_STATUS_LABELS[lead.status] ?? lead.status;
                  const sourceLabel = SOURCE_CHANNEL_LABELS[lead.sourceChannel] ?? lead.sourceChannel;
                  const isConverted = lead.status === 'converted';
                  const isLost = lead.status === 'lost';
                  const needsReply = isLeadNeedingReply(lead);
                  const isCalled = isLeadCalledStatus(lead);
                  const isVisitBooked = isLeadVisitBookedStatus(lead);
                  const overdue = isLeadOverdue(lead, slaThreshold, now);
                  const ageText = formatRelativeAge(lead.createdAt, nowMs);
                  const linkedOrder = linkedOrdersByLeadId[lead.id];
                  const isHighTicket = lead.intentScore === 'high_ticket';
                  const ownerDisplay = resolveStaffName(lead.ownerId || lead.assignedTo, staffNamesById);
                  const isMoreOpen = moreLeadId === lead.id;
                  const isLosing = losingLeadId === lead.id;

                  return (
                    <article
                      key={lead.id}
                      className={`rounded-xl border p-4 sm:p-5 space-y-3 transition-colors ${
                        overdue
                          ? 'bg-[var(--bg-linen)] border-[var(--status-crimson)]/40'
                          : 'bg-[var(--bg-linen)] border-[var(--border-hairline)]'
                      }`}
                    >
                      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                            <span className="font-mono-code font-bold text-[var(--ink-primary)]">{lead.leadCode}</span>
                            <span aria-hidden="true" className="text-[var(--ink-muted)]">·</span>
                            <span
                              className={`font-semibold ${
                                needsReply
                                  ? 'text-[var(--status-amber)]'
                                  : isConverted
                                  ? 'text-[var(--cta-emerald)]'
                                  : isLost
                                  ? 'text-[var(--status-crimson)]'
                                  : 'text-[var(--ink-secondary)]'
                              }`}
                            >
                              {statusLabel}
                            </span>
                            {ageText && (
                              <>
                                <span aria-hidden="true" className="text-[var(--ink-muted)]">·</span>
                                <span
                                  className={`inline-flex items-center gap-1 font-medium ${
                                    overdue ? 'text-[var(--status-crimson)] font-semibold' : 'text-[var(--ink-muted)]'
                                  }`}
                                >
                                  <Clock className="w-3 h-3" />
                                  {ageText}
                                  {overdue ? ' (Overdue)' : ''}
                                </span>
                              </>
                            )}
                            <span aria-hidden="true" className="text-[var(--ink-muted)]">·</span>
                            <span className="text-[var(--ink-muted)]">{sourceLabel}</span>
                            {isHighTicket && (
                              <>
                                <span aria-hidden="true" className="text-[var(--ink-muted)]">·</span>
                                <span className="font-semibold text-[var(--accent-brass-hover)]">High-Value</span>
                              </>
                            )}
                          </div>

                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <p className="text-base font-semibold text-[var(--ink-primary)] truncate">
                              {lead.customerName || 'Nairobi Client'}
                            </p>
                            <span className="text-xs text-[var(--ink-muted)]">{lead.estate || 'Nairobi'}</span>
                            <span aria-hidden="true" className="text-xs text-[var(--ink-muted)]">·</span>
                            <span className="text-xs text-[var(--ink-secondary)]">Rep: {ownerDisplay}</span>
                          </div>

                          <p className="text-xs font-mono-code tabular-nums text-[var(--ink-secondary)]">
                            +{digits} · {formatKes(lead.estMinKes)} – {formatKes(lead.estMaxKes)}
                            {lead.measuredSummary ? ` · ${lead.measuredSummary}` : ''}
                          </p>

                          {lead.lostReason && (
                            <p className="text-[11px] text-[var(--status-crimson)]">
                              Lost reason: {lead.lostReason}
                            </p>
                          )}
                        </div>

                        {/* Capped Actions: 1 Primary CTA + 1 Secondary CTA + More Toggle */}
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {needsReply && (
                            <>
                              <a
                                href={`https://wa.me/${digits}?text=${encodeURIComponent(waText)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="min-h-[44px] sm:min-h-[36px] px-4 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                              >
                                <MessageSquare className="w-3.5 h-3.5" />
                                WhatsApp
                              </a>
                              <button
                                type="button"
                                onClick={() => onUpdateLeadStatus(lead, 'called')}
                                className="min-h-[44px] sm:min-h-[36px] px-3.5 rounded-lg text-xs font-semibold border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-[var(--ink-primary)] hover:bg-[var(--bg-stone-elevated)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                <PhoneCall className="w-3.5 h-3.5 text-[var(--ink-secondary)]" />
                                Mark Called
                              </button>
                            </>
                          )}

                          {isCalled && (
                            <>
                              <button
                                type="button"
                                onClick={() => onUpdateLeadStatus(lead, 'visit_booked')}
                                className="min-h-[44px] sm:min-h-[36px] px-4 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:opacity-90 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                <CalendarCheck className="w-3.5 h-3.5" />
                                Book Visit
                              </button>
                              <a
                                href={`https://wa.me/${digits}?text=${encodeURIComponent(waText)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="min-h-[44px] sm:min-h-[36px] px-3.5 rounded-lg text-xs font-semibold border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-[var(--ink-primary)] hover:bg-[var(--bg-stone-elevated)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                              >
                                <MessageSquare className="w-3.5 h-3.5 text-[var(--cta-emerald)]" />
                                WhatsApp
                              </a>
                            </>
                          )}

                          {isVisitBooked && (
                            <>
                              <button
                                type="button"
                                onClick={() => onConvertLead(lead)}
                                className="min-h-[44px] sm:min-h-[36px] px-4 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                Create Order
                              </button>
                              <a
                                href={`https://wa.me/${digits}?text=${encodeURIComponent(waText)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="min-h-[44px] sm:min-h-[36px] px-3.5 rounded-lg text-xs font-semibold border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-[var(--ink-primary)] hover:bg-[var(--bg-stone-elevated)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                              >
                                <MessageSquare className="w-3.5 h-3.5 text-[var(--cta-emerald)]" />
                                WhatsApp
                              </a>
                            </>
                          )}

                          {isConverted && (
                            <>
                              {linkedOrder && (
                                <button
                                  type="button"
                                  onClick={() => onViewOrder(linkedOrder.orderCode)}
                                  className="min-h-[44px] sm:min-h-[36px] px-4 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:opacity-90 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                  View Order · {linkedOrder.orderCode}
                                </button>
                              )}
                              <a
                                href={`https://wa.me/${digits}?text=${encodeURIComponent(waText)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="min-h-[44px] sm:min-h-[36px] px-3.5 rounded-lg text-xs font-semibold border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-[var(--ink-primary)] hover:bg-[var(--bg-stone-elevated)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                              >
                                <MessageSquare className="w-3.5 h-3.5 text-[var(--cta-emerald)]" />
                                WhatsApp
                              </a>
                            </>
                          )}

                          {isLost && (
                            <>
                              <button
                                type="button"
                                onClick={() => onUpdateLeadStatus(lead, 'needs_followup')}
                                className="min-h-[44px] sm:min-h-[36px] px-4 rounded-lg text-xs font-semibold border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-[var(--ink-primary)] hover:bg-[var(--bg-stone-elevated)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                Reopen
                              </button>
                              <a
                                href={`https://wa.me/${digits}?text=${encodeURIComponent(waText)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="min-h-[44px] sm:min-h-[36px] px-3.5 rounded-lg text-xs font-semibold border border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:bg-[var(--bg-alabaster)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                              >
                                <MessageSquare className="w-3.5 h-3.5 text-[var(--cta-emerald)]" />
                                WhatsApp
                              </a>
                            </>
                          )}

                          {!isConverted && !isLost && (
                            <button
                              type="button"
                              aria-expanded={isMoreOpen || isLosing}
                              onClick={() => {
                                setMoreLeadId(isMoreOpen ? null : lead.id);
                                if (isLosing) setLosingLeadId(null);
                              }}
                              className="min-h-[44px] sm:min-h-[36px] px-3 rounded-lg text-xs font-medium border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <MoreHorizontal className="w-3.5 h-3.5" />
                              More
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Secondary Actions Drawer (kept off the main row for breathing room) */}
                      {!isConverted && !isLost && (isMoreOpen || isLosing) && (
                        <div className="border-t border-[var(--border-hairline)] pt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            {needsReply && (
                              <button
                                type="button"
                                onClick={() => {
                                  onUpdateLeadStatus(lead, 'visit_booked');
                                  setMoreLeadId(null);
                                }}
                                className="min-h-[36px] px-3 rounded-lg font-semibold border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-[var(--ink-primary)] hover:bg-[var(--bg-stone-elevated)] inline-flex items-center gap-1.5 cursor-pointer"
                              >
                                <CalendarCheck className="w-3.5 h-3.5" />
                                Book Visit
                              </button>
                            )}
                            {(needsReply || isCalled) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setMoreLeadId(null);
                                  onConvertLead(lead);
                                }}
                                className="min-h-[36px] px-3 rounded-lg font-semibold border border-[var(--cta-emerald)]/50 text-[var(--cta-emerald)] bg-[var(--bg-alabaster)] hover:bg-[var(--cta-emerald-soft)] inline-flex items-center gap-1.5 cursor-pointer"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                Create Order
                              </button>
                            )}
                            {onTakeOverLead && (
                              <button
                                type="button"
                                onClick={() => {
                                  onTakeOverLead(lead);
                                  setMoreLeadId(null);
                                }}
                                className="min-h-[36px] px-3 rounded-lg font-medium border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1.5 cursor-pointer"
                              >
                                <UserCheck className="w-3.5 h-3.5" />
                                Take Over Thread
                              </button>
                            )}
                          </div>

                          {isLosing ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <select
                                value={selectedLostReason}
                                onChange={(e) => setSelectedLostReason(e.target.value)}
                                aria-label="Select lost reason"
                                className="min-h-[36px] px-2 text-xs rounded-lg border border-[var(--border-strong)] bg-[var(--bg-alabaster)]"
                              >
                                {LOST_REASON_OPTIONS.map((r) => (
                                  <option key={r} value={r}>
                                    {r}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                onClick={() => {
                                  onUpdateLeadStatus(lead, 'lost', { lostReason: selectedLostReason });
                                  setLosingLeadId(null);
                                  setMoreLeadId(null);
                                }}
                                className="min-h-[36px] px-3 rounded-lg text-xs font-semibold bg-[var(--status-crimson)] text-white cursor-pointer"
                              >
                                Confirm Lost
                              </button>
                              <button
                                type="button"
                                onClick={() => setLosingLeadId(null)}
                                className="min-h-[36px] px-2 text-xs text-[var(--ink-muted)] cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedLostReason(LOST_REASON_OPTIONS[0]);
                                setLosingLeadId(lead.id);
                              }}
                              className="min-h-[36px] px-3 rounded-lg font-medium border border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--status-crimson)] hover:border-[var(--status-crimson)]/40 inline-flex items-center gap-1 cursor-pointer"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              Mark Lost
                            </button>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {state.totalPages > 1 && (
        <div className="flex items-center justify-between pt-2 text-xs text-[var(--ink-muted)]">
          <span>
            Page {state.page} of {state.totalPages} ({state.total} quotes)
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
