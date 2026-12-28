import type { Fabric, FabricMedia, FabricPhotoAsset, PhotoRole } from '../db/types.ts';

export type ImagePreset = 'card4x5' | 'macro4x5' | 'thumb1x1' | 'lookbook4x3' | 'hero4x3' | 'zoom';

export interface PhotoSlotSpec {
  role: PhotoRole;
  label: string;
  shortLabel: string;
  aspectRatio: '4:5' | '4:3';
  aspectCssClass: string;
  minShortSidePx: number;
  idealRatioRange: [number, number]; // [minWidth/Height, maxWidth/Height]
  guidance: string;
  preset: ImagePreset;
}

export const PHOTO_SLOT_SPECS: Record<PhotoRole, PhotoSlotSpec> = {
  hero: {
    role: 'hero',
    label: 'Hero Drape (Primary)',
    shortLabel: 'Hero Drape',
    aspectRatio: '4:5',
    aspectCssClass: 'aspect-[4/5]',
    minShortSidePx: 600,
    idealRatioRange: [0.55, 1.35],
    guidance: 'One colorway hung vertically in daylight, even folds, 15% breathing room.',
    preset: 'card4x5',
  },
  macro: {
    role: 'macro',
    label: 'Weave / Texture Macro',
    shortLabel: 'Weave Macro',
    aspectRatio: '4:5',
    aspectCssClass: 'aspect-[4/5]',
    minShortSidePx: 600,
    idealRatioRange: [0.55, 1.5],
    guidance: 'Close-up at 45° side light showing thread weave, emboss, or velvet pile.',
    preset: 'macro4x5',
  },
  light_test: {
    role: 'light_test',
    label: 'Light / Blackout Proof',
    shortLabel: 'Light Proof',
    aspectRatio: '4:5',
    aspectCssClass: 'aspect-[4/5]',
    minShortSidePx: 500,
    idealRatioRange: [0.5, 1.5],
    guidance: 'Backlit against window daylight (sheers) or torch test backing (blackout).',
    preset: 'card4x5',
  },
  installation: {
    role: 'installation',
    label: 'Installed Room (Lookbook)',
    shortLabel: 'Installed Room',
    aspectRatio: '4:3',
    aspectCssClass: 'aspect-[4/3]',
    minShortSidePx: 600,
    idealRatioRange: [0.95, 2.05],
    guidance: 'Horizontal full rod-to-floor view in a real room for Nairobi Lookbook.',
    preset: 'lookbook4x3',
  },
};

export const PHOTO_ROLES_ORDER: PhotoRole[] = ['hero', 'macro', 'light_test', 'installation'];

const PRESET_TRANSFORMS: Record<ImagePreset, { base: string; widths: number[]; defaultWidth: number; sizes: string }> = {
  card4x5: {
    base: 'f_auto,q_auto:good,ar_4:5,c_fill,g_auto',
    widths: [360, 600, 900],
    defaultWidth: 600,
    sizes: '(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw',
  },
  macro4x5: {
    base: 'f_auto,q_auto:good,ar_4:5,c_fill,g_auto,e_sharpen:40',
    widths: [400, 720, 1080],
    defaultWidth: 720,
    sizes: '(max-width: 640px) 100vw, 560px',
  },
  thumb1x1: {
    base: 'f_auto,q_auto,ar_1:1,c_fill,g_auto',
    widths: [120, 200, 320],
    defaultWidth: 200,
    sizes: '120px',
  },
  lookbook4x3: {
    base: 'f_auto,q_auto:good,ar_4:3,c_fill,g_auto',
    widths: [480, 800, 1200],
    defaultWidth: 800,
    sizes: '(max-width: 768px) 100vw, (max-width: 1024px) 50vw, 33vw',
  },
  hero4x3: {
    base: 'f_auto,q_auto:good,ar_4:3,c_fill,g_auto',
    widths: [640, 960, 1440],
    defaultWidth: 1200,
    sizes: '(max-width: 1024px) 100vw, 45vw',
  },
  zoom: {
    base: 'f_auto,q_auto:best,c_limit',
    widths: [900, 1400, 1800],
    defaultWidth: 1800,
    sizes: '(max-width: 768px) 100vw, 90vw',
  },
};

function isCloudinaryUploadUrl(url: string): boolean {
  return Boolean(url) && url.includes('res.cloudinary.com') && url.includes('/image/upload/');
}

/**
 * Strips any existing Cloudinary transformation segment (e.g. `f_auto,q_auto,w_1200,c_limit/`)
 * while preserving the version (`v12345/`) and public_id path so presets never double-stack.
 */
function stripExistingCloudinaryTransforms(afterUpload: string): string {
  const segments = afterUpload.split('/');
  while (segments.length > 1) {
    const first = segments[0];
    // Stop once we hit a version segment (e.g. v1712345678)
    if (/^v\d+$/.test(first)) break;
    // Transform segments contain Cloudinary directive tokens like f_auto, q_auto, w_1200, ar_4:5, c_fill, g_auto, e_sharpen:40
    if (/^[a-z]{1,2}_[^/]+(,[a-z]{1,2}_[^/]+)*$/i.test(first)) {
      segments.shift();
      continue;
    }
    break;
  }
  return segments.join('/');
}

