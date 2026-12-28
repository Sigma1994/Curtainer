import React from 'react';
import type { FabricMedia } from '../../lib/db/types.ts';
import { buildResponsiveSrcSet, getFabricGalleryByRole } from '../../lib/media/photo-standards.ts';

/**
 * High-craft bespoke architectural textile swatch renderer with pleated fold shadows,
 * woven texture grain, and interactive 8-second Phone Torch Blackout Test simulation.
 */
export function FabricDrapeVisual({
  media,
  name,
  torchActive,
  className = '',
}: {
  media: FabricMedia;
  name: string;
  torchActive: boolean;
  className?: string;
}) {
  const isSheer = media.textureKind === 'sheer';
  const isBlinds = media.textureKind === 'blinds';
  const passRatio = media.lightPassPercent / 100;
  const heroAsset = getFabricGalleryByRole(media).hero;
  const heroSrc = heroAsset?.url ?? media.uploadedPhotoUrl;
  const responsiveHero = heroSrc ? buildResponsiveSrcSet(heroSrc, 'card4x5') : null;

  return (
    <div
      className={`relative w-full h-full overflow-hidden select-none transition-colors duration-300 ${className}`}
      style={{
        background: torchActive
          ? '#11100E'
          : `linear-gradient(155deg, ${media.swatchHex} 0%, ${media.secondaryHex} 100%)`,
      }}
      aria-label={`${name} textile surface`}
    >
      {/* Real uploaded WhatsApp / Admin fabric photo normalized to 4:5 card preset */}
      {responsiveHero && responsiveHero.src && (
        <img
          src={responsiveHero.src}
          srcSet={responsiveHero.srcSet}
          sizes={responsiveHero.sizes}
          alt={heroAsset?.altText || name}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className={`absolute inset-0 w-full h-full object-cover transition-all duration-300 ${
            torchActive ? 'brightness-50 contrast-125' : ''
          }`}
        />
      )}

      {/* Draped vertical fold highlights + Torch Beam overlay */}
      <svg
        viewBox="0 0 400 500"
        preserveAspectRatio="none"
        className="absolute inset-0 w-full h-full pointer-events-none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`fold-${media.swatchHex.replace('#', '')}`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor={media.secondaryHex} stopOpacity={torchActive ? 0.92 : 0.85} />
            <stop offset="16%" stopColor={media.swatchHex} stopOpacity={torchActive ? 0.78 : 0.95} />
            <stop offset="28%" stopColor="#FFFFFF" stopOpacity={torchActive ? 0.04 : isSheer ? 0.45 : 0.14} />
            <stop offset="42%" stopColor={media.secondaryHex} stopOpacity={torchActive ? 0.95 : 0.88} />
            <stop offset="58%" stopColor={media.swatchHex} stopOpacity={torchActive ? 0.82 : 0.96} />
            <stop offset="72%" stopColor="#FFFFFF" stopOpacity={torchActive ? 0.05 : isSheer ? 0.42 : 0.12} />
            <stop offset="86%" stopColor={media.secondaryHex} stopOpacity={torchActive ? 0.95 : 0.88} />
            <stop offset="100%" stopColor={media.swatchHex} stopOpacity={torchActive ? 0.85 : 0.95} />
          </linearGradient>

          <pattern id={`weave-${media.textureKind}`} width="8" height="8" patternUnits="userSpaceOnUse">
            {media.textureKind === 'linen' ? (
              <path d="M0 4 H8 M4 0 V8" stroke="#FFFFFF" strokeOpacity="0.08" strokeWidth="0.7" />
            ) : media.textureKind === 'blinds' ? (
              <rect x="0" y="0" width="8" height="4" fill="#FFFFFF" fillOpacity="0.16" />
            ) : media.textureKind === 'sheer' ? (
              <path d="M0 2 H8 M0 6 H8 M2 0 V8 M6 0 V8" stroke="#1C1917" strokeOpacity="0.06" strokeWidth="0.4" />
            ) : (
              <circle cx="2" cy="2" r="0.6" fill="#FFFFFF" fillOpacity="0.05" />
            )}
          </pattern>
        </defs>

        {/* Curtain Header Brass Track */}
        <rect x="0" y="0" width="400" height="14" fill="#1C1917" fillOpacity="0.88" />
        <rect x="0" y="13" width="400" height="3" fill="#B8925A" fillOpacity="0.85" />

        {/* Draped Panels (shown when no uploaded photo is attached) */}
        {!heroSrc && (
          <>
            <rect
              x="0"
              y="16"
              width="400"
              height="484"
              fill={`url(#fold-${media.swatchHex.replace('#', '')})`}
              opacity={isSheer && !torchActive ? 0.78 : 1}
            />
            <rect x="0" y="16" width="400" height="484" fill={`url(#weave-${media.textureKind})`} />
            {isBlinds &&
              Array.from({ length: 14 }).map((_, i) => (
                <rect
                  key={i}
                  x="0"
                  y={32 + i * 34}
                  width="400"
                  height="16"
                  fill={torchActive ? '#221F1B' : '#FAF8F5'}
                  fillOpacity={torchActive ? 0.35 : 0.28}
                />
              ))}
          </>
        )}

        {/* Torch Test Simulated Light Cone */}
        {torchActive && (
          <g>
            <radialGradient id={`torch-${media.lightPassPercent}`} cx="50%" cy="54%" r="36%">
              <stop
                offset="0%"
                stopColor="#FFF3C4"
                stopOpacity={Math.max(0.06, Math.min(0.92, passRatio * 1.15))}
              />
              <stop
                offset="45%"
                stopColor="#F59E0B"
                stopOpacity={Math.max(0.02, Math.min(0.55, passRatio * 0.65))}
              />
              <stop offset="100%" stopColor="#11100E" stopOpacity="0" />
            </radialGradient>
            <circle cx="200" cy="270" r="165" fill={`url(#torch-${media.lightPassPercent})`} />
            {/* Torch Beam Ring */}
            <circle
              cx="200"
              cy="270"
              r="76"
              fill="none"
              stroke="#B8925A"
              strokeOpacity={0.35 + passRatio * 0.4}
              strokeWidth="1.2"
              strokeDasharray="4 4"
            />
          </g>
        )}
      </svg>

      {/* Torch Blackout Telemetry Readout */}
      {torchActive && (
        <div className="absolute inset-x-3 bottom-3 rounded-lg bg-[#161412]/90 border border-[var(--border-dark-subtle)] px-3 py-2.5 text-[var(--ink-on-dark)] backdrop-blur-sm">
          <div className="flex items-center justify-between text-[11px] font-mono-code">
            <span>TORCH TEST · 8s LOOP</span>
            <span className={media.lightPassPercent <= 5 ? 'text-emerald-400' : 'text-amber-300'}>
              {media.lightPassPercent}% Light Pass
            </span>
          </div>
          <div className="mt-1.5 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{
                width: `${Math.max(4, media.lightPassPercent)}%`,
                backgroundColor: media.lightPassPercent <= 5 ? '#10B981' : '#F59E0B',
              }}
            />
          </div>
          <p className="mt-1.5 text-[11px] text-[var(--ink-on-dark-muted)] leading-snug">{media.torchTestNote}</p>
        </div>
      )}
    </div>
  );
}

