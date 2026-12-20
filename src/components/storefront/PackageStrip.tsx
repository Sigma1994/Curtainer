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
    id: 'pkg-single-window',
    title: '1 Single Window',
    subtitle: '1 window · Bedroom, lounge, or balcony',
    priceRangeLabel: 'From KES 8,500',
    windows: [
      {
        label: 'Window 1',
        widthCm: 200,
        heightCm: 240,
        preferredSku: 'TRK-104',
        fullness: 2.0,
        pleatStyle: 'eyelet',
        hardwareType: 'double_rod',
        includeSheer: true,
        includeBlackoutLining: false,
      },
    ],
  },
  {
    id: 'pkg-studio',
    title: '1-Bedroom / Studio',
    subtitle: '2 windows · Curtain + daytime sheer',
    priceRangeLabel: 'KES 18,000 – 26,000',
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
    title: '2-Bedroom / Airbnb',
    subtitle: '4 windows · Blackout + daytime sheer',
    priceRangeLabel: 'KES 34,000 – 48,000',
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
    title: '3-Bedroom Home',
    subtitle: '6 windows · Living room & bedrooms',
    priceRangeLabel: 'KES 52,000 – 75,000',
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
    title: 'High-Ceiling Villa',
    subtitle: 'Tall windows over 3.2m · Site measure',
    priceRangeLabel: 'Custom quote',
    windows: [
      { label: 'Double-Height Atrium', widthCm: 360, heightCm: 420, preferredSku: 'TRK-312', fullness: 3.0, pleatStyle: 'french_pleat', hardwareType: 'motorized_rail', includeSheer: true, includeBlackoutLining: true },
      { label: 'Veranda Terrace', widthCm: 300, heightCm: 280, preferredSku: 'LIN-140', fullness: 2.5, pleatStyle: 'french_pleat', hardwareType: 'ceiling_track', includeSheer: true, includeBlackoutLining: true },
      { label: 'Master Bay', widthCm: 260, heightCm: 270, preferredSku: 'TRK-119', fullness: 2.5, pleatStyle: 'ripple_wave', hardwareType: 'ceiling_track', includeSheer: true, includeBlackoutLining: false },
    ],
  },
  {
    id: 'pkg-office',
    title: 'Office Blinds',
    subtitle: '2 wide windows · Zebra or roller blinds',
    priceRangeLabel: 'From KES 4,500 / window',
    windows: [
      { label: 'Boardroom Facade', widthCm: 300, heightCm: 240, preferredSku: 'BLD-601', fullness: 1.5, pleatStyle: 'ripple_wave', hardwareType: 'ceiling_track', includeSheer: false, includeBlackoutLining: false },
      { label: 'Executive Suite', widthCm: 200, heightCm: 240, preferredSku: 'BLD-601', fullness: 1.5, pleatStyle: 'ripple_wave', hardwareType: 'ceiling_track', includeSheer: false, includeBlackoutLining: false },
    ],
  },
];

export function PackageStrip({
  selectedId,
  onSelectPackage,
  onBookUndecidedCount,
}: {
  selectedId: string | null;
  onSelectPackage: (pkg: ApartmentPackagePreset) => void;
  onBookUndecidedCount?: () => void;
}) {
  return (
    <section id="packages" className="border-b border-[var(--border-hairline)] bg-[var(--bg-linen)] scroll-mt-16">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 mb-5">
          <div>
            <p className="text-xs font-medium tracking-wider uppercase text-[var(--accent-brass-hover)]">
              Step 1 of 3
            </p>
            <h2 className="mt-1 font-serif-editorial text-2xl sm:text-3xl font-semibold text-[var(--ink-primary)]">
              Start With 1 Window or a Home Size
            </h2>
          </div>
          <span className="text-xs text-[var(--ink-secondary)]">
            You can always add, remove, or edit windows in Step 3
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {NAIROBI_PACKAGES.map((pkg) => {
            const active = selectedId === pkg.id;
            return (
              <button
                key={pkg.id}
                type="button"
                onClick={() => onSelectPackage(pkg)}
                className={`text-left p-4 rounded-xl border transition-all cursor-pointer ${
                  active
                    ? 'bg-[var(--bg-alabaster)] border-[var(--accent-brass)] ring-1 ring-[var(--accent-brass)] shadow-sm'
                    : 'bg-[var(--bg-alabaster)] border-[var(--border-hairline)] hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[var(--ink-primary)]">{pkg.title}</span>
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

        {onBookUndecidedCount && (
          <div className="mt-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs sm:text-sm text-[var(--ink-secondary)]">
              <span className="font-semibold text-[var(--ink-primary)]">Not sure how many windows or curtains you need yet?</span>{' '}
              Skip the count — our fundi brings swatches and measures everything during your home visit.
            </p>
            <button
              type="button"
              onClick={onBookUndecidedCount}
              className="text-xs font-semibold text-[var(--cta-emerald)] hover:underline whitespace-nowrap shrink-0 text-left sm:text-right cursor-pointer"
            >
              Decide during home visit →
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