/**
 * Transforms a Cloudinary URL into a standardized aspect-ratio & quality preset.
 * Non-Cloudinary HTTPS URLs and data URLs are returned safely untouched.
 */
export function transformCloudinaryPreset(rawUrl: string | undefined, preset: ImagePreset, widthOverride?: number): string {
  const url = String(rawUrl ?? '').trim();
  if (!url || !isCloudinaryUploadUrl(url)) return url;

  const marker = '/image/upload/';
  const idx = url.indexOf(marker);
  if (idx === -1) return url;

  const prefix = url.slice(0, idx + marker.length);
  const rest = stripExistingCloudinaryTransforms(url.slice(idx + marker.length));
  const spec = PRESET_TRANSFORMS[preset];
  const width = widthOverride ?? spec.defaultWidth;
  return `${prefix}${spec.base},w_${width}/${rest}`;
}

export function buildResponsiveSrcSet(
  rawUrl: string | undefined,
  preset: ImagePreset
): { src: string; srcSet?: string; sizes?: string } {
  const url = String(rawUrl ?? '').trim();
  if (!url) return { src: '' };
  if (!isCloudinaryUploadUrl(url)) {
    return { src: url };
  }
  const spec = PRESET_TRANSFORMS[preset];
  return {
    src: transformCloudinaryPreset(url, preset, spec.defaultWidth),
    srcSet: spec.widths.map((w) => `${transformCloudinaryPreset(url, preset, w)} ${w}w`).join(', '),
    sizes: spec.sizes,
  };
}

export function buildCloudinaryPublicId(sku: string, role: PhotoRole, seq = 1): string {
  const safeSku = sku
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 24) || 'CURTAIN';
  const suffix = role === 'installation' ? `room-${String(seq).padStart(2, '0')}` : role;
  return `${safeSku}-${suffix}`;
}

export function buildFabricPhotoAltText(
  fabric: Pick<Fabric, 'name' | 'sku' | 'rollWidthCm' | 'origin' | 'blackoutRating' | 'category'>,
  role: PhotoRole
): string {
  const baseName = fabric.name.trim() || 'Atelier Curtain';
  const skuTag = fabric.sku ? ` (${fabric.sku})` : '';
  switch (role) {
    case 'macro':
      return `${baseName} weave and texture close-up${skuTag}`;
    case 'light_test':
      return fabric.category === 'sheer'
        ? `${baseName} daylight sheer filtration proof${skuTag}`
        : `${baseName} light-blocking proof — ${fabric.blackoutRating}% blackout${skuTag}`;
    case 'installation':
      return `${baseName} installed in a Nairobi home${skuTag}`;
    case 'hero':
    default:
      return `${baseName} — ${fabric.rollWidthCm}cm ${fabric.origin} curtain drapery${skuTag}`;
  }
}

export interface PhotoQualityAssessment {
  ok: boolean;
  warnings: string[];
  aspectRatio?: number;
  resolutionOk: boolean;
  orientationOk: boolean;
}

export function assessPhotoQuality(input: {
  width?: number | null;
  height?: number | null;
  role: PhotoRole;
  sizeBytes?: number | null;
}): PhotoQualityAssessment {
  const warnings: string[] = [];
  const spec = PHOTO_SLOT_SPECS[input.role];
  const width = typeof input.width === 'number' && input.width > 0 ? input.width : null;
  const height = typeof input.height === 'number' && input.height > 0 ? input.height : null;

  let resolutionOk = true;
  let orientationOk = true;
  let aspectRatio: number | undefined;

  if (width && height) {
    const shortSide = Math.min(width, height);
    aspectRatio = Number((width / height).toFixed(2));
    if (shortSide < spec.minShortSidePx) {
      resolutionOk = false;
      warnings.push(
        `Low resolution (${width}×${height}px). Aim for at least ${spec.minShortSidePx}px on the shortest side for crisp zoom.`
      );
    }
    const [minR, maxR] = spec.idealRatioRange;
    if (aspectRatio < minR || aspectRatio > maxR) {
      orientationOk = false;
      if (input.role === 'installation' && aspectRatio < minR) {
        warnings.push(
          `Portrait photo (${width}×${height}px) in a 4:3 Lookbook slot — horizontal framing looks best and avoids heavy cropping.`
        );
      } else if (input.role === 'hero' && aspectRatio > maxR) {
        warnings.push(
          `Wide landscape photo (${width}×${height}px) in a 4:5 Hero Drape slot — vertical framing keeps full folds visible.`
        );
      } else {
        warnings.push(
          `Aspect ratio ${aspectRatio}:1 is unusual for ${spec.shortLabel} (${spec.aspectRatio}) and may crop edges.`
        );
      }
    }
  }

  if (typeof input.sizeBytes === 'number' && input.sizeBytes > 8 * 1024 * 1024) {
    warnings.push('File exceeds the 8 MB limit and must be compressed before upload.');
  }

  return {
    ok: warnings.length === 0,
    warnings,
    aspectRatio,
    resolutionOk,
    orientationOk,
  };
}

