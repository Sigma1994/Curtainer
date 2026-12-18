export class PhoneValidationError extends Error {
  statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'PhoneValidationError';
  }
}

/**
 * Normalizes Kenyan (+254 / 07XX / 01XX) and Ugandan (+256) mobile numbers.
 * Rejects malformed numbers with PhoneValidationError (400).
 */
export function normalizeEastAfricaPhone(raw: string): string {
  if (!raw || typeof raw !== 'string') {
    throw new PhoneValidationError('Phone number is required.');
  }

  const cleaned = raw.replace(/[\s\-().]/g, '');

  // Kenyan formats: +2547XXXXXXXX, 2547XXXXXXXX, 07XXXXXXXX, +2541XXXXXXXX, 2541XXXXXXXX, 01XXXXXXXX
  if (/^\+?254[71]\d{8}$/.test(cleaned)) {
    return cleaned.replace(/^\+/, '');
  }
  if (/^0[71]\d{8}$/.test(cleaned)) {
    return `254${cleaned.slice(1)}`;
  }

  // Ugandan B2B formats: +2567XXXXXXXX, 2567XXXXXXXX
  if (/^\+?2567\d{8}$/.test(cleaned)) {
    return cleaned.replace(/^\+/, '');
  }

  throw new PhoneValidationError(
    'Invalid East African mobile number. Use Safaricom/Airtel 07XX..., 01XX..., +254..., or +256...'
  );
}

export function normalizeKenyanMpesaPhone(raw: string): string {
  const normalized = normalizeEastAfricaPhone(raw);
  if (!normalized.startsWith('254')) {
    throw new PhoneValidationError('M-Pesa STK Push requires a Kenyan +254 Safaricom or Airtel number.');
  }
  return normalized;
}
