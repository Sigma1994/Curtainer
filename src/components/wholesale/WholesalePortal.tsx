import React, { useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, KeyRound, Package, ShieldCheck, Truck } from 'lucide-react';
import type { FabricRoll, Order, User } from '../../lib/db/types.ts';
import { formatKes } from '../../lib/router.ts';
import type { EnrichedFabric } from '../storefront/CollectionGrid.tsx';

interface WholesalePortalProps {
  enableWholesaleCredit?: boolean;
  onNavigateTrack: (token: string) => void;
}

const CARRIER_HUBS = [
  'Tahmeed Coach - Mombasa',
  'Easy Coach - Kisumu',
  'Guardian Angel - Eldoret',
  'Kampala Coaches - Uganda',
  'Mash Poa - Malindi / Mombasa',
  'Eastleigh BBS Warehouse Pickup',
];

export function WholesalePortal({ enableWholesaleCredit = false, onNavigateTrack }: WholesalePortalProps) {
  const [phone, setPhone] = useState('+256772112233');
  const [authMode, setAuthMode] = useState<'otp' | 'password'>('otp');
  const [dealerPassword, setDealerPassword] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [otpNotice, setOtpNotice] = useState<string | null>(null);
  const [dealer, setDealer] = useState<User | null>(null);
  const [dealerToken, setDealerToken] = useState<string | null>(null);
  const [fabrics, setFabrics] = useState<EnrichedFabric[]>([]);
  const [rolls, setRolls] = useState<FabricRoll[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [cartRolls, setCartRolls] = useState<Record<string, number>>({});
  const [carrierHub, setCarrierHub] = useState(CARRIER_HUBS[3]);
  const [paymentMethod, setPaymentMethod] = useState<'credit_14d' | 'rtgs' | 'mpesa'>(
    enableWholesaleCredit ? 'credit_14d' : 'rtgs'
  );
  const [rfqError, setRfqError] = useState<string | null>(null);
  const [rfqSuccess, setRfqSuccess] = useState<Order | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loginWithOtp = async (targetPhone: string, code: string) => {
    setAuthError(null);
    const res = await fetch('/api/wholesale/otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: targetPhone, otpCode: code }),
    });
    const d = await res.json();
    if (!res.ok) {
      setAuthError(d.message || d.error || 'OTP verification failed.');
      return;
    }
    setDealer(d.dealer);
    setDealerToken(d.dealerToken ?? null);
    setFabrics(d.fabrics);
    setRolls(d.rolls);
    setOrders(d.orders);
  };

  const loginWithPassword = async (targetPhone: string, password: string) => {
    setAuthError(null);
    const res = await fetch('/api/wholesale/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: targetPhone, password }),
    });
    const d = await res.json();
    if (!res.ok) {
      setAuthError(d.message || d.error || 'Password login failed.');
      return;
    }
    setDealerPassword('');
    setDealer(d.dealer);
    setDealerToken(d.dealerToken ?? null);
    setFabrics(d.fabrics);
    setRolls(d.rolls);
    setOrders(d.orders);
  };

  const getFabricRollInfo = (fabricId: string) => {
    const fabRolls = rolls.filter((r) => r.fabricId === fabricId);
    const nominalRollMeters = fabRolls[0]?.initialMeters ?? 30;
    const unreservedSorted = fabRolls
      .map((r) => ({
        initial: r.initialMeters || nominalRollMeters,
        avail: Number((r.availableMeters - r.reservedMeters).toFixed(2)),
      }))
      .filter((r) => r.avail > 0)
      .sort((a, b) => b.avail - a.avail);
    const totalUnreservedMeters = fabRolls.reduce(
      (s, r) => s + Math.max(0, r.availableMeters - r.reservedMeters),
      0
    );
    return { fabRolls, nominalRollMeters, unreservedSorted, totalUnreservedMeters };
  };

  const totalRollsSelected = useMemo(
    () => Object.values(cartRolls).reduce((s, n) => s + n, 0),
    [cartRolls]
  );

  const tierKey = totalRollsSelected >= 15 ? 'tier3_15_plus' : totalRollsSelected >= 5 ? 'tier2_5_14' : 'tier1_1_4';

  const cartItems = useMemo(() => {
    return fabrics
      .filter((f) => (cartRolls[f.id] ?? 0) > 0)
      .map((f) => {
        const count = cartRolls[f.id];
        const info = getFabricRollInfo(f.id);
        let meters: number;
        let metersPerRoll: number;
        if (info.unreservedSorted.length > 0 && count <= info.unreservedSorted.length) {
          const picked = info.unreservedSorted.slice(0, count);
          meters = Number(picked.reduce((s, r) => s + Math.min(r.initial, r.avail), 0).toFixed(2));
          metersPerRoll = Number((meters / count).toFixed(2));
        } else {
          metersPerRoll = info.nominalRollMeters;
          meters = Number((count * info.nominalRollMeters).toFixed(2));
        }
        const rate = f.wholesaleTiers[tierKey];
        return { fabric: f, rollsCount: count, metersPerRoll, meters, rate, lineTotal: Math.round(meters * rate) };
      });
  }, [fabrics, rolls, cartRolls, tierKey]);

  const subtotalKes = cartItems.reduce((s, i) => s + i.lineTotal, 0);

  const submitRfq = async () => {
    if (!dealer) return;
    setRfqError(null);
    setRfqSuccess(null);
    setSubmitting(true);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (dealerToken) {
        headers.Authorization = `Bearer ${dealerToken}`;
      }
      const res = await fetch('/api/wholesale/rfq', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          dealerUserId: dealer.id,
          lines: cartItems.map((i) => ({
            fabricId: i.fabric.id,
            rollsCount: i.rollsCount,
            metersPerRoll: i.metersPerRoll,
          })),
          carrierHub,
          paymentMethod,
        }),
      });
      const d = await res.json();
      if (!res.ok) {
        setRfqError(d.message || d.error || 'Could not submit RFQ.');
        return;
      }
      setRfqSuccess(d.order);
      setOrders((prev) => [d.order, ...prev]);
      setDealer((prev) =>
        prev ? { ...prev, creditUsedKes: prev.creditLimitKes - d.dealerCreditRemainingKes } : prev
      );
      setCartRolls({});
    } finally {
      setSubmitting(false);
    }
  };

  if (!dealer) {
    return (
      <div className="max-w-md mx-auto px-4 py-16">
        <div className="rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-linen)] p-6 sm:p-8 shadow-[var(--shadow-ambient)] space-y-5">
          <div>
            <p className="font-mono-code text-xs text-[var(--accent-brass-hover)]">WHOLESALE SIGN IN</p>
            <h1 className="mt-1 font-serif-editorial text-3xl font-semibold text-[var(--ink-primary)]">
              Wholesale Portal
            </h1>
            <p className="mt-2 text-xs text-[var(--ink-secondary)] leading-relaxed">
              Check live roll counts, wholesale prices by volume, and place cargo orders directly from Eastleigh.
            </p>
          </div>

          {authError && (
            <div className="p-3 rounded-lg bg-[var(--status-crimson-bg)] text-[var(--status-crimson)] text-xs font-medium">
              {authError}
            </div>
          )}

          <div className="flex items-center gap-1 p-1 bg-[var(--bg-stone-elevated)] rounded-lg">
            <button
              type="button"
              onClick={() => {
                setAuthMode('otp');
                setAuthError(null);
              }}
              className={`flex-1 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                authMode === 'otp' ? 'bg-[var(--ink-primary)] text-white' : 'text-[var(--ink-secondary)]'
              }`}
            >
              SMS OTP
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('password');
                setAuthError(null);
              }}
              className={`flex-1 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                authMode === 'password' ? 'bg-[var(--ink-primary)] text-white' : 'text-[var(--ink-secondary)]'
              }`}
            >
              Password
            </button>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                Registered Dealer Mobile (+254 / +256)
              </label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm font-mono-code rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
              />
            </div>

            {authMode === 'password' ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  loginWithPassword(phone, dealerPassword);
                }}
                className="space-y-3"
              >
                <div>
                  <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                    Dealer Password
                  </label>
                  <input
                    type="password"
                    required
                    value={dealerPassword}
                    onChange={(e) => setDealerPassword(e.target.value)}
                    placeholder="Issued by Al-Noor Wholesale admin"
                    className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full py-3 rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] cursor-pointer"
                >
                  Sign In with Password
                </button>
              </form>
            ) : !otpSent ? (
              <button
                type="button"
                onClick={async () => {
                  setAuthError(null);
                  const res = await fetch('/api/wholesale/otp', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ phone }),
                  });
                  const d = await res.json();
                  if (!res.ok) {
                    setAuthError(d.error || d.message || 'Could not send OTP.');
                    return;
                  }
                  setOtpSent(true);
                  setOtpNotice(d.message || 'Enter the 6-digit SMS code sent to your phone.');
                  if (d.sandboxMode) {
                    setOtpCode('4820');
                  } else {
                    setOtpCode('');
                  }
                }}
                className="w-full py-3 rounded-lg text-sm font-semibold bg-[var(--ink-primary)] text-white hover:bg-[#2F2A26] cursor-pointer"
              >
                Send Verification SMS OTP
              </button>
            ) : (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                    {otpNotice || 'Enter Verification OTP Code'}
                  </label>
                  <input
                    type="text"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value)}
                    placeholder="Enter SMS OTP code"
                    className="w-full px-3.5 py-2.5 text-sm font-mono-code rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => loginWithOtp(phone, otpCode)}
                  className="w-full py-3 rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] cursor-pointer"
                >
                  Open Wholesale Prices
                </button>
              </div>
            )}
          </div>

          {import.meta.env.DEV && (
            <div className="pt-4 border-t border-[var(--border-hairline)] space-y-2">
              <button
                type="button"
                onClick={() => loginWithOtp('+256772112233', '4820')}
                className="w-full py-2.5 px-3 rounded-lg text-xs font-semibold border border-[var(--accent-brass)] text-[var(--ink-primary)] bg-[var(--accent-brass-soft)] hover:bg-[var(--accent-brass)]/20 inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5 text-[var(--accent-brass-hover)]" />
                Try Demo Buyer (Horizon Interiors, Kampala)
              </button>
              <button
                type="button"
                onClick={() => loginWithOtp('+254721998877', '4820')}
                className="w-full py-2 px-3 rounded-lg text-xs font-medium border border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:bg-[var(--bg-alabaster)] cursor-pointer"
              >
                Try Demo Buyer (Coast Drapes Ltd, Mombasa)
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  const remainingCredit = Math.max(0, dealer.creditLimitKes - dealer.creditUsedKes);
  const creditPercent = dealer.creditLimitKes > 0 ? Math.min(100, Math.round((dealer.creditUsedKes / dealer.creditLimitKes) * 100)) : 0;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 space-y-8">
      {/* Dealer Cockpit Header */}
      <div className="rounded-xl bg-[var(--bg-espresso-dark)] text-[var(--ink-on-dark)] p-6 sm:p-8 grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
        <div className={enableWholesaleCredit ? 'lg:col-span-7' : 'lg:col-span-12'}>
          <p className="font-mono-code text-xs text-[var(--accent-brass)]">
            VERIFIED WHOLESALE ACCOUNT
          </p>
          <h1 className="mt-1 font-serif-editorial text-3xl sm:text-4xl font-semibold">
            {dealer.companyOrTown}
          </h1>
          <p className="mt-1 text-xs text-[var(--ink-on-dark-muted)]">
            Authorized Buyer: {dealer.fullName} | +{dealer.phone}
          </p>
        </div>

        {enableWholesaleCredit && (
          <div className="lg:col-span-5 rounded-xl bg-[var(--bg-espresso-card)] border border-[var(--border-dark-subtle)] p-4">
            <div className="flex items-center justify-between text-xs mb-2">
              <span className="text-[var(--ink-on-dark-muted)]">14-Day Credit</span>
              <span className="font-mono-code font-semibold text-[var(--accent-brass)]">
                {formatKes(remainingCredit)} Available
              </span>
            </div>
            <div className="h-2 rounded-full bg-white/10 overflow-hidden">
              <div className="h-full bg-[var(--accent-brass)] transition-all" style={{ width: `${creditPercent}%` }} />
            </div>
            <div className="mt-2 flex justify-between text-[11px] font-mono-code text-[var(--ink-on-dark-muted)]">
              <span>Used: {formatKes(dealer.creditUsedKes)}</span>
              <span>Limit: {formatKes(dealer.creditLimitKes)}</span>
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Wholesale Prices Table */}
        <div className="lg:col-span-8 space-y-6">
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-2 bg-[var(--bg-linen)]">
              <h2 className="font-serif-editorial text-2xl font-semibold">Wholesale Prices</h2>
              <span className="text-xs font-mono-code text-[var(--cta-emerald)]">
                Active Tier: {tierKey === 'tier3_15_plus' ? '15+ Rolls' : tierKey === 'tier2_5_14' ? '5-14 Rolls' : '1-4 Rolls'}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-linen)] border-b border-[var(--border-hairline)] text-[var(--ink-secondary)]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">SKU & Fabric</th>
                    <th className="px-4 py-3 font-semibold">Rolls & Lot Meters</th>
                    <th className="px-4 py-3 font-semibold text-right">1–4 Rolls</th>
                    <th className="px-4 py-3 font-semibold text-right">5–14 Rolls</th>
                    <th className="px-4 py-3 font-semibold text-right">15+ Rolls</th>
                    <th className="px-4 py-3 font-semibold text-right">Add Rolls</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {fabrics.map((fab) => {
                    const rollInfo = getFabricRollInfo(fab.id);
                    const fabRolls = rollInfo.fabRolls;
                    const totalMeters = rollInfo.totalUnreservedMeters;
                    const qty = cartRolls[fab.id] ?? 0;

                    return (
                      <tr key={fab.id} className="hover:bg-[var(--bg-linen)]/60">
                        <td className="px-4 py-3.5">
                          <span className="font-mono-code font-bold text-[var(--ink-primary)] block">{fab.sku}</span>
                          <span className="font-medium text-[var(--ink-primary)]">{fab.name}</span>
                          <span className="text-[11px] text-[var(--ink-muted)] block">
                            {fab.rollWidthCm}cm · {fab.origin}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 tabular-nums">
                          <span className="font-semibold text-[var(--ink-primary)] block">
                            {fabRolls.length} Rolls · {rollInfo.nominalRollMeters}m/roll ({totalMeters.toFixed(1)}m free)
                          </span>
                          <span className="font-mono-code text-[11px] text-[var(--ink-muted)]">
                            {fabRolls[0]?.dyeLot ?? 'LOT-A'}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-right tabular-nums font-mono-code">
                          {formatKes(fab.wholesaleTiers.tier1_1_4)}
                        </td>
                        <td className="px-4 py-3.5 text-right tabular-nums font-mono-code">
                          {formatKes(fab.wholesaleTiers.tier2_5_14)}
                        </td>
                        <td className="px-4 py-3.5 text-right tabular-nums font-mono-code font-semibold text-[var(--cta-emerald)]">
                          {formatKes(fab.wholesaleTiers.tier3_15_plus)}
                        </td>
                        <td className="px-4 py-3.5 text-right">
                          <div className="inline-flex items-center gap-1.5 bg-[var(--bg-linen)] border border-[var(--border-hairline)] rounded-lg p-1">
                            <button
                              type="button"
                              onClick={() => setCartRolls((p) => ({ ...p, [fab.id]: Math.max(0, (p[fab.id] ?? 0) - 1) }))}
                              className="w-7 h-7 rounded bg-[var(--bg-alabaster)] font-bold cursor-pointer"
                            >
                              -
                            </button>
                            <span className="w-7 text-center font-mono-code font-bold tabular-nums">{qty}</span>
                            <button
                              type="button"
                              onClick={() => setCartRolls((p) => ({ ...p, [fab.id]: (p[fab.id] ?? 0) + 1 }))}
                              className="w-7 h-7 rounded bg-[var(--ink-primary)] text-white font-bold cursor-pointer"
                            >
                              +
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Dealer Active Orders & Waybills */}
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-6 space-y-4">
            <h3 className="font-serif-editorial text-2xl font-semibold">Recent Wholesale Orders</h3>
            <div className="space-y-3">
              {orders.map((o) => (
                <div
                  key={o.id}
                  className="p-4 rounded-xl bg-[var(--bg-linen)] border border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-3"
                >
                  <div>
                    <p className="font-mono-code text-xs font-bold text-[var(--ink-primary)]">
                      {o.orderCode} | {o.status.toUpperCase()}
                    </p>
                    <p className="text-sm font-medium mt-0.5">
                      {o.customerName}, {o.estateOrTown}
                    </p>
                    {o.waybillInfo && (
                      <p className="text-xs text-[var(--cta-emerald)] mt-1 flex items-center gap-1">
                        <Truck className="w-3.5 h-3.5" />
                        {o.waybillInfo.busCompany} ({o.waybillInfo.plateNumber}) · Waybill {o.waybillInfo.waybillCode}
                      </p>
                    )}
                  </div>
                  <div className="text-right">
                    <span className="font-mono-code text-sm font-bold tabular-nums block">
                      {formatKes(o.totalAgreedKes)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onNavigateTrack(o.trackingToken)}
                      className="mt-1 text-xs font-semibold text-[var(--cta-emerald)] underline cursor-pointer"
                    >
                      Inspect Waybill & Ledger →
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Sticky Wholesale Order Builder */}
        <div className="lg:col-span-4 lg:sticky lg:top-24 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-alabaster)] p-6 shadow-[var(--shadow-ambient)] space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-serif-editorial text-2xl font-semibold">Wholesale Order</h2>
            <span className="font-mono-code text-xs font-bold">{totalRollsSelected} Rolls</span>
          </div>

          {cartItems.length === 0 ? (
            <div className="p-6 rounded-lg bg-[var(--bg-linen)] text-center text-xs text-[var(--ink-secondary)]">
              <Package className="w-6 h-6 mx-auto mb-2 text-[var(--ink-muted)]" />
              Add rolls from the price list to unlock 5+ and 15+ roll discounts.
            </div>
          ) : (
            <div className="space-y-2.5 text-xs border-t border-b border-[var(--border-hairline)] py-3">
              {cartItems.map((i) => (
                <div key={i.fabric.id} className="flex justify-between">
                  <span>
                    <span className="font-mono-code font-bold">{i.fabric.sku}</span> | {i.rollsCount} roll (
                    {i.meters}m @ {formatKes(i.rate)})
                  </span>
                  <span className="font-mono-code font-semibold tabular-nums">{formatKes(i.lineTotal)}</span>
                </div>
              ))}
              <div className="flex justify-between pt-2 border-t border-[var(--border-hairline)] text-sm font-bold">
                <span>Order Total</span>
                <span className="tabular-nums">{formatKes(subtotalKes)}</span>
              </div>
            </div>
          )}

          <div className="space-y-3 text-xs">
            <div>
              <label className="block font-medium text-[var(--ink-secondary)] mb-1">Transport Carrier &amp; Hub</label>
              <select
                value={carrierHub}
                onChange={(e) => setCarrierHub(e.target.value)}
                className="w-full px-3 py-2.5 rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
              >
                {CARRIER_HUBS.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-medium text-[var(--ink-secondary)] mb-1">Payment Method</label>
              <div className="grid grid-cols-1 gap-2">
                {(enableWholesaleCredit
                  ? [
                      { id: 'rtgs' as const, label: 'M-Pesa / Bank Transfer' },
                      { id: 'credit_14d' as const, label: `Bill to 14-Day Credit (${formatKes(remainingCredit)} avail)` },
                    ]
                  : [{ id: 'rtgs' as const, label: 'M-Pesa / Bank Transfer' }]
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setPaymentMethod(m.id)}
                    className={`p-2.5 rounded-lg border text-left font-medium cursor-pointer ${
                      paymentMethod === m.id
                        ? 'bg-[var(--ink-primary)] text-white border-[var(--ink-primary)]'
                        : 'bg-[var(--bg-linen)] border-[var(--border-hairline)] text-[var(--ink-primary)]'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {rfqError && (
            <div className="p-3 rounded-lg bg-[var(--status-crimson-bg)] text-[var(--status-crimson)] text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{rfqError}</span>
            </div>
          )}

          {rfqSuccess && (
            <div className="p-3.5 rounded-lg bg-[var(--cta-emerald-soft)] border border-[var(--cta-emerald)] text-xs space-y-1.5">
              <div className="font-semibold text-[var(--cta-emerald)] flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" />
                Order {rfqSuccess.orderCode} Confirmed
              </div>
              <button
                type="button"
                onClick={() => onNavigateTrack(rfqSuccess.trackingToken)}
                className="font-semibold text-[var(--cta-emerald)] underline cursor-pointer"
              >
                Open Cargo Tracking Portal
              </button>
            </div>
          )}

          <button
            type="button"
            disabled={cartItems.length === 0 || submitting}
            onClick={submitRfq}
            className="w-full py-3.5 px-4 rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] disabled:opacity-50 inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <ShieldCheck className="w-4 h-4" />
            {submitting ? 'Sending Order...' : 'Send Wholesale Order'}
          </button>
        </div>
      </div>
    </div>
  );
}
