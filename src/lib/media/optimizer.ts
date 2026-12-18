export interface MediaOptimizationSpec {
  aspectRatio: '4:5';
  stripExif: true;
  iccProfile: 'sRGB';
  allowGenerativeColorBoost: false;
  maxVideoLoopKb: 900;
  maxVideoDurationSec: 8;
  videoCodec: 'h264';
  placeholderType: 'blurhash';
}

export const ATELIER_MEDIA_POLICY: MediaOptimizationSpec = {
  aspectRatio: '4:5',
  stripExif: true,
  iccProfile: 'sRGB',
  allowGenerativeColorBoost: false,
  maxVideoLoopKb: 900,
  maxVideoDurationSec: 8,
  videoCodec: 'h264',
  placeholderType: 'blurhash',
};

export function validateMediaAsset(input: { sizeKb: number; durationSec?: number; colorModified?: boolean }) {
  if (input.colorModified) {
    return { valid: false, reason: 'Generative color saturation forbidden — physical swatch fidelity required.' };
  }
  if (input.durationSec !== undefined && input.durationSec > ATELIER_MEDIA_POLICY.maxVideoDurationSec) {
    return { valid: false, reason: 'Torch test video loop exceeds 8-second ceiling.' };
  }
  if (input.sizeKb > ATELIER_MEDIA_POLICY.maxVideoLoopKb) {
    return { valid: false, reason: 'Asset exceeds 900KB Slow-3G Eastleigh bandwidth budget.' };
  }
  return { valid: true, policy: ATELIER_MEDIA_POLICY };
}
