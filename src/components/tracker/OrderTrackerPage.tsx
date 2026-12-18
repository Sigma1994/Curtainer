import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Phone,
  Printer,
  ShieldCheck,
  Smartphone,
  Truck,
} from 'lucide-react';
import type { Fabric, FabricRoll, Order, OrderItem, OrderStatus, Shop } from '../../lib/db/types.ts';
import { formatKes } from '../../lib/router.ts';
import { MilestoneProofVisual } from '../visuals/TextileArtwork.tsx';

interface TrackedOrder extends Order {
  items: Array<OrderItem & { fabric?: Fabric; roll?: FabricRoll }>;
}

interface OrderTrackerPageProps {
  token: string;
  onNavigate: (to: string) => void;
  onOpenPayBalance: (order: TrackedOrder, balanceKes: number) => void;
}

const STAGES: Array<{ key: OrderStatus; title: string; desc: string }> = [
  { key: 'visit_booked', title: 'Visit Booked & Measured', desc: 'Laser dimensions verified on site' },
  { key: 'cutting', title: 'Fabric Cut from Roll', desc: 'Single dye-lot roll reserved & cut' },
  { key: 'tailoring', title: 'At Tailoring (Fundi Workbench)', desc: 'Pleats stitched & weighted hems pressed' },
  { key: 'qc_ready', title: 'Quality Check Ready', desc: 'Inspector sign-off & rail pack ready' },
  { key: 'dispatched', title: 'Installed / Dispatched', desc: 'Installed in Nairobi or loaded on cargo bus' },
];

