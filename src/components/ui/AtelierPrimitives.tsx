import React, { useEffect, useRef, useState } from 'react';

export function TabularKes({
  value,
  prefix = 'KES ',
  className = '',
}: {
  value: number;
  prefix?: string;
  className?: string;
}) {
  const [display, setDisplay] = useState(value);
  const prevRef = useRef(value);

  useEffect(() => {
    const startVal = prevRef.current;
    const endVal = value;
    if (startVal === endVal) return;

    const duration = 220;
    const startTime = performance.now();
    let raf = 0;

    const tick = (now: number) => {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplay(Math.round(startVal + (endVal - startVal) * eased));
      if (t < 1) {
        raf = requestAnimationFrame(tick);
      } else {
        prevRef.current = endVal;
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);

  return (
    <span className={`tabular-nums ${className}`}>
      {prefix}
      {display.toLocaleString('en-KE')}
    </span>
  );
}

export function StatusLabel({
  tone,
  children,
}: {
  tone: 'emerald' | 'amber' | 'crimson' | 'neutral' | 'brass';
  children: React.ReactNode;
}) {
  const styles: Record<typeof tone, string> = {
    emerald: 'text-[var(--cta-emerald)]',
    amber: 'text-[var(--status-amber)]',
    crimson: 'text-[var(--status-crimson)]',
    brass: 'text-[var(--accent-brass-hover)]',
    neutral: 'text-[var(--ink-secondary)]',
  };

  return <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${styles[tone]}`}>{children}</span>;
}

export function SkeletonCard() {
  return (
    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] overflow-hidden">
      <div className="aspect-[4/5] w-full bg-[var(--bg-stone-elevated)] animate-pulse" />
      <div className="p-5 space-y-3">
        <div className="h-3 w-1/2 bg-[var(--bg-stone-elevated)] rounded animate-pulse" />
        <div className="h-5 w-3/4 bg-[var(--bg-stone-elevated)] rounded animate-pulse" />
        <div className="h-4 w-1/3 bg-[var(--bg-stone-elevated)] rounded animate-pulse" />
      </div>
    </div>
  );
}
