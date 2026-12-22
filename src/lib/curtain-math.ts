export interface WindowSpecInput {
  id: string;
  label: string;
  fabricId: string;
  fabricSku: string;
  rollWidthCm: 140 | 280 | 300;
  retailPriceKes: number;
  widthCm: number;
  heightCm: number;
  fullness: 1.5 | 2.0 | 2.5 | 3.0;
  pleatStyle: 'eyelet' | 'ripple_wave' | 'french_pleat';
  hardwareType: 'double_rod' | 'ceiling_track' | 'motorized_rail';
  includeSheer: boolean;
  includeBlackoutLining: boolean;
  sheerRollWidthCm?: 140 | 280 | 300;
}

export interface ShopPricingRules {
  sheerPricePerM: number;         // e.g. 750
  blackoutLiningPerM: number;     // e.g. 650
  tailoringPerM: number;          // e.g. 350
  doubleRodPerM: number;          // e.g. 1200
  ceilingTrackPerM: number;       // e.g. 1400
  motorizedRailPerM: number;      // e.g. 8500
  installationBaseKes: number;    // 0 (Free in Nairobi for orders > 15k)
}

export function calculateSingleWindow(win: WindowSpecInput, rules: ShopPricingRules) {
  const widthM = win.widthCm / 100;
  const heightM = win.heightCm / 100;

  let mainMetersRaw = 0;
  let calculationMode: 'wide_horizontal' | 'narrow_vertical_drops' = 'wide_horizontal';

  if (win.rollWidthCm >= 280 && heightM <= 2.75) {
    // Wide-width Turkish roll turned sideways: linear meters = (width * fullness) + 0.30m side hems
    calculationMode = 'wide_horizontal';
    mainMetersRaw = widthM * win.fullness + 0.30;
  } else {
    // Narrow 140cm roll OR double-height villa (> 2.75m drop): compute vertical panels with epsilon guard
    calculationMode = 'narrow_vertical_drops';
    const panelsNeeded = Math.ceil((win.widthCm * win.fullness) / win.rollWidthCm - 1e-9);
    mainMetersRaw = panelsNeeded * (heightM + 0.35); // +35cm top/bottom fold allowance
  }

  // Round up strictly to nearest 0.5m (with epsilon guard to prevent float overshoot)
  const mainMeters = Math.ceil(mainMetersRaw * 2 - 1e-9) / 2;

  const sheerRollWidth = win.sheerRollWidthCm ?? 280;
  let sheerMeters = 0;
  if (win.includeSheer) {
    if (sheerRollWidth >= 280 && heightM <= 2.75) {
      const sheerRaw = widthM * win.fullness + 0.30;
      sheerMeters = Math.ceil(sheerRaw * 2 - 1e-9) / 2;
    } else {
      const sheerPanels = Math.ceil((win.widthCm * win.fullness) / sheerRollWidth - 1e-9);
      const sheerMetersRaw = sheerPanels * (heightM + 0.35);
      sheerMeters = Math.ceil(sheerMetersRaw * 2 - 1e-9) / 2;
    }
  }

  const mainFabricCost = mainMeters * win.retailPriceKes;
  const sheerCost = sheerMeters * rules.sheerPricePerM;
  const liningCost = win.includeBlackoutLining ? mainMeters * rules.blackoutLiningPerM : 0;

  const hardwareRate =
    win.hardwareType === 'motorized_rail'
      ? rules.motorizedRailPerM
      : win.hardwareType === 'ceiling_track'
        ? rules.ceilingTrackPerM
        : rules.doubleRodPerM;

  const hardwareCost = (Math.ceil(widthM * 2) / 2) * hardwareRate;
  const tailoringCost = (mainMeters + sheerMeters) * rules.tailoringPerM;

  const exactSubtotal = mainFabricCost + sheerCost + liningCost + hardwareCost + tailoringCost;

  return {
    windowId: win.id,
    label: win.label,
    calculationMode,
    mainMeters,
    sheerMeters,
    breakdown: {
      mainFabricCost,
      sheerCost,
      liningCost,
      hardwareCost,
      tailoringCost,
    },
    exactSubtotal,
  };
}

export function calculateRoomQuote(windows: WindowSpecInput[], rules: ShopPricingRules) {
  const perWindow = windows.map((w) => calculateSingleWindow(w, rules));
  const exactTotal = perWindow.reduce((sum, item) => sum + item.exactSubtotal, 0) + rules.installationBaseKes;
  const totalMainMeters = perWindow.reduce((sum, item) => sum + item.mainMeters, 0);
  const totalSheerMeters = perWindow.reduce((sum, item) => sum + item.sheerMeters, 0);
  const maxHeightCm = Math.max(...windows.map((w) => w.heightCm), 0);

  return {
    perWindow,
    totalMainMeters,
    totalSheerMeters,
    exactTotal,
    minEstimateKes: Math.round((exactTotal * 0.95) / 500) * 500,
    maxEstimateKes: Math.round((exactTotal * 1.10) / 500) * 500,
    escalateToCustom: maxHeightCm > 320 || windows.length >= 10,
    escalationReason:
      maxHeightCm > 320
        ? 'Double-height drop (>320cm) requires site scaffolding & track audit'
        : windows.length >= 10
          ? 'Multi-unit bulk order (10+ windows) qualifies for project discount survey'
          : null,
  };
}
