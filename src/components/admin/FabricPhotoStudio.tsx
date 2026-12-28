import React, { useState } from 'react';
import { AlertTriangle, Trash2 } from 'lucide-react';
import { authFetch } from '../../lib/firebase.ts';
import type { FabricMedia, PhotoRole } from '../../lib/db/types.ts';
import {
  getFabricGalleryByRole,
  PHOTO_ROLES_ORDER,
  PHOTO_SLOT_SPECS,
  transformCloudinaryPreset,
} from '../../lib/media/photo-standards.ts';
import type { AdminFabric } from './adminConstants.ts';
import { PhotoUploadControl } from './PhotoUploadControl.tsx';

interface FabricPhotoStudioProps {
  fabric: AdminFabric;
  onMediaUpdated: (nextMedia: FabricMedia, message: string) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function FabricPhotoStudio({ fabric, onMediaUpdated, onNotify }: FabricPhotoStudioProps) {
  const [activeRole, setActiveRole] = useState<PhotoRole>('hero');
  const [removingId, setRemovingId] = useState<string | null>(null);

  const grouped = getFabricGalleryByRole(fabric.media);
  const spec = PHOTO_SLOT_SPECS[activeRole];

  const slotPhotos = (role: PhotoRole) => {
    if (role === 'hero') return grouped.hero ? [grouped.hero] : [];
    if (role === 'macro') return grouped.macro ? [grouped.macro] : [];
    if (role === 'light_test') return grouped.lightTest ? [grouped.lightTest] : [];
    return grouped.installations;
  };

  const currentPhotos = slotPhotos(activeRole);

  const handleRemove = async (assetIdOrUrl: string) => {
    setRemovingId(assetIdOrUrl);
    try {
      const res = await authFetch(`/api/fabrics/${encodeURIComponent(fabric.id)}/photos`, {
        method: 'DELETE',
        body: JSON.stringify({ assetId: assetIdOrUrl }),
      });
      const data = await res.json();
      if (!res.ok) {
        onNotify(data.error || 'Could not remove photo.', true);
        return;
      }
      onMediaUpdated(data.media as FabricMedia, `Removed ${spec.shortLabel} photo from ${fabric.sku}.`);
    } catch (err) {
      onNotify((err as Error).message || 'Could not remove photo.', true);
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {PHOTO_ROLES_ORDER.map((role) => {
          const s = PHOTO_SLOT_SPECS[role];
          const count = slotPhotos(role).length;
          const isActive = activeRole === role;
          return (
            <button
              key={role}
              type="button"
              onClick={() => setActiveRole(role)}
              className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                isActive
                  ? 'border-[var(--accent-brass)] bg-[var(--bg-linen)] ring-1 ring-[var(--accent-brass)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-alabaster)] hover:bg-[var(--bg-linen)]'
              }`}
            >
              <span className="text-[11px] font-semibold text-[var(--ink-primary)] block truncate">
                {s.shortLabel}
              </span>
              <span className="text-[10px] text-[var(--ink-muted)] font-mono-code block mt-0.5">
                {s.aspectRatio} · {count > 0 ? `${count} set` : 'empty'}
              </span>
            </button>
          );
        })}
      </div>

      {currentPhotos.length > 0 && (
        <div className="space-y-2">
          <p className="text-[11px] font-semibold text-[var(--ink-secondary)]">
            Current {spec.shortLabel} {currentPhotos.length > 1 ? `(${currentPhotos.length})` : ''}
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {currentPhotos.map((photo) => {
              const previewUrl = transformCloudinaryPreset(photo.url, spec.preset);
              const deleteKey = photo.id && !photo.id.startsWith('legacy-') ? photo.id : photo.url;
              return (
                <div
                  key={photo.id || photo.url}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-linen)] overflow-hidden"
                >
                  <div className={`${spec.aspectCssClass} w-full bg-[var(--bg-stone-elevated)] relative`}>
                    <img
                      src={previewUrl}
                      alt={photo.altText || `${fabric.name} ${spec.shortLabel}`}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                    <button
                      type="button"
                      disabled={removingId === deleteKey}
                      onClick={() => handleRemove(deleteKey)}
                      aria-label={`Remove ${spec.shortLabel} photo`}
                      className="absolute top-1.5 right-1.5 p-1.5 rounded-md bg-black/70 text-white hover:bg-[var(--status-crimson)] disabled:opacity-50 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="p-2 space-y-1">
                    <p className="text-[10px] font-mono-code text-[var(--ink-muted)] truncate">
                      {photo.width && photo.height ? `${photo.width}×${photo.height}px` : spec.aspectRatio}
                      {photo.uploadedVia ? ` · ${photo.uploadedVia}` : ''}
                    </p>
                    {photo.qualityWarnings && photo.qualityWarnings.length > 0 && (
                      <p className="text-[10px] text-[var(--status-amber)] flex items-start gap-1 leading-tight">
                        <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                        <span>{photo.qualityWarnings[0]}</span>
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <PhotoUploadControl
        targetType="fabric"
        targetId={fabric.id}
        role={activeRole}
        aspectRatioClass={spec.aspectCssClass}
        guidance={spec.guidance}
        label={`${activeRole === 'installation' ? 'Add' : currentPhotos.length > 0 ? 'Replace' : 'Upload'} ${spec.label}`}
        onUploaded={(url, payload) => {
          const nextMedia: FabricMedia = payload?.media
            ? payload.media
            : {
                ...fabric.media,
                uploadedPhotoUrl: activeRole === 'hero' ? url : fabric.media.uploadedPhotoUrl,
              };
          onMediaUpdated(nextMedia, `Updated ${spec.shortLabel} photo for ${fabric.sku}.`);
        }}
      />
    </div>
  );
}