export function inferPhotoRoleFromCaption(input: {
  name?: string;
  roleHint?: PhotoRole | 'product';
  index: number;
  hasInstallationCue?: boolean;
}): PhotoRole {
  if (input.roleHint && input.roleHint !== 'product') return input.roleHint;
  const label = String(input.name ?? '').toLowerCase();
  if (/\b(install(ed|ation)?|room|living|bedroom|lounge|house|lookbook|home|client)\b/.test(label)) {
    return 'installation';
  }
  if (/\b(macro|texture|weave|close[- ]?up|closeup|detail|emboss|stitch|pile)\b/.test(label)) {
    return 'macro';
  }
  if (/\b(torch|light[- ]?test|backlit|blackout|opacity|filter|proof)\b/.test(label)) {
    return 'light_test';
  }
  if (input.roleHint === 'product') return 'hero';
  if (input.index === 0) return 'hero';
  if (input.hasInstallationCue) return 'installation';
  return input.index === 1 ? 'macro' : 'installation';
}

export function getFabricGalleryByRole(media: FabricMedia): {
  hero?: FabricPhotoAsset;
  macro?: FabricPhotoAsset;
  lightTest?: FabricPhotoAsset;
  installations: FabricPhotoAsset[];
  all: FabricPhotoAsset[];
} {
  const structured = Array.isArray(media.photos) ? media.photos : [];
  if (structured.length > 0) {
    return {
      hero: structured.find((p) => p.role === 'hero'),
      macro: structured.find((p) => p.role === 'macro'),
      lightTest: structured.find((p) => p.role === 'light_test'),
      installations: structured.filter((p) => p.role === 'installation'),
      all: structured,
    };
  }

  // Seamless fallback for legacy fabrics storing only uploadedPhotoUrl / installationPhotoUrls
  const fallback: FabricPhotoAsset[] = [];
  if (media.uploadedPhotoUrl) {
    fallback.push({
      id: 'legacy-hero',
      role: 'hero',
      url: media.uploadedPhotoUrl,
      altText: '',
      uploadedAt: '',
    });
  }
  for (const [idx, u] of (media.installationPhotoUrls ?? []).entries()) {
    fallback.push({
      id: `legacy-inst-${idx + 1}`,
      role: 'installation',
      url: u,
      altText: '',
      uploadedAt: '',
    });
  }
  return {
    hero: fallback.find((p) => p.role === 'hero'),
    macro: undefined,
    lightTest: undefined,
    installations: fallback.filter((p) => p.role === 'installation'),
    all: fallback,
  };
}

/**
 * Inserts or replaces a structured photo asset on FabricMedia while keeping legacy
 * `uploadedPhotoUrl` and `installationPhotoUrls` perfectly in sync.
 */
export function upsertFabricPhotoAsset(media: FabricMedia, asset: FabricPhotoAsset): FabricMedia {
  const current = Array.isArray(media.photos)
    ? [...media.photos]
    : getFabricGalleryByRole(media).all.map((p) => ({ ...p }));

  let next: FabricPhotoAsset[];
  if (asset.role === 'installation') {
    // Allow multiple installation photos; replace only if same id or url
    const existingIdx = current.findIndex((p) => p.id === asset.id || (p.role === 'installation' && p.url === asset.url));
    if (existingIdx >= 0) {
      current[existingIdx] = asset;
      next = current;
    } else {
      next = [...current, asset];
    }
  } else {
    // Singleton slots: hero, macro, light_test
    const filtered = current.filter((p) => p.role !== asset.role);
    next = [...filtered, asset];
  }

  // Deterministic slot ordering
  const orderIndex = (role: PhotoRole) => PHOTO_ROLES_ORDER.indexOf(role);
  next.sort((a, b) => orderIndex(a.role) - orderIndex(b.role));

  const heroAsset = next.find((p) => p.role === 'hero');
  const installUrls = next.filter((p) => p.role === 'installation').map((p) => p.url);

  return {
    ...media,
    photos: next,
    uploadedPhotoUrl: heroAsset?.url ?? media.uploadedPhotoUrl,
    installationPhotoUrls: installUrls,
  };
}

export function removeFabricPhotoAsset(media: FabricMedia, assetIdOrUrl: string): FabricMedia {
  const current = Array.isArray(media.photos)
    ? [...media.photos]
    : getFabricGalleryByRole(media).all.map((p) => ({ ...p }));
  const next = current.filter((p) => p.id !== assetIdOrUrl && p.url !== assetIdOrUrl);
  const heroAsset = next.find((p) => p.role === 'hero');
  const installUrls = next.filter((p) => p.role === 'installation').map((p) => p.url);

  return {
    ...media,
    photos: next,
    uploadedPhotoUrl: heroAsset?.url,
    installationPhotoUrls: installUrls,
  };
}
