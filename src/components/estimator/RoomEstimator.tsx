import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  MessageCircle,
  Minus,
  Plus,
  Ruler,
  Trash2,
} from 'lucide-react';
import { calculateRoomQuote, type ShopPricingRules, type WindowSpecInput } from '../../lib/curtain-math.ts';
import type { SourceChannel } from '../../lib/db/types.ts';
import { getFloorPriceKes } from '../../lib/order-lifecycle.ts';
import { formatKes } from '../../lib/router.ts';
import type { EnrichedFabric } from '../storefront/CollectionGrid.tsx';
import { TabularKes } from '../ui/AtelierPrimitives.tsx';

interface RoomEstimatorProps {
  fabrics: EnrichedFabric[];
  pricingRules: ShopPricingRules;
  windows: WindowSpecInput[];
  setWindows: React.Dispatch<React.SetStateAction<WindowSpecInput[]>>;
  activeWindowIdx: number;
  setActiveWindowIdx: React.Dispatch<React.SetStateAction<number>>;
  utmSource: SourceChannel;
  onOpenStkBooking: (leadData: {
    leadId: string;
    leadCode: string;
    phone: string;
    customerName: string;
    estate: string;
    estMinKes: number;
    estMaxKes: number;
  }) => void;
  /** Incrementing signal triggered when the customer chooses to decide window count during the home visit */
  undecidedCountSignal?: number;
}

const WINDOW_PRESETS = [
  { label: 'Bedroom window (180 × 240 cm)', widthCm: 180, heightCm: 240 },
  { label: 'Living balcony door (300 × 260 cm)', widthCm: 300, heightCm: 260 },
  { label: 'Dining window (220 × 240 cm)', widthCm: 220, heightCm: 240 },
  { label: 'Tall double-height (350 × 440 cm)', widthCm: 350, heightCm: 440 },
];

const FULLNESS_OPTIONS: Array<{
  val: 1.5 | 2.0 | 2.5 | 3.0;
  title: string;
  desc: string;
  popular?: boolean;
  waves: number;
  amp: number;
}> = [
  { val: 1.5, title: 'Light', desc: 'Simple, budget-friendly folds', waves: 4, amp: 8 },
  { val: 2.0, title: 'Standard', desc: 'Neat everyday look', waves: 6, amp: 12 },
  { val: 2.5, title: 'Full', desc: 'Hotel-style deep folds', popular: true, waves: 8, amp: 16 },
  { val: 3.0, title: 'Extra Full', desc: 'Rich, dramatic folds', waves: 10, amp: 20 },
];

function PleatWaveDiagram({ waves, amp, active }: { waves: number; amp: number; active: boolean }) {
  const w = 140;
  const h = 44;
  const step = w / waves;
  let d = `M 0 ${h / 2}`;
  for (let i = 0; i < waves; i++) {
    const x1 = i * step + step * 0.25;
    const xMid = i * step + step * 0.5;
    const x2 = i * step + step * 0.75;
    const xEnd = (i + 1) * step;
    d += ` Q ${x1} ${h / 2 - amp}, ${xMid} ${h / 2} Q ${x2} ${h / 2 + amp}, ${xEnd} ${h / 2}`;
  }

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-11" aria-hidden="true">
      <line x1="0" y1="6" x2={w} y2="6" stroke={active ? '#B8925A' : '#C9BFAF'} strokeWidth="2" />
      <path
        d={d}
        fill="none"
        stroke={active ? '#1C1917' : '#57514B'}
        strokeWidth="2.4"
        strokeLinecap="round"
        className="transition-all duration-300"
      />
    </svg>
  );
}

