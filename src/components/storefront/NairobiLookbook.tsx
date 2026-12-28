import React, { useMemo, useState } from 'react';
import { ArrowUpRight, MapPin } from 'lucide-react';
import type { InstallationGalleryItem, InstallationHotspot } from '../../lib/db/types.ts';
import { formatKes } from '../../lib/router.ts';
import { NairobiRoomScene } from '../visuals/TextileArtwork.tsx';
import { buildResponsiveSrcSet } from '../../lib/media/photo-standards.ts';

interface NairobiLookbookProps {
  items: InstallationGalleryItem[];
  onLoadHotspotLook: (hotspot: InstallationHotspot) => void;
}

const ESTATES = ['All Nairobi', 'Kilimani', 'Kileleshwa', 'Runda', 'Karen', 'Westlands', 'South C'];

export function NairobiLookbook({ items, onLoadHotspotLook }: NairobiLookbookProps) {
  const [estateFilter, setEstateFilter] = useState('All Nairobi');
  const [activePinId, setActivePinId] = useState<string | null>(items[0]?.hotspots[0]?.id ?? null);

  const visibleItems = useMemo(() => {
    if (estateFilter === 'All Nairobi') return items;
    return items.filter((i) => i.estate.toLowerCase() === estateFilter.toLowerCase());
  }, [items, estateFilter]);

  return (
    <section id="nairobi-homes" className="py-14 lg:py-20 bg-[var(--bg-alabaster)] scroll-mt-16">
      <div className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-8">
          <div>
            <p className="text-xs font-medium tracking-wider uppercase text-[var(--accent-brass-hover)]">
              Real Customer Spaces
            </p>
            <h2 className="mt-1 font-serif-editorial text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)]">
              Installed in Nairobi Homes
            </h2>
            <p className="mt-2 text-sm text-[var(--ink-secondary)] max-w-xl">
              Tap any pin to load that exact curtain style into your quote above.
            </p>
          </div>
        </div>

        {/* Estate Filter Chips */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-3 mb-7">
          {ESTATES.map((est) => (
            <button
              key={est}
              type="button"
              onClick={() => setEstateFilter(est)}
              className={`px-3.5 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                estateFilter === est
                  ? 'bg-[var(--ink-primary)] text-[var(--ink-on-dark)]'
                  : 'bg-[var(--bg-linen)] text-[var(--ink-secondary)] border border-[var(--border-hairline)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {est}
            </button>
          ))}
        </div>

        {/* Masonry-feel Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {visibleItems.map((item) => (
            <article
              key={item.id}
              className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] overflow-hidden flex flex-col"
            >
              <div className="relative aspect-[4/3] w-full overflow-hidden">
                {item.uploadedImageUrl ? (() => {
                  const lookResp = buildResponsiveSrcSet(item.uploadedImageUrl, 'lookbook4x3');
                  return (
                    <img
                      src={lookResp.src}
                      srcSet={lookResp.srcSet}
                      sizes={lookResp.sizes}
                      alt={`${item.title} — ${item.estate} curtain installation`}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  );
                })() : (
                  <NairobiRoomScene
                    primaryHex={item.palettePrimary}
                    secondaryHex={item.paletteSecondary}
                    accentHex={item.paletteAccent}
                    estate={item.estate}
                  />
                )}

                {/* Brass Hotspot Pins */}
                {item.hotspots.map((pin) => {
                  const open = activePinId === pin.id;
                  return (
                    <div
                      key={pin.id}
                      className="absolute"
                      style={{ left: `${pin.xPercent}%`, top: `${pin.yPercent}%` }}
                    >
                      <button
                        type="button"
                        onClick={() => setActivePinId(open ? null : pin.id)}
                        aria-label={`Inspect ${pin.label}`}
                        className="w-7 h-7 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--ink-primary)] border-2 border-[var(--accent-brass)] text-[var(--accent-brass)] shadow-lg flex items-center justify-center text-xs font-bold hover:scale-110 transition-transform cursor-pointer"
                      >
                        +
                      </button>

                      {open && (
                        <div className="absolute z-20 left-3 top-3 w-56 rounded-lg bg-[var(--glass-alabaster)] backdrop-blur-md border border-[var(--border-strong)] p-3 shadow-xl text-left">
                          <p className="text-xs font-semibold text-[var(--ink-primary)]">{pin.label}</p>
                          <p className="text-[11px] text-[var(--ink-secondary)] mt-0.5 capitalize">
                            {pin.pleatStyle.replace('_', ' ')} · {pin.includeSheer ? 'With daytime sheer' : 'Single layer'}
                          </p>
                          <p className="text-xs tabular-nums font-bold text-[var(--cta-emerald)] mt-1">
                            {formatKes(pin.pricePerM)} / m
                          </p>
                          <button
                            type="button"
                            onClick={() => onLoadHotspotLook(pin)}
                            className="mt-2.5 w-full py-1.5 px-2.5 rounded text-[11px] font-semibold bg-[var(--cta-emerald)] text-white hover:bg-[var(--cta-emerald-hover)] inline-flex items-center justify-center gap-1 cursor-pointer"
                          >
                            Use This Style
                            <ArrowUpRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="p-5 flex-1 flex flex-col justify-between">
                <div>
                  <div className="flex items-center gap-1.5 text-xs text-[var(--ink-secondary)]">
                    <MapPin className="w-3.5 h-3.5 text-[var(--accent-brass-hover)]" />
                    <span>
                      {item.estate} · {item.propertyType}
                    </span>
                  </div>
                  <h3 className="mt-1.5 font-serif-editorial text-xl font-semibold text-[var(--ink-primary)]">
                    {item.title}
                  </h3>
                </div>

                <div className="mt-4 pt-3 border-t border-[var(--border-hairline)] flex items-center justify-between text-xs text-[var(--ink-muted)]">
                  <span>
                    {item.windowCount} windows · Hung in {item.turnaroundHours} hrs
                  </span>
                  {item.hotspots[0] && (
                    <button
                      type="button"
                      onClick={() => onLoadHotspotLook(item.hotspots[0])}
                      className="font-semibold text-[var(--cta-emerald)] hover:underline cursor-pointer"
                    >
                      Use This Style
                    </button>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
