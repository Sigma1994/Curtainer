/**
 * Plug-in-ready Safaricom Daraja API client (STK Push, OAuth Token Cache, STK Query).
 * Automatically activates live HTTPS requests when all 4 Daraja secrets are configured:
 *   DARAJA_CONSUMER_KEY, DARAJA_CONSUMER_SECRET, DARAJA_SHORTCODE, DARAJA_PASSKEY
 * Optional: DARAJA_ENV ('production' | 'sandbox'), DARAJA_CALLBACK_URL
 */

export interface DarajaConfig {
  mode: 'live' | 'sandbox_mock';
  baseUrl: string;
  consumerKey: string;
  consumerSecret: string;
  shortcode: string;
  passkey: string;
  callbackUrl: string;
}

let cachedToken: { token: string; expiresAtMs: number } | null = null;

export function getDarajaConfig(): DarajaConfig {
  const consumerKey = process.env.DARAJA_CONSUMER_KEY?.trim() ?? '';
  const consumerSecret = process.env.DARAJA_CONSUMER_SECRET?.trim() ?? '';
  const shortcode = process.env.DARAJA_SHORTCODE?.trim() ?? '';
  const passkey = process.env.DARAJA_PASSKEY?.trim() ?? '';
  const isProd = process.env.DARAJA_ENV === 'production';
  const appUrl = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');
  const callbackUrl = process.env.DARAJA_CALLBACK_URL?.trim() || `${appUrl}/api/mpesa/callback`;
  const configured = Boolean(consumerKey && consumerSecret && shortcode && passkey);

  return {
    mode: configured ? 'live' : 'sandbox_mock',
    baseUrl: isProd ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke',
    consumerKey,
    consumerSecret,
    shortcode,
    passkey,
    callbackUrl,
  };
}

function getDarajaTimestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    String(d.getUTCFullYear()) +
    pad(d.getUTCMonth() + 1) +
    pad(d.getUTCDate()) +
    pad(d.getUTCHours()) +
    pad(d.getUTCMinutes()) +
    pad(d.getUTCSeconds())
  );
}

export async function getDarajaAccessToken(config = getDarajaConfig()): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAtMs) {
    return cachedToken.token;
  }
  const creds = Buffer.from(`${config.consumerKey}:${config.consumerSecret}`).toString('base64');
  const res = await fetch(`${config.baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${creds}` },
  });
  if (!res.ok) {
    throw new Error(`Daraja OAuth failed with HTTP ${res.status}`);
  }
  const data = (await res.json()) as { access_token?: string; expires_in?: string | number };
  if (!data.access_token) {
    throw new Error('Daraja OAuth response missing access_token');
  }
  const ttlSec = Math.max(60, Number(data.expires_in ?? 3500) - 60);
  cachedToken = { token: data.access_token, expiresAtMs: Date.now() + ttlSec * 1000 };
  return data.access_token;
}

export async function sendDarajaStkPushLive(params: {
  phone: string; // 2547XXXXXXXX
  amountKes: number;
  accountReference: string;
  transactionDesc: string;
}): Promise<{ checkoutRequestId: string; merchantRequestId: string; customerMessage?: string }> {
  const config = getDarajaConfig();
  const token = await getDarajaAccessToken(config);
  const timestamp = getDarajaTimestamp();
  const password = Buffer.from(`${config.shortcode}${config.passkey}${timestamp}`).toString('base64');

  const res = await fetch(`${config.baseUrl}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      BusinessShortCode: config.shortcode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: 'CustomerPayBillOnline',
      Amount: Math.round(params.amountKes),
      PartyA: params.phone,
      PartyB: config.shortcode,
      PhoneNumber: params.phone,
      CallBackURL: config.callbackUrl,
      AccountReference: params.accountReference.slice(0, 12),
      TransactionDesc: params.transactionDesc.slice(0, 20),
    }),
  });

  const data = (await res.json()) as {
    CheckoutRequestID?: string;
    MerchantRequestID?: string;
    CustomerMessage?: string;
    errorMessage?: string;
  };
  if (!res.ok || !data.CheckoutRequestID) {
    throw new Error(data.errorMessage || `Daraja STK Push failed with HTTP ${res.status}`);
  }
  return {
    checkoutRequestId: data.CheckoutRequestID,
    merchantRequestId: data.MerchantRequestID ?? data.CheckoutRequestID,
    customerMessage: data.CustomerMessage,
  };
}

export async function queryDarajaStkLive(checkoutRequestId: string): Promise<{
  resultCode: number | null;
  resultDesc: string;
}> {
  const config = getDarajaConfig();
  const token = await getDarajaAccessToken(config);
  const timestamp = getDarajaTimestamp();
  const password = Buffer.from(`${config.shortcode}${config.passkey}${timestamp}`).toString('base64');

  const res = await fetch(`${config.baseUrl}/mpesa/stkpushquery/v1/query`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      BusinessShortCode: config.shortcode,
      Password: password,
      Timestamp: timestamp,
      CheckoutRequestID: checkoutRequestId,
    }),
  });

  const data = (await res.json()) as { ResultCode?: string | number; ResultDesc?: string; errorMessage?: string };
  if (!res.ok) {
    throw new Error(data.errorMessage || `Daraja STK Query failed with HTTP ${res.status}`);
  }
  return {
    resultCode: data.ResultCode !== undefined ? Number(data.ResultCode) : null,
    resultDesc: data.ResultDesc ?? 'Pending',
  };
}
