import crypto from 'crypto';
import { db, SHOP_ID, type AtelierRepository } from './db/repository.ts';
import type { MpesaPurpose, MpesaTransaction, Order } from './db/types.ts';
import { reserveFabricMetersAtomic } from './inventory.ts';
import { normalizeKenyanMpesaPhone } from './phone.ts';

export interface InitiateStkInput {
  phone: string;
  amountKes: number;
  purpose: MpesaPurpose;
  leadId?: string;
  orderId?: string;
  customerName?: string;
  estate?: string;
  visitDate?: string;
  visitSlot?: string;
}

export interface StkCallbackPayload {
  eventId: string;
  checkoutRequestId: string;
  resultCode: number; // 0 = success, 1032 = user cancelled, 1037 = timeout
  resultDesc?: string;
  mpesaReceipt?: string;
  amountKes?: number;
  phone?: string;
  fabricIdToLock?: string;
  metersToLock?: number;
}

export interface C2bPaybillPayload {
  eventId: string;
  accountReference: string; // e.g. QT4092 or ORD8821
  mpesaReceipt: string;
  phone: string;
  amountKes: number;
}

export function initiateStkPush(input: InitiateStkInput, repo: AtelierRepository = db) {
  const normalizedPhone = normalizeKenyanMpesaPhone(input.phone);
  if (!Number.isFinite(input.amountKes) || input.amountKes <= 0) {
    throw new Error('Amount in KES must be greater than zero.');
  }

  const state = repo.getRawState();
  const suffix = Math.random().toString(36).slice(2, 8).toUpperCase();
  const checkoutRequestId = `ws_CO_${Date.now()}_${suffix}`;
  const merchantRequestId = `MR_${Date.now()}_${suffix}`;
  const expiresAt = new Date(Date.now() + 30_000).toISOString();

  const tx: MpesaTransaction = {
    id: `mp-${Date.now()}-${suffix}`,
    shopId: SHOP_ID,
    leadId: input.leadId,
    orderId: input.orderId,
    checkoutRequestId,
    merchantRequestId,
    phone: normalizedPhone,
    amountKes: Math.round(input.amountKes),
    purpose: input.purpose,
    status: 'pending',
    rawPayload: {
      customerName: input.customerName,
      estate: input.estate,
      visitDate: input.visitDate,
      visitSlot: input.visitSlot,
    },
    createdAt: new Date().toISOString(),
  };

  state.mpesaTransactions.unshift(tx);

  return {
    checkoutRequestId,
    merchantRequestId,
    phone: normalizedPhone,
    amountKes: tx.amountKes,
    expiresAt,
    darajaMode: process.env.DARAJA_ENV === 'production' ? 'production' : 'sandbox',
  };
}

