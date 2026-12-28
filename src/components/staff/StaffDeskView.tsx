import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarCheck,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Clock,
  Lock,
  LogOut,
  MessageCircle,
  PhoneCall,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCheck,
  XCircle,
} from 'lucide-react';
import type {
  Fabric,
  FundiPaidFrom,
  Lead,
  LifecycleStage,
  Order,
  OrderPayment,
  OrderPaymentMethod,
} from '../../lib/db/types.ts';
import { authFetch } from '../../lib/firebase.ts';
import {
  FUNDI_PAID_FROM_OPTIONS,
  getDispatchGuardStatus,
  getFloorPriceKes,
  getStageProgressIndex,
  getVisibleStages,
  LIFECYCLE_STAGE_HELPERS,
  LIFECYCLE_STAGE_LABELS,
  LOST_REASON_OPTIONS,
  resolveFulfillmentType,
  resolveOrderLifecycleStage,
  summarizeOrderPayments,
  type SimplifiedStaffRole,
} from '../../lib/order-lifecycle.ts';
import { formatKes } from '../../lib/router.ts';
import { SOURCE_CHANNEL_LABELS } from '../admin/adminConstants.ts';

interface StaffDeskOrder extends Order {
  payments: OrderPayment[];
  paymentSummary: ReturnType<typeof summarizeOrderPayments>;
  dispatchGuard: ReturnType<typeof getDispatchGuardStatus>;
}

interface StaffDeskPayload {
  leads: Lead[];
  orders: StaffDeskOrder[];
  fabrics: Fabric[];
  shop: {
    name: string;
    mpesaShortcode: string;
    visitFeeKes: number;
    enableDarajaStk: boolean;
  };
  requireLeadLogging: boolean;
}

interface StaffDeskViewProps {
  enabled: boolean;
  currentUserRole?: SimplifiedStaffRole;
  currentUserName?: string;
  onSignOut?: () => void | Promise<void>;
  onNavigateHome: () => void;
}

type DeskTab = 'quotes' | 'orders' | 'stock';

function leadStatusLabel(status: Lead['status']): string {
  if (status === 'called' || status === 'contacted') return 'Called';
  if (status === 'booked' || status === 'visit_booked') return 'Visit Booked';
  if (status === 'converted') return 'Converted';
  if (status === 'lost') return 'Lost';
  return 'Needs Follow-Up';
}

function getChannelLabel(sourceChannel?: string): string {
  if (!sourceChannel) return 'Walk-In';
  const mapped = SOURCE_CHANNEL_LABELS[sourceChannel];
  if (mapped) return mapped;
  return sourceChannel.replace(/_/g, ' ');
}

function getWindowCount(lead: Lead): number {
  const snap = lead.estimatorSnapshot as { windows?: unknown[]; windowCount?: number } | undefined;
  if (Array.isArray(snap?.windows)) return snap.windows.length;
  if (typeof snap?.windowCount === 'number' && Number.isFinite(snap.windowCount)) return snap.windowCount;
  return 0;
}

function formatDueHint(iso?: string): { text: string; overdue: boolean } | null {
  if (!iso) return null;
  const target = new Date(iso).getTime();
  if (!Number.isFinite(target)) return null;
  const diffMin = Math.round((target - Date.now()) / 60_000);
  if (diffMin < 0) return { text: `Overdue ${Math.abs(diffMin) >= 60 ? `${Math.round(Math.abs(diffMin) / 60)}h` : `${Math.abs(diffMin)}m`}`, overdue: true };
  if (diffMin < 60) return { text: `Due in ${diffMin}m`, overdue: false };
  const diffHrs = Math.round(diffMin / 60);
  return { text: diffHrs < 24 ? `Due in ${diffHrs}h` : `Due ${new Date(target).toLocaleDateString('en-KE', { day: 'numeric', month: 'short' })}`, overdue: false };
}

