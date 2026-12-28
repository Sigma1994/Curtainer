import React from 'react';
import type { InstallationGalleryItem } from '../../lib/db/types.ts';
import { PhotoUploadControl } from './PhotoUploadControl.tsx';

interface ShowroomMediaPanelProps {
  heroImageUrl?: string;
  gallery?: InstallationGalleryItem[];
  onUpdated: (message: string) => void;
}

export function ShowroomMediaPanel({ heroImageUrl, gallery = [], onUpdated }: ShowroomMediaPanelProps) {
  return (
    <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-5 space-y-5">
      <div>
        <h3 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
          Showroom Banner &amp; Lookbook
        </h3>
        <p className="text-xs text-[var(--ink-muted)] mt-0.5">
          Upload real Nairobi installation photos for your homepage hero and lookbook cards.
        </p>
      </div>

      <PhotoUploadControl
        targetType="hero"
        currentUrl={heroImageUrl}
        label="Homepage Hero Banner"
        onUploaded={() => onUpdated('Homepage hero banner updated.')}
      />

      {gallery.length > 0 && (
        <div className="space-y-2.5">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
            Nairobi Lookbook Installations
          </h4>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {gallery.map((item) => (
              <PhotoUploadControl
                key={item.id}
                targetType="lookbook"
                targetId={item.id}
                currentUrl={item.uploadedImageUrl}
                label={`${item.estate} — ${item.title}`}
                onUploaded={() => onUpdated(`Updated photo for ${item.estate}.`)}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