export async function processDarajaCallback(payload: StkCallbackPayload, repo: AtelierRepository = db) {
  return repo.getWebhookMutex().runExclusive(async () => {
    const state = repo.getRawState();
    const idempotencyKey = `daraja_stk:${payload.eventId}`;

    // 1. Check webhook_idempotency or duplicate mpesa_receipt
    if (state.webhookIdempotency.has(idempotencyKey)) {
      return { ok: true, deduplicated: true, reason: 'Duplicate webhook event_id' };
    }
    if (
      payload.mpesaReceipt &&
      state.mpesaTransactions.some((t) => t.mpesaReceipt === payload.mpesaReceipt && t.status === 'completed')
    ) {
      state.webhookIdempotency.set(idempotencyKey, new Date().toISOString());
      return { ok: true, deduplicated: true, reason: 'Duplicate mpesa_receipt' };
    }

    const tx = state.mpesaTransactions.find((t) => t.checkoutRequestId === payload.checkoutRequestId);
    if (!tx) {
      return { ok: false, code: 'TX_NOT_FOUND', message: 'CheckoutRequestID not found.' };
    }

    // Record idempotency key immediately
    state.webhookIdempotency.set(idempotencyKey, new Date().toISOString());

    if (payload.resultCode !== 0) {
      tx.status = 'failed';
      tx.rawPayload = { ...tx.rawPayload, resultCode: payload.resultCode, resultDesc: payload.resultDesc };
      return {
        ok: true,
        deduplicated: false,
        status: 'failed',
        resultCode: payload.resultCode,
        resultDesc: payload.resultDesc || 'Transaction cancelled or timed out',
      };
    }

    const receipt = payload.mpesaReceipt || `UA${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
    tx.status = 'completed';
    tx.mpesaReceipt = receipt;
    tx.rawPayload = { ...tx.rawPayload, callback: payload };

    const result = await applyCompletedPaymentEffects(tx, payload.fabricIdToLock, payload.metersToLock, repo);

    return {
      ok: true,
      deduplicated: false,
      status: 'completed',
      mpesaReceipt: receipt,
      ...result,
    };
  });
}

export async function processC2bPaybill(payload: C2bPaybillPayload, repo: AtelierRepository = db) {
  return repo.getWebhookMutex().runExclusive(async () => {
    const state = repo.getRawState();
    const idempotencyKey = `daraja_c2b:${payload.eventId}`;
    const normalizedPhone = normalizeKenyanMpesaPhone(payload.phone);

    if (
      state.webhookIdempotency.has(idempotencyKey) ||
      state.mpesaTransactions.some((t) => t.mpesaReceipt === payload.mpesaReceipt && t.status === 'completed')
    ) {
      state.webhookIdempotency.set(idempotencyKey, new Date().toISOString());
      return { ok: true, deduplicated: true };
    }

    state.webhookIdempotency.set(idempotencyKey, new Date().toISOString());

    const refClean = payload.accountReference.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    const matchedLead = state.leads.find(
      (l) => l.leadCode.replace(/[^a-zA-Z0-9]/g, '').toUpperCase() === refClean
    );
    const matchedOrder = state.orders.find(
      (o) => o.orderCode.replace(/[^a-zA-Z0-9]/g, '').toUpperCase() === refClean
    );

    // Also resolve any pending STK transaction for the same lead/order or phone
    const pendingTx = state.mpesaTransactions.find(
      (t) =>
        t.status === 'pending' &&
        ((matchedLead && t.leadId === matchedLead.id) ||
          (matchedOrder && t.orderId === matchedOrder.id) ||
          t.phone === normalizedPhone)
    );

    let tx: MpesaTransaction;
    if (pendingTx) {
      pendingTx.status = 'completed';
      pendingTx.mpesaReceipt = payload.mpesaReceipt;
      pendingTx.amountKes = payload.amountKes;
      pendingTx.rawPayload = { ...pendingTx.rawPayload, c2bFallback: payload };
      tx = pendingTx;
    } else {
      tx = {
        id: `mp-c2b-${Date.now()}`,
        shopId: SHOP_ID,
        leadId: matchedLead?.id,
        orderId: matchedOrder?.id,
        mpesaReceipt: payload.mpesaReceipt,
        phone: normalizedPhone,
        amountKes: payload.amountKes,
        purpose: matchedOrder ? 'balance' : 'visit_fee',
        status: 'completed',
        rawPayload: { c2bDirect: payload },
        createdAt: new Date().toISOString(),
      };
      state.mpesaTransactions.unshift(tx);
    }

    const result = await applyCompletedPaymentEffects(tx, undefined, undefined, repo);
    return {
      ok: true,
      deduplicated: false,
      status: 'completed',
      mpesaReceipt: payload.mpesaReceipt,
      ...result,
    };
  });
}

async function applyCompletedPaymentEffects(
  tx: MpesaTransaction,
  fabricIdToLock: string | undefined,
  metersToLock: number | undefined,
  repo: AtelierRepository
) {
  const state = repo.getRawState();
  let order: Order | undefined;
  let rollLockResult = null;

  if (tx.orderId) {
    order = state.orders.find((o) => o.id === tx.orderId);
    if (order) {
      order.depositPaidKes += tx.amountKes;
    }
  } else if (tx.leadId) {
    const lead = state.leads.find((l) => l.id === tx.leadId);
    if (lead) {
      lead.status = tx.purpose === 'visit_fee' ? 'visit_booked' : 'converted';
      lead.claimedAt = lead.claimedAt ?? new Date().toISOString();

      // Check if an order already exists for this lead
      order = state.orders.find((o) => o.leadId === lead.id);
      if (!order) {
        const orderCode = repo.nextOrderCode();
        const estateRaw = (lead.estate || 'Nairobi').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);
        const token = `${estateRaw || 'order'}-${crypto.randomBytes(6).toString('base64url').toLowerCase()}`;
        order = {
          id: `ord-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          shopId: SHOP_ID,
          orderCode,
          trackingToken: token,
          orderType: 'retail',
          leadId: lead.id,
          customerName: (tx.rawPayload?.customerName as string) || lead.customerName || 'Valued Client',
          customerPhone: lead.customerPhone,
          estateOrTown: (tx.rawPayload?.estate as string) || lead.estate || 'Kilimani, Nairobi',
          totalAgreedKes: lead.estMaxKes || tx.amountKes,
          visitFeeCreditedKes: tx.purpose === 'visit_fee' ? tx.amountKes : 0,
          depositPaidKes: tx.amountKes,
          paymentMethod: 'mpesa',
          status: 'visit_booked',
          sourceChannel: lead.sourceChannel,
          milestonePhotos: [
            {
              stage: 'visit_booked',
              label: 'Home Swatch & Laser Visit Confirmed',
              url: 'svg://visit-booked',
              timestamp: new Date().toISOString(),
              note: `M-Pesa Receipt ${tx.mpesaReceipt} verified. Technician assigned.`,
            },
          ],
          createdAt: new Date().toISOString(),
        };
        state.orders.unshift(order);
        tx.orderId = order.id;
      } else {
        order.depositPaidKes += tx.amountKes;
        if (tx.purpose === 'visit_fee') {
          order.visitFeeCreditedKes = tx.amountKes;
        }
      }
    }
  }

  // Optional atomic roll lock on deposit — linked to order.stockAllocations for cut/cancel settlement
  if (fabricIdToLock && metersToLock && metersToLock > 0) {
    rollLockResult = await reserveFabricMetersAtomic(
      {
        fabricId: fabricIdToLock,
        metersNeeded: metersToLock,
        orderId: order?.id,
        referenceType: 'mpesa',
        referenceCode: tx.mpesaReceipt || order?.orderCode,
        actor: 'M-Pesa Callback',
        note: `M-Pesa ${tx.purpose} ${tx.mpesaReceipt ?? ''}`.trim(),
      },
      repo
    );
  }

  const assignedTech = state.users.find((u) => u.role === 'salesman') ?? state.users[0];
  repo.pushOutboxMessage(
    tx.phone,
    `Al-Noor Atelier: M-Pesa receipt ${tx.mpesaReceipt} (KES ${tx.amountKes.toLocaleString()}) confirmed! ${
      order ? `Track your order live: /track/${order.trackingToken}` : ''
    }`,
    'whatsapp'
  );

  return {
    orderCode: order?.orderCode,
    trackingToken: order?.trackingToken,
    assignedTechnician: assignedTech.fullName,
    rollLockResult,
  };
}