export function StaffDeskView({
  enabled,
  currentUserRole = 'REP',
  currentUserName,
  onSignOut,
  onNavigateHome,
}: StaffDeskViewProps) {
  const isOwner = currentUserRole === 'OWNER';
  const [tab, setTab] = useState<DeskTab>('quotes');
  const [payload, setPayload] = useState<StaffDeskPayload | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Lost reason picker state
  const [lostReason, setLostReason] = useState<string>(LOST_REASON_OPTIONS[0]);
  const [nextActionInput, setNextActionInput] = useState<string>('');

  // Embedded payment ledger state
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<OrderPaymentMethod>('MPESA');
  const [payRef, setPayRef] = useState('');
  const [payPayerPhone, setPayPayerPhone] = useState('');

  // External fundi cost state
  const [fundiCostInput, setFundiCostInput] = useState('');
  const [fundiPaidFromInput, setFundiPaidFromInput] = useState<FundiPaidFrom>('PENDING');
  const [qcReworkNote, setQcReworkNote] = useState('');

  // Stock floor check calculator
  const [floorTestPrice, setFloorTestPrice] = useState<Record<string, string>>({});

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 3500);
  }, []);

  const loadDesk = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch('/api/staff/desk');
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not load the team desk. Check your connection and retry.');
        return;
      }
      setPayload(data as StaffDeskPayload);
      setSelectedLeadId((prev) => prev ?? data.leads?.[0]?.id ?? null);
      setSelectedOrderId((prev) => prev ?? data.orders?.[0]?.id ?? null);
    } catch (err) {
      setError((err as Error).message || 'Network error loading desk.');
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    void loadDesk();
  }, [loadDesk]);

  const filteredLeads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = payload?.leads ?? [];
    if (!q) return list;
    return list.filter((l) =>
      [l.leadCode, l.customerName, l.customerPhone, l.estate, l.ownerId, l.assignedTo]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }, [payload?.leads, searchQuery]);

  const filteredOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = payload?.orders ?? [];
    if (!q) return list;
    return list.filter((o) =>
      [o.orderCode, o.customerName, o.customerPhone, o.estateOrTown, o.ownerId, o.closedById]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }, [payload?.orders, searchQuery]);

  const selectedLead = useMemo(
    () => filteredLeads.find((l) => l.id === selectedLeadId) ?? filteredLeads[0] ?? null,
    [filteredLeads, selectedLeadId]
  );

  const selectedOrder = useMemo(
    () => filteredOrders.find((o) => o.id === selectedOrderId) ?? filteredOrders[0] ?? null,
    [filteredOrders, selectedOrderId]
  );

  useEffect(() => {
    if (selectedOrder) {
      const bal = selectedOrder.paymentSummary?.balanceKes ?? Math.max(0, selectedOrder.totalAgreedKes - selectedOrder.depositPaidKes);
      setPayAmount(bal > 0 ? String(bal) : '');
      setPayPayerPhone(selectedOrder.customerPhone || '');
      setFundiCostInput(selectedOrder.externalFundiCost ? String(selectedOrder.externalFundiCost) : '');
      setFundiPaidFromInput(selectedOrder.fundiPaidFrom ?? 'PENDING');
      setQcReworkNote(selectedOrder.qcReworkNote ?? '');
    }
  }, [selectedOrder?.id, selectedOrder?.externalFundiCost, selectedOrder?.fundiPaidFrom, selectedOrder?.qcReworkNote]);

  const handleUpdateLeadStatus = async (
    leadId: string,
    status: 'needs_followup' | 'called' | 'booked' | 'lost',
    extra?: { lostReason?: string; nextActionAt?: string }
  ) => {
    setBusyKey(`lead-${leadId}`);
    setError(null);
    try {
      const res = await authFetch(`/api/staff/leads/${leadId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status, ...extra }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not update quote status.');
        return;
      }
      setPayload((prev) =>
        prev
          ? { ...prev, leads: prev.leads.map((l) => (l.id === leadId ? { ...l, ...data.lead } : l)) }
          : prev
      );
      showNotice(`Updated ${data.lead.leadCode} to ${leadStatusLabel(data.lead.status)}.`);
    } catch (err) {
      setError((err as Error).message || 'Network error updating quote.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleTakeOverLead = async (leadId: string) => {
    setBusyKey(`takeover-${leadId}`);
    setError(null);
    try {
      const res = await authFetch(`/api/leads/${leadId}/takeover`, { method: 'PATCH' });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not take over thread.');
        return;
      }
      setPayload((prev) =>
        prev
          ? { ...prev, leads: prev.leads.map((l) => (l.id === leadId ? { ...l, ...data.lead } : l)) }
          : prev
      );
      showNotice(`You now own ${data.lead.leadCode}.`);
    } catch (err) {
      setError((err as Error).message || 'Network error taking over quote.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrder) return;
    const amt = Math.round(Number(payAmount));
    if (!Number.isFinite(amt) || amt <= 0) {
      setError('Enter a valid payment amount in KES.');
      return;
    }
    setBusyKey(`pay-${selectedOrder.id}`);
    setError(null);
    try {
      const res = await authFetch(`/api/orders/${selectedOrder.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          amountKes: amt,
          method: payMethod,
          reference: payRef.trim() || undefined,
          payerPhone: payPayerPhone.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not log payment.');
        return;
      }
      setPayRef('');
      setPayload((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          orders: prev.orders.map((o) =>
            o.id === selectedOrder.id
              ? {
                  ...o,
                  ...data.order,
                  payments: data.payments ?? [...o.payments, data.payment],
                  paymentSummary: data.summary ?? data.paymentSummary ?? o.paymentSummary,
                  dispatchGuard: data.dispatchGuard ?? getDispatchGuardStatus(data.order),
                }
              : o
          ),
        };
      });
      showNotice(`Logged ${formatKes(amt)} (${payMethod.replace('_', ' ')}) on ${selectedOrder.orderCode}.`);
    } catch (err) {
      setError((err as Error).message || 'Network error logging payment.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleLifecycleUpdate = async (
    orderId: string,
    body: {
      lifecycleStage?: LifecycleStage;
      externalFundiCost?: number;
      fundiPaidFrom?: FundiPaidFrom;
      qcReworkFlag?: boolean;
      qcReworkNote?: string;
    }
  ) => {
    setBusyKey(`order-${orderId}`);
    setError(null);
    try {
      const res = await authFetch(`/api/orders/${orderId}/lifecycle`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not update order.');
        return;
      }
      setPayload((prev) =>
        prev
          ? {
              ...prev,
              orders: prev.orders.map((o) =>
                o.id === orderId
                  ? {
                      ...o,
                      ...data.order,
                      dispatchGuard: data.dispatchGuard ?? getDispatchGuardStatus(data.order),
                    }
                  : o
              ),
            }
          : prev
      );
      showNotice(
        body.lifecycleStage
          ? `Moved ${data.order.orderCode} to ${LIFECYCLE_STAGE_LABELS[body.lifecycleStage]}.`
          : `Saved updates on ${data.order.orderCode}.`
      );
    } catch (err) {
      setError((err as Error).message || 'Network error updating order.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleCopySpecSheet = async (orderId: string, orderCode: string) => {
    setBusyKey(`spec-${orderId}`);
    setError(null);
    try {
      const res = await authFetch(`/api/orders/${orderId}/spec-sheet`);
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not load external fundi spec sheet.');
        return;
      }
      await navigator.clipboard.writeText(data.specText);
      showNotice(`Copied WhatsApp spec sheet for ${orderCode} (prices & phone excluded).`);
    } catch {
      setError('Could not copy to clipboard — try again or use a desktop browser.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleApproveCredit = async (orderId: string, approved: boolean) => {
    setBusyKey(`credit-${orderId}`);
    setError(null);
    try {
      const res = await authFetch(`/api/orders/${orderId}/approve-credit`, {
        method: 'POST',
        body: JSON.stringify({ approved }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Only the OWNER can change credit approval.');
        return;
      }
      setPayload((prev) =>
        prev
          ? {
              ...prev,
              orders: prev.orders.map((o) =>
                o.id === orderId
                  ? { ...o, ...data.order, dispatchGuard: data.dispatchGuard ?? getDispatchGuardStatus(data.order) }
                  : o
              ),
            }
          : prev
      );
      showNotice(approved ? 'Owner credit approved — dispatch unlocked.' : 'Credit approval removed.');
    } catch (err) {
      setError((err as Error).message || 'Network error updating credit approval.');
    } finally {
      setBusyKey(null);
    }
  };

  if (!enabled) {
    return (
      <div className="max-w-lg mx-auto px-4 py-16">
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-8 text-center space-y-4">
          <h1 className="font-serif-editorial text-3xl font-semibold text-[var(--ink-primary)]">
            Staff Desk Turned Off
          </h1>
          <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">
            Staff Desk is turned off in Shop Settings. Inquiries go straight to shop WhatsApp and the Owner view.
          </p>
          <button
            type="button"
            onClick={onNavigateHome}
            className="min-h-[44px] px-5 py-2.5 rounded-lg text-sm font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:opacity-90 cursor-pointer"
          >
            Back to Storefront
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-5">
      {/* Header */}
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[var(--ink-muted)]">
            {payload?.shop.name || 'Al-Noor Atelier'} · {currentUserRole}
            {currentUserName ? ` · ${currentUserName}` : ''}
          </p>
          <h1 className="font-serif-editorial text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)]">
            Sales &amp; Service Desk
          </h1>
          <p className="text-xs text-[var(--ink-secondary)]">
            Single counter view for quotes, multi-entry payments, external fundi handoffs, QC, and dispatch.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadDesk()}
            className="min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-xs font-semibold border border-[var(--border-hairline)] bg-[var(--bg-linen)] hover:bg-[var(--bg-stone-elevated)] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          {onSignOut && (
            <button
              type="button"
              onClick={() => void onSignOut()}
              className="min-h-[44px] sm:min-h-[38px] px-3.5 rounded-lg text-xs font-semibold border border-[var(--border-strong)] hover:bg-[var(--bg-linen)] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          )}
        </div>
      </header>

      {/* Alerts */}
      {error && (
        <div role="alert" className="rounded-lg border border-[var(--status-crimson)]/40 bg-[var(--status-crimson-bg)] text-[var(--status-crimson)] px-4 py-3 text-sm flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-xs font-semibold underline shrink-0 cursor-pointer">
            Dismiss
          </button>
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-lg border border-[var(--cta-emerald)]/30 bg-[var(--cta-emerald-soft)] text-[var(--cta-emerald)] px-4 py-2.5 text-sm font-medium">
          {notice}
        </div>
      )}

      {/* Mode Switch + Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-1 gap-1" role="tablist" aria-label="Desk views">
          {([
            { id: 'quotes', label: `Quotes (${filteredLeads.length})` },
            { id: 'orders', label: `Orders (${filteredOrders.length})` },
            { id: 'stock', label: 'Stock & Floor' },
          ] as Array<{ id: DeskTab; label: string }>).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={`min-h-[40px] sm:min-h-[34px] px-3.5 rounded-md text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                tab === item.id
                  ? 'bg-[var(--ink-primary)] text-[var(--ink-on-dark)]'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search name, phone, #QT, #ORD..."
            className="w-full min-h-[44px] sm:min-h-[38px] pl-9 pr-3 text-sm rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
          />
        </div>
      </div>

      {loading && !payload ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5" aria-busy="true">
          <div className="lg:col-span-7 space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-24 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
            ))}
          </div>
          <div className="lg:col-span-5 h-72 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
        </div>
      ) : tab === 'quotes' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left Quote Queue (max 3 data points + 1 CTA per row) */}
          <div className="lg:col-span-7 space-y-2.5">
            {filteredLeads.length === 0 ? (
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-8 text-center text-sm text-[var(--ink-muted)]">
                No quotes match your search right now.
              </div>
            ) : (
              filteredLeads.map((lead) => {
                const isSelected = selectedLead?.id === lead.id;
                const due = formatDueHint(lead.nextActionAt);
                const ownerLabel = lead.ownerId || lead.assignedTo || 'Unassigned';
                return (
                  <button
                    key={lead.id}
                    type="button"
                    onClick={() => setSelectedLeadId(lead.id)}
                    className={`w-full text-left rounded-xl border p-4 transition-colors cursor-pointer ${
                      isSelected
                        ? 'border-[var(--ink-primary)] bg-[var(--bg-alabaster)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-linen)] hover:bg-[var(--bg-stone-elevated)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <p className="text-xs text-[var(--ink-muted)] truncate">
                          <span className="font-mono-code font-bold text-[var(--ink-primary)]">{lead.leadCode}</span>
                          {' · '}
                          {getChannelLabel(lead.sourceChannel)}
                          {' · '}
                          {leadStatusLabel(lead.status)}
                        </p>
                        <p className="text-base font-semibold text-[var(--ink-primary)] truncate">
                          {lead.customerName || 'Customer Inquiry'}
                        </p>
                        <p className="text-xs text-[var(--ink-secondary)] tabular-nums truncate">
                          {lead.estate || 'Nairobi'} · {ownerLabel}
                          {due ? ` · ${due.text}` : ''}
                        </p>
                      </div>
                      <span className="text-xs font-semibold tabular-nums text-[var(--ink-primary)] shrink-0">
                        {formatKes(lead.estMinKes)}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Sticky Right Summary Rail — Quote Actions */}
          <aside className="lg:col-span-5 lg:sticky lg:top-20 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-alabaster)] p-5 space-y-4">
            {!selectedLead ? (
              <p className="text-sm text-[var(--ink-muted)]">Select a quote to follow up, take over, or mark lost.</p>
            ) : (
              <>
                <div className="space-y-1 border-b border-[var(--border-hairline)] pb-3">
                  <p className="text-xs font-mono-code text-[var(--ink-muted)]">
                    {selectedLead.leadCode} · {getChannelLabel(selectedLead.sourceChannel)}
                  </p>
                  <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                    {selectedLead.customerName || 'Customer Inquiry'}
                  </h2>
                  <p className="text-xs text-[var(--ink-secondary)] tabular-nums">
                    +{selectedLead.customerPhone} · {selectedLead.estate || 'Nairobi'} · {getWindowCount(selectedLead)} window(s)
                  </p>
                </div>

                <dl className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <dt className="text-[var(--ink-muted)]">Estimate range</dt>
                    <dd className="mt-0.5 font-semibold tabular-nums text-[var(--ink-primary)]">
                      {formatKes(selectedLead.estMinKes)} – {formatKes(selectedLead.estMaxKes)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--ink-muted)]">Thread owner</dt>
                    <dd className="mt-0.5 font-semibold text-[var(--ink-primary)]">
                      {selectedLead.ownerId || selectedLead.assignedTo || 'Unassigned'}
                    </dd>
                  </div>
                </dl>

                {selectedLead.lostReason && (
                  <p className="text-xs text-[var(--status-crimson)] border-t border-[var(--border-hairline)] pt-2.5">
                    Lost reason: {selectedLead.lostReason}
                  </p>
                )}

                <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
                  <a
                    href={`https://wa.me/${selectedLead.customerPhone.replace(/\D/g, '')}?text=${encodeURIComponent(
                      `Hello ${selectedLead.customerName || 'there'}, following up on quote ${selectedLead.leadCode} from Al-Noor Atelier.`
                    )}`}
                    target="_blank"
                    rel="noreferrer"
                    className="w-full min-h-[44px] rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] inline-flex items-center justify-center gap-2"
                  >
                    <MessageCircle className="w-4 h-4" />
                    Reply on WhatsApp
                  </a>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={busyKey === `lead-${selectedLead.id}`}
                      onClick={() => void handleUpdateLeadStatus(selectedLead.id, 'called')}
                      className="min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-xs font-semibold border border-[var(--border-strong)] bg-[var(--bg-linen)] inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <PhoneCall className="w-3.5 h-3.5" />
                      Mark Called
                    </button>
                    <button
                      type="button"
                      disabled={busyKey === `lead-${selectedLead.id}`}
                      onClick={() => void handleUpdateLeadStatus(selectedLead.id, 'booked')}
                      className="min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <CalendarCheck className="w-3.5 h-3.5" />
                      Book Visit
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={busyKey === `takeover-${selectedLead.id}`}
                    onClick={() => void handleTakeOverLead(selectedLead.id)}
                    className="w-full min-h-[44px] sm:min-h-[38px] px-3 rounded-lg text-xs font-semibold border border-[var(--accent-brass)] text-[var(--ink-primary)] bg-[var(--bg-linen)] inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    Take Over Thread (Assign to Me)
                  </button>
                </div>

                {/* Next Action SLA + Structured Lost Reason */}
                <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-3">
                  <label className="block text-[11px] font-medium text-[var(--ink-muted)]">
                    Schedule next follow-up (optional)
                    <div className="mt-1 flex gap-2">
                      <input
                        type="datetime-local"
                        value={nextActionInput}
                        onChange={(e) => setNextActionInput(e.target.value)}
                        className="flex-1 min-h-[44px] sm:min-h-[36px] px-2.5 text-xs rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                      />
                      <button
                        type="button"
                        disabled={!nextActionInput || busyKey === `lead-${selectedLead.id}`}
                        onClick={() =>
                          void handleUpdateLeadStatus(selectedLead.id, selectedLead.status === 'booked' ? 'booked' : 'called', {
                            nextActionAt: new Date(nextActionInput).toISOString(),
                          })
                        }
                        className="min-h-[44px] sm:min-h-[36px] px-3 rounded-lg text-xs font-semibold border border-[var(--border-strong)] cursor-pointer disabled:opacity-40"
                      >
                        Set
                      </button>
                    </div>
                  </label>

                  {selectedLead.status !== 'lost' && selectedLead.status !== 'converted' && (
                    <div className="space-y-1.5">
                      <label className="block text-[11px] font-medium text-[var(--ink-muted)]">
                        Close as lost with reason
                        <select
                          value={lostReason}
                          onChange={(e) => setLostReason(e.target.value)}
                          className="mt-1 w-full min-h-[44px] sm:min-h-[36px] px-2.5 text-xs rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                        >
                          {LOST_REASON_OPTIONS.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        type="button"
                        disabled={busyKey === `lead-${selectedLead.id}`}
                        onClick={() =>
                          void handleUpdateLeadStatus(selectedLead.id, 'lost', { lostReason })
                        }
                        className="w-full min-h-[44px] sm:min-h-[36px] px-3 rounded-lg text-xs font-semibold border border-[var(--status-crimson)]/40 text-[var(--status-crimson)] inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Mark Lost
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </aside>
        </div>
      ) : tab === 'orders' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left Orders List */}
          <div className="lg:col-span-6 space-y-2.5">
            {filteredOrders.length === 0 ? (
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-8 text-center text-sm text-[var(--ink-muted)]">
                No orders match your search.
              </div>
            ) : (
              filteredOrders.map((order) => {
                const isSelected = selectedOrder?.id === order.id;
                const stage = resolveOrderLifecycleStage(order);
                const fulfillment = resolveFulfillmentType(order);
                const balance = order.paymentSummary?.balanceKes ?? Math.max(0, order.totalAgreedKes - order.depositPaidKes);
                return (
                  <button
                    key={order.id}
                    type="button"
                    onClick={() => setSelectedOrderId(order.id)}
                    className={`w-full text-left rounded-xl border p-4 transition-colors cursor-pointer ${
                      isSelected
                        ? 'border-[var(--ink-primary)] bg-[var(--bg-alabaster)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-linen)] hover:bg-[var(--bg-stone-elevated)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <p className="text-xs text-[var(--ink-muted)] truncate">
                          <span className="font-mono-code font-bold text-[var(--ink-primary)]">{order.orderCode}</span>
                          {' · '}
                          {LIFECYCLE_STAGE_LABELS[stage]}
                          {fulfillment === 'FABRIC_ONLY' ? ' · Fabric Only' : ''}
                        </p>
                        <p className="text-base font-semibold text-[var(--ink-primary)] truncate">{order.customerName}</p>
                        <p className="text-xs text-[var(--ink-secondary)] tabular-nums truncate">
                          {order.estateOrTown}
                          {order.ownerId ? ` · Owner: ${order.ownerId}` : ''}
                          {order.closedById ? ` · Closed: ${order.closedById}` : ''}
                        </p>
                      </div>
                      <span
                        className={`text-xs font-semibold tabular-nums shrink-0 ${
                          balance > 0 ? 'text-[var(--status-amber)]' : 'text-[var(--cta-emerald)]'
                        }`}
                      >
                        {balance > 0 ? `Due ${formatKes(balance)}` : 'Settled'}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Sticky Right Summary Rail — Lifecycle, Payment Ledger, External Fundi */}
          <aside className="lg:col-span-6 lg:sticky lg:top-20 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-alabaster)] p-5 space-y-5">
            {!selectedOrder ? (
              <p className="text-sm text-[var(--ink-muted)]">Select an order to view its stepper, ledger, and handoff sheet.</p>
            ) : (
              (() => {
                const fulfillment = resolveFulfillmentType(selectedOrder);
                const visibleStages = getVisibleStages(fulfillment);
                const currentStage = resolveOrderLifecycleStage(selectedOrder);
                const currentIdx = getStageProgressIndex(currentStage, fulfillment);
                const guard = selectedOrder.dispatchGuard ?? getDispatchGuardStatus(selectedOrder);
                const paymentSum = summarizeOrderPayments(selectedOrder.payments ?? [], selectedOrder);

                return (
                  <>
                    <div className="space-y-1 border-b border-[var(--border-hairline)] pb-3">
                      <p className="text-xs font-mono-code text-[var(--ink-muted)]">
                        {selectedOrder.orderCode} ·{' '}
                        {fulfillment === 'FABRIC_ONLY'
                          ? 'Skips tailoring — fabric-only order'
                          : 'Custom sewn with external fundi'}
                      </p>
                      <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                        {selectedOrder.customerName}
                      </h2>
                      <p className="text-xs text-[var(--ink-secondary)]">
                        {selectedOrder.estateOrTown} · +{selectedOrder.customerPhone}
                      </p>
                    </div>

                    {/* Horizontal 7-stage Stepper (skips AT_FUNDI / QC_CHECK for FABRIC_ONLY) */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-[var(--ink-primary)]">Order Lifecycle</span>
                        <span className="text-[var(--ink-muted)]">{LIFECYCLE_STAGE_HELPERS[currentStage]}</span>
                      </div>
                      <div className="flex items-center gap-1 overflow-x-auto pb-1">
                        {visibleStages.map((st, idx) => {
                          const done = idx < currentIdx;
                          const active = idx === currentIdx;
                          const blocked = st === 'DISPATCHED' && !guard.allowed;
                          return (
                            <button
                              key={st}
                              type="button"
                              disabled={busyKey === `order-${selectedOrder.id}` || blocked}
                              title={blocked ? guard.reason : LIFECYCLE_STAGE_HELPERS[st]}
                              onClick={() => void handleLifecycleUpdate(selectedOrder.id, { lifecycleStage: st })}
                              className={`min-h-[38px] px-2.5 rounded-lg text-[11px] font-semibold whitespace-nowrap border inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                                active
                                  ? 'bg-[var(--ink-primary)] text-[var(--ink-on-dark)] border-[var(--ink-primary)]'
                                  : done
                                  ? 'bg-[var(--cta-emerald-soft)] text-[var(--cta-emerald)] border-[var(--cta-emerald)]/30'
                                  : 'bg-[var(--bg-linen)] text-[var(--ink-secondary)] border-[var(--border-hairline)]'
                              }`}
                            >
                              {done && <Check className="w-3 h-3" />}
                              {blocked && <Lock className="w-3 h-3" />}
                              {LIFECYCLE_STAGE_LABELS[st]}
                            </button>
                          );
                        })}
                      </div>

                      {/* Dispatch Lock Banner */}
                      <div
                        className={`rounded-lg border px-3 py-2 text-xs flex items-start gap-2 ${
                          guard.allowed
                            ? 'border-[var(--cta-emerald)]/30 bg-[var(--cta-emerald-soft)] text-[var(--cta-emerald)]'
                            : 'border-[var(--status-amber)]/40 bg-[var(--bg-linen)] text-[var(--ink-primary)]'
                        }`}
                      >
                        {guard.allowed ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                        ) : (
                          <Lock className="w-4 h-4 text-[var(--status-amber)] shrink-0 mt-0.5" />
                        )}
                        <div className="flex-1">
                          <p className="font-medium">{guard.reason}</p>
                          {!guard.allowed && !isOwner && (
                            <p className="text-[11px] text-[var(--ink-muted)]">
                              Record balance below or ask OWNER to approve credit dispatch.
                            </p>
                          )}
                        </div>
                        {isOwner && paymentSum.balanceKes > 0 && (
                          <button
                            type="button"
                            disabled={busyKey === `credit-${selectedOrder.id}`}
                            onClick={() => void handleApproveCredit(selectedOrder.id, !selectedOrder.creditApprovedByOwner)}
                            className="px-2.5 py-1 rounded text-[11px] font-semibold border border-[var(--border-strong)] bg-[var(--bg-alabaster)] shrink-0 cursor-pointer"
                          >
                            {selectedOrder.creditApprovedByOwner ? 'Revoke Credit' : 'Approve Credit'}
                          </button>
                        )}
                      </div>
                    </div>

                    {/* External Fundi Spec Sheet & Cost */}
                    {fulfillment !== 'FABRIC_ONLY' && (
                      <div className="space-y-3 border-t border-[var(--border-hairline)] pt-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="text-xs font-semibold text-[var(--ink-primary)]">External Fundi Handoff</h3>
                          <button
                            type="button"
                            disabled={busyKey === `spec-${selectedOrder.id}`}
                            onClick={() => void handleCopySpecSheet(selectedOrder.id, selectedOrder.orderCode)}
                            className="min-h-[38px] px-3 rounded-lg text-xs font-semibold border border-[var(--cta-emerald)] text-[var(--cta-emerald)] bg-[var(--bg-linen)] inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <ClipboardCopy className="w-3.5 h-3.5" />
                            Copy Spec Sheet
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
                          <label className="text-[11px] font-medium text-[var(--ink-muted)]">
                            Fundi Cost (KES)
                            <input
                              type="number"
                              min={0}
                              value={fundiCostInput}
                              onChange={(e) => setFundiCostInput(e.target.value)}
                              placeholder="e.g. 4200"
                              className="mt-1 w-full min-h-[40px] sm:min-h-[36px] px-2.5 text-xs rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] tabular-nums"
                            />
                          </label>
                          <label className="text-[11px] font-medium text-[var(--ink-muted)]">
                            Paid From
                            <select
                              value={fundiPaidFromInput}
                              onChange={(e) => setFundiPaidFromInput(e.target.value as FundiPaidFrom)}
                              className="mt-1 w-full min-h-[40px] sm:min-h-[36px] px-2.5 text-xs rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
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
                            disabled={busyKey === `order-${selectedOrder.id}`}
                            onClick={() =>
                              void handleLifecycleUpdate(selectedOrder.id, {
                                externalFundiCost: Math.max(0, Math.round(Number(fundiCostInput || 0))),
                                fundiPaidFrom: fundiPaidFromInput,
                              })
                            }
                            className="min-h-[40px] sm:min-h-[36px] px-3 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] cursor-pointer disabled:opacity-50"
                          >
                            Save Cost
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={qcReworkNote}
                            onChange={(e) => setQcReworkNote(e.target.value)}
                            placeholder="Internal QC note (hidden from buyer tracker)"
                            className="flex-1 min-w-[180px] min-h-[38px] px-2.5 text-xs rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                          />
                          <button
                            type="button"
                            disabled={busyKey === `order-${selectedOrder.id}`}
                            onClick={() =>
                              void handleLifecycleUpdate(selectedOrder.id, {
                                lifecycleStage: 'QC_CHECK',
                                qcReworkFlag: true,
                                qcReworkNote: qcReworkNote.trim() || 'Sent back for quick alteration',
                              })
                            }
                            className="min-h-[38px] px-2.5 rounded-lg text-[11px] font-semibold border border-[var(--status-amber)]/50 text-[var(--status-amber)] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <AlertTriangle className="w-3 h-3" />
                            Flag Rework
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Multi-Entry Payment Ledger */}
                    <div className="space-y-3 border-t border-[var(--border-hairline)] pt-4">
                      <div className="flex items-baseline justify-between gap-2">
                        <h3 className="text-xs font-semibold text-[var(--ink-primary)]">Payment Ledger</h3>
                        <span className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                          Total {formatKes(selectedOrder.totalAgreedKes)} · Paid {formatKes(paymentSum.effectivePaidKes)} · Due{' '}
                          <strong className={paymentSum.balanceKes > 0 ? 'text-[var(--status-amber)]' : 'text-[var(--cta-emerald)]'}>
                            {formatKes(paymentSum.balanceKes)}
                          </strong>
                        </span>
                      </div>

                      {(selectedOrder.payments?.length ?? 0) > 0 && (
                        <ul className="divide-y divide-[var(--border-hairline)] border border-[var(--border-hairline)] rounded-lg bg-[var(--bg-linen)] px-3 text-xs">
                          {selectedOrder.payments.map((p) => (
                            <li key={p.id} className="py-2 flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <span className="font-semibold text-[var(--ink-primary)]">{p.method.replace('_', ' ')}</span>
                                {p.reference && (
                                  <span className="ml-2 font-mono-code text-[var(--ink-muted)]">{p.reference}</span>
                                )}
                                {p.recordedBy && (
                                  <span className="ml-2 text-[var(--ink-muted)]">by {p.recordedBy}</span>
                                )}
                              </div>
                              <span className="font-semibold tabular-nums text-[var(--cta-emerald)] shrink-0">
                                {formatKes(p.amountKes)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}

                      <form onSubmit={handleAddPayment} className="space-y-2">
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                          <input
                            type="number"
                            min={1}
                            required
                            value={payAmount}
                            onChange={(e) => setPayAmount(e.target.value)}
                            placeholder="KES amount"
                            className="min-h-[40px] sm:min-h-[36px] px-2.5 text-xs rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] tabular-nums"
                          />
                          <select
                            value={payMethod}
                            onChange={(e) => setPayMethod(e.target.value as OrderPaymentMethod)}
                            className="min-h-[40px] sm:min-h-[36px] px-2 text-xs rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                          >
                            <option value="MPESA">M-Pesa</option>
                            <option value="CASH_DRAWER">Cash Drawer</option>
                            <option value="RTGS">Bank / RTGS</option>
                          </select>
                          <input
                            type="text"
                            value={payRef}
                            onChange={(e) => setPayRef(e.target.value)}
                            placeholder="Receipt ref"
                            className="col-span-2 sm:col-span-1 min-h-[40px] sm:min-h-[36px] px-2.5 text-xs rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] font-mono-code"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={busyKey === `pay-${selectedOrder.id}`}
                          className="w-full min-h-[44px] sm:min-h-[38px] rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] cursor-pointer disabled:opacity-50"
                        >
                          {busyKey === `pay-${selectedOrder.id}` ? 'Logging payment...' : 'Log Payment Entry'}
                        </button>
                      </form>
                    </div>
                  </>
                );
              })()
            )}
          </aside>
        </div>
      ) : (
        /* Stock & Floor Price Check View */
        <section className="space-y-3">
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-4 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-[var(--ink-primary)]">
              <ShieldCheck className="w-4 h-4 text-[var(--accent-brass-hover)] shrink-0" />
              <span>
                <strong>Floor-price lock:</strong> Any price below the listed floor requires <strong>OWNER</strong> approval.
              </span>
            </div>
            <span className="text-[var(--ink-muted)] inline-flex items-center gap-1">
              <Clock className="w-3.5 h-3.5" />
              Live catalog rates per meter
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {(payload?.fabrics ?? []).map((fab) => {
              const floor = getFloorPriceKes(fab.retailPriceKes, fab.wholesaleTiers?.tier1_1_4);
              const enteredRaw = floorTestPrice[fab.id];
              const enteredNum = enteredRaw ? Number(enteredRaw) : null;
              const belowFloor = enteredNum !== null && Number.isFinite(enteredNum) && enteredNum > 0 && enteredNum < floor;

              return (
                <article
                  key={fab.id}
                  className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-4 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-mono-code text-xs font-bold text-[var(--ink-primary)]">{fab.sku}</p>
                      <p className="text-sm font-semibold text-[var(--ink-primary)] truncate">{fab.name}</p>
                    </div>
                    <span className="text-xs font-semibold tabular-nums text-[var(--ink-primary)] shrink-0">
                      {formatKes(fab.retailPriceKes)}/m
                    </span>
                  </div>

                  <p className="text-xs text-[var(--ink-secondary)] tabular-nums">
                    Floor price: <strong className="text-[var(--ink-primary)]">{formatKes(floor)}/m</strong> · Roll{' '}
                    {fab.rollWidthCm}cm wide
                  </p>

                  <label className="block text-[11px] font-medium text-[var(--ink-muted)]">
                    Test negotiated rate (KES/m)
                    <input
                      type="number"
                      min={0}
                      value={enteredRaw ?? ''}
                      onChange={(e) => setFloorTestPrice((prev) => ({ ...prev, [fab.id]: e.target.value }))}
                      placeholder={`Min ${floor}`}
                      className="mt-1 w-full min-h-[40px] sm:min-h-[34px] px-2.5 text-xs rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] tabular-nums"
                    />
                  </label>

                  {enteredNum !== null && enteredNum > 0 && (
                    <p
                      className={`text-[11px] font-medium ${
                        belowFloor ? 'text-[var(--status-crimson)]' : 'text-[var(--cta-emerald)]'
                      }`}
                    >
                      {belowFloor
                        ? `Locked: ${formatKes(floor - enteredNum)}/m below floor — OWNER approval required`
                        : 'Approved rate — within rep quoting authority'}
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
