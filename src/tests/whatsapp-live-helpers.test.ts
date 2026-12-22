import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleWhatsAppAdminMessage } from '../lib/ai/whatsapp-admin-router.ts';
import { db } from '../lib/db/repository.ts';
import {
  downloadWhatsAppMediaAsDataUrl,
  getAllowedAdminWhatsAppPhones,
  isEnvAllowlistedAdminPhone,
} from '../lib/integrations/whatsapp-client.ts';

const origEnv = { ...process.env };
const origFetch = globalThis.fetch;

beforeEach(() => {
  db.reset();
  delete process.env.ADMIN_WHATSAPP_PHONES;
  delete process.env.WHATSAPP_ACCESS_TOKEN;
});

afterEach(() => {
  process.env = { ...origEnv };
  globalThis.fetch = origFetch;
  vi.restoreAllMocks();
});

describe('ADMIN_WHATSAPP_PHONES allowlist & Meta media downloader', () => {
  it('parses and normalizes comma-separated ADMIN_WHATSAPP_PHONES entries', () => {
    process.env.ADMIN_WHATSAPP_PHONES = '0722 998 811, +254711000222, 254722998811';
    expect(getAllowedAdminWhatsAppPhones()).toEqual(['254722998811', '254711000222']);
    expect(isEnvAllowlistedAdminPhone('254722998811')).toBe(true);
    expect(isEnvAllowlistedAdminPhone('0711000222')).toBe(true);
    expect(isEnvAllowlistedAdminPhone('254700111222')).toBe(false);
  });

  it('authorizes allowlisted personal phones on WhatsApp Admin Bot while rejecting unlisted numbers', async () => {
    process.env.ADMIN_WHATSAPP_PHONES = '0799887766';

    const allowedReply = await handleWhatsAppAdminMessage(
      { senderPhone: '254799887766', text: 'pulse', simulateFault: 'none', timeoutMs: 200 },
      db
    );
    expect(allowedReply.authorized).toBe(true);

    const blockedReply = await handleWhatsAppAdminMessage(
      { senderPhone: '254700000999', text: 'pulse', simulateFault: 'none', timeoutMs: 200 },
      db
    );
    expect(blockedReply.authorized).toBe(false);

    // Seeded fundi remains blocked unless explicitly allowlisted
    const fundiReply = await handleWhatsAppAdminMessage(
      { senderPhone: '254733445566', text: 'pulse', simulateFault: 'none', timeoutMs: 200 },
      db
    );
    expect(fundiReply.authorized).toBe(false);
  });

  it('downloads valid Meta WhatsApp media as a data URL and rejects unexpected hosts or bad IDs', async () => {
    process.env.WHATSAPP_ACCESS_TOKEN = 'test-meta-token';

    const badId = await downloadWhatsAppMediaAsDataUrl('../etc/passwd');
    expect(badId.ok).toBe(false);

    // SSRF guard: reject non-Meta media host
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ url: 'https://169.254.169.254/latest/meta-data', mime_type: 'image/jpeg' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    ) as unknown as typeof fetch;
    const blockedHost = await downloadWhatsAppMediaAsDataUrl('media_12345678');
    expect(blockedHost.ok).toBe(false);

    // Valid Meta 2-step lookup + binary fetch
    const sampleBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=12345',
            mime_type: 'image/jpeg',
            file_size: sampleBytes.length,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(sampleBytes, { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const okRes = await downloadWhatsAppMediaAsDataUrl('media_987654321');
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.mimeType).toBe('image/jpeg');
      expect(okRes.sizeBytes).toBe(sampleBytes.length);
      expect(okRes.dataUrl).toBe(`data:image/jpeg;base64,${sampleBytes.toString('base64')}`);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
