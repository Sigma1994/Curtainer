import { describe, expect, it } from 'vitest';
import { calculateRoomQuote, calculateSingleWindow, type ShopPricingRules, type WindowSpecInput } from '../lib/curtain-math.ts';
import { db } from '../lib/db/repository.ts';

const defaultRules: ShopPricingRules = {
  sheerPricePerM: 750,
  blackoutLiningPerM: 650,
  tailoringPerM: 350,
  doubleRodPerM: 1200,
  ceilingTrackPerM: 1400,
  motorizedRailPerM: 8500,
  installationBaseKes: 0,
};

function makeWindow(overrides: Partial<WindowSpecInput> = {}): WindowSpecInput {
  return {
    id: 'w-1',
    label: 'Living Room Sliding Door',
    fabricId: 'fab-trk-104',
    fabricSku: 'TRK-104',
    rollWidthCm: 280,
    retailPriceKes: 1850,
    widthCm: 300,
    heightCm: 240,
    fullness: 2.5,
    pleatStyle: 'ripple_wave',
    hardwareType: 'ceiling_track',
    includeSheer: true,
    includeBlackoutLining: false,
    ...overrides,
  };
}

describe('Phase 1 — Curtain Math Engine & Seed Integrity', () => {
  it('1. Wide-width 280cm fabric on standard 300x240cm sliding door at 2.5x fullness uses wide_horizontal and rounds to 8.0m', () => {
    const res = calculateSingleWindow(makeWindow(), defaultRules);
    expect(res.calculationMode).toBe('wide_horizontal');
    // 3.0 * 2.5 + 0.30 = 7.80 -> rounds up strictly to 8.0m
    expect(res.mainMeters).toBe(8.0);
    expect(res.sheerMeters).toBe(8.0);
  });

  it('2. Narrow 140cm designer linen on 300x240cm window at 2.0x fullness switches to narrow_vertical_drops (5 panels -> 14.0m)', () => {
    const res = calculateSingleWindow(
      makeWindow({
        rollWidthCm: 140,
        fullness: 2.0,
        retailPriceKes: 2250,
        includeSheer: false,
      }),
      defaultRules
    );
    expect(res.calculationMode).toBe('narrow_vertical_drops');
    // panels = ceil((3.0 * 2.0) / 1.4) = ceil(4.285) = 5; meters = 5 * (2.4 + 0.35) = 13.75 -> 14.0m
    expect(res.mainMeters).toBe(14.0);
    expect(res.sheerMeters).toBe(0);
  });

  it('3. Double-height Karen villa (350x440cm) using 280cm Turkish fabric switches to narrow_vertical_drops & escalates', () => {
    const quote = calculateRoomQuote(
      [
        makeWindow({
          widthCm: 350,
          heightCm: 440,
          rollWidthCm: 280,
          fullness: 2.5,
        }),
      ],
      defaultRules
    );
    expect(quote.perWindow[0].calculationMode).toBe('narrow_vertical_drops');
    expect(quote.escalateToCustom).toBe(true);
    expect(quote.escalationReason).toContain('>320cm');
  });

  it('4. Multi-unit bulk trigger: 10 windows of standard 180x240cm triggers Custom Escalation', () => {
    const windows = Array.from({ length: 10 }, (_, idx) =>
      makeWindow({
        id: `w-${idx + 1}`,
        label: `Unit Window ${idx + 1}`,
        widthCm: 180,
        heightCm: 240,
      })
    );
    const quote = calculateRoomQuote(windows, defaultRules);
    expect(quote.escalateToCustom).toBe(true);
    expect(quote.escalationReason).toContain('10+ windows');
  });

  it('5. Rounding boundary precision: exact .00, .25, .50, .75 meter fractions round up strictly to nearest 0.5m', () => {
    // 1.40m * 1.5 + 0.30 = 2.40 -> 2.5m
    const r1 = calculateSingleWindow(makeWindow({ widthCm: 140, fullness: 1.5 }), defaultRules);
    expect(r1.mainMeters).toBe(2.5);

    // 1.80m * 1.5 + 0.30 = 3.00 -> 3.0m
    const r2 = calculateSingleWindow(makeWindow({ widthCm: 180, fullness: 1.5 }), defaultRules);
    expect(r2.mainMeters).toBe(3.0);

    // 1.40m * 2.5 + 0.30 = 3.80 -> 4.0m
    const r3 = calculateSingleWindow(makeWindow({ widthCm: 140, fullness: 2.5 }), defaultRules);
    expect(r3.mainMeters).toBe(4.0);

    // 1.40m roll, 180x240, 1.5x -> panels = ceil(2.7/1.4)=2 -> 2 * 2.75 = 5.50 -> 5.5m
    const r4 = calculateSingleWindow(makeWindow({ rollWidthCm: 140, widthCm: 180, heightCm: 240, fullness: 1.5 }), defaultRules);
    expect(r4.mainMeters).toBe(5.5);
  });

  it('6. Indicative range bounds align cleanly to KES 500 increments with zero NaN when toggles are off', () => {
    const quote = calculateRoomQuote(
      [
        makeWindow({
          includeSheer: false,
          includeBlackoutLining: false,
        }),
      ],
      defaultRules
    );
    expect(Number.isNaN(quote.exactTotal)).toBe(false);
    expect(quote.minEstimateKes % 500).toBe(0);
    expect(quote.maxEstimateKes % 500).toBe(0);
    expect(quote.maxEstimateKes).toBeGreaterThanOrEqual(quote.minEstimateKes);
  });

  it('7. Seed dataset integrity check: 12 fabrics, 22 rolls (>=2 low stock), 6 estates, 8 leads, 4 orders', () => {
    expect(db.listFabrics(true).length).toBe(12);
    const rolls = db.listRolls();
    expect(rolls.length).toBe(22);
    expect(rolls.filter((r) => r.status === 'low').length).toBeGreaterThanOrEqual(2);
    expect(db.listGallery().length).toBe(6);
    expect(db.listLeads().length).toBe(8);
    expect(db.listOrders().length).toBe(4);
    expect(db.getOrderByToken('kilimani-8821')?.orderCode).toBe('#ORD-8821');
  });
});