export function queryStkStatus(checkoutRequestId: string, repo: AtelierRepository = db) {
  const tx = repo.getMpesaByCheckoutId(checkoutRequestId);
  if (!tx) {
    return { found: false, status: 'not_found' as const };
  }
  const order = tx.orderId ? repo.getOrderById(tx.orderId) : undefined;
  return {
    found: true,
    status: tx.status,
    mpesaReceipt: tx.mpesaReceipt,
    amountKes: tx.amountKes,
    orderCode: order?.orderCode,
    trackingToken: order?.trackingToken,
  };
}

export async function initiateStkPushAsync(input: InitiateStkInput, repo: AtelierRepository = db) {
  const { getDarajaConfig, sendDarajaStkPushLive } = await import('./integrations/daraja-client.ts');
  const config = getDarajaConfig();

  if (config.mode === 'sandbox_mock') {
    return initiateStkPush(input, repo);
  }

  const normalizedPhone = normalizeKenyanMpesaPhone(input.phone);
  if (!Number.isFinite(input.amountKes) || input.amountKes <= 0) {
    throw new Error('Amount in KES must be greater than zero.');
  }

  const accountRef = input.orderId ? input.orderId.slice(-10) : input.leadId ? input.leadId.slice(-10) : 'ALNOOR';
  const liveRes = await sendDarajaStkPushLive({
    phone: normalizedPhone,
    amountKes: input.amountKes,
    accountReference: accountRef,
    transactionDesc: input.purpose === 'visit_fee' ? 'Home Measure Fee' : 'AlNoor Curtain',
  });

  const state = repo.getRawState();
  const tx: MpesaTransaction = {
    id: `mp-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
    shopId: SHOP_ID,
    leadId: input.leadId,
    orderId: input.orderId,
    checkoutRequestId: liveRes.checkoutRequestId,
    merchantRequestId: liveRes.merchantRequestId,
    phone: normalizedPhone,
    amountKes: Math.round(input.amountKes),
    purpose: input.purpose,
    status: 'pending',
    rawPayload: {
      customerName: input.customerName,
      estate: input.estate,
      visitDate: input.visitDate,
      visitSlot: input.visitSlot,
      liveDaraja: true,
    },
    createdAt: new Date().toISOString(),
  };
  state.mpesaTransactions.unshift(tx);

  return {
    checkoutRequestId: liveRes.checkoutRequestId,
    merchantRequestId: liveRes.merchantRequestId,
    phone: normalizedPhone,
    amountKes: tx.amountKes,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    darajaMode: 'live' as const,
  };
}

export async function reconcilePendingStkPayments(repo: AtelierRepository = db) {
  const { getDarajaConfig, queryDarajaStkLive } = await import('./integrations/daraja-client.ts');
  const config = getDarajaConfig();
  const pending = repo.getRawState().mpesaTransactions.filter((t) => t.status === 'pending' && t.checkoutRequestId);
  const results: Array<{ checkoutRequestId: string; status: string; detail: string }> = [];

  for (const tx of pending) {
    if (!tx.checkoutRequestId) continue;
    if (config.mode === 'sandbox_mock') {
      results.push({ checkoutRequestId: tx.checkoutRequestId, status: 'pending', detail: 'sandbox_mock_skipped' });
      continue;
    }
    try {
      const q = await queryDarajaStkLive(tx.checkoutRequestId);
      if (q.resultCode === 0) {
        await processDarajaCallback(
          {
            eventId: `reconcile:${tx.checkoutRequestId}`,
            checkoutRequestId: tx.checkoutRequestId,
            resultCode: 0,
            resultDesc: q.resultDesc,
          },
          repo
        );
        results.push({ checkoutRequestId: tx.checkoutRequestId, status: 'completed', detail: q.resultDesc });
      } else if (q.resultCode !== null) {
        await processDarajaCallback(
          {
            eventId: `reconcile:${tx.checkoutRequestId}`,
            checkoutRequestId: tx.checkoutRequestId,
            resultCode: q.resultCode,
            resultDesc: q.resultDesc,
          },
          repo
        );
        results.push({ checkoutRequestId: tx.checkoutRequestId, status: 'failed', detail: q.resultDesc });
      } else {
        results.push({ checkoutRequestId: tx.checkoutRequestId, status: 'pending', detail: q.resultDesc });
      }
    } catch (err) {
      results.push({ checkoutRequestId: tx.checkoutRequestId, status: 'error', detail: (err as Error).message });
    }
  }
  return { mode: config.mode, checked: pending.length, results };
}

