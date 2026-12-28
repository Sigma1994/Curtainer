import React, { useRef, useState } from 'react';
import { ImagePlus, Link2, CheckCircle2, AlertCircle, AlertTriangle } from 'lucide-react';
import { authFetch } from '../../lib/firebase.ts';
import type { FabricMedia, PhotoRole } from '../../lib/db/types.ts';
import { transformCloudinaryPreset } from '../../lib/media/photo-standards.ts';

interface PhotoUploadControlProps {
  targetType: 'hero' | 'fabric' | 'lookbook' | 'fundi';
  targetId?: string;
  currentUrl?: string;
  label: string;
  role?: PhotoRole;
  aspectRatioClass?: string;
  guidance?: string;
  onUploaded: (optimizedUrl: string, payload?: { media?: FabricMedia | null; qualityWarnings?: string[] }) => void;
}

function readImageDimensions(dataUrl: string): Promise<{ width?: number; height?: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || undefined, height: img.naturalHeight || undefined });
    img.onerror = () => resolve({});
    img.src = dataUrl;
  });
}

export function PhotoUploadControl({
  targetType,
  targetId,
  currentUrl,
  label,
  role,
  aspectRatioClass = 'aspect-[4/3]',
  guidance,
  onUploaded,
}: PhotoUploadControlProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [urlInput, setUrlInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  const handleFileChange = async (file: File | null) => {
    if (!file) return;
    setError(null);
    setSuccessMsg(null);
    setWarnings([]);
    if (file.size > 8 * 1024 * 1024) {
      setError('Image must be smaller than 8 MB.');
      return;
    }
    setBusy(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Could not read file.'));
        reader.readAsDataURL(file);
      });
      const dims = await readImageDimensions(dataUrl);
      const res = await authFetch('/api/media/upload', {
        method: 'POST',
        body: JSON.stringify({
          dataUrl,
          targetType,
          targetId,
          folder: targetType,
          role,
          width: dims.width,
          height: dims.height,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Upload failed.');
        return;
      }
      const nextWarnings = Array.isArray(data.qualityWarnings) ? data.qualityWarnings : [];
      setWarnings(nextWarnings);
      setSuccessMsg('Uploaded & optimized via Cloudinary.');
      onUploaded(data.asset.optimizedUrl, { media: data.media, qualityWarnings: nextWarnings });
    } catch (err) {
      setError((err as Error).message || 'Upload error.');
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleSaveUrl = async () => {
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    setError(null);
    setSuccessMsg(null);
    setWarnings([]);
    setBusy(true);
    try {
      const res = await authFetch('/api/media/upload', {
        method: 'POST',
        body: JSON.stringify({
          externalUrl: trimmed,
          targetType,
          targetId,
          folder: targetType,
          role,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not save URL.');
        return;
      }
      setUrlInput('');
      const nextWarnings = Array.isArray(data.qualityWarnings) ? data.qualityWarnings : [];
      setWarnings(nextWarnings);
      setSuccessMsg('Photo URL saved.');
      onUploaded(data.asset.optimizedUrl, { media: data.media, qualityWarnings: nextWarnings });
    } catch (err) {
      setError((err as Error).message || 'Error saving URL.');
    } finally {
      setBusy(false);
    }
  };

  const previewPreset = role === 'installation' || targetType === 'lookbook' || targetType === 'hero' ? 'lookbook4x3' : 'card4x5';
  const previewSrc = currentUrl ? transformCloudinaryPreset(currentUrl, previewPreset) : '';

  return (
    <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-alabaster)] p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-[var(--ink-primary)]">{label}</span>
        {currentUrl && (
          <span className="text-[11px] font-medium text-[var(--cta-emerald)] inline-flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" />
            Photo linked
          </span>
        )}
      </div>

      {guidance && <p className="text-[11px] text-[var(--ink-muted)] leading-snug">{guidance}</p>}

      {previewSrc && (
        <div className={`${aspectRatioClass} w-28 rounded-md overflow-hidden border border-[var(--border-hairline)] bg-[var(--bg-linen)]`}>
          <img src={previewSrc} alt={label} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic"
          onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
          className="hidden"
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
          className="min-h-[44px] sm:min-h-[36px] px-3.5 py-2 rounded-lg text-xs font-semibold bg-[var(--ink-primary)] text-white hover:bg-[#2F2A26] inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
        >
          <ImagePlus className="w-3.5 h-3.5" />
          {busy ? 'Uploading…' : 'Upload Photo'}
        </button>

        <div className="flex-1 min-w-[180px] flex items-center gap-1.5">
          <input
            type="url"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="Or paste https:// image URL"
            className="min-h-[44px] sm:min-h-[36px] flex-1 px-2.5 py-1.5 text-xs rounded-lg bg-[var(--bg-linen)] border border-[var(--border-hairline)] focus:border-[var(--accent-brass)] focus:outline-none"
          />
          <button
            type="button"
            disabled={busy || !urlInput.trim()}
            onClick={handleSaveUrl}
            className="min-h-[44px] sm:min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium border border-[var(--border-strong)] hover:bg-[var(--bg-linen)] inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
          >
            <Link2 className="w-3.5 h-3.5" />
            Save
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-[11px] text-[var(--status-crimson)] flex items-start gap-1">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          {error}
        </p>
      )}
      {warnings.map((w, i) => (
        <p key={i} role="status" className="text-[11px] text-[var(--status-amber)] flex items-start gap-1">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          {w}
        </p>
      ))}
      {successMsg && (
        <p role="status" aria-live="polite" className="text-[11px] text-[var(--cta-emerald)]">
          {successMsg}
        </p>
      )}
    </div>
  );
}