export function OrderTrackerPage({ token, onNavigate, onOpenPayBalance }: OrderTrackerPageProps) {
  const [order, setOrder] = useState<TrackedOrder | null>(null);
  const [shop, setShop] = useState<Shop | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showDimensions, setShowDimensions] = useState(true);

  useEffect(() => {
    setLoading(true);
    setError(null);
    fetch(`/api/orders/track/${encodeURIComponent(token)}`)
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Order not found');
        setOrder(d.order);
        setShop(d.shop);
      })
      .catch((err) => setError((err as Error).message))
      .finally(() => setLoading(false));
  }, [token]);

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-12 space-y-4">
        <div className="h-24 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
        <div className="h-64 rounded-xl bg-[var(--bg-linen)] animate-pulse" />
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-16 text-center">
        <h1 className="font-serif-editorial text-3xl font-semibold">Tracking Link Not Found</h1>
        <p className="mt-2 text-sm text-[var(--ink-secondary)]">{error}</p>
        <div className="mt-6 flex justify-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate('/track/kilimani-8821')}
            className="px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-white cursor-pointer"
          >
            View Sample Retail Order (#ORD-8821)
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/track/mombasa-8819')}
            className="px-4 py-2 rounded-lg text-xs font-semibold border border-[var(--border-strong)] cursor-pointer"
          >
            View Sample Cargo Order (#ORD-8819)
          </button>
        </div>
      </div>
    );
  }

  const stageRank: Record<OrderStatus, number> = {
    visit_booked: 0,
    measured: 0,
    cutting: 1,
    tailoring: 2,
    qc_ready: 3,
    dispatched: 4,
    installed: 4,
    cancelled: -1,
  };
  const currentIdx = stageRank[order.status] ?? 0;
  const remainingBalance = Math.max(0, order.totalAgreedKes - order.depositPaidKes);

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10 space-y-8">
      {/* Quick Demo Token Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs no-print">
        <span className="text-[var(--ink-muted)]">Private Client & Diaspora Milestone Portal</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('/track/kilimani-8821')}
            className={`px-3 py-1.5 rounded-lg border cursor-pointer ${
              token === 'kilimani-8821'
                ? 'bg-[var(--ink-primary)] text-white border-[var(--ink-primary)]'
                : 'bg-[var(--bg-linen)] border-[var(--border-hairline)]'
            }`}
          >
            Kilimani Retail (#ORD-8821)
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/track/mombasa-8819')}
            className={`px-3 py-1.5 rounded-lg border cursor-pointer ${
              token === 'mombasa-8819'
                ? 'bg-[var(--ink-primary)] text-white border-[var(--ink-primary)]'
                : 'bg-[var(--bg-linen)] border-[var(--border-hairline)]'
            }`}
          >
            Mombasa Cargo (#ORD-8819)
          </button>
        </div>
      </div>

      {/* Personalized Header */}
      <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <p className="font-mono-code text-xs text-[var(--accent-brass-hover)]">
            {order.orderCode} · {order.orderType.toUpperCase()} ORDER
          </p>
          <h1 className="mt-1 font-serif-editorial text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)]">
            {order.customerName} — {order.estateOrTown}
          </h1>
          <p className="mt-1 text-xs text-[var(--ink-secondary)]">
            Verified via {shop?.name ?? 'Al-Noor Atelier'} · Official Paybill {shop?.mpesaShortcode ?? '522533'}
          </p>
        </div>

        <div className="shrink-0 rounded-lg bg-[var(--cta-emerald-soft)] border border-[var(--cta-emerald)] px-4 py-3 text-right">
          <span className="text-[11px] font-medium text-[var(--cta-emerald)] flex items-center justify-end gap-1">
            <ShieldCheck className="w-3.5 h-3.5" />
            Verified Paid
          </span>
          <span className="font-mono-code text-lg font-bold tabular-nums text-[var(--ink-primary)]">
            {formatKes(order.depositPaidKes)}
          </span>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* 5-Stage Timeline & Proof Photos */}
        <div className="lg:col-span-7 space-y-6">
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-6">
            <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)] mb-5">
              5-Stage Production Progress
            </h2>

            <ol className="space-y-4">
              {STAGES.map((st, idx) => {
                const done = idx <= currentIdx;
                const active = idx === currentIdx;
                return (
                  <li
                    key={st.key}
                    className={`p-4 rounded-xl border transition-colors ${
                      active
                        ? 'bg-[var(--bg-linen)] border-[var(--accent-brass)]'
                        : done
                          ? 'bg-[var(--bg-alabaster)] border-[var(--cta-emerald)]/40'
                          : 'bg-[var(--bg-alabaster)] border-[var(--border-hairline)] opacity-60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3">
                        <div
                          className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 mt-0.5 ${
                            done ? 'bg-[var(--cta-emerald)] text-white' : 'bg-[var(--bg-stone-elevated)] text-[var(--ink-muted)]'
                          }`}
                        >
                          {done ? <CheckCircle2 className="w-4 h-4" /> : idx + 1}
                        </div>
                        <div>
                          <p className="text-sm font-semibold text-[var(--ink-primary)]">{st.title}</p>
                          <p className="text-xs text-[var(--ink-secondary)] mt-0.5">{st.desc}</p>
                        </div>
                      </div>
                      <span className="font-mono-code text-[11px] text-[var(--ink-muted)] whitespace-nowrap">
                        {active ? 'Current Stage' : done ? 'Completed' : 'Pending'}
                      </span>
                    </div>

                    {/* Stage 1: Expandable Laser Dimensions */}
                    {idx === 0 && order.items.length > 0 && (
                      <div className="mt-3 pt-3 border-t border-[var(--border-hairline)]">
                        <button
                          type="button"
                          onClick={() => setShowDimensions((v) => !v)}
                          className="text-xs font-semibold text-[var(--ink-primary)] inline-flex items-center gap-1 cursor-pointer"
                        >
                          Laser-Verified Window Cut Specs ({order.items.length})
                          {showDimensions ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </button>
                        {showDimensions && (
                          <div className="mt-2 space-y-2">
                            {order.items.map((item) => (
                              <div
                                key={item.id}
                                className="p-2.5 rounded bg-[var(--bg-linen)] text-xs flex flex-wrap items-center justify-between gap-2"
                              >
                                <span className="font-medium">{item.windowLabel}</span>
                                <span className="font-mono-code text-[var(--ink-secondary)]">
                                  {item.widthCm}×{item.heightCm}cm · {item.fullness}x {item.pleatStyle} · Roll{' '}
                                  {item.roll?.rollCode ?? 'Assigned'} ({item.roll?.dyeLot ?? 'LOT'})
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          </div>

          {/* Live Tailoring Table & Cut Proof Photos */}
          {order.milestonePhotos.length > 0 && (
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-6 space-y-4">
              <h3 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                Timestamped Workshop & Dispatch Photos
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {order.milestonePhotos.map((mp, idx) => (
                  <div key={idx} className="space-y-2">
                    <MilestoneProofVisual
                      url={mp.url}
                      title={mp.label}
                      subtitle={new Date(mp.timestamp).toLocaleDateString('en-KE', {
                        day: 'numeric',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    />
                    <p className="text-xs text-[var(--ink-secondary)] leading-relaxed">{mp.note}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Cargo Bus Waybill Card */}
          {order.waybillInfo && (
            <div className="rounded-xl border border-[var(--cta-emerald)] bg-[var(--bg-linen)] p-6 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-semibold text-[var(--cta-emerald)]">
                  <Truck className="w-5 h-5" />
                  Cargo Bus Waybill Verified
                </div>
                <span className="font-mono-code text-xs font-bold text-[var(--ink-primary)]">
                  {order.waybillInfo.waybillCode}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-[var(--bg-alabaster)] p-4 rounded-lg border border-[var(--border-hairline)]">
                <div>
                  <span className="text-[var(--ink-muted)] block">Carrier Line</span>
                  <span className="font-semibold">{order.waybillInfo.busCompany}</span>
                </div>
                <div>
                  <span className="text-[var(--ink-muted)] block">Bus Plate</span>
                  <span className="font-mono-code font-bold">{order.waybillInfo.plateNumber}</span>
                </div>
                <div>
                  <span className="text-[var(--ink-muted)] block">Destination</span>
                  <span className="font-semibold">{order.waybillInfo.destination}</span>
                </div>
                <div>
                  <span className="text-[var(--ink-muted)] block">Driver Contact</span>
                  <a
                    href={`tel:+${order.waybillInfo.driverPhone}`}
                    className="font-mono-code font-semibold text-[var(--cta-emerald)] inline-flex items-center gap-1"
                  >
                    <Phone className="w-3 h-3" />+{order.waybillInfo.driverPhone}
                  </a>
                </div>
              </div>

              <MilestoneProofVisual
                url={order.waybillInfo.receiptUrl}
                title={`Loaded on ${order.waybillInfo.busCompany} (${order.waybillInfo.plateNumber})`}
                subtitle={`Waybill ${order.waybillInfo.waybillCode}`}
              />
            </div>
          )}
        </div>

        {/* Financial Settlement & Printable Proforma */}
        <div className="lg:col-span-5 space-y-4">
          <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-alabaster)] p-6 shadow-[var(--shadow-ambient)] space-y-4">
            <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
              Financial Settlement Ledger
            </h2>

            <div className="space-y-2.5 text-sm border-t border-b border-[var(--border-hairline)] py-4">
              <div className="flex justify-between">
                <span className="text-[var(--ink-secondary)]">Agreed Contract Total</span>
                <span className="font-semibold tabular-nums">{formatKes(order.totalAgreedKes)}</span>
              </div>
              {order.visitFeeCreditedKes > 0 && (
                <div className="flex justify-between text-[var(--cta-emerald)]">
                  <span>Home Visit Fee Credited</span>
                  <span className="tabular-nums font-medium">-{formatKes(order.visitFeeCreditedKes)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-[var(--ink-secondary)]">M-Pesa / RTGS Paid</span>
                <span className="font-semibold tabular-nums text-[var(--cta-emerald)]">
                  {formatKes(order.depositPaidKes)}
                </span>
              </div>
              <div className="flex justify-between pt-2 border-t border-[var(--border-hairline)] text-base font-bold">
                <span>Remaining Balance Due</span>
                <span className="tabular-nums text-[var(--ink-primary)]">{formatKes(remainingBalance)}</span>
              </div>
            </div>

            {remainingBalance > 0 && (
              <button
                type="button"
                onClick={() => onOpenPayBalance(order, remainingBalance)}
                className="w-full py-3.5 px-4 rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] inline-flex items-center justify-center gap-2 no-print cursor-pointer"
              >
                <Smartphone className="w-4 h-4" />
                Pay Balance via M-Pesa STK ({formatKes(remainingBalance)})
              </button>
            )}

            <button
              type="button"
              onClick={() => window.print()}
              className="w-full py-3 px-4 rounded-lg text-xs font-semibold border border-[var(--border-strong)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)] inline-flex items-center justify-center gap-2 no-print cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              Download / Print Official Proforma Receipt
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
