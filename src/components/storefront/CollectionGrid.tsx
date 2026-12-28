import React, { useMemo, useState } from 'react';
import { AlertTriangle, Check, Eye, Flashlight, Search, Sun, X } from 'lucide-react';
import type { Fabric, FabricRoll } from '../../lib/db/types.ts';
import { formatKes } from '../../lib/router.ts';
import { SkeletonCard } from '../ui/AtelierPrimitives.tsx';
import { FabricDrapeVisual } from '../visuals/TextileArtwork.tsx';
import {
  buildResponsiveSrcSet,
  getFabricGalleryByRole,
  PHOTO_SLOT_SPECS,
  transformCloudinaryPreset,
} from '../../lib/media/photo-standards.ts';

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
  const [search, setSearch] = useState('');
  const [torchMap, setTorchMap] = useState<Record<string, boolean>>({});
  const [inspectFabric, setInspectFabric] = useState<EnrichedFabric | null>(null);
  const [inspectPhotoIdx, setInspectPhotoIdx] = useState(0);

  const filtered = useMemo(() => {
    return fabrics.filter((f) => {
      if (cat === 'velvet' && f.media.textureKind !== 'velvet') return false;
      if (cat === 'blackout' && f.blackoutRating < 98) return false;
      if (cat === 'sheer' && f.category !== 'sheer') return false;
      if (cat === 'linen_140' && f.rollWidthCm !== 140) return false;
      if (cat === 'blinds' && f.category !== 'blinds') return false;

      if (search.trim()) {
        const q = search.toLowerCase();
        const hay = `${f.sku} ${f.name} ${f.origin} ${f.category} ${f.media.textureKind} ${f.estateTags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [fabrics, cat, search]);

  const toggleTorch = (id: string) => {
    setTorchMap((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <section id="collection" className="py-14 lg:py-20 border-b border-[var(--border-hairline)] bg-[var(--bg-alabaster)] scroll-mt-16">
      <div className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-8">
          <div>
            <p className="text-xs font-medium tracking-wider uppercase text-[var(--accent-brass-hover)]">
              Step 2 of 3
            </p>
            <h2 className="mt-1 font-serif-editorial text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)]">
              Choose Your Curtain Style
            </h2>
            <p className="mt-1.5 text-sm text-[var(--ink-secondary)]">
              Pick a fabric to update your instant price below. Tap Details for stock &amp; full specifications.
            </p>
          </div>

          <div className="relative w-full md:w-72">
            <Search className="w-4 h-4 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search style, fabric, or room..."
              className="w-full pl-9 pr-3 py-2.5 text-sm rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
            />
          </div>
        </div>

        {/* Single Clean Filter Row */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 mb-8">
          {[
            { id: 'all', label: 'All' },
            { id: 'blackout', label: 'Blackout' },
            { id: 'velvet', label: 'Velvet' },
            { id: 'sheer', label: 'Sheers' },
            { id: 'linen_140', label: 'Linen' },
            { id: 'blinds', label: 'Blinds' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCat(tab.id as FilterCat)}
              className={`px-4 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                cat === tab.id
                  ? 'bg-[var(--ink-primary)] text-[var(--ink-on-dark)]'
                  : 'bg-[var(--bg-linen)] text-[var(--ink-secondary)] border border-[var(--border-hairline)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {tab.label}
            </button>
          ))}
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
            <p className="font-serif-editorial text-2xl text-[var(--ink-primary)]">No curtains match that filter</p>
            <p className="mt-2 text-sm text-[var(--ink-secondary)]">
              Try clearing your search or showing all curtain styles.
            </p>
            <button
              type="button"
              onClick={() => {
                setCat('all');
                setSearch('');
              }}
              className="mt-5 px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-white cursor-pointer"
            >
              Show All Curtains
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6 lg:gap-8">
            {filtered.map((fabric) => {
              const torchOn = Boolean(torchMap[fabric.id]);
              const isSelected = selectedFabricId === fabric.id;
              const lowRoll = fabric.rolls.some((r) => r.status === 'low') || fabric.totalUnreservedMeters < 12;
              const outOfStock = fabric.totalUnreservedMeters <= 0;
              const benefitLine =
                fabric.category === 'sheer'
                  ? 'Soft daytime privacy'
                  : fabric.category === 'blinds'
                    ? 'Light-filtering blind'
                    : `Blocks ${fabric.blackoutRating}% light`;

              return (
                <article
                  key={fabric.id}
                  className={`group rounded-xl border bg-[var(--bg-linen)] overflow-hidden transition-transform duration-200 hover:-translate-y-0.5 ${
                    isSelected
                      ? 'border-[var(--accent-brass)] ring-1 ring-[var(--accent-brass)]'
                      : 'border-[var(--border-hairline)]'
                  }`}
                >
                  {/* 4:5 Textile Drape Visual + Light Block Preview Toggle */}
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
                      {torchOn ? 'Normal View' : 'Preview Light Block'}
                    </button>
                  </div>

                  {/* Clean Plain-English Metadata + Price */}
                  <div className="p-5">
                    <div className="flex items-center justify-between gap-2 text-xs text-[var(--ink-secondary)]">
                      <span>{benefitLine}</span>
                      <span
                        className={`font-medium inline-flex items-center gap-1 ${
                          outOfStock
                            ? 'text-[var(--status-crimson)]'
                            : lowRoll
                              ? 'text-[var(--status-amber)]'
                              : 'text-[var(--cta-emerald)]'
                        }`}
                      >
                        {lowRoll && !outOfStock && <AlertTriangle className="w-3 h-3" />}
                        {outOfStock ? 'Out of stock' : lowRoll ? 'Low stock' : 'In stock'}
                      </span>
                    </div>

                    <h3 className="mt-2 font-serif-editorial text-xl font-semibold text-[var(--ink-primary)] leading-snug">
                      {fabric.name}
                    </h3>

                    <div className="mt-1.5 flex items-baseline justify-between gap-2">
                      <span className="text-base font-bold tabular-nums text-[var(--ink-primary)]">
                        {formatKes(fabric.retailPriceKes)}{' '}
                        <span className="text-xs font-normal text-[var(--ink-muted)]">/ meter</span>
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
                        {isSelected ? 'Selected' : 'Choose This Curtain'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setInspectFabric(fabric);
                          setInspectPhotoIdx(0);
                        }}
                        className="py-2.5 px-3 rounded-lg text-xs font-medium border border-[var(--border-strong)] text-[var(--ink-primary)] hover:bg-[var(--bg-stone-elevated)] transition-colors inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Details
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
              {(() => {
                const galleryAssets = getFabricGalleryByRole(inspectFabric.media).all;
                if (galleryAssets.length === 0) return null;
                const safeIdx = Math.min(inspectPhotoIdx, galleryAssets.length - 1);
                const active = galleryAssets[safeIdx];
                const activeSpec = PHOTO_SLOT_SPECS[active.role];
                const resp = buildResponsiveSrcSet(active.url, active.role === 'installation' ? 'lookbook4x3' : activeSpec.preset);
                return (
                  <div className="space-y-2.5">
                    <div className={`${activeSpec.aspectCssClass} max-h-72 mx-auto rounded-lg overflow-hidden border border-[var(--border-hairline)] bg-[var(--bg-stone-elevated)]`}>
                      <img
                        src={resp.src}
                        srcSet={resp.srcSet}
                        sizes={resp.sizes}
                        alt={active.altText || `${inspectFabric.name} — ${activeSpec.shortLabel}`}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    </div>
                    {galleryAssets.length > 1 && (
                      <div className="flex items-center gap-2 overflow-x-auto pb-1">
                        {galleryAssets.map((p, idx) => {
                          const pSpec = PHOTO_SLOT_SPECS[p.role];
                          return (
                            <button
                              key={p.id || idx}
                              type="button"
                              onClick={() => setInspectPhotoIdx(idx)}
                              className={`shrink-0 flex items-center gap-2 p-1.5 rounded-lg border text-left cursor-pointer ${
                                idx === safeIdx
                                  ? 'border-[var(--accent-brass)] bg-[var(--bg-linen)]'
                                  : 'border-[var(--border-hairline)] hover:bg-[var(--bg-linen)]'
                              }`}
                            >
                              <img
                                src={transformCloudinaryPreset(p.url, 'thumb1x1')}
                                alt=""
                                referrerPolicy="no-referrer"
                                className="w-9 h-9 rounded object-cover"
                              />
                              <span className="text-[11px] font-medium text-[var(--ink-primary)] pr-1 whitespace-nowrap">
                                {pSpec.shortLabel}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })()}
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
                  Choose This Curtain
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
