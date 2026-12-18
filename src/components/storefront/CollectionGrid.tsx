import React, { useMemo, useState } from 'react';
import { AlertTriangle, Check, Eye, Flashlight, Search, Sun, X } from 'lucide-react';
import type { Fabric, FabricRoll } from '../../lib/db/types.ts';
import { formatKes } from '../../lib/router.ts';
import { SkeletonCard } from '../ui/AtelierPrimitives.tsx';
import { FabricDrapeVisual } from '../visuals/TextileArtwork.tsx';

export type EnrichedFabric = Fabric & {
  rolls: FabricRoll[];
  totalAvailableMeters: number;
  totalUnreservedMeters: number;
};

interface CollectionGridProps {
  fabrics: EnrichedFabric[];
  loading?: boolean;
  selectedFabricId?: string;
  onSelectForQuote: (fabric: EnrichedFabric) => void;
}

type FilterCat = 'all' | 'velvet' | 'blackout' | 'sheer' | 'linen_140' | 'blinds';

export function CollectionGrid({ fabrics, loading, selectedFabricId, onSelectForQuote }: CollectionGridProps) {
  const [cat, setCat] = useState<FilterCat>('all');
  const [widthFilter, setWidthFilter] = useState<'all' | 'wide_280' | 'narrow_140'>('all');
  const [search, setSearch] = useState('');
  const [torchMap, setTorchMap] = useState<Record<string, boolean>>({});
  const [inspectFabric, setInspectFabric] = useState<EnrichedFabric | null>(null);

  const filtered = useMemo(() => {
    return fabrics.filter((f) => {
      if (cat === 'velvet' && f.media.textureKind !== 'velvet') return false;
      if (cat === 'blackout' && f.blackoutRating < 98) return false;
      if (cat === 'sheer' && f.category !== 'sheer') return false;
      if (cat === 'linen_140' && f.rollWidthCm !== 140) return false;
      if (cat === 'blinds' && f.category !== 'blinds') return false;

      if (widthFilter === 'wide_280' && f.rollWidthCm < 280) return false;
      if (widthFilter === 'narrow_140' && f.rollWidthCm !== 140) return false;

      if (search.trim()) {
        const q = search.toLowerCase();
        const hay = `${f.sku} ${f.name} ${f.origin} ${f.estateTags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [fabrics, cat, widthFilter, search]);

  const toggleTorch = (id: string) => {
    setTorchMap((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <section id="collection" className="py-14 lg:py-20 border-b border-[var(--border-hairline)] bg-[var(--bg-alabaster)]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-8">
          <div>
            <p className="text-xs font-medium tracking-wider uppercase text-[var(--accent-brass-hover)]">
              Live Eastleigh Roll Stock
            </p>
            <h2 className="mt-1 font-serif-editorial text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)]">
              Turkish & Atelier Textile Collection
            </h2>
          </div>

          <div className="relative w-full md:w-72">
            <Search className="w-4 h-4 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search SKU (TRK-104) or estate..."
              className="w-full pl-9 pr-3 py-2.5 text-sm rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
            />
          </div>
        </div>

        {/* Interactive Filter Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-8">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {[
              { id: 'all', label: 'All Fabrics' },
              { id: 'velvet', label: 'Heavy Velvet' },
              { id: 'blackout', label: '100% Blackout' },
              { id: 'sheer', label: 'Turkish Sheer' },
              { id: 'linen_140', label: '140cm Designer Linen' },
              { id: 'blinds', label: 'Blinds' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCat(tab.id as FilterCat)}
                className={`px-3.5 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  cat === tab.id
                    ? 'bg-[var(--ink-primary)] text-[var(--ink-on-dark)]'
                    : 'bg-[var(--bg-linen)] text-[var(--ink-secondary)] border border-[var(--border-hairline)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 p-1 rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)]">
            {[
              { id: 'all', label: 'All Widths' },
              { id: 'wide_280', label: '280cm+ Wide' },
              { id: 'narrow_140', label: '140cm Drops' },
            ].map((w) => (
              <button
                key={w.id}
                type="button"
                onClick={() => setWidthFilter(w.id as 'all' | 'wide_280' | 'narrow_140')}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  widthFilter === w.id
                    ? 'bg-[var(--bg-alabaster)] text-[var(--ink-primary)] shadow-sm'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {w.label}
              </button>
            ))}
          </div>
        </div>

        {/* Grid */}
        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {Array.from({ length: 6 }).map((_, i) => (
              <SkeletonCard key={i} />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-12 text-center">
            <p className="font-serif-editorial text-2xl text-[var(--ink-primary)]">No fabrics match that filter</p>
            <p className="mt-2 text-sm text-[var(--ink-secondary)]">
              Try clearing your SKU search or viewing both 280cm wide and 140cm narrow rolls.
            </p>
            <button
              type="button"
              onClick={() => {
                setCat('all');
                setWidthFilter('all');
                setSearch('');
              }}
              className="mt-5 px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-white cursor-pointer"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6 lg:gap-8">
            {filtered.map((fabric) => {
              const torchOn = Boolean(torchMap[fabric.id]);
              const isSelected = selectedFabricId === fabric.id;
              const lowRoll = fabric.rolls.some((r) => r.status === 'low') || fabric.totalUnreservedMeters < 12;
              const outOfStock = fabric.totalUnreservedMeters <= 0;

              return (
                <article
                  key={fabric.id}
                  className={`group rounded-xl border bg-[var(--bg-linen)] overflow-hidden transition-transform duration-200 hover:-translate-y-0.5 ${
                    isSelected
                      ? 'border-[var(--accent-brass)] ring-1 ring-[var(--accent-brass)]'
                      : 'border-[var(--border-hairline)]'
                  }`}
                >
                  {/* 4:5 Textile Drape Visual + Interactive Torch Test Toggle */}
                  <div className="relative aspect-[4/5] w-full bg-[var(--bg-stone-elevated)]">
                    <FabricDrapeVisual media={fabric.media} name={fabric.name} torchActive={torchOn} />

                    <button
                      type="button"
                      onClick={() => toggleTorch(fabric.id)}
                      className={`absolute top-3 right-3 px-3 py-1.5 rounded-lg text-xs font-medium backdrop-blur-sm border transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                        torchOn
                          ? 'bg-[var(--accent-brass)] text-[#161412] border-[var(--accent-brass)]'
                          : 'bg-[#161412]/78 text-[var(--ink-on-dark)] border-white/15 hover:bg-[#161412]'
                      }`}
                    >
                      {torchOn ? <Sun className="w-3.5 h-3.5" /> : <Flashlight className="w-3.5 h-3.5" />}
                      {torchOn ? 'Daylight View' : 'Torch Blackout Test'}
                    </button>
                  </div>

                  {/* Clean Unboxed Metadata + Serif Title + Pricing */}
                  <div className="p-5">
                    <div className="flex items-center justify-between gap-2 text-xs text-[var(--ink-secondary)]">
                      <span className="font-mono-code">
                        {fabric.sku} · {fabric.rollWidthCm}cm {fabric.origin}
                      </span>
                      <span
                        className={`font-medium tabular-nums inline-flex items-center gap-1 ${
                          outOfStock
                            ? 'text-[var(--status-crimson)]'
                            : lowRoll
                              ? 'text-[var(--status-amber)]'
                              : 'text-[var(--cta-emerald)]'
                        }`}
                      >
                        {lowRoll && <AlertTriangle className="w-3 h-3" />}
                        {outOfStock
                          ? 'Depleted'
                          : `${fabric.totalUnreservedMeters.toFixed(1)}m ready`}
                      </span>
                    </div>

                    <h3 className="mt-2 font-serif-editorial text-xl font-semibold text-[var(--ink-primary)] leading-snug">
                      {fabric.name}
                    </h3>

                    <div className="mt-1.5 flex items-baseline justify-between gap-2">
                      <span className="text-base font-bold tabular-nums text-[var(--ink-primary)]">
                        {formatKes(fabric.retailPriceKes)} <span className="text-xs font-normal text-[var(--ink-muted)]">/ meter</span>
                      </span>
                      <span className="text-xs text-[var(--ink-muted)] truncate">
                        {fabric.estateTags.slice(0, 2).join(' · ')}
                      </span>
                    </div>

                    <div className="mt-4 pt-4 border-t border-[var(--border-hairline)] flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => onSelectForQuote(fabric)}
                        className={`flex-1 py-2.5 px-3 rounded-lg text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                          isSelected
                            ? 'bg-[var(--cta-emerald)] text-white'
                            : 'bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:bg-[#2F2A26]'
                        }`}
                      >
                        {isSelected && <Check className="w-3.5 h-3.5" />}
                        {isSelected ? 'Loaded in Estimator' : 'Select for Quote'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setInspectFabric(fabric)}
                        className="py-2.5 px-3 rounded-lg text-xs font-medium border border-[var(--border-strong)] text-[var(--ink-primary)] hover:bg-[var(--bg-stone-elevated)] transition-colors inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Spec
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Inspect Spec Modal */}
      {inspectFabric && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Fabric specification for ${inspectFabric.name}`}
        >
          <div className="w-full max-w-xl rounded-xl bg-[var(--bg-alabaster)] border border-[var(--border-hairline)] shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-[var(--border-hairline)] flex items-center justify-between">
              <div>
                <p className="font-mono-code text-xs text-[var(--ink-muted)]">
                  {inspectFabric.sku} · {inspectFabric.rollWidthCm}cm {inspectFabric.origin}
                </p>
                <h3 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
                  {inspectFabric.name}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setInspectFabric(null)}
                className="p-2 rounded-lg hover:bg-[var(--bg-stone-elevated)] cursor-pointer"
                aria-label="Close specification modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-5 max-h-[75vh] overflow-y-auto">
              <div className="grid grid-cols-3 gap-3 text-xs bg-[var(--bg-linen)] p-4 rounded-lg border border-[var(--border-hairline)]">
                <div>
                  <span className="text-[var(--ink-muted)] block">Orientation Rule</span>
                  <span className="font-semibold text-[var(--ink-primary)]">
                    {inspectFabric.rollWidthCm >= 280 ? '280cm Horizontal Continuous' : '140cm Vertical Drops'}
                  </span>
                </div>
                <div>
                  <span className="text-[var(--ink-muted)] block">Blackout Rating</span>
                  <span className="font-semibold tabular-nums text-[var(--ink-primary)]">{inspectFabric.blackoutRating}%</span>
                </div>
                <div>
                  <span className="text-[var(--ink-muted)] block">Care Spec</span>
                  <span className="font-semibold text-[var(--ink-primary)]">Gentle Steam / 30°C</span>
                </div>
              </div>

              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)] mb-2">
                  Physical Dye-Lot Rolls in Warehouse
                </h4>
                <div className="border border-[var(--border-hairline)] rounded-lg overflow-hidden">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-[var(--bg-linen)] text-[var(--ink-secondary)]">
                      <tr>
                        <th className="px-3 py-2 font-medium">Roll Code</th>
                        <th className="px-3 py-2 font-medium">Dye Lot</th>
                        <th className="px-3 py-2 font-medium text-right">Unreserved</th>
                        <th className="px-3 py-2 font-medium text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-hairline)]">
                      {inspectFabric.rolls.map((r) => {
                        const rem = Number((r.availableMeters - r.reservedMeters).toFixed(1));
                        return (
                          <tr key={r.id}>
                            <td className="px-3 py-2 font-mono-code">{r.rollCode}</td>
                            <td className="px-3 py-2 font-mono-code text-[var(--ink-secondary)]">{r.dyeLot}</td>
                            <td className="px-3 py-2 text-right tabular-nums font-semibold">{rem}m</td>
                            <td className="px-3 py-2 text-right">
                              <span
                                className={
                                  r.status === 'low'
                                    ? 'text-[var(--status-amber)] font-medium'
                                    : 'text-[var(--cta-emerald)] font-medium'
                                }
                              >
                                {r.status === 'low' ? 'Low (<6m)' : 'Ready'}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    onSelectForQuote(inspectFabric);
                    setInspectFabric(null);
                  }}
                  className="px-5 py-2.5 rounded-lg text-xs font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] cursor-pointer"
                >
                  Use This Fabric in Estimator
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
