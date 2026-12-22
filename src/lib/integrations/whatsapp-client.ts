/**
 * Plug-in-ready Meta WhatsApp Cloud API + Africa's Talking SMS sender.
 * Automatically sends live messages when env credentials are present; otherwise records
 * in the repository outbox with status 'queued_sandbox'.
 */
import { normalizeEastAfricaPhone } from '../phone.ts';

const ALLOWED_MEDIA_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
const MAX_MEDIA_BYTES = 8 * 1024 * 1024; // 8 MB
const ALLOWED_META_MEDIA_HOST_SUFFIXES = ['.fbsbx.com', '.fbcdn.net', '.facebook.com', '.whatsapp.net'];

function normalizeAllowlistPhone(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    return normalizeEastAfricaPhone(trimmed);
  } catch {
    return trimmed.replace(/[^\d]/g, '');
  }
}

export function getAllowedAdminWhatsAppPhones(): string[] {
  const raw = process.env.ADMIN_WHATSAPP_PHONES?.trim() || '';
  if (!raw) return [];
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((entry) => normalizeAllowlistPhone(entry))
        .filter((digits) => digits.length >= 9 && digits.length <= 15)
    )
  );
}

export function isEnvAllowlistedAdminPhone(phone: string): boolean {
  const allowed = getAllowedAdminWhatsAppPhones();
  if (allowed.length === 0) return false;
  const normalized = normalizeAllowlistPhone(phone);
  return Boolean(normalized) && allowed.includes(normalized);
}

function isAllowedMetaMediaUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_META_MEDIA_HOST_SUFFIXES.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix));
  } catch {
    return false;
  }
}

export async function downloadWhatsAppMediaAsDataUrl(
  mediaId: string
): Promise<{ ok: true; dataUrl: string; mimeType: string; sizeBytes: number } | { ok: false; error: string }> {
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  if (!accessToken) {
    return { ok: false, error: 'WHATSAPP_ACCESS_TOKEN is not configured.' };
  }

  const cleanId = String(mediaId ?? '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanId)) {
    return { ok: false, error: 'Invalid WhatsApp media ID.' };
  }

  try {
    const metaRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(cleanId)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!metaRes.ok) {
      return { ok: false, error: `Meta media lookup failed (HTTP ${metaRes.status}).` };
    }

    const meta = (await metaRes.json()) as { url?: string; mime_type?: string; file_size?: number };
    const mediaUrl = String(meta.url || '').trim();
    const mimeType = String(meta.mime_type || '').split(';')[0].trim().toLowerCase();

    if (!mediaUrl || !isAllowedMetaMediaUrl(mediaUrl)) {
      return { ok: false, error: 'Blocked unexpected WhatsApp media URL host.' };
    }
    if (!ALLOWED_MEDIA_MIME_TYPES.has(mimeType)) {
      return { ok: false, error: `Unsupported WhatsApp media type: ${mimeType || 'unknown'}.` };
    }
    if (typeof meta.file_size === 'number' && meta.file_size > MAX_MEDIA_BYTES) {
      return { ok: false, error: 'WhatsApp image exceeds 8 MB limit.' };
    }

    const binRes = await fetch(mediaUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!binRes.ok) {
      return { ok: false, error: `Meta media download failed (HTTP ${binRes.status}).` };
    }

    const bytes = Buffer.from(await binRes.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_MEDIA_BYTES) {
      return { ok: false, error: 'Downloaded WhatsApp image size is out of bounds.' };
    }

    return {
      ok: true,
      dataUrl: `data:${mimeType};base64,${bytes.toString('base64')}`,
      mimeType,
      sizeBytes: bytes.length,
    };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export interface OutboundSendResult {
  ok: boolean;
  provider: 'meta_whatsapp' | 'africastalking_sms' | 'sandbox_outbox';
  externalMessageId?: string;
  error?: string;
}

export function isMetaWhatsAppConfigured(): boolean {
  return Boolean(process.env.WHATSAPP_ACCESS_TOKEN?.trim() && process.env.WHATSAPP_PHONE_NUMBER_ID?.trim());
}

export function isAfricasTalkingConfigured(): boolean {
  return Boolean(process.env.AFRICASTALKING_API_KEY?.trim() && process.env.AFRICASTALKING_USERNAME?.trim());
}

export async function sendWhatsAppMessageLive(params: {
  toPhone: string;
  text: string;
  templateName?: string;
  templateLanguage?: string;
}): Promise<OutboundSendResult> {
  if (!isMetaWhatsAppConfigured()) {
    return { ok: true, provider: 'sandbox_outbox' };
  }

  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN!.trim();
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID!.trim();
  const cleanTo = params.toPhone.replace(/[^\d]/g, '');

  const payload = params.templateName
    ? {
        messaging_product: 'whatsapp',
        to: cleanTo,
        type: 'template',
        template: {
          name: params.templateName,
          language: { code: params.templateLanguage || 'en' },
        },
      }
    : {
        messaging_product: 'whatsapp',
        to: cleanTo,
        type: 'text',
        text: { preview_url: false, body: params.text.slice(0, 4096) },
      };

  try {
    const res = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as { messages?: Array<{ id?: string }>; error?: { message?: string } };
    if (!res.ok) {
      return {
        ok: false,
        provider: 'meta_whatsapp',
        error: data.error?.message || `HTTP ${res.status}`,
      };
    }
    return {
      ok: true,
      provider: 'meta_whatsapp',
      externalMessageId: data.messages?.[0]?.id,
    };
  } catch (err) {
    return {
      ok: false,
      provider: 'meta_whatsapp',
      error: (err as Error).message,
    };
  }
}

export async function sendSmsLive(params: { toPhone: string; message: string }): Promise<OutboundSendResult> {
  if (!isAfricasTalkingConfigured()) {
    return { ok: true, provider: 'sandbox_outbox' };
  }

  const apiKey = process.env.AFRICASTALKING_API_KEY!.trim();
  const username = process.env.AFRICASTALKING_USERNAME!.trim();
  const senderId = process.env.AFRICASTALKING_SENDER_ID?.trim();
  const formattedTo = params.toPhone.startsWith('+') ? params.toPhone : `+${params.toPhone.replace(/[^\d]/g, '')}`;

  const body = new URLSearchParams({
    username,
    to: formattedTo,
    message: params.message.slice(0, 480),
  });
  if (senderId) body.set('from', senderId);

  try {
    const endpoint =
      username === 'sandbox'
        ? 'https://api.sandbox.africastalking.com/version1/messaging'
        : 'https://api.africastalking.com/version1/messaging';
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        apiKey,
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
    const data = (await res.json()) as {
      SMSMessageData?: { Recipients?: Array<{ messageId?: string; status?: string }> };
    };
    if (!res.ok) {
      return { ok: false, provider: 'africastalking_sms', error: `HTTP ${res.status}` };
    }
    const rec = data.SMSMessageData?.Recipients?.[0];
    return {
      ok: true,
      provider: 'africastalking_sms',
      externalMessageId: rec?.messageId,
    };
  } catch (err) {
    return {
      ok: false,
      provider: 'africastalking_sms',
      error: (err as Error).message,
    };
  }
}
