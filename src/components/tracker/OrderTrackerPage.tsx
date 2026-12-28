import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Lock,
  Phone,
  Printer,
  Smartphone,
  Truck,
} from 'lucide-react';
import type { Fabric, FabricRoll, Order, OrderItem, OrderStatus } from '../../lib/db/types.ts';
import { formatKes } from '../../lib/router.ts';
import { MilestoneProofVisual } from '../visuals/TextileArtwork.tsx';

interface PublicShopInfo {
  name: string;
  mpesaShortcode: string;
  whatsappOfficialNumber: string;
}

interface TrackedOrder extends Omit<Order, 'leadId' | 'dealerUserId' | 'sourceChannel'> {
  customerPhoneMasked?: string;
  items: Array<OrderItem & { fabric?: Fabric; roll?: FabricRoll }>;
}

interface OrderTrackerPageProps {
  token: string;
  onNavigate: (to: string) => void;
  onOpenPayBalance: (order: TrackedOrder, balanceKes: number) => void;
}

const STAGE_RANK: Record<OrderStatus, number> = {
  visit_booked: 0,
  measured: 0,
  cutting: 1,
  tailoring: 2,
  qc_ready: 3,
  dispatched: 4,
  installed: 4,
  cancelled: -1,
};

function cleanDisplayText(text: string): string {
  return text
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/\s*·\s*/g, ', ')
    .replace(/\s*,\s*,+/g, ', ')
    .trim();
}

function formatOrderCode(code: string): string {
  return code.startsWith('#') ? code : `#${code}`;
}

function formatPleatStyle(style: string): string {
  const words = style.replace(/_/g, ' ').trim();
  if (!words) return '';
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function formatPaymentLabel(method: Order['paymentMethod'], paidAmount: number): string {
  if (paidAmount <= 0) return 'Paid so far';
  if (method === 'mpesa') return 'Paid via M-Pesa';
  if (method === 'rtgs') return 'Paid via bank transfer (RTGS)';
  if (method === 'cash') return 'Paid in cash';
  return 'Paid so far';
}

function formatReadableDate(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  const dayMonth = date.toLocaleDateString('en-KE', {
    day: 'numeric',
    month: 'short',
  });
  const time = date.toLocaleTimeString('en-KE', {
    hour: 'numeric',
    minute: '2-digit',
  });
  return `${dayMonth}, ${time}`;
}

function formatPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.startsWith('254') && digits.length === 12) {
    return `+${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6, 9)} ${digits.slice(9)}`;
  }
  return raw.startsWith('+') ? raw : `+${digits || raw}`;
}

function buildStages(order: TrackedOrder) {
  const isFabricOnly = order.fulfillmentType === 'FABRIC_ONLY' || order.orderType === 'wholesale';
  if (isFabricOnly) {
    return [
      {
        key: 'measured',
        shortLabel: 'Confirmed',
        title: 'Order confirmed',
        desc: 'Quantities and matching dye-lot rolls confirmed for your order.',
      },
      {
        key: 'cutting',
        shortLabel: 'Prepared',
        title: 'Rolls cut and packed',
        desc: 'Fabric is cut, inspected, wrapped, and ready for handover.',
      },
      {
        key: 'dispatched',
        shortLabel: 'Dispatched',
        title: 'Dispatched for delivery',
        desc: order.waybillInfo
          ? `Handed over to ${order.waybillInfo.busCompany} for ${order.waybillInfo.destination}.`
          : 'Balance cleared and loaded for delivery or pickup.',
      },
    ];
  }
  return [
    {
      key: 'measured',
      shortLabel: 'Measured',
      title: 'Visit and measurements',
      desc: 'Window sizes were taken and checked on site.',
    },
    {
      key: 'cutting',
      shortLabel: 'Cut',
      title: 'Fabric cut from roll',
      desc: 'Fabric was reserved and cut from one matching dye lot.',
    },
    {
      key: 'tailoring',
      shortLabel: 'Tailoring',
      title: 'Sewing and finishing',
      desc: 'Pleats are stitched and hems pressed by our tailoring partner.',
    },
    {
      key: 'qc_ready',
      shortLabel: 'Checked',
      title: 'Quality check',
      desc: 'Final check for finish, sizing, and all hardware.',
    },
    {
      key: 'dispatched',
      shortLabel: order.waybillInfo ? 'Dispatched' : 'Installed',
      title: order.waybillInfo ? 'Dispatched for delivery' : 'Delivery and installation',
      desc: order.waybillInfo
        ? `Handed over to ${order.waybillInfo.busCompany} for ${order.waybillInfo.destination}.`
        : 'Ready to be delivered and hung at your home.',
    },
  ];
}

