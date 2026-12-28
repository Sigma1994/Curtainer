import crypto from 'crypto';

export interface CloudinaryConfigStatus {
  configured: boolean;
  cloudName: string | null;
  folderPrefix: string;
}

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024; // 8 MB

export function getCloudinaryStatus(): CloudinaryConfigStatus {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim() || '';
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim() || '';
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim() || '';
  return {
    configured: Boolean(cloudName && apiKey && apiSecret),
    cloudName: cloudName || null,
    folderPrefix: process.env.CLOUDINARY_FOLDER?.trim() || 'al-noor-atelier',
  };
}

export function validateSafeHttpsImageUrl(rawUrl: string): { ok: boolean; url?: string; error?: string } {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return { ok: false, error: 'Image URL is required.' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid https:// image URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only https:// image URLs are allowed.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host === '169.254.169.254'
  ) {
    return { ok: false, error: 'Private or loopback URLs are not allowed.' };
  }
  return { ok: true, url: parsed.toString() };
}

/**
 * Injects Cloudinary automatic WebP/AVIF & quality optimization (f_auto,q_auto)
 * for faster mobile loading in Nairobi on Safaricom/Airtel data.
 */
export function buildOptimizedCloudinaryUrl(secureUrl: string): string {
  if (!secureUrl.includes('res.cloudinary.com') || !secureUrl.includes('/image/upload/')) {
    return secureUrl;
  }
  if (secureUrl.includes('/image/upload/f_auto')) {
    return secureUrl;
  }
  return secureUrl.replace('/image/upload/', '/image/upload/f_auto,q_auto,w_1200,c_limit/');
}

export async function uploadImageToCloudinary(input: {
  dataUrl: string;
  folder?: string;
  publicIdHint?: string;
}): Promise<
  | {
      ok: true;
      provider: 'cloudinary';
      publicId: string;
      url: string;
      optimizedUrl: string;
      mimeType: string;
      sizeBytes: number;
      width?: number;
      height?: number;
    }
  | { ok: false; status: number; error: string }
> {
  const status = getCloudinaryStatus();
  if (!status.configured) {
    return {
      ok: false,
      status: 503,
      error:
        'Cloudinary is not configured yet. Add CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in Secrets — or paste a direct https:// image URL below.',
    };
  }

  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(input.dataUrl.trim());
  if (!match) {
    return { ok: false, status: 400, error: 'Upload must be a valid base64 image data URL.' };
  }

  const mimeType = match[1].toLowerCase();
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    return { ok: false, status: 400, error: 'Only JPEG, PNG, WebP, or HEIC images are allowed.' };
  }

  const rawBytes = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (rawBytes.length === 0 || rawBytes.length > MAX_UPLOAD_BYTES) {
    return { ok: false, status: 400, error: 'Image must be between 1 byte and 8 MB.' };
  }

  const cloudName = process.env.CLOUDINARY_CLOUD_NAME!.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY!.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET!.trim();
  const subFolder = (input.folder || 'general').replace(/[^a-zA-Z0-9_/-]/g, '');
  const fullFolder = `${status.folderPrefix}/${subFolder}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const safePublicId = input.publicIdHint
    ? `${input.publicIdHint.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40)}-${timestamp}`
    : `img-${timestamp}-${crypto.randomBytes(3).toString('hex')}`;

  // Cloudinary signed upload SHA-1 signature (alphabetical parameters)
  const paramsToSign = `folder=${fullFolder}&public_id=${safePublicId}&timestamp=${timestamp}`;
  const signature = crypto.createHash('sha1').update(`${paramsToSign}${apiSecret}`).digest('hex');

  const form = new FormData();
  form.append('file', input.dataUrl);
  form.append('api_key', apiKey);
  form.append('timestamp', String(timestamp));
  form.append('signature', signature);
  form.append('folder', fullFolder);
  form.append('public_id', safePublicId);

  try {
    const res = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await res.json()) as {
      secure_url?: string;
      public_id?: string;
      bytes?: number;
      width?: number;
      height?: number;
      error?: { message?: string };
    };
    if (!res.ok || !data.secure_url) {
      return {
        ok: false,
        status: 502,
        error: data.error?.message || `Cloudinary upload failed (HTTP ${res.status}).`,
      };
    }
    return {
      ok: true,
      provider: 'cloudinary',
      publicId: data.public_id ?? `${fullFolder}/${safePublicId}`,
      url: data.secure_url,
      optimizedUrl: buildOptimizedCloudinaryUrl(data.secure_url),
      mimeType,
      sizeBytes: data.bytes ?? rawBytes.length,
      width: typeof data.width === 'number' ? data.width : undefined,
      height: typeof data.height === 'number' ? data.height : undefined,
    };
  } catch (err) {
    return { ok: false, status: 502, error: `Cloudinary upload error: ${(err as Error).message}` };
  }
}
