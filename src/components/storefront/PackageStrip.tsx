import React from 'react';

export interface ApartmentPackagePreset {
  id: string;
  title: string;
  subtitle: string;
  priceRangeLabel: string;
  popular?: boolean;
  windows: Array<{
    label: string;
    widthCm: number;
    heightCm: number;
    preferredSku: string;
    fullness: 1.5 | 2.0 | 2.5 | 3.0;
    pleatStyle: 'eyelet' | 'ripple_wave' | 'french_pleat';
    hardwareType: 'double_rod' | 'ceiling_track' | 'motorized_rail';
    includeSheer: boolean;
    includeBlackoutLining: boolean;
  }>;
}

export const NAIROBI_PACKAGES: ApartmentPackagePreset[] = [
  {
    id: 'pkg-studio',
    title: 'Studio / 1-Bedroom',
    subtitle: '2 Windows · Warm Chenille + Sheer',
    priceRangeLabel: 'Est. KES 18,000–26,000',
    windows: [
      {
        label: 'Living Balcony',
        widthCm: 220,
        heightCm: 240,
        preferredSku: 'TRK-108',
        fullness: 2.0,
        pleatStyle: 'eyelet',
        hardwareType: 'double_rod',
        includeSheer: true,
        includeBlackoutLining: false,
      },
      {
        label: 'Bedroom Window',
        widthCm: 160,
        heightCm: 230,
        preferredSku: 'TRK-108',
        fullness: 2.0,
        pleatStyle: 'eyelet',
        hardwareType: 'double_rod',
        includeSheer: true,
        includeBlackoutLining: false,
      },
    ],
  },
  {
    id: 'pkg-2br-airbnb',
    title: '2-Bedroom Airbnb Pack',
    subtitle: '4 Windows · 100% Torch Blackout',
    priceRangeLabel: 'Est. KES 34,000–48,000',
    popular: true,
    windows: [
      {
        label: 'Living Sliding Door',
        widthCm: 280,
        heightCm: 250,
        preferredSku: 'TRK-104',
        fullness: 2.5,
        pleatStyle: 'ripple_wave',
        hardwareType: 'ceiling_track',
        includeSheer: true,
        includeBlackoutLining: false,
      },
      {
        label: 'Master Bedroom',
        widthCm: 200,
        heightCm: 240,
        preferredSku: 'BLK-201',
        fullness: 2.0,
        pleatStyle: 'eyelet',
        hardwareType: 'double_rod',
        includeSheer: true,
        includeBlackoutLining: false,
      },
      {
        label: 'Guest Bedroom',
        widthCm: 180,
        heightCm: 240,
        preferredSku: 'BLK-201',
        fullness: 2.0,
        pleatStyle: 'eyelet',
        hardwareType: 'double_rod',
        includeSheer: true,
        includeBlackoutLining: false,
      },
      {
        label: 'Dining Window',
        widthCm: 180,
        heightCm: 240,
        preferredSku: 'TRK-104',
        fullness: 2.0,
        pleatStyle: 'ripple_wave',
        hardwareType: 'ceiling_track',
        includeSheer: true,
        includeBlackoutLining: false,
      },
    ],
  },
  {
    id: 'pkg-3br',
    title: '3-Bedroom Residence',
    subtitle: '6 Windows · Kilimani / Kileleshwa Spec',
    priceRangeLabel: 'Est. KES 52,000–75,000',
    windows: [
      { label: 'Lounge Slider', widthCm: 320, heightCm: 260, preferredSku: 'TRK-104', fullness: 2.5, pleatStyle: 'ripple_wave', hardwareType: 'ceiling_track', includeSheer: true, includeBlackoutLining: false },
      { label: 'Dining Alcove', widthCm: 220, heightCm: 250, preferredSku: 'TRK-104', fullness: 2.5, pleatStyle: 'ripple_wave', hardwareType: 'ceiling_track', includeSheer: true, includeBlackoutLining: false },
      { label: 'Master Suite', widthCm: 240, heightCm: 250, preferredSku: 'BLK-201', fullness: 2.5, pleatStyle: 'french_pleat', hardwareType: 'ceiling_track', includeSheer: true, includeBlackoutLining: false },
      { label: 'Bedroom 2', widthCm: 180, heightCm: 240, preferredSku: 'BLK-215', fullness: 2.0, pleatStyle: 'eyelet', hardwareType: 'double_rod', includeSheer: true, includeBlackoutLining: false },
      { label: 'Bedroom 3', widthCm: 180, heightCm: 240, preferredSku: 'BLK-215', fullness: 2.0, pleatStyle: 'eyelet', hardwareType: 'double_rod', includeSheer: true, includeBlackoutLining: false },
      { label: 'DSQ / Study', widthCm: 150, heightCm: 230, preferredSku: 'TRK-108', fullness: 1.5, pleatStyle: 'eyelet', hardwareType: 'double_rod', includeSheer: false, includeBlackoutLining: false },
    ],
  },
  {
    id: 'pkg-villa',
    title: 'Karen / Runda Villa (>3.2m)',
    subtitle: 'Double-Height Drops · Custom Survey',
    priceRangeLabel: '300cm / 140cm Drops',
    windows: [
      { label: 'Double-Height Atrium', widthCm: 360, heightCm: 420, preferredSku: 'TRK-312', fullness: 3.0, pleatStyle: 'french_pleat', hardwareType: 'motorized_rail', includeSheer: true, includeBlackoutLining: true },
      { label: 'Veranda Terrace', widthCm: 300, heightCm: 280, preferredSku: 'LIN-140', fullness: 2.5, pleatStyle: 'french_pleat', hardwareType: 'ceiling_track', includeSheer: true, includeBlackoutLining: true },
      { label: 'Master Bay', widthCm: 260, heightCm: 270, preferredSku: 'TRK-119', fullness: 2.5, pleatStyle: 'ripple_wave', hardwareType: 'ceiling_track', includeSheer: true, includeBlackoutLining: false },
    ],
  },
  {
    id: 'pkg-office',
    title: 'Executive Office Blinds',
    subtitle: 'Zebra / Motorized · Westlands Spec',
    priceRangeLabel: 'From KES 4,500/win',
    windows: [
      { label: 'Boardroom Facade', widthCm: 300, heightCm: 240, preferredSku: 'BLD-601', fullness: 1.5, pleatStyle: 'ripple_wave', hardwareType: 'ceiling_track', includeSheer: false, includeBlackoutLining: false },
      { label: 'Executive Suite', widthCm: 200, heightCm: 240, preferredSku: 'BLD-601', fullness: 1.5, pleatStyle: 'ripple_wave', hardwareType: 'ceiling_track', includeSheer: false, includeBlackoutLining: false },
    ],
  },
];

