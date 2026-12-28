import React, { useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, ChevronRight, Moon, MoveHorizontal, Sun } from 'lucide-react';
import { buildResponsiveSrcSet } from '../../lib/media/photo-standards.ts';

interface DayNightHeroSliderProps {
  onStartEstimator: () => void;
  onSeeHomes: () => void;
  onBrowseCollection?: () => void;
  onSelectPackages?: () => void;
  /** Optional real showroom photograph URL (replaces the 3-step card preview when uploaded) */
  heroImageUrl?: string;
  heroImageAlt?: string;
}

const ORDER_STEPS = [
  {
    num: '01',
    title: 'Start with 1 window or a home size',
    detail: 'Single window, 1BR–3BR, villa, office, or custom count',
    target: 'packages',
  },
  {
    num: '02',
    title: 'Choose your curtain style',
    detail: 'Blackout, Velvet, Daytime Sheer, Linen, or Blinds',
    target: 'collection',
  },
  {
    num: '03',
    title: 'See your price & book a measure',
    detail: 'KES 1,000 visit fee — 100% credited to your order',
    target: 'estimator',
  },
];

export function DayNightHeroSlider({
  onStartEstimator,
  onSeeHomes,
  onBrowseCollection,
  onSelectPackages,
  heroImageUrl,
  heroImageAlt = 'Custom curtains installed in a Nairobi home',
}: DayNightHeroSliderProps) {
  const [panelTab, setPanelTab] = useState<'steps' | 'reveal'>('steps');
  const [splitPct, setSplitPct] = useState(52);
  const revealRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const updateSplitFromClientX = (clientX: number) => {
    const rect = revealRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const raw = ((clientX - rect.left) / rect.width) * 100;
    setSplitPct(Math.max(8, Math.min(92, Math.round(raw))));
  };

  const scrollToSection = (id: string) => {
    if (id === 'packages' && onSelectPackages) {
      onSelectPackages();
      return;
    }
    if (id === 'collection' && onBrowseCollection) {
      onBrowseCollection();
      return;
    }
    if (id === 'estimator') {
      onStartEstimator();
      return;
    }
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <section className="border-b border-[var(--border-hairline)] bg-[var(--bg-alabaster)]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 lg:py-16 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
        {/* Left: Clear value proposition, price anchor, one primary CTA */}
        <div className="lg:col-span-7 flex flex-col justify-center">
          <p className="text-xs font-medium tracking-wider uppercase text-[var(--accent-brass-hover)]">
            Nairobi Custom Curtains &amp; Sheers
          </p>
          <h1
            className="mt-3 font-serif-editorial font-semibold text-[var(--ink-primary)] tracking-tight"
            style={{ fontSize: 'clamp(2.25rem, 4.3vw, 3.85rem)', lineHeight: 1.07 }}
          >
            Custom curtains, measured &amp; hung in 48 hours.
          </h1>
          <p className="mt-4 text-base sm:text-lg text-[var(--ink-secondary)] max-w-xl leading-relaxed">
            Pick your home size, choose your fabric, and see your real price right now. Book a KES 1,000 home measure with fabric swatches — 100% deducted from your final bill.
          </p>

          <p className="mt-4 text-sm font-semibold text-[var(--ink-primary)] tabular-nums">
            Complete 1-bedroom packages from KES 18,000{' '}
            <span className="font-normal text-[var(--ink-muted)]">· Tailoring &amp; installation included</span>
          </p>

          <div className="mt-7 flex flex-wrap items-center gap-3.5">
            <button
              type="button"
              onClick={onStartEstimator}
              className="px-6 py-3.5 rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] transition-colors inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              Get Instant Price
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('collection')}
              className="px-5 py-3.5 rounded-lg text-sm font-medium border border-[var(--border-strong)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)] transition-colors inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              Browse Curtains
            </button>
          </div>

          <div className="mt-8 pt-6 border-t border-[var(--border-hairline)] grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs text-[var(--ink-secondary)]">
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-[var(--cta-emerald)] shrink-0 mt-0.5" />
              <span>420+ Nairobi homes installed</span>
            </div>
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-[var(--cta-emerald)] shrink-0 mt-0.5" />
              <span>Free tailoring &amp; fitting</span>
            </div>
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-[var(--cta-emerald)] shrink-0 mt-0.5" />
              <span>Official M-Pesa Paybill 522533</span>
            </div>
          </div>
        </div>

        {/* Right: Real showroom photo slot OR toggleable 3-step guide + Day/Night reveal */}
        <div className="lg:col-span-5">
          {heroImageUrl ? (() => {
            const heroResp = buildResponsiveSrcSet(heroImageUrl, 'hero4x3');
            return (
            <div className="relative rounded-xl overflow-hidden border border-[var(--border-hairline)] bg-[var(--bg-linen)] shadow-[var(--shadow-ambient)] aspect-[4/3]">
              <img
                src={heroResp.src}
                srcSet={heroResp.srcSet}
                sizes={heroResp.sizes}
                alt={heroImageAlt}
                fetchPriority="high"
                decoding="async"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#161412]/80 to-transparent p-5 text-[var(--ink-on-dark)]">
                <p className="text-xs font-medium text-[var(--accent-brass)]">Real Nairobi Installation</p>
                <div className="mt-1 flex items-center justify-between gap-3">
                  <span className="font-serif-editorial text-xl font-semibold">Measured &amp; fitted in 48 hrs</span>
                  <button
                    type="button"
                    onClick={onSeeHomes}
                    className="text-xs font-semibold underline underline-offset-4 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    See homes
                  </button>
                </div>
              </div>
            </div>
            );
          })() : (
            <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-linen)] p-5 sm:p-6 shadow-[var(--shadow-ambient)]">
              <div
                className="flex items-center gap-1 p-1 mb-4 rounded-lg bg-[var(--bg-stone-elevated)] border border-[var(--border-hairline)]"
                role="tablist"
                aria-label="Hero showcase mode"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={panelTab === 'steps'}
                  onClick={() => setPanelTab('steps')}
                  className={`flex-1 py-2 px-2.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    panelTab === 'steps'
                      ? 'bg-[var(--ink-primary)] text-white shadow-xs'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  How Ordering Works
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={panelTab === 'reveal'}
                  onClick={() => setPanelTab('reveal')}
                  className={`flex-1 py-2 px-2.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    panelTab === 'reveal'
                      ? 'bg-[var(--ink-primary)] text-white shadow-xs'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  Daylight / Blackout Reveal
                </button>
              </div>

              {panelTab === 'steps' ? (
                <>
                  <div className="flex items-baseline justify-between gap-3 pb-3 border-b border-[var(--border-hairline)]">
                    <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                      How ordering works
                    </h2>
                    <span className="text-xs text-[var(--ink-muted)] whitespace-nowrap">3 simple steps</span>
                  </div>

                  <div className="divide-y divide-[var(--border-hairline)]">
                    {ORDER_STEPS.map((step) => (
                      <button
                        key={step.num}
                        type="button"
                        onClick={() => scrollToSection(step.target)}
                        className="w-full py-3.5 flex items-center gap-4 text-left group cursor-pointer"
                      >
                        <span className="font-mono-code text-xs font-bold text-[var(--accent-brass-hover)] w-7 shrink-0 tabular-nums">
                          {step.num}
                        </span>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold text-[var(--ink-primary)] group-hover:text-[var(--cta-emerald)] transition-colors">
                            {step.title}
                          </p>
                          <p className="text-xs text-[var(--ink-secondary)] mt-0.5 leading-snug">{step.detail}</p>
                        </div>
                        <ChevronRight className="w-4 h-4 text-[var(--ink-muted)] group-hover:text-[var(--ink-primary)] shrink-0 transition-transform group-hover:translate-x-0.5" />
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--ink-primary)]">
                      <Sun className="w-3.5 h-3.5 text-[var(--accent-brass-hover)]" />
                      Sheer Daylight
                    </span>
                    <span className="font-mono-code text-[11px] text-[var(--ink-muted)] tabular-nums">
                      Drag handle · {splitPct}%
                    </span>
                    <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--ink-primary)]">
                      <Moon className="w-3.5 h-3.5 text-[var(--ink-secondary)]" />
                      100% Blackout
                    </span>
                  </div>

                  <div
                    ref={revealRef}
                    className="relative h-60 rounded-lg overflow-hidden border border-[var(--border-strong)] select-none touch-none cursor-ew-resize"
                    onPointerDown={(e) => {
                      draggingRef.current = true;
                      e.currentTarget.setPointerCapture(e.pointerId);
                      updateSplitFromClientX(e.clientX);
                    }}
                    onPointerMove={(e) => {
                      if (draggingRef.current) updateSplitFromClientX(e.clientX);
                    }}
                    onPointerUp={() => {
                      draggingRef.current = false;
                    }}
                    onPointerCancel={() => {
                      draggingRef.current = false;
                    }}
                  >
                    {/* Base Layer: 100% Blackout Night Privacy */}
                    <div
                      className="absolute inset-0 flex flex-col justify-between p-4"
                      style={{
                        background:
                          'repeating-linear-gradient(90deg, #1A1513 0px, #2A221E 14px, #15110F 28px)',
                      }}
                    >
                      <div className="flex justify-end">
                        <span className="px-2 py-1 rounded bg-black/50 text-[10px] font-mono-code uppercase tracking-wider text-[var(--accent-brass)] border border-[var(--accent-brass)]/40">
                          0% Light Bleed
                        </span>
                      </div>
                      <div className="text-right text-[var(--ink-on-dark)]">
                        <p className="font-serif-editorial text-lg font-semibold leading-tight">Midnight Velvet Blackout</p>
                        <p className="text-[11px] text-[var(--ink-on-dark-muted)]">Thermal acoustic drape · 100% privacy</p>
                      </div>
                    </div>

                    {/* Top Clipped Layer: Daytime Sheer Filtering */}
                    <div
                      className="absolute inset-0 flex flex-col justify-between p-4"
                      style={{
                        clipPath: `inset(0 ${100 - splitPct}% 0 0)`,
                        background:
                          'repeating-linear-gradient(90deg, #FBF8F3 0px, #EEE7DA 12px, #F6F2EA 24px)',
                      }}
                    >
                      <div className="flex justify-start">
                        <span className="px-2 py-1 rounded bg-white/80 text-[10px] font-mono-code uppercase tracking-wider text-[var(--ink-primary)] border border-[var(--border-strong)]">
                          Soft Filtered Glow
                        </span>
                      </div>
                      <div className="text-left text-[var(--ink-primary)]">
                        <p className="font-serif-editorial text-lg font-semibold leading-tight">Ottoman Silk Voile Sheer</p>
                        <p className="text-[11px] text-[var(--ink-secondary)]">Daytime privacy · UV softened light</p>
                      </div>
                    </div>

                    {/* Brass Split-Reveal Handle */}
                    <div
                      className="absolute inset-y-0 w-0.5 bg-[var(--accent-brass)] shadow-md pointer-events-none"
                      style={{ left: `${splitPct}%` }}
                    >
                      <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-9 h-9 rounded-full bg-[var(--bg-espresso-dark)] border-2 border-[var(--accent-brass)] text-[var(--accent-brass)] flex items-center justify-center shadow-lg">
                        <MoveHorizontal className="w-4 h-4" />
                      </div>
                    </div>
                  </div>

                  <label className="sr-only" htmlFor="hero-day-night-range">
                    Adjust daylight sheer vs blackout curtain split
                  </label>
                  <input
                    id="hero-day-night-range"
                    type="range"
                    min={8}
                    max={92}
                    value={splitPct}
                    onChange={(e) => setSplitPct(Number(e.target.value))}
                    className="w-full accent-[#B8925A] cursor-pointer"
                  />
                </div>
              )}

              <div className="mt-4 pt-3 border-t border-[var(--border-hairline)] flex items-center justify-between gap-3 text-xs">
                <span className="text-[var(--ink-secondary)]">Want inspiration first?</span>
                <button
                  type="button"
                  onClick={onSeeHomes}
                  className="font-semibold text-[var(--cta-emerald)] hover:underline whitespace-nowrap cursor-pointer"
                >
                  See installed homes →
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
