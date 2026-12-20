/**
 * Plug-in-ready Meta WhatsApp Cloud API + Africa's Talking SMS sender.
 * Automatically sends live messages when env credentials are present; otherwise records
 * in the repository outbox with status 'queued_sandbox'.
 */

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