export function PackageStrip({
  selectedId,
  onSelectPackage,
}: {
  selectedId: string | null;
  onSelectPackage: (pkg: ApartmentPackagePreset) => void;
}) {
  return (
    <section className="border-b border-[var(--border-hairline)] bg-[var(--bg-linen)]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6">
        <div className="flex items-baseline justify-between mb-4">
          <h2 className="font-serif-editorial text-xl sm:text-2xl font-semibold text-[var(--ink-primary)]">
            Quick Nairobi Residence Presets
          </h2>
          <span className="text-xs text-[var(--ink-muted)] hidden sm:inline">Tap any layout to load instant window math</span>
        </div>

        <div className="flex lg:grid lg:grid-cols-5 gap-3.5 overflow-x-auto pb-1 snap-x">
          {NAIROBI_PACKAGES.map((pkg) => {
            const active = selectedId === pkg.id;
            return (
              <button
                key={pkg.id}
                type="button"
                onClick={() => onSelectPackage(pkg)}
                className={`min-w-[230px] lg:min-w-0 snap-start text-left p-4 rounded-xl border transition-all cursor-pointer ${
                  active
                    ? 'bg-[var(--bg-alabaster)] border-[var(--accent-brass)] ring-1 ring-[var(--accent-brass)] shadow-sm'
                    : 'bg-[var(--bg-alabaster)] border-[var(--border-hairline)] hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[var(--ink-primary)] truncate">{pkg.title}</span>
                  {pkg.popular && (
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--accent-brass-hover)] whitespace-nowrap shrink-0">
                      Popular
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-[var(--ink-secondary)]">{pkg.subtitle}</p>
                <p className="mt-3 text-xs font-semibold tabular-nums text-[var(--cta-emerald)]">{pkg.priceRangeLabel}</p>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