export function RoomEstimator({
  fabrics,
  pricingRules,
  windows,
  setWindows,
  activeWindowIdx,
  setActiveWindowIdx,
  utmSource,
  onOpenStkBooking,
  undecidedCountSignal = 0,
}: RoomEstimatorProps) {
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [estate, setEstate] = useState('Kilimani');
  const [notes, setNotes] = useState('');
  const [undecidedMode, setUndecidedMode] = useState(false);
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [whatsappSaved, setWhatsappSaved] = useState<{
    leadCode: string;
    whatsappUrl: string;
    assignedToName: string;
  } | null>(null);
  const bookingCardRef = useRef<HTMLDivElement>(null);
  const phoneInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (undecidedCountSignal <= 0) return;
    setUndecidedMode(true);
    setNotes((prev) =>
      prev.trim() ? prev : 'Window count not final — please measure all needed windows on site.'
    );
    bookingCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => phoneInputRef.current?.focus(), 350);
  }, [undecidedCountSignal]);

  const safeIdx = Math.min(activeWindowIdx, Math.max(0, windows.length - 1));
  const activeWin = windows[safeIdx];

  const quote = useMemo(() => calculateRoomQuote(windows, pricingRules), [windows, pricingRules]);

  const updateActiveWindow = (patch: Partial<WindowSpecInput>) => {
    setWindows((prev) => prev.map((w, idx) => (idx === safeIdx ? { ...w, ...patch } : w)));
  };

  const applyAllFullnessOrStyle = (patch: Partial<WindowSpecInput>) => {
    setWindows((prev) => prev.map((w, idx) => (idx === safeIdx ? { ...w, ...patch } : w)));
  };

  const addWindow = () => {
    if (windows.length >= 20) return;
    const base = activeWin ?? windows[0];
    const next: WindowSpecInput = {
      ...base,
      id: `win-${Date.now()}`,
      label: `Window ${windows.length + 1}`,
    };
    setWindows((prev) => [...prev, next]);
    setActiveWindowIdx(windows.length);
  };

  const duplicateWindow = () => {
    if (windows.length >= 20 || !activeWin) return;
    const copy: WindowSpecInput = {
      ...activeWin,
      id: `win-${Date.now()}`,
      label: `${activeWin.label} (Copy)`,
    };
    setWindows((prev) => [...prev, copy]);
    setActiveWindowIdx(windows.length);
  };

  const removeWindow = (idx: number) => {
    if (windows.length <= 1) return;
    setWindows((prev) => prev.filter((_, i) => i !== idx));
    setActiveWindowIdx((prev) => Math.max(0, prev >= idx ? prev - 1 : prev));
  };

  const persistLeadToLedger = async () => {
    setFormError(null);
    if (!customerPhone.trim()) {
      setFormError('Enter your Safaricom or WhatsApp number (e.g. 0712 345 678).');
      return null;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerPhone,
          customerName: customerName || 'Nairobi Client',
          estate,
          sourceChannel: utmSource,
          estimatorSnapshot: {
            windows,
            totalMainMeters: quote.totalMainMeters,
            totalSheerMeters: quote.totalSheerMeters,
          },
          estMinKes: quote.minEstimateKes,
          estMaxKes: quote.maxEstimateKes,
          windowCount: windows.length,
          maxHeightCm: Math.max(...windows.map((w) => w.heightCm), 0),
          notes,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFormError(data.error || 'Could not validate phone number.');
        return null;
      }
      return data as {
        leadCode: string;
        trackingLeadId: string;
        whatsappUrl: string;
        assignedToName: string;
      };
    } catch {
      setFormError('Network error saving quote. Please retry.');
      return null;
    } finally {
      setSubmitting(false);
    }
  };

  const handleBookVisit = async () => {
    const saved = await persistLeadToLedger();
    if (!saved) return;
    onOpenStkBooking({
      leadId: saved.trackingLeadId,
      leadCode: saved.leadCode,
      phone: customerPhone,
      customerName: customerName || 'Nairobi Client',
      estate,
      estMinKes: quote.minEstimateKes,
      estMaxKes: quote.maxEstimateKes,
    });
  };

  const handleSendWhatsApp = async () => {
    const saved = await persistLeadToLedger();
    if (!saved) return;
    setWhatsappSaved({
      leadCode: saved.leadCode,
      whatsappUrl: saved.whatsappUrl,
      assignedToName: saved.assignedToName,
    });
  };

  if (!activeWin) return null;

  const activeWindowCalc = quote.perWindow[safeIdx];
  const mainFabrics = fabrics.filter((f) => f.category === 'main_curtain' || f.category === 'blinds');

  return (
    <section id="estimator" className="py-14 lg:py-20 border-b border-[var(--border-hairline)] bg-[var(--bg-linen)] scroll-mt-16">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 pb-20 lg:pb-0">
        <div className="mb-8">
          <p className="text-xs font-medium tracking-wider uppercase text-[var(--accent-brass-hover)]">
            Step 3 of 3
          </p>
          <h2 className="mt-1 font-serif-editorial text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)]">
            Estimate Your Price &amp; Book a Measure
          </h2>
          <p className="mt-1.5 text-sm text-[var(--ink-secondary)]">
            Rough window sizes are fine — our team laser-measures every window during your visit.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* LEFT 60%: Step-by-Step Builder */}
          <div className="lg:col-span-7 space-y-6">
            {/* Step 1: Your Windows */}
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <div className="flex items-center gap-3">
                  <h3 className="text-base font-semibold text-[var(--ink-primary)]">1. Your Windows</h3>
                  <div className="inline-flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-linen)]">
                    <button
                      type="button"
                      onClick={() => removeWindow(windows.length - 1)}
                      disabled={windows.length <= 1}
                      aria-label="Decrease window count"
                      className="p-1.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:opacity-35 cursor-pointer"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <span className="px-2.5 text-xs font-semibold tabular-nums text-[var(--ink-primary)] min-w-[2rem] text-center">
                      {windows.length}
                    </span>
                    <button
                      type="button"
                      onClick={addWindow}
                      disabled={windows.length >= 20}
                      aria-label="Increase window count"
                      className="p-1.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:opacity-35 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={duplicateWindow}
                    disabled={windows.length >= 20}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-medium border border-[var(--border-hairline)] hover:bg-[var(--bg-linen)] inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    Duplicate
                  </button>
                  <button
                    type="button"
                    onClick={addWindow}
                    disabled={windows.length >= 20}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-white hover:bg-[#2F2A26] inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Window
                  </button>
                </div>
              </div>

              {/* Window Tabs */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-2 mb-4 border-b border-[var(--border-hairline)]">
                {windows.map((w, idx) => (
                  <div key={w.id} className="flex items-center shrink-0">
                    <button
                      type="button"
                      onClick={() => setActiveWindowIdx(idx)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        idx === safeIdx
                          ? 'bg-[var(--ink-primary)] text-white'
                          : 'bg-[var(--bg-linen)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      {idx + 1}. {w.label}
                    </button>
                    {windows.length > 1 && idx === safeIdx && (
                      <button
                        type="button"
                        onClick={() => removeWindow(idx)}
                        aria-label={`Remove ${w.label}`}
                        className="ml-1 p-1 rounded text-[var(--status-crimson)] hover:bg-[var(--status-crimson-bg)] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {/* Active Window Controls */}
              <div className="space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                      Room Name
                    </label>
                    <input
                      type="text"
                      value={activeWin.label}
                      onChange={(e) => updateActiveWindow({ label: e.target.value })}
                      className="w-full px-3 py-2 text-sm rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                      Common Window Size
                    </label>
                    <select
                      value=""
                      onChange={(e) => {
                        const preset = WINDOW_PRESETS.find((p) => p.label === e.target.value);
                        if (preset) updateActiveWindow({ widthCm: preset.widthCm, heightCm: preset.heightCm });
                      }}
                      className="w-full px-3 py-2 text-sm rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
                    >
                      <option value="">Pick a typical size...</option>
                      {WINDOW_PRESETS.map((p) => (
                        <option key={p.label} value={p.label}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Fabric Selector */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-medium text-[var(--ink-secondary)]">Curtain Fabric</label>
                    <span className="text-[11px] text-[var(--ink-muted)]">
                      {activeWindowCalc?.calculationMode === 'wide_horizontal'
                        ? 'Extra-wide fabric · fewer seams'
                        : 'Standard panel width'}
                    </span>
                  </div>
                  <select
                    value={activeWin.fabricId}
                    onChange={(e) => {
                      const fab = fabrics.find((f) => f.id === e.target.value);
                      if (fab) {
                        updateActiveWindow({
                          fabricId: fab.id,
                          fabricSku: fab.sku,
                          rollWidthCm: fab.rollWidthCm,
                          retailPriceKes: fab.retailPriceKes,
                        });
                      }
                    }}
                    className="w-full px-3 py-2.5 text-sm rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
                  >
                    {mainFabrics.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name} — {formatKes(f.retailPriceKes)}/m
                      </option>
                    ))}
                  </select>
                </div>

                {/* Width & Height Precision Sliders */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                  <div className="p-3.5 rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)]">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-medium text-[var(--ink-secondary)]">Window Width</span>
                      <span className="font-mono-code text-sm font-semibold tabular-nums">
                        {activeWin.widthCm} cm ({(activeWin.widthCm / 100).toFixed(1)}m)
                      </span>
                    </div>
                    <input
                      type="range"
                      min={100}
                      max={600}
                      step={10}
                      value={activeWin.widthCm}
                      onChange={(e) => updateActiveWindow({ widthCm: Number(e.target.value) })}
                      aria-label="Window Width in centimeters"
                      className="w-full atelier-slider"
                    />
                    <div className="mt-2 flex items-center justify-between text-xs">
                      <button
                        type="button"
                        onClick={() => updateActiveWindow({ widthCm: Math.max(100, activeWin.widthCm - 10) })}
                        className="px-2.5 py-1 rounded bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] font-mono-code cursor-pointer"
                      >
                        -10cm
                      </button>
                      <button
                        type="button"
                        onClick={() => updateActiveWindow({ widthCm: Math.min(600, activeWin.widthCm + 10) })}
                        className="px-2.5 py-1 rounded bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] font-mono-code cursor-pointer"
                      >
                        +10cm
                      </button>
                    </div>
                  </div>

                  <div className="p-3.5 rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)]">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-medium text-[var(--ink-secondary)]">Curtain Height</span>
                      <span className="font-mono-code text-sm font-semibold tabular-nums">
                        {activeWin.heightCm} cm ({(activeWin.heightCm / 100).toFixed(1)}m)
                      </span>
                    </div>
                    <input
                      type="range"
                      min={120}
                      max={550}
                      step={10}
                      value={activeWin.heightCm}
                      onChange={(e) => updateActiveWindow({ heightCm: Number(e.target.value) })}
                      aria-label="Window Drop Height in centimeters"
                      className="w-full atelier-slider"
                    />
                    <div className="mt-2 flex items-center justify-between text-xs">
                      <button
                        type="button"
                        onClick={() => updateActiveWindow({ heightCm: Math.max(120, activeWin.heightCm - 10) })}
                        className="px-2.5 py-1 rounded bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] font-mono-code cursor-pointer"
                      >
                        -10cm
                      </button>
                      <button
                        type="button"
                        onClick={() => updateActiveWindow({ heightCm: Math.min(550, activeWin.heightCm + 10) })}
                        className="px-2.5 py-1 rounded bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] font-mono-code cursor-pointer"
                      >
                        +10cm
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Architectural Escalation Alert Banner */}
              {quote.escalateToCustom && (
                <div className="mt-5 rounded-lg border border-[var(--accent-brass)] bg-[var(--accent-brass-soft)] p-4 flex items-start gap-3">
                  <AlertCircle className="w-5 h-5 text-[var(--accent-brass-hover)] shrink-0 mt-0.5" />
                  <div className="text-xs leading-relaxed">
                    <p className="font-semibold text-[var(--ink-primary)]">
                      Tall / Large Project — Custom Quote Recommended
                    </p>
                    <p className="mt-0.5 text-[var(--ink-secondary)]">
                      {quote.escalationReason}. Book a free-credited home visit so our team can confirm exact height, rails, and final price.
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Step 2: Fold Fullness */}
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-5 sm:p-6">
              <div className="flex items-baseline justify-between mb-4">
                <h3 className="text-base font-semibold text-[var(--ink-primary)]">2. How Full Do You Want the Folds?</h3>
                <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                  Uses ~{activeWindowCalc?.mainMeters.toFixed(1)}m fabric
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {FULLNESS_OPTIONS.map((opt) => {
                  const selected = activeWin.fullness === opt.val;
                  return (
                    <button
                      key={opt.val}
                      type="button"
                      onClick={() => applyAllFullnessOrStyle({ fullness: opt.val })}
                      className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                        selected
                          ? 'bg-[var(--bg-linen)] border-[var(--accent-brass)] ring-1 ring-[var(--accent-brass)]'
                          : 'bg-[var(--bg-alabaster)] border-[var(--border-hairline)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <PleatWaveDiagram waves={opt.waves} amp={opt.amp} active={selected} />
                      <div className="mt-2 flex items-center justify-between gap-1">
                        <span className="font-mono-code text-xs font-bold text-[var(--ink-primary)]">
                          {opt.val.toFixed(1)}x
                        </span>
                        {opt.popular && (
                          <span className="text-[10px] font-semibold text-[var(--accent-brass-hover)]">Popular</span>
                        )}
                      </div>
                      <p className="text-xs font-semibold text-[var(--ink-primary)] mt-0.5">{opt.title}</p>
                      <p className="text-[11px] text-[var(--ink-muted)] leading-snug mt-0.5">{opt.desc}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Step 3: Add-Ons & Hanging Style */}
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-5 sm:p-6 space-y-5">
              <h3 className="text-base font-semibold text-[var(--ink-primary)]">3. Add-Ons &amp; Hanging Style</h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => updateActiveWindow({ includeSheer: !activeWin.includeSheer })}
                  className={`p-4 rounded-xl border text-left flex items-start justify-between gap-3 transition-colors cursor-pointer ${
                    activeWin.includeSheer
                      ? 'bg-[var(--cta-emerald-soft)] border-[var(--cta-emerald)]'
                      : 'bg-[var(--bg-linen)] border-[var(--border-hairline)]'
                  }`}
                >
                  <div>
                    <p className="text-sm font-semibold text-[var(--ink-primary)]">Daytime Sheer Layer</p>
                    <p className="text-xs text-[var(--ink-secondary)] mt-0.5">
                      Soft daylight with privacy (+KES {pricingRules.sheerPricePerM}/m)
                    </p>
                  </div>
                  <span className="font-mono-code text-xs font-semibold text-[var(--cta-emerald)]">
                    {activeWin.includeSheer ? 'ON' : 'OFF'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => updateActiveWindow({ includeBlackoutLining: !activeWin.includeBlackoutLining })}
                  className={`p-4 rounded-xl border text-left flex items-start justify-between gap-3 transition-colors cursor-pointer ${
                    activeWin.includeBlackoutLining
                      ? 'bg-[var(--cta-emerald-soft)] border-[var(--cta-emerald)]'
                      : 'bg-[var(--bg-linen)] border-[var(--border-hairline)]'
                  }`}
                >
                  <div>
                    <p className="text-sm font-semibold text-[var(--ink-primary)]">Extra Blackout Lining</p>
                    <p className="text-xs text-[var(--ink-secondary)] mt-0.5">
                      Blocks morning sun &amp; heat (+KES {pricingRules.blackoutLiningPerM}/m)
                    </p>
                  </div>
                  <span className="font-mono-code text-xs font-semibold text-[var(--cta-emerald)]">
                    {activeWin.includeBlackoutLining ? 'ON' : 'OFF'}
                  </span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5">Top Style</label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {[
                      { id: 'eyelet', label: 'Eyelets' },
                      { id: 'ripple_wave', label: 'Wave Fold' },
                      { id: 'french_pleat', label: 'Pinch Pleat' },
                    ].map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => updateActiveWindow({ pleatStyle: st.id as WindowSpecInput['pleatStyle'] })}
                        className={`py-2 px-2 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                          activeWin.pleatStyle === st.id
                            ? 'bg-[var(--ink-primary)] text-white border-[var(--ink-primary)]'
                            : 'bg-[var(--bg-linen)] text-[var(--ink-secondary)] border-[var(--border-hairline)]'
                        }`}
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5">
                    Rod or Track
                  </label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {[
                      { id: 'double_rod', label: 'Double Rod' },
                      { id: 'ceiling_track', label: 'Ceiling Track' },
                      { id: 'motorized_rail', label: 'Motorized' },
                    ].map((hw) => (
                      <button
                        key={hw.id}
                        type="button"
                        onClick={() => updateActiveWindow({ hardwareType: hw.id as WindowSpecInput['hardwareType'] })}
                        className={`py-2 px-2 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                          activeWin.hardwareType === hw.id
                            ? 'bg-[var(--ink-primary)] text-white border-[var(--ink-primary)]'
                            : 'bg-[var(--bg-linen)] text-[var(--ink-secondary)] border-[var(--border-hairline)]'
                        }`}
                      >
                        {hw.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT 40%: Sticky Price Summary & Booking Card */}
          <div
            ref={bookingCardRef}
            className={`lg:col-span-5 lg:sticky lg:top-24 rounded-xl border bg-[var(--bg-alabaster)] p-6 shadow-[var(--shadow-ambient)] ${
              undecidedMode ? 'border-[var(--cta-emerald)] ring-1 ring-[var(--cta-emerald)]' : 'border-[var(--border-strong)]'
            }`}
          >
            {undecidedMode && (
              <div className="mb-4 rounded-lg bg-[var(--cta-emerald-soft)] border border-[var(--cta-emerald)]/40 px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs">
                <p className="text-[var(--ink-primary)] leading-snug">
                  <span className="font-semibold text-[var(--cta-emerald)]">No window count needed.</span>{' '}
                  Enter your phone below to book a KES 1,000 visit — we bring swatches and measure everything on site.
                </p>
                <button
                  type="button"
                  onClick={() => setUndecidedMode(false)}
                  className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)] shrink-0 cursor-pointer"
                  aria-label="Dismiss note"
                >
                  ×
                </button>
              </div>
            )}

            <div className="flex items-center justify-between text-xs text-[var(--ink-muted)]">
              <span>{undecidedMode ? 'Sample Estimate (confirmed on site)' : 'Estimated Total'}</span>
              <span className="tabular-nums">
                {windows.length} window{windows.length > 1 ? 's' : ''} · {quote.totalMainMeters.toFixed(1)}m fabric
              </span>
            </div>

            <div className="mt-2 flex flex-wrap items-baseline gap-2">
              <TabularKes
                value={quote.minEstimateKes}
                className="font-serif-editorial text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)]"
              />
              <span className="text-xl font-serif-editorial text-[var(--ink-muted)]">–</span>
              <TabularKes
                value={quote.maxEstimateKes}
                prefix=""
                className="font-serif-editorial text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)]"
              />
            </div>

            <p className="mt-1 text-xs text-[var(--cta-emerald)] font-medium">
              Includes tailoring &amp; Nairobi fitting · KES 1,000 visit fee 100% credited to your bill
            </p>

            {/* Live Pleat & Drop Summary Card */}
            {(() => {
              const selectedFab = fabrics.find((f) => f.id === activeWin.fabricId);
              const floorPerM = selectedFab
                ? getFloorPriceKes(selectedFab.retailPriceKes, selectedFab.wholesaleTiers?.tier1_1_4)
                : 0;
              const pleatLabel = activeWin.pleatStyle === 'french_pleat'
                ? 'Pinch Pleat'
                : activeWin.pleatStyle === 'ripple_wave'
                  ? 'Wave Fold'
                  : 'Eyelet';
              return (
                <div className="mt-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-3 text-xs space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--ink-primary)]">
                      {activeWin.label}: {activeWin.widthCm} × {activeWin.heightCm} cm
                    </span>
                    <span className="font-mono-code text-[var(--ink-secondary)] tabular-nums">
                      {activeWin.fullness.toFixed(1)}x {pleatLabel}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--ink-secondary)] tabular-nums">
                    Main: {activeWindowCalc?.mainMeters.toFixed(1)}m
                    {activeWin.includeSheer ? ` · Sheer: ${activeWindowCalc?.sheerMeters.toFixed(1)}m` : ''}
                    {activeWin.includeBlackoutLining ? ' · Blackout lining' : ''}
                  </p>
                  {selectedFab && floorPerM > 0 && (
                    <p className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                      Rate {formatKes(selectedFab.retailPriceKes)}/m · Shop floor {formatKes(floorPerM)}/m (lower discounts require owner approval)
                    </p>
                  )}
                </div>
              );
            })()}

            {/* Collapsible Price Breakdown */}
            <div className="mt-4 border-t border-b border-[var(--border-hairline)] py-3">
              <button
                type="button"
                onClick={() => setShowBreakdown((v) => !v)}
                className="w-full flex items-center justify-between text-xs font-semibold text-[var(--ink-primary)] cursor-pointer"
              >
                <span>See price breakdown</span>
                {showBreakdown ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>

              {showBreakdown && (
                <div className="mt-3 space-y-2.5 text-xs">
                  {quote.perWindow.map((pw, i) => (
                    <div key={pw.windowId} className="p-2.5 rounded bg-[var(--bg-linen)] space-y-1">
                      <div className="flex justify-between font-semibold text-[var(--ink-primary)]">
                        <span>
                          {i + 1}. {pw.label} ({pw.mainMeters}m)
                        </span>
                        <span className="tabular-nums">{formatKes(pw.exactSubtotal)}</span>
                      </div>
                      <div className="flex justify-between text-[var(--ink-secondary)]">
                        <span>Curtain Fabric</span>
                        <span className="tabular-nums">{formatKes(pw.breakdown.mainFabricCost)}</span>
                      </div>
                      {pw.breakdown.sheerCost > 0 && (
                        <div className="flex justify-between text-[var(--ink-secondary)]">
                          <span>Daytime Sheer ({pw.sheerMeters}m)</span>
                          <span className="tabular-nums">{formatKes(pw.breakdown.sheerCost)}</span>
                        </div>
                      )}
                      {pw.breakdown.liningCost > 0 && (
                        <div className="flex justify-between text-[var(--ink-secondary)]">
                          <span>Blackout Lining</span>
                          <span className="tabular-nums">{formatKes(pw.breakdown.liningCost)}</span>
                        </div>
                      )}
                      <div className="flex justify-between text-[var(--ink-secondary)]">
                        <span>Track / Rod &amp; Tailoring</span>
                        <span className="tabular-nums">
                          {formatKes(pw.breakdown.hardwareCost + pw.breakdown.tailoringCost)}
                        </span>
                      </div>
                    </div>
                  ))}
                  <div className="flex justify-between pt-1 font-bold text-[var(--ink-primary)]">
                    <span>Estimated Subtotal</span>
                    <span className="tabular-nums">{formatKes(quote.exactTotal)}</span>
                  </div>
                </div>
              )}
            </div>

            {/* Inline Lead Capture */}
            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-[var(--ink-secondary)] mb-1">Your Name</label>
                  <input
                    type="text"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="e.g. Amina Hassan"
                    className="w-full px-3 py-2 text-sm rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[var(--ink-secondary)] mb-1">
                    Safaricom / WhatsApp *
                  </label>
                  <input
                    ref={phoneInputRef}
                    type="tel"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="0712 345 678"
                    className="w-full px-3 py-2 text-sm rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none font-mono-code"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-[var(--ink-secondary)] mb-1">
                    Estate / Area
                  </label>
                  <select
                    value={estate}
                    onChange={(e) => setEstate(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
                  >
                    {['Kilimani', 'Kileleshwa', 'Westlands', 'Runda', 'Karen', 'South C', 'Eastleigh', 'Lavington', 'Diaspora / Other'].map(
                      (e) => (
                        <option key={e} value={e}>
                          {e}
                        </option>
                      )
                    )}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[var(--ink-secondary)] mb-1">
                    Move-in / Notes
                  </label>
                  <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="e.g. Moving Friday, Airbnb"
                    className="w-full px-3 py-2 text-sm rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
                  />
                </div>
              </div>
            </div>

            {formError && (
              <p className="mt-3 text-xs font-medium text-[var(--status-crimson)] bg-[var(--status-crimson-bg)] px-3 py-2 rounded-lg">
                {formError}
              </p>
            )}

            {/* Dual Conversion CTAs */}
            <div className="mt-5 space-y-2.5">
              <button
                type="button"
                disabled={submitting}
                onClick={handleBookVisit}
                className="w-full py-3.5 px-4 rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] transition-colors inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
              >
                <Ruler className="w-4 h-4" />
                {submitting ? 'Saving Quote...' : 'Book KES 1,000 Home Measure'}
              </button>

              <button
                type="button"
                disabled={submitting}
                onClick={handleSendWhatsApp}
                className="w-full py-3 px-4 rounded-lg text-sm font-semibold border border-[var(--cta-emerald)] text-[var(--cta-emerald)] hover:bg-[var(--cta-emerald-soft)] transition-colors inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
              >
                <MessageCircle className="w-4 h-4" />
                Send Quote to WhatsApp
              </button>
            </div>

            {/* Pre-WhatsApp Persisted Lead Confirmation Toast */}
            {whatsappSaved && (
              <div className="mt-4 p-3.5 rounded-lg bg-[var(--cta-emerald-soft)] border border-[var(--cta-emerald)] text-xs space-y-2">
                <div className="flex items-center gap-1.5 font-semibold text-[var(--cta-emerald)]">
                  <CheckCircle2 className="w-4 h-4" />
                  Quote {whatsappSaved.leadCode} saved. Opening WhatsApp...
                </div>
                <p className="text-[var(--ink-secondary)]">
                  Your price is saved so our team can confirm fabric stock and reply within 15 minutes.
                </p>
                <a
                  href={whatsappSaved.whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-semibold text-[var(--cta-emerald)] underline"
                >
                  Open WhatsApp Chat →
                </a>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Mobile Sticky Bottom Price Dock */}
      <div className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[var(--border-strong)] bg-[var(--glass-alabaster)] backdrop-blur-md px-4 py-2.5 flex items-center justify-between gap-3 shadow-[var(--shadow-drawer)]">
        <div>
          <span className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] block">
            {windows.length} window{windows.length > 1 ? 's' : ''} estimated
          </span>
          <span className="text-sm font-bold tabular-nums text-[var(--ink-primary)]">
            {formatKes(quote.minEstimateKes)}–{quote.maxEstimateKes.toLocaleString()}
          </span>
        </div>
        <button
          type="button"
          onClick={handleBookVisit}
          className="px-4 py-2.5 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white whitespace-nowrap shrink-0 cursor-pointer"
        >
          Book Measure
        </button>
      </div>
    </section>
  );
}