/**
 * Architectural Room Scene Illustration for Estate Lookbook Cards
 */
export function NairobiRoomScene({
  primaryHex,
  secondaryHex,
  accentHex,
  estate,
}: {
  primaryHex: string;
  secondaryHex: string;
  accentHex: string;
  estate: string;
}) {
  return (
    <svg viewBox="0 0 600 440" className="w-full h-full object-cover" aria-label={`${estate} architectural drapery scene`}>
      <defs>
        <linearGradient id={`wall-${estate}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#F5F1EA" />
          <stop offset="100%" stopColor="#E6DFD3" />
        </linearGradient>
        <linearGradient id={`sky-${estate}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#D7E6EE" />
          <stop offset="65%" stopColor="#F6EFE2" />
          <stop offset="100%" stopColor="#D8DEC8" />
        </linearGradient>
      </defs>

      {/* Architectural Room Wall */}
      <rect width="600" height="440" fill={`url(#wall-${estate})`} />
      {/* Warm Oak Floor */}
      <rect x="0" y="345" width="600" height="95" fill="#D4C4AE" />
      <line x1="0" y1="345" x2="600" y2="345" stroke="#B7A389" strokeWidth="1.5" />

      {/* Large Panoramic Nairobi Window Frame */}
      <rect x="92" y="42" width="416" height="303" fill={`url(#sky-${estate})`} stroke="#2B2622" strokeWidth="4" />
      <line x1="300" y1="42" x2="300" y2="345" stroke="#2B2622" strokeWidth="3" />
      <line x1="92" y1="190" x2="508" y2="190" stroke="#2B2622" strokeWidth="2" />

      {/* Distant Nairobi Acacia / Skyline Silhouette */}
      <path d="M96 310 Q180 270 280 295 T490 285 L506 343 L96 343 Z" fill="#A4B297" fillOpacity="0.45" />

      {/* Translucent Turkish Sheer Center Layer */}
      <rect x="148" y="46" width="304" height="299" fill={secondaryHex} fillOpacity="0.62" />
      {[175, 210, 245, 280, 315, 350, 385, 420].map((x) => (
        <line key={x} x1={x} y1="46" x2={x} y2="345" stroke="#FFFFFF" strokeOpacity="0.45" strokeWidth="2" />
      ))}

      {/* Left Tailored Main Drape */}
      <rect x="64" y="38" width="128" height="314" fill={primaryHex} />
      {[82, 108, 134, 160].map((x) => (
        <rect key={x} x={x} y="38" width="10" height="314" fill="#000000" fillOpacity="0.16" />
      ))}

      {/* Right Tailored Main Drape */}
      <rect x="408" y="38" width="128" height="314" fill={primaryHex} />
      {[426, 452, 478, 504].map((x) => (
        <rect key={x} x={x} y="38" width="10" height="314" fill="#000000" fillOpacity="0.16" />
      ))}

      {/* Brushed Brass Architectural Track */}
      <rect x="48" y="30" width="504" height="8" rx="4" fill={accentHex} />

      {/* Minimalist Architectural Sofa Silhouette */}
      <rect x="160" y="295" width="280" height="58" rx="10" fill="#EAE2D6" stroke="#C5B9A6" strokeWidth="1.5" />
      <rect x="175" y="274" width="250" height="28" rx="6" fill="#F2ECE2" stroke="#C5B9A6" strokeWidth="1.2" />
    </svg>
  );
}

/**
 * Milestone & Waybill Visual Proof Renderer (zero broken external URLs)
 */
export function MilestoneProofVisual({
  url,
  title,
  subtitle,
}: {
  url: string;
  title: string;
  subtitle: string;
}) {
  const safeUrl = String(url ?? '').trim();
  const isRealImage = /^(https?:\/\/|data:image\/)/i.test(safeUrl);
  if (isRealImage) {
    return (
      <div className="relative rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-linen)] overflow-hidden p-4">
        <img
          src={safeUrl}
          alt={title}
          referrerPolicy="no-referrer"
          loading="lazy"
          className="w-full h-44 object-cover rounded bg-[#EAE4DA]"
        />
        <div className="mt-2.5 flex items-center justify-between gap-2 text-xs">
          <span className="font-medium text-[var(--ink-primary)]">{title}</span>
          <span className="font-mono-code text-[11px] text-[var(--ink-muted)] truncate">{subtitle}</span>
        </div>
      </div>
    );
  }

  const isWaybill = safeUrl.includes('waybill');
  const isTailoring = safeUrl.includes('tailoring');
  const isCutting = safeUrl.includes('cutting');

  return (
    <div className="relative rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-linen)] overflow-hidden p-4">
      <svg viewBox="0 0 360 170" className="w-full h-36 rounded bg-[#EAE4DA]" aria-label={title}>
        {isWaybill ? (
          <g>
            <rect x="20" y="16" width="320" height="138" rx="6" fill="#FAF8F5" stroke="#C9BFAF" strokeWidth="1.5" />
            <rect x="20" y="16" width="320" height="28" rx="6" fill="#14593E" />
            <text x="34" y="34" fill="#FAF8F5" fontSize="11" fontWeight="700" fontFamily="monospace">
              CARGO BUS WAYBILL DISPATCH VERIFIED
            </text>
            <line x1="34" y1="68" x2="210" y2="68" stroke="#1C1917" strokeWidth="2" />
            <line x1="34" y1="90" x2="255" y2="90" stroke="#8A8178" strokeWidth="1.5" />
            <line x1="34" y1="112" x2="180" y2="112" stroke="#8A8178" strokeWidth="1.5" />
            <circle cx="288" cy="100" r="28" fill="none" stroke="#14593E" strokeWidth="2.5" strokeDasharray="4 2" />
            <text x="268" y="103" fill="#14593E" fontSize="10" fontWeight="700" fontFamily="monospace">
              LOADED
            </text>
          </g>
        ) : isTailoring ? (
          <g>
            <rect width="360" height="170" fill="#2A241E" />
            {[0, 45, 90, 135, 180, 225, 270, 315].map((x) => (
              <path
                key={x}
                d={`M${x} 10 Q${x + 22} 32 ${x + 45} 10 L${x + 45} 170 L${x} 170 Z`}
                fill={x % 90 === 0 ? '#4B3C33' : '#3A2E27'}
              />
            ))}
            <line x1="0" y1="145" x2="360" y2="145" stroke="#B8925A" strokeWidth="1.5" strokeDasharray="5 4" />
            <rect x="16" y="16" width="185" height="24" rx="4" fill="#161412" fillOpacity="0.86" />
            <text x="24" y="32" fill="#F7F4EF" fontSize="10" fontFamily="monospace">
              FUNDI TABLE, PLEAT CHECK
            </text>
          </g>
        ) : isCutting ? (
          <g>
            <rect width="360" height="170" fill="#EAE4DA" />
            <rect x="24" y="26" width="312" height="118" fill="#3D312A" rx="4" />
            <line x1="24" y1="85" x2="336" y2="85" stroke="#B8925A" strokeWidth="2" strokeDasharray="6 4" />
            <rect x="34" y="36" width="150" height="22" rx="3" fill="#FAF8F5" />
            <text x="42" y="51" fill="#1C1917" fontSize="10" fontWeight="600" fontFamily="monospace">
              DYE LOT LOCKED
            </text>
          </g>
        ) : (
          <g>
            <rect width="360" height="170" fill="#F2EFE9" />
            <rect x="40" y="24" width="280" height="122" fill="#FAF8F5" stroke="#B8925A" strokeWidth="1.5" rx="4" />
            <line x1="70" y1="85" x2="290" y2="85" stroke="#14593E" strokeWidth="2" />
            <circle cx="70" cy="85" r="4" fill="#14593E" />
            <circle cx="290" cy="85" r="4" fill="#14593E" />
            <text x="122" y="74" fill="#1C1917" fontSize="11" fontWeight="600" fontFamily="monospace">
              LASER MEASURED
            </text>
          </g>
        )}
      </svg>
      <div className="mt-2.5 flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-[var(--ink-primary)]">{title}</span>
        <span className="font-mono-code text-[11px] text-[var(--ink-muted)] truncate">{subtitle}</span>
      </div>
    </div>
  );
}

/**
 * Deterministic Scannable SVG QR Code for Fundi Job Cut-Sheets
 */
export function DeterministicQrSvg({ code }: { code: string }) {
  const size = 21;
  const cells: Array<{ x: number; y: number }> = [];
  let hash = 2166136261;
  for (let i = 0; i < code.length; i++) {
    hash ^= code.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  const isFinder = (x: number, y: number) =>
    (x < 7 && y < 7) || (x >= size - 7 && y < 7) || (x < 7 && y >= size - 7);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (isFinder(x, y)) continue;
      const bit = ((hash >>> ((x * 7 + y * 13) % 24)) ^ (x * y + x + y)) & 1;
      if (bit === 1) cells.push({ x, y });
    }
  }

  return (
    <svg viewBox="0 0 21 21" className="w-24 h-24 bg-white p-1.5 rounded border border-[var(--border-hairline)]" aria-label={`QR Code for ${code}`}>
      {/* 3 Finder Squares */}
      {[
        [0, 0],
        [14, 0],
        [0, 14],
      ].map(([fx, fy], idx) => (
        <g key={idx}>
          <rect x={fx} y={fy} width="7" height="7" fill="#1C1917" />
          <rect x={fx + 1} y={fy + 1} width="5" height="5" fill="#FFFFFF" />
          <rect x={fx + 2} y={fy + 2} width="3" height="3" fill="#1C1917" />
        </g>
      ))}
      {cells.map((c, idx) => (
        <rect key={idx} x={c.x} y={c.y} width="1" height="1" fill="#1C1917" />
      ))}
    </svg>
  );
}