function getStatusHeadline(order: TrackedOrder): string {
  if (order.status === 'cancelled') return 'This order has been cancelled.';
  if (order.status === 'installed') return 'Your curtains have been installed.';
  if (order.status === 'dispatched') {
    if (order.waybillInfo) {
      return `Dispatched with ${order.waybillInfo.busCompany} to ${order.waybillInfo.destination}.`;
    }
    return 'Your order is on its way.';
  }
  if (order.status === 'qc_ready') return 'Ready for final check and delivery.';
  if (order.status === 'tailoring') {
    return order.orderType === 'wholesale'
      ? 'Your rolls are being packed and prepared.'
      : 'Your curtains are being sewn and finished.';
  }
  if (order.status === 'cutting') return 'Your fabric is being cut from the reserved roll.';
  if (order.status === 'measured') return 'Measurements are complete and queued for cutting.';
  return 'Your order is booked and scheduled for measuring.';
}

export function OrderTrackerPage({ token, onNavigate, onOpenPayBalance }: OrderTrackerPageProps) {
  const [order, setOrder] = useState<TrackedOrder | null>(null);
  const [shop, setShop] = useState<PublicShopInfo | null>(null);
  const [pendingOrderCode, setPendingOrderCode] = useState<string | null>(null);
  const [needsVerification, setNeedsVerification] = useState(false);
  const [trackerTokenMap, setTrackerTokenMap] = useState<Record<string, string>>({});
  const [lookupCode, setLookupCode] = useState('');
  const [last4, setLast4] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(token));
  const [error, setError] = useState<string | null>(null);
  const [showDimensions, setShowDimensions] = useState(true);

  const normalizedToken = token.trim().toLowerCase();
  const activeBearer = normalizedToken ? trackerTokenMap[normalizedToken] : undefined;

  const loadOrder = useCallback(async (targetToken: string, existingBearer?: string) => {
    setLoading(true);
    setError(null);
    setVerifyError(null);
    setNeedsVerification(false);
    setOrder(null);
    setPendingOrderCode(null);

    try {
      const headers: Record<string, string> = {};
      if (existingBearer) {
        headers.Authorization = `Bearer ${existingBearer}`;
      }
      const res = await fetch(`/api/orders/track/${encodeURIComponent(targetToken)}`, { headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Order tracking code not found.');
      if (data.shop) setShop(data.shop);

      if (data.verified && data.order) {
        setOrder(data.order);
        return;
      }

      if (data.requiresPhoneVerification) {
        // If a signed-in team member opens this link from /admin or /staff, let them view directly.
        if (!existingBearer) {
          try {
            const { auth } = await import('../../lib/firebase.ts');
            await auth.authStateReady();
            if (auth.currentUser) {
              const idToken = await auth.currentUser.getIdToken();
              const staffRes = await fetch(`/api/orders/track/${encodeURIComponent(targetToken)}`, {
                headers: { Authorization: `Bearer ${idToken}` },
              });
              if (staffRes.ok) {
                const staffData = await staffRes.json();
                if (staffData.verified && staffData.order) {
                  setOrder(staffData.order);
                  if (staffData.shop) setShop(staffData.shop);
                  return;
                }
              }
            }
          } catch {
            // Fall through to standard client phone verification
          }
        }
        setPendingOrderCode(data.orderCode ?? null);
        setNeedsVerification(true);
        return;
      }

      throw new Error('Unable to load order details.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      setOrder(null);
      setNeedsVerification(false);
      setError(null);
      setVerifyError(null);
      setPendingOrderCode(null);
      return;
    }
    void loadOrder(token, activeBearer);
  }, [token, activeBearer, loadOrder]);

  const verifyWithLast4 = async (targetToken: string, digitsInput: string, navigateAfter: boolean) => {
    const cleanToken = targetToken.trim();
    const cleanDigits = digitsInput.replace(/\D/g, '');
    if (!cleanToken) {
      setVerifyError('Enter the tracking code from your receipt or message.');
      return;
    }
    if (!/^\d{4}$/.test(cleanDigits)) {
      setVerifyError('Enter the last 4 digits of your phone number.');
      return;
    }

    setSubmitting(true);
    setVerifyError(null);
    try {
      const res = await fetch(`/api/orders/track/${encodeURIComponent(cleanToken)}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ last4: cleanDigits }),
      });
      const data = await res.json();
      if (!res.ok) {
        setVerifyError(data.error || 'Could not verify your order details.');
        return;
      }

      const key = cleanToken.toLowerCase();
      if (data.trackerToken) {
        setTrackerTokenMap((prev) => ({ ...prev, [key]: data.trackerToken }));
      }
      if (data.shop) setShop(data.shop);
      if (data.order) {
        setOrder(data.order);
        setNeedsVerification(false);
        setLast4('');
        if (navigateAfter) {
          onNavigate(`/track/${encodeURIComponent(cleanToken)}`);
        }
      }
    } catch {
      setVerifyError('Network error. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  // Lookup view when visiting /track without a tracking code
  if (!token) {
    return (
      <div className="max-w-lg mx-auto px-4 sm:px-6 py-14 sm:py-20">
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-6 sm:p-8 space-y-6">
          <div className="space-y-2">
            <h1 className="font-serif-editorial text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)]">
              Track your order
            </h1>
            <p className="text-[15px] text-[var(--ink-secondary)] leading-relaxed">
              Enter the private tracking code from your receipt or WhatsApp message and the last 4 digits of your phone number.
            </p>
          </div>

          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void verifyWithLast4(lookupCode, last4, true);
            }}
          >
            <div className="space-y-1.5">
              <label htmlFor="tracker-code-input" className="block text-sm font-medium text-[var(--ink-primary)]">
                Tracking code
              </label>
              <input
                id="tracker-code-input"
                type="text"
                autoComplete="off"
                value={lookupCode}
                onChange={(e) => setLookupCode(e.target.value)}
                placeholder="Paste the code from your receipt"
                className="w-full px-3.5 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-brass)]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="tracker-phone-lookup" className="block text-sm font-medium text-[var(--ink-primary)]">
                Last 4 digits of your phone number
              </label>
              <input
                id="tracker-phone-lookup"
                type="text"
                inputMode="numeric"
                maxLength={4}
                autoComplete="off"
                value={last4}
                onChange={(e) => setLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="e.g. 9876"
                className="w-full px-3.5 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-sm font-mono-code tracking-widest text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] placeholder:tracking-normal focus:outline-none focus:ring-2 focus:ring-[var(--accent-brass)]"
              />
            </div>

            {verifyError && (
              <p className="text-sm text-[var(--status-crimson)]" role="alert">
                {verifyError}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3 px-4 rounded-lg text-sm font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:opacity-90 disabled:opacity-60 transition-opacity cursor-pointer"
            >
              {submitting ? 'Checking order...' : 'View order status'}
            </button>
          </form>

          <p className="text-xs text-[var(--ink-muted)] leading-relaxed pt-2 border-t border-[var(--border-hairline)]">
            For your privacy, personal order details are only unlocked once your phone number is confirmed.
          </p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-12 space-y-6">
        <div className="h-44 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-7 h-80 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
          <div className="lg:col-span-5 h-64 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
        </div>
      </div>
    );
  }

  // Phone verification gate when arriving via a direct /track/:token link
  if (needsVerification) {
    return (
      <div className="max-w-md mx-auto px-4 sm:px-6 py-14 sm:py-20">
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-6 sm:p-8 space-y-6">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 text-sm font-medium text-[var(--ink-secondary)]">
              <Lock className="w-4 h-4 shrink-0" />
              <span>Private order tracker</span>
            </div>
            <h1 className="font-serif-editorial text-3xl font-semibold text-[var(--ink-primary)]">
              Confirm your phone number
            </h1>
            <p className="text-[15px] text-[var(--ink-secondary)] leading-relaxed">
              {pendingOrderCode
                ? `To view order ${formatOrderCode(pendingOrderCode)}, enter the last 4 digits of the phone number used when placing it.`
                : 'Enter the last 4 digits of the phone number used when placing this order.'}
            </p>
          </div>

          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void verifyWithLast4(token, last4, false);
            }}
          >
            <div className="space-y-1.5">
              <label htmlFor="tracker-verify-last4" className="block text-sm font-medium text-[var(--ink-primary)]">
                Last 4 digits
              </label>
              <input
                id="tracker-verify-last4"
                type="text"
                inputMode="numeric"
                maxLength={4}
                autoFocus
                autoComplete="off"
                value={last4}
                onChange={(e) => setLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="e.g. 9876"
                className="w-full px-3.5 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-alabaster)] text-base font-mono-code tracking-widest text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] placeholder:tracking-normal focus:outline-none focus:ring-2 focus:ring-[var(--accent-brass)]"
              />
            </div>

            {verifyError && (
              <p className="text-sm text-[var(--status-crimson)]" role="alert">
                {verifyError}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3 px-4 rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] disabled:opacity-60 transition-colors cursor-pointer"
            >
              {submitting ? 'Verifying...' : 'Unlock order tracker'}
            </button>
          </form>

          <button
            type="button"
            onClick={() => onNavigate('/track')}
            className="text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] underline underline-offset-4 cursor-pointer"
          >
            Use a different tracking code
          </button>
        </div>
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="max-w-lg mx-auto px-4 sm:px-6 py-20 text-center space-y-5">
        <h1 className="font-serif-editorial text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)]">
          Order not found
        </h1>
        <p className="text-[15px] text-[var(--ink-secondary)] leading-relaxed">
          {error || 'We could not find an order matching this tracking code. Check the link from your receipt or WhatsApp message.'}
        </p>
        <div className="pt-2">
          <button
            type="button"
            onClick={() => onNavigate('/track')}
            className="px-5 py-2.5 rounded-lg text-sm font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:opacity-90 transition-opacity cursor-pointer"
          >
            Enter a tracking code
          </button>
        </div>
      </div>
    );
  }

  const stages = buildStages(order);
  const isFabricOnly = order.fulfillmentType === 'FABRIC_ONLY' || order.orderType === 'wholesale';
  const rawRank = STAGE_RANK[order.status] ?? 0;
  const currentIdx = isFabricOnly
    ? order.status === 'cancelled'
      ? -1
      : order.status === 'dispatched' || order.status === 'installed'
        ? 2
        : order.status === 'cutting' || order.status === 'tailoring' || order.status === 'qc_ready'
          ? 1
          : 0
    : rawRank;
  const isCancelled = order.status === 'cancelled';
  const remainingBalance = Math.max(0, order.totalAgreedKes - order.depositPaidKes);
  const isPaidInFull = remainingBalance === 0;
  const cleanLocation = cleanDisplayText(order.estateOrTown);
  const orderTypeLabel = order.orderType === 'wholesale' ? 'Wholesale order' : 'Retail order';
  const shopName = shop?.name ?? 'Al-Noor Atelier';
  const paybill = shop?.mpesaShortcode ?? '522533';
  const supportPhone = shop?.whatsappOfficialNumber ?? '';
  const progressPercent = isCancelled ? 0 : Math.min(100, Math.round(((currentIdx + 1) / stages.length) * 100));

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-8">
      {/* 1. Quiet top row */}
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <span className="text-sm text-[var(--ink-muted)]">Order tracker</span>
        <button
          type="button"
          onClick={() => {
            setTrackerTokenMap((prev) => {
              const next = { ...prev };
              delete next[normalizedToken];
              return next;
            });
            onNavigate('/track');
          }}
          className="text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] underline underline-offset-4 cursor-pointer"
        >
          Track a different order
        </button>
      </div>

      {/* 2. Clear Order Overview Header */}
      <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-6 sm:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-[var(--ink-muted)]">
              Order {formatOrderCode(order.orderCode)}, {orderTypeLabel}
            </p>
            <h1 className="font-serif-editorial text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)] leading-tight">
              {cleanDisplayText(order.customerName)}
            </h1>
            <p className="text-[15px] text-[var(--ink-secondary)]">
              {cleanLocation}
            </p>
          </div>

          <div className="sm:text-right shrink-0">
            <p className="text-xs font-medium text-[var(--ink-muted)]">
              {isCancelled ? 'Order status' : `Step ${currentIdx + 1} of ${stages.length}`}
            </p>
            <p
              className={`mt-1 text-base font-semibold ${
                isCancelled
                  ? 'text-[var(--status-crimson)]'
                  : currentIdx === stages.length - 1
                    ? 'text-[var(--cta-emerald)]'
                    : 'text-[var(--ink-primary)]'
              }`}
            >
              {isCancelled ? 'Cancelled' : stages[currentIdx]?.shortLabel}
            </p>
          </div>
        </div>

        {/* Plain-English status line + slim 5-step bar */}
        <div className="space-y-3 pt-5 border-t border-[var(--border-hairline)]">
          <p className="text-[15px] font-medium text-[var(--ink-primary)] leading-relaxed">
            {getStatusHeadline(order)}
          </p>

          {!isCancelled && (
            <div className="space-y-2.5">
              <div
                className="h-1.5 w-full rounded-full bg-[var(--bg-stone-elevated)] overflow-hidden"
                role="progressbar"
                aria-valuenow={currentIdx + 1}
                aria-valuemin={1}
                aria-valuemax={stages.length}
                aria-label="Order progress"
              >
                <div
                  className="h-full rounded-full bg-[var(--cta-emerald)] transition-all duration-300"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <div className={`hidden sm:grid gap-2 text-xs ${stages.length === 3 ? 'grid-cols-3' : 'grid-cols-5'}`}>
                {stages.map((st, idx) => {
                  const isActive = idx === currentIdx;
                  const isDone = idx <= currentIdx;
                  return (
                    <span
                      key={st.key}
                      className={
                        isActive
                          ? 'font-semibold text-[var(--ink-primary)]'
                          : isDone
                            ? 'text-[var(--cta-emerald)] font-medium'
                            : 'text-[var(--ink-muted)]'
                      }
                    >
                      {idx + 1}. {st.shortLabel}
                    </span>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Quick 3-number summary strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-5 pt-5 border-t border-[var(--border-hairline)]">
          <div>
            <p className="text-xs text-[var(--ink-muted)]">Order total</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-[var(--ink-primary)]">
              {formatKes(order.totalAgreedKes)}
            </p>
          </div>
          <div>
            <p className="text-xs text-[var(--ink-muted)]">
              {formatPaymentLabel(order.paymentMethod, order.depositPaidKes)}
            </p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-[var(--cta-emerald)]">
              {formatKes(order.depositPaidKes)}
            </p>
            {order.visitFeeCreditedKes > 0 && (
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                Includes {formatKes(order.visitFeeCreditedKes)} visit fee credited
              </p>
            )}
          </div>
          <div>
            <p className="text-xs text-[var(--ink-muted)]">Balance due</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-[var(--ink-primary)]">
              {isPaidInFull ? 'Paid in full' : formatKes(remainingBalance)}
            </p>
            {!isPaidInFull && order.paymentMethod === 'credit_14d' && (
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">On 14-day trade credit</p>
            )}
          </div>
        </div>
      </section>

      {/* 3. Main reading layout: Progress & Delivery (left) | Payment & Specs (right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="lg:col-span-7 space-y-8">
          {/* Delivery note from the shop (even before a formal bus waybill is entered) */}
          {order.deliveryNote && !order.waybillInfo && (
            <section className="rounded-xl border border-[var(--cta-emerald)]/40 bg-[var(--bg-alabaster)] p-5 flex items-start gap-3">
              <Truck className="w-5 h-5 text-[var(--cta-emerald)] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h2 className="font-serif-editorial text-xl font-semibold text-[var(--ink-primary)]">
                  Delivery note
                </h2>
                <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">
                  {cleanDisplayText(order.deliveryNote)}
                </p>
              </div>
            </section>
          )}

          {/* Delivery & Waybill comes first when the order has already been dispatched */}
          {order.waybillInfo && (
            <section className="rounded-xl border border-[var(--cta-emerald)]/50 bg-[var(--bg-alabaster)] p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[var(--cta-emerald)]">
                  <Truck className="w-5 h-5 shrink-0" />
                  <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                    Delivery details
                  </h2>
                </div>
                <span className="font-mono-code text-xs font-medium text-[var(--ink-secondary)]">
                  Waybill {order.waybillInfo.waybillCode}
                </span>
              </div>

              <dl className="grid grid-cols-2 gap-x-6 gap-y-4 text-sm border-t border-[var(--border-hairline)] pt-4">
                <div>
                  <dt className="text-xs text-[var(--ink-muted)]">Carrier</dt>
                  <dd className="mt-0.5 font-medium text-[var(--ink-primary)]">
                    {order.waybillInfo.busCompany}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--ink-muted)]">Vehicle plate</dt>
                  <dd className="mt-0.5 font-mono-code font-semibold text-[var(--ink-primary)]">
                    {order.waybillInfo.plateNumber}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--ink-muted)]">Destination</dt>
                  <dd className="mt-0.5 font-medium text-[var(--ink-primary)]">
                    {order.waybillInfo.destination}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--ink-muted)]">Driver phone</dt>
                  <dd className="mt-0.5">
                    <a
                      href={`tel:+${order.waybillInfo.driverPhone.replace(/\D/g, '')}`}
                      className="font-mono-code font-medium text-[var(--cta-emerald)] hover:underline inline-flex items-center gap-1.5"
                    >
                      <Phone className="w-3.5 h-3.5" />
                      {formatPhone(order.waybillInfo.driverPhone)}
                    </a>
                  </dd>
                </div>
              </dl>

              {order.deliveryNote && (
                <div className="rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] px-4 py-3 text-sm text-[var(--ink-secondary)] leading-relaxed">
                  <span className="font-semibold text-[var(--ink-primary)]">Delivery note: </span>
                  {cleanDisplayText(order.deliveryNote)}
                </div>
              )}

              <MilestoneProofVisual
                url={order.waybillInfo.receiptUrl}
                title={`Loaded on ${order.waybillInfo.busCompany} (${order.waybillInfo.plateNumber})`}
                subtitle={`Waybill ${order.waybillInfo.waybillCode}`}
              />
            </section>
          )}

          {/* Step-by-step Order Timeline */}
          <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-6">
            <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)] mb-2">
              Order timeline
            </h2>
            <p className="text-sm text-[var(--ink-secondary)] mb-6">
              Follow each step from measuring to final delivery.
            </p>

            <ol className="divide-y divide-[var(--border-hairline)]">
              {stages.map((st, idx) => {
                const isDone = !isCancelled && idx < currentIdx;
                const isActive = !isCancelled && idx === currentIdx;
                const statusText = isCancelled
                  ? 'Cancelled'
                  : isActive
                    ? 'In progress'
                    : isDone
                      ? 'Done'
                      : 'Upcoming';

                return (
                  <li key={st.key} className="py-4 first:pt-0 last:pb-0">
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex items-start gap-3.5">
                        <div
                          className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-semibold shrink-0 mt-0.5 ${
                            isDone
                              ? 'bg-[var(--cta-emerald)] text-white'
                              : isActive
                                ? 'bg-[var(--accent-brass)] text-white'
                                : 'bg-[var(--bg-linen)] border border-[var(--border-strong)] text-[var(--ink-muted)]'
                          }`}
                          aria-hidden="true"
                        >
                          {isDone ? <Check className="w-4 h-4" /> : idx + 1}
                        </div>
                        <div className={isDone || isActive ? '' : 'opacity-65'}>
                          <p className="text-[15px] font-semibold text-[var(--ink-primary)]">
                            {st.title}
                          </p>
                          <p className="mt-0.5 text-sm text-[var(--ink-secondary)] leading-relaxed">
                            {st.desc}
                          </p>
                        </div>
                      </div>

                      <span
                        className={`text-xs font-medium whitespace-nowrap shrink-0 mt-1 ${
                          isActive
                            ? 'text-[var(--accent-brass-hover)]'
                            : isDone
                              ? 'text-[var(--cta-emerald)]'
                              : 'text-[var(--ink-muted)]'
                        }`}
                      >
                        {statusText}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>

          {/* Workshop Photos */}
          {order.milestonePhotos.length > 0 && (
            <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-6 space-y-5">
              <div>
                <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                  Workshop updates
                </h2>
                <p className="mt-1 text-sm text-[var(--ink-secondary)]">
                  Photos and notes recorded by our team as work moved forward.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                {order.milestonePhotos.map((mp, idx) => (
                  <article key={idx} className="space-y-2">
                    <MilestoneProofVisual
                      url={mp.url}
                      title={cleanDisplayText(mp.label)}
                      subtitle={formatReadableDate(mp.timestamp)}
                    />
                    <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">
                      {cleanDisplayText(mp.note)}
                    </p>
                  </article>
                ))}
              </div>
            </section>
          )}
        </div>

        {/* Right Column: Payment Summary, Window Details & Contact */}
        <aside className="lg:col-span-5 space-y-6 lg:sticky lg:top-24">
          <section className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-alabaster)] p-6 space-y-5">
            <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
              Payment summary
            </h2>

            <dl className="space-y-3 text-sm border-t border-b border-[var(--border-hairline)] py-4">
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-[var(--ink-secondary)]">Order total</dt>
                <dd className="font-semibold tabular-nums text-[var(--ink-primary)]">
                  {formatKes(order.totalAgreedKes)}
                </dd>
              </div>

              <div className="space-y-1">
                <div className="flex items-baseline justify-between gap-4">
                  <dt className="text-[var(--ink-secondary)]">
                    {formatPaymentLabel(order.paymentMethod, order.depositPaidKes)}
                  </dt>
                  <dd className="font-semibold tabular-nums text-[var(--cta-emerald)]">
                    {formatKes(order.depositPaidKes)}
                  </dd>
                </div>
                {order.visitFeeCreditedKes > 0 && (
                  <p className="text-xs text-[var(--ink-secondary)]">
                    Includes {formatKes(order.visitFeeCreditedKes)} home visit fee credited.
                  </p>
                )}
              </div>

              <div className="flex items-baseline justify-between gap-4 pt-3 border-t border-[var(--border-hairline)] text-base font-semibold">
                <dt className="text-[var(--ink-primary)]">Balance due</dt>
                <dd className="tabular-nums text-[var(--ink-primary)]">
                  {isPaidInFull ? 'Paid in full' : formatKes(remainingBalance)}
                </dd>
              </div>
            </dl>

            <div className="space-y-2.5 no-print">
              {remainingBalance > 0 && !isCancelled && (
                <button
                  type="button"
                  onClick={() => onOpenPayBalance(order, remainingBalance)}
                  className="w-full py-3.5 px-4 rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Smartphone className="w-4 h-4 shrink-0" />
                  Pay balance with M-Pesa ({formatKes(remainingBalance)})
                </button>
              )}

              <button
                type="button"
                onClick={() => window.print()}
                className="w-full py-3 px-4 rounded-lg text-sm font-medium border border-[var(--border-strong)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)] transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <Printer className="w-4 h-4 shrink-0" />
                Print receipt
              </button>
            </div>

            <p className="text-xs text-[var(--ink-muted)] leading-relaxed">
              Official payments go to {shopName}, Paybill {paybill}.
            </p>
          </section>

          {((order.measuredWindows && order.measuredWindows.length > 0) ||
            Boolean(order.measuredSummary) ||
            order.items.length > 0) && (
            <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-6">
              <button
                type="button"
                onClick={() => setShowDimensions((v) => !v)}
                className="w-full flex items-center justify-between gap-3 text-left cursor-pointer"
                aria-expanded={showDimensions}
              >
                <div>
                  <h2 className="font-serif-editorial text-xl font-semibold text-[var(--ink-primary)]">
                    Measured windows
                  </h2>
                  <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                    {(() => {
                      const count =
                        order.measuredWindows && order.measuredWindows.length > 0
                          ? order.measuredWindows.length
                          : order.items.length;
                      if (count === 0) return 'Confirmed measurement summary';
                      return `${count} ${count === 1 ? 'window' : 'windows'} on this order`;
                    })()}
                  </p>
                </div>
                {showDimensions ? (
                  <ChevronUp className="w-4 h-4 text-[var(--ink-muted)] shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-[var(--ink-muted)] shrink-0" />
                )}
              </button>

              {order.measuredSummary && (
                <p className="mt-3 rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] px-3.5 py-2.5 text-xs text-[var(--ink-secondary)] leading-relaxed">
                  {cleanDisplayText(order.measuredSummary)}
                </p>
              )}

              {showDimensions && (
                <ul className="mt-4 divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
                  {order.measuredWindows && order.measuredWindows.length > 0
                    ? order.measuredWindows.map((mw, idx) => {
                        const matchedItem = order.items[idx];
                        return (
                          <li key={`${mw.label}-${idx}`} className="py-3.5 last:pb-0 space-y-1">
                            <p className="text-sm font-semibold text-[var(--ink-primary)]">
                              {cleanDisplayText(mw.label)}
                            </p>
                            <p className="text-sm text-[var(--ink-secondary)] tabular-nums">
                              {mw.widthCm} x {mw.heightCm} cm
                              {typeof mw.mainMeters === 'number' && mw.mainMeters > 0
                                ? `, ${mw.mainMeters.toFixed(1)} m fabric`
                                : ''}
                              {matchedItem
                                ? `, ${matchedItem.fullness}x fullness, ${formatPleatStyle(matchedItem.pleatStyle)}`
                                : ''}
                            </p>
                            {matchedItem && (
                              <p className="text-xs text-[var(--ink-muted)]">
                                {matchedItem.fabric?.name
                                  ? `${cleanDisplayText(matchedItem.fabric.name)}, `
                                  : ''}
                                Roll {matchedItem.roll?.rollCode ?? 'Assigned'}
                                {matchedItem.roll?.dyeLot ? `, Lot ${matchedItem.roll.dyeLot}` : ''}
                              </p>
                            )}
                          </li>
                        );
                      })
                    : order.items.map((item) => (
                        <li key={item.id} className="py-3.5 last:pb-0 space-y-1">
                          <p className="text-sm font-semibold text-[var(--ink-primary)]">
                            {cleanDisplayText(item.windowLabel)}
                          </p>
                          <p className="text-sm text-[var(--ink-secondary)] tabular-nums">
                            {item.widthCm} x {item.heightCm} cm, {item.fullness}x fullness,{' '}
                            {formatPleatStyle(item.pleatStyle)}
                          </p>
                          <p className="text-xs text-[var(--ink-muted)]">
                            {item.fabric?.name ? `${cleanDisplayText(item.fabric.name)}, ` : ''}
                            Roll {item.roll?.rollCode ?? 'Assigned'}
                            {item.roll?.dyeLot ? `, Lot ${item.roll.dyeLot}` : ''}
                          </p>
                        </li>
                      ))}
                </ul>
              )}
            </section>
          )}

          {supportPhone && (
            <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 space-y-1.5 no-print">
              <p className="text-sm font-semibold text-[var(--ink-primary)]">Questions about your order?</p>
              <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">
                Call or WhatsApp {shopName} on{' '}
                <a
                  href={`tel:+${supportPhone.replace(/\D/g, '')}`}
                  className="font-medium text-[var(--cta-emerald)] hover:underline whitespace-nowrap"
                >
                  {formatPhone(supportPhone)}
                </a>
                .
              </p>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
