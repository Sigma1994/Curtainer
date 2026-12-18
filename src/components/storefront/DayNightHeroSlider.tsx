import React, { useCallback, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, Moon, Sun } from 'lucide-react';

interface DayNightHeroSliderProps {
  onStartEstimator: () => void;
  onSeeHomes: () => void;
}

export function DayNightHeroSlider({ onStartEstimator, onSeeHomes }: DayNightHeroSliderProps) {
  const [splitPercent, setSplitPercent] = useState(52);
  const containerRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);

  const updateFromClientX = useCallback((clientX: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplitPercent(Math.max(6, Math.min(94, Math.round(pct))));
  }, []);

  return (
    <section className="border-b border-[var(--border-hairline)] bg-[var(--bg-alabaster)]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 lg:py-16 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-stretch">
        {/* Left Editorial Column */}
        <div className="lg:col-span-6 flex flex-col justify-center">
          <p className="text-xs font-medium tracking-wider uppercase text-[var(--accent-brass-hover)]">
            Turkish Mill Direct · Laser Measured · 48hr Tailoring
          </p>
          <h1
            className="mt-4 font-serif-editorial font-semibold text-[var(--ink-primary)] tracking-tight"
            style={{ fontSize: 'clamp(2.25rem, 4.4vw, 4rem)', lineHeight: 1.06 }}
          >
            Architectural Drapery, Tailored for Nairobi Living.
          </h1>
          <p className="mt-5 text-base sm:text-lg text-[var(--ink-secondary)] max-w-xl leading-relaxed">
            Calculate genuine 280cm Turkish drapery in 45 seconds, inspect phone-torch blackout tests, and book laser home measurements with 100% receipted M-Pesa protection.
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-3.5">
            <button
              type="button"
              onClick={onStartEstimator}
              className="px-6 py-3.5 rounded-lg text-sm font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] transition-colors inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              Calculate Your Curtains (45s)
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onSeeHomes}
              className="px-5 py-3.5 rounded-lg text-sm font-medium border border-[var(--border-strong)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)] transition-colors inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              See Nairobi Homes
            </button>
          </div>

          <div className="mt-9 pt-6 border-t border-[var(--border-hairline)] grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs text-[var(--ink-secondary)]">
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-[var(--cta-emerald)] shrink-0 mt-0.5" />
              <span>420+ Kilimani, Karen & Runda residences</span>
            </div>
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-[var(--cta-emerald)] shrink-0 mt-0.5" />
              <span>100% phone-torch verified blackout</span>
            </div>
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-[var(--cta-emerald)] shrink-0 mt-0.5" />
              <span>Official Paybill 522533 receipting</span>
            </div>
          </div>
        </div>

        {/* Right Interactive Day/Night Curtain Reveal */}
        <div className="lg:col-span-6 flex flex-col">
          <div
            ref={containerRef}
            onPointerDown={(e) => {
              draggingRef.current = true;
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              updateFromClientX(e.clientX);
            }}
            onPointerMove={(e) => {
              if (draggingRef.current) updateFromClientX(e.clientX);
            }}
            onPointerUp={() => {
              draggingRef.current = false;
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') setSplitPercent((p) => Math.max(6, p - 5));
              if (e.key === 'ArrowRight') setSplitPercent((p) => Math.min(94, p + 5));
            }}
            role="slider"
            tabIndex={0}
            aria-valuemin={6}
            aria-valuemax={94}
            aria-valuenow={splitPercent}
            aria-label="Drag to compare daylight sheer vs blackout night drape"
            className="relative flex-1 min-h-[340px] sm:min-h-[430px] rounded-xl overflow-hidden border border-[var(--border-hairline)] shadow-[var(--shadow-ambient)] cursor-ew-resize select-none touch-none focus-visible:outline-2 focus-visible:outline-[var(--accent-brass)]"
          >
            {/* Base Layer: Daylight Sheer (Kilimani Sunlit Horizon) */}
            <svg viewBox="0 0 800 620" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 w-full h-full">
              <defs>
                <linearGradient id="daySky" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#DCEAF2" />
                  <stop offset="55%" stopColor="#FAF3E6" />
                  <stop offset="100%" stopColor="#E1E5D5" />
                </linearGradient>
                <linearGradient id="dayFloor" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#E0D2BE" />
                  <stop offset="100%" stopColor="#C8B49B" />
                </linearGradient>
              </defs>
              <rect width="800" height="620" fill="#F2EDE3" />
              <rect x="64" y="42" width="672" height="450" fill="url(#daySky)" stroke="#3B352E" strokeWidth="4" />
              <line x1="400" y1="42" x2="400" y2="492" stroke="#3B352E" strokeWidth="3" />
              <path d="M68 425 Q220 355 410 400 T732 380 L732 490 L68 490 Z" fill="#9EB08D" fillOpacity="0.45" />
              {/* Sunlight shafts */}
              <polygon points="150,492 520,492 670,620 20,620" fill="#FFF9E8" fillOpacity="0.52" />
              <rect x="0" y="492" width="800" height="128" fill="url(#dayFloor)" />
              {/* Translucent Ottoman Sheer Folds */}
              <rect x="64" y="42" width="672" height="450" fill="#FAF7F0" fillOpacity="0.58" />
              {Array.from({ length: 18 }).map((_, i) => (
                <rect
                  key={i}
                  x={68 + i * 38}
                  y="42"
                  width="16"
                  height="450"
                  fill="#FFFFFF"
                  fillOpacity="0.42"
                />
              ))}
              {/* Brass Track */}
              <rect x="44" y="34" width="712" height="10" rx="5" fill="#B8925A" />
              {/* Minimalist Lounge Chair */}
              <rect x="240" y="438" width="320" height="72" rx="12" fill="#EAE2D6" stroke="#C5B9A6" strokeWidth="2" />
            </svg>

            {/* Overlay Layer: Night Blackout Velvet */}
            <div
              className="absolute inset-0"
              style={{ clipPath: `inset(0 0 0 ${splitPercent}%)` }}
              aria-hidden="true"
            >
              <svg viewBox="0 0 800 620" preserveAspectRatio="xMidYMid slice" className="w-full h-full">
                <defs>
                  <linearGradient id="nightVelvet" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor="#1B1815" />
                    <stop offset="12%" stopColor="#3B3029" />
                    <stop offset="24%" stopColor="#1D1916" />
                    <stop offset="36%" stopColor="#42362E" />
                    <stop offset="48%" stopColor="#1C1815" />
                    <stop offset="60%" stopColor="#3D312A" />
                    <stop offset="72%" stopColor="#1B1714" />
                    <stop offset="84%" stopColor="#3F332C" />
                    <stop offset="100%" stopColor="#191613" />
                  </linearGradient>
                  <radialGradient id="lampGlow" cx="50%" cy="68%" r="45%">
                    <stop offset="0%" stopColor="#E4B776" stopOpacity="0.34" />
                    <stop offset="100%" stopColor="#161412" stopOpacity="0" />
                  </radialGradient>
                </defs>
                <rect width="800" height="620" fill="#161412" />
                <rect x="64" y="42" width="672" height="456" fill="url(#nightVelvet)" />
                {/* Architectural Track & Brass Rings */}
                <rect x="44" y="34" width="712" height="10" rx="5" fill="#B8925A" />
                {Array.from({ length: 16 }).map((_, i) => (
                  <circle key={i} cx={82 + i * 42} cy="48" r="5" fill="none" stroke="#B8925A" strokeWidth="2.5" />
                ))}
                {/* Evening Floor & Warm Lamp Ambience */}
                <rect x="0" y="492" width="800" height="128" fill="#231E1A" />
                <rect width="800" height="620" fill="url(#lampGlow)" />
                <rect x="240" y="438" width="320" height="72" rx="12" fill="#2E2722" stroke="#52463D" strokeWidth="2" />
              </svg>
            </div>

            {/* Corner Daylight / Evening Labels */}
            <div className="absolute top-4 left-4 px-3 py-1.5 rounded bg-[var(--glass-alabaster)] border border-[var(--border-hairline)] text-xs font-medium text-[var(--ink-primary)] pointer-events-none flex items-center gap-1.5">
              <Sun className="w-3.5 h-3.5 text-[var(--accent-brass-hover)]" />
              Turkish Sheer Daylight
            </div>
            <div className="absolute top-4 right-4 px-3 py-1.5 rounded bg-[#161412]/88 border border-[var(--border-dark-subtle)] text-xs font-medium text-[var(--ink-on-dark)] pointer-events-none flex items-center gap-1.5">
              <Moon className="w-3.5 h-3.5 text-[var(--accent-brass)]" />
              100% Blackout Night
            </div>

            {/* Vertical Brushed Brass Drag Handle */}
            <div
              className="absolute inset-y-0 w-0.5 bg-[var(--accent-brass)] pointer-events-none"
              style={{ left: `${splitPercent}%` }}
            >
              <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-[var(--ink-primary)] border-2 border-[var(--accent-brass)] shadow-lg flex items-center justify-center text-[var(--ink-on-dark)] text-xs font-mono-code">
                ↔
              </div>
            </div>
          </div>

          {/* Preset Quick-Tap Bar */}
          <div className="mt-3 flex items-center justify-between text-xs">
            <span className="text-[var(--ink-muted)]">Drag brass handle to inspect light block</span>
            <div className="flex items-center gap-1.5 p-1 rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)]">
              <button
                type="button"
                onClick={() => setSplitPercent(84)}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors cursor-pointer ${
                  splitPercent >= 70 ? 'bg-[var(--ink-primary)] text-white' : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                Daylight Sheer
              </button>
              <button
                type="button"
                onClick={() => setSplitPercent(18)}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors cursor-pointer ${
                  splitPercent <= 30 ? 'bg-[var(--ink-primary)] text-white' : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                Evening Blackout
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
