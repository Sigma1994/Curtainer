import React, { useEffect, useState } from 'react';
import { CheckCircle2, Copy, CreditCard, RefreshCw, ShieldCheck, Smartphone, X } from 'lucide-react';
import type { MpesaPurpose } from '../../lib/db/types.ts';
import { formatKes } from '../../lib/router.ts';

interface StkPushDrawerProps {
  open: boolean;
  onClose: () => void;
  onNavigateTrack: (token: string) => void;
  enableDarajaStk?: boolean;
  mpesaShortcode?: string;
  initialData: {
    leadId?: string;
    leadCode?: string;
    orderId?: string;
    phone: string;
    customerName: string;
    estate: string;
    amountKes: number;
    purpose: MpesaPurpose;
  };
}

type StkState = 'IDLE' | 'SUBMITTING' | 'STK_SENT' | 'CANCELLED' | 'PAYBILL_FALLBACK' | 'CONFIRMED';

export function StkPushDrawer({
  open,
  onClose,
  onNavigateTrack,
  enableDarajaStk = true,
  mpesaShortcode = '522533',
  initialData,
}: StkPushDrawerProps) {
  const [phone, setPhone] = useState(initialData.phone);
  const [estate, setEstate] = useState(initialData.estate);
  const [visitDate, setVisitDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return d.toISOString().slice(0, 10);
  });
  const [visitSlot, setVisitSlot] = useState('09:00–12:00');
  const [state, setState] = useState<StkState>('IDLE');
  const [countdown, setCountdown] = useState(30);
  const [checkoutId, setCheckoutId] = useState<string | null>(null);
  const [darajaMode, setDarajaMode] = useState<'live' | 'sandbox_mock' | 'sandbox' | 'production'>('sandbox_mock');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [simNote, setSimNote] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [confirmedInfo, setConfirmedInfo] = useState<{
    mpesaReceipt: string;
    orderCode?: string;
    trackingToken?: string;
    assignedTechnician?: string;
  } | null>(null);

  useEffect(() => {
    if (open) {
      setPhone(initialData.phone);
      setEstate(initialData.estate);
      setState(enableDarajaStk ? 'IDLE' : 'PAYBILL_FALLBACK');
      setCountdown(30);
      setCheckoutId(null);
      setDarajaMode('sandbox_mock');
      setErrorMsg(null);
      setSimNote(null);
      setConfirmedInfo(null);
    }
  }, [open, initialData, enableDarajaStk]);

  // Countdown + Polling while STK_SENT
  useEffect(() => {
    if (!open || state !== 'STK_SENT' || !checkoutId) return;

    const timer = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          // T+30s automatic Daraja query then fallback
          fetch('/api/mpesa/query', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ checkoutRequestId: checkoutId }),
          })
            .then((r) => r.json())
            .then((d) => {
              if (d.status === 'completed') {
                setConfirmedInfo({
                  mpesaReceipt: d.mpesaReceipt,
                  orderCode: d.orderCode,
                  trackingToken: d.trackingToken,
                });
                setState('CONFIRMED');
              } else {
                setState('PAYBILL_FALLBACK');
              }
            })
            .catch(() => setState('PAYBILL_FALLBACK'));
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    const poller = setInterval(async () => {
      try {
        const res = await fetch(`/api/mpesa/status/${checkoutId}`);
        const d = await res.json();
        if (d.status === 'completed') {
          setConfirmedInfo({
            mpesaReceipt: d.mpesaReceipt,
            orderCode: d.orderCode,
            trackingToken: d.trackingToken,
          });
          setState('CONFIRMED');
        }
      } catch {
        // ignore poll failure
      }
    }, 2500);

    return () => {
      clearInterval(timer);
      clearInterval(poller);
    };
  }, [open, state, checkoutId]);

  if (!open) return null;

  const accountRef = (initialData.leadCode || 'QT4092').replace('#', '').replace('-', '');

  const triggerStkPush = async () => {
    setErrorMsg(null);
    setState('SUBMITTING');
    try {
      const res = await fetch('/api/mpesa/stk-push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone,
          amountKes: initialData.amountKes,
          purpose: initialData.purpose,
          leadId: initialData.leadId,
          orderId: initialData.orderId,
          customerName: initialData.customerName,
          estate,
          visitDate,
          visitSlot,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Could not initiate M-Pesa STK Push.');
        setState('IDLE');
        return;
      }
      setCheckoutId(data.checkoutRequestId);
      if (data.darajaMode) {
        setDarajaMode(data.darajaMode);
      }
      setCountdown(30);
      setState('STK_SENT');
    } catch {
      setErrorMsg('Network error contacting Daraja gateway.');
      setState('IDLE');
    }
  };

  const simulateCallback = async (mode: 'success' | 'cancelled' | 'timeout' | 'duplicate_replay') => {
    if (!checkoutId) return;
    setSimNote(null);

    if (mode === 'timeout') {
      setState('PAYBILL_FALLBACK');
      setSimNote('Simulated 30s SIM toolkit timeout — switched seamlessly to Paybill 522533 fallback.');
      return;
    }

    if (mode === 'cancelled') {
      await fetch('/api/mpesa/callback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventId: `sim-cancel-${Date.now()}`,
          checkoutRequestId: checkoutId,
          resultCode: 1032,
          resultDesc: 'Request cancelled by user on handset',
        }),
      });
      setState('CANCELLED');
      return;
    }

    const receipt = `UA${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
    const eventId = `sim-ok-${checkoutId}`;

    if (mode === 'duplicate_replay') {
      const responses = await Promise.all(
        Array.from({ length: 3 }, () =>
          fetch('/api/mpesa/callback', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              eventId,
              checkoutRequestId: checkoutId,
              resultCode: 0,
              mpesaReceipt: receipt,
            }),
          }).then((r) => r.json())
        )
      );
      const first = responses.find((r) => !r.deduplicated) ?? responses[0];
      const dedupCount = responses.filter((r) => r.deduplicated).length;
      setSimNote(`3x Concurrent Webhook Replay executed: 1 credited, ${dedupCount} safely deduplicated!`);
      setConfirmedInfo({
        mpesaReceipt: first.mpesaReceipt || receipt,
        orderCode: first.orderCode,
        trackingToken: first.trackingToken,
        assignedTechnician: first.assignedTechnician,
      });
      setState('CONFIRMED');
      return;
    }

    const res = await fetch('/api/mpesa/callback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventId,
        checkoutRequestId: checkoutId,
        resultCode: 0,
        mpesaReceipt: receipt,
      }),
    });
    const d = await res.json();
    setConfirmedInfo({
      mpesaReceipt: d.mpesaReceipt || receipt,
      orderCode: d.orderCode,
      trackingToken: d.trackingToken,
      assignedTechnician: d.assignedTechnician,
    });
    setState('CONFIRMED');
  };

  const verifyC2bPaybill = async () => {
    setSimNote(null);
    const receipt = `UA${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
    const res = await fetch('/api/mpesa/c2b', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventId: `c2b-${Date.now()}`,
        accountReference: accountRef,
        mpesaReceipt: receipt,
        phone,
        amountKes: initialData.amountKes,
      }),
    });
    const d = await res.json();
    if (res.ok && d.ok) {
      setConfirmedInfo({
        mpesaReceipt: d.mpesaReceipt || receipt,
        orderCode: d.orderCode,
        trackingToken: d.trackingToken,
        assignedTechnician: d.assignedTechnician,
      });
      setState('CONFIRMED');
    } else {
      setErrorMsg(d.error || 'Could not reconcile C2B Paybill payment.');
    }
  };

  const copyText = (key: string, val: string) => {
    navigator.clipboard?.writeText(val).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="M-Pesa STK Push Payment Drawer"
    >
      <div className="w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 bg-[var(--bg-espresso-dark)] text-[var(--ink-on-dark)] flex items-center justify-between">
          <div>
            <p className="font-mono-code text-[11px] text-[var(--accent-brass)]">
              SAFARICOM DARAJA · PAYBILL 522533
            </p>
            <h3 className="font-serif-editorial text-xl font-semibold">
              {initialData.purpose === 'visit_fee'
                ? 'Book Laser Measure & Swatch Visit'
                : 'Pay Order Balance via M-Pesa'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-[var(--ink-on-dark-muted)] hover:text-white cursor-pointer"
            aria-label="Close M-Pesa drawer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-5 overflow-y-auto">
          {/* Trust Callout */}
          <div className="rounded-lg bg-[var(--cta-emerald-soft)] border border-[var(--cta-emerald)] p-3.5 text-xs text-[var(--ink-primary)] flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-[var(--cta-emerald)] shrink-0 mt-0.5" />
            <span>
              {initialData.purpose === 'visit_fee'
                ? 'KES 1,000 is 100% deducted from your curtain bill. Technician brings 6 physical Turkish sample books & laser measure.'
                : `Instant official M-Pesa receipting for ${formatKes(initialData.amountKes)}.`}
            </span>
          </div>

          {state === 'IDLE' || state === 'SUBMITTING' || state === 'CANCELLED' ? (
            <div className="space-y-4">
              {state === 'CANCELLED' && (
                <div className="p-3 rounded-lg bg-[var(--status-amber-bg)] text-[var(--status-amber)] text-xs font-medium">
                  M-Pesa prompt was cancelled on your phone. Retry STK Push or use Paybill 522533 below.
                </div>
              )}
              {errorMsg && (
                <div className="p-3 rounded-lg bg-[var(--status-crimson-bg)] text-[var(--status-crimson)] text-xs font-medium">
                  {errorMsg}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                  M-Pesa Phone Number (07XX or 01XX)
                </label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm font-mono-code rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
                />
              </div>

              {initialData.purpose === 'visit_fee' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">Estate</label>
                    <input
                      type="text"
                      value={estate}
                      onChange={(e) => setEstate(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">Visit Date</label>
                    <input
                      type="date"
                      value={visitDate}
                      onChange={(e) => setVisitDate(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">Time Window</label>
                    <select
                      value={visitSlot}
                      onChange={(e) => setVisitSlot(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)]"
                    >
                      <option>09:00–12:00</option>
                      <option>12:00–15:00</option>
                      <option>15:00–18:00</option>
                    </select>
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={state === 'SUBMITTING'}
                onClick={triggerStkPush}
                className="w-full py-3.5 px-4 rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                <Smartphone className="w-4 h-4" />
                {state === 'SUBMITTING'
                  ? 'Sending Safaricom STK Push...'
                  : `Send M-Pesa Prompt (${formatKes(initialData.amountKes)})`}
              </button>

              <button
                type="button"
                onClick={() => setState('PAYBILL_FALLBACK')}
                className="w-full text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] underline cursor-pointer"
              >
                Prefer manual M-Pesa Paybill 522533?
              </button>
            </div>
          ) : null}

          {state === 'STK_SENT' && (
            <div className="space-y-5">
              <div className="rounded-xl bg-[var(--bg-linen)] border border-[var(--border-hairline)] p-5 text-center">
                <div className="w-16 h-16 mx-auto rounded-full border-2 border-[var(--cta-emerald)] flex items-center justify-center font-mono-code text-lg font-bold tabular-nums text-[var(--cta-emerald)]">
                  {countdown}s
                </div>
                <p className="mt-3 text-sm font-semibold text-[var(--ink-primary)]">
                  Check your phone — enter M-Pesa PIN on the Safaricom popup
                </p>
                <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                  Sent to <span className="font-mono-code">{phone}</span> · Amount{' '}
                  <span className="font-semibold tabular-nums">{formatKes(initialData.amountKes)}</span>
                </p>
                <button
                  type="button"
                  onClick={() => setState('PAYBILL_FALLBACK')}
                  className="mt-3 text-xs text-[var(--accent-brass-hover)] underline cursor-pointer"
                >
                  Didn&apos;t receive the M-Pesa popup? Switch to Paybill
                </button>
              </div>

              {/* Sandbox QA Controls — only displayed when Daraja is NOT in live mode */}
              {darajaMode !== 'live' && (
                <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-stone-elevated)] p-4">
                  <p className="text-[11px] font-mono-code font-semibold uppercase tracking-wider text-[var(--ink-secondary)] mb-2.5">
                    Daraja Sandbox Simulator Controls
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => simulateCallback('success')}
                      className="py-2 px-2.5 rounded text-xs font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] cursor-pointer"
                    >
                      Simulate PIN Success
                    </button>
                    <button
                      type="button"
                      onClick={() => simulateCallback('cancelled')}
                      className="py-2 px-2.5 rounded text-xs font-semibold bg-white border border-[var(--border-strong)] text-[var(--ink-primary)] cursor-pointer"
                    >
                      Simulate User Cancelled
                    </button>
                    <button
                      type="button"
                      onClick={() => simulateCallback('timeout')}
                      className="py-2 px-2.5 rounded text-xs font-semibold bg-[var(--status-amber-bg)] text-[var(--status-amber)] cursor-pointer"
                    >
                      Simulate Timeout → Paybill
                    </button>
                    <button
                      type="button"
                      onClick={() => simulateCallback('duplicate_replay')}
                      className="py-2 px-2.5 rounded text-xs font-semibold bg-[var(--ink-primary)] text-white cursor-pointer"
                    >
                      Simulate 3x Webhook Replay
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {state === 'PAYBILL_FALLBACK' && (
            <div className="space-y-4">
              {simNote && (
                <p className="text-xs bg-[var(--status-amber-bg)] text-[var(--status-amber)] p-3 rounded-lg">{simNote}</p>
              )}
              <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-linen)] p-5 space-y-3">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                  <CreditCard className="w-4 h-4 text-[var(--accent-brass-hover)]" />
                  {enableDarajaStk ? 'Lipa na M-Pesa Paybill Fallback' : 'Lipa na M-Pesa Paybill / Till'}
                </div>

                {[
                  { key: 'paybill', label: 'Business Paybill / Till No.', val: mpesaShortcode },
                  { key: 'acc', label: 'Account Number', val: accountRef },
                  { key: 'amt', label: 'Exact Amount', val: String(initialData.amountKes) },
                ].map((row) => (
                  <div
                    key={row.key}
                    className="flex items-center justify-between p-3 rounded-lg bg-[var(--bg-alabaster)] border border-[var(--border-hairline)]"
                  >
                    <div>
                      <span className="text-[11px] text-[var(--ink-muted)] block">{row.label}</span>
                      <span className="font-mono-code text-base font-bold text-[var(--ink-primary)]">{row.val}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => copyText(row.key, row.val)}
                      className="px-2.5 py-1.5 rounded text-xs font-medium bg-[var(--bg-linen)] border border-[var(--border-hairline)] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      {copiedKey === row.key ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                ))}

                <button
                  type="button"
                  onClick={verifyC2bPaybill}
                  className="w-full py-3 px-4 rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                  Verify Paybill Payment
                </button>
              </div>
            </div>
          )}

          {state === 'CONFIRMED' && confirmedInfo && (
            <div className="rounded-xl bg-[var(--bg-linen)] border border-[var(--cta-emerald)] p-6 text-center space-y-4">
              {simNote && (
                <p className="text-xs font-medium bg-[var(--cta-emerald-soft)] text-[var(--cta-emerald)] p-2.5 rounded-lg">
                  {simNote}
                </p>
              )}
              <div className="w-12 h-12 mx-auto rounded-full bg-[var(--cta-emerald)] text-white flex items-center justify-center">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <div>
                <h4 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                  Payment & Booking Confirmed
                </h4>
                <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                  Official M-Pesa Receipt:{' '}
                  <span className="font-mono-code font-bold text-[var(--ink-primary)]">
                    {confirmedInfo.mpesaReceipt}
                  </span>
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3 text-left text-xs bg-[var(--bg-alabaster)] p-3.5 rounded-lg border border-[var(--border-hairline)]">
                <div>
                  <span className="text-[var(--ink-muted)] block">Order Code</span>
                  <span className="font-mono-code font-semibold">{confirmedInfo.orderCode || '#ORD-8824'}</span>
                </div>
                <div>
                  <span className="text-[var(--ink-muted)] block">Assigned Specialist</span>
                  <span className="font-semibold">{confirmedInfo.assignedTechnician || 'Hassan Ali'}</span>
                </div>
              </div>

              {confirmedInfo.trackingToken && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigateTrack(confirmedInfo.trackingToken!);
                  }}
                  className="w-full py-3 px-4 rounded-lg text-sm font-semibold bg-[var(--ink-primary)] text-white hover:bg-[#2F2A26] cursor-pointer"
                >
                  Open Live Milestone Portal (/track/{confirmedInfo.trackingToken})
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
