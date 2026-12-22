import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { calculateRoomQuote, type WindowSpecInput } from '../curtain-math.ts';
import { db, type AtelierRepository } from '../db/repository.ts';
import type { Fabric, OrderStatus } from '../db/types.ts';
import { buildExecutiveDailySummary } from '../daily-summary.ts';
import { computeMarketingAttribution, convertLeadToOrder, runSlaSweep } from '../leads.ts';
import { isEnvAllowlistedAdminPhone } from '../integrations/whatsapp-client.ts';
import { normalizeEastAfricaPhone } from '../phone.ts';
import { attachCargoWaybill } from '../wholesale.ts';
import {
  ingestWhatsAppCatalogMessage,
  type CatalogIngestTrace,
  type UploadedWhatsAppMedia,
} from './catalog-parser.ts';

export type AdminBotCommandType =
  | 'ADD_PRODUCT'
  | 'STOCK_CHECK'
  | 'UPDATE_PRICE'
  | 'UPDATE_MEASURES'
  | 'UPDATE_ORDER_PROGRESS'
  | 'MARK_PAID'
  | 'OWNER_PULSE'
  | 'STAFF_PERFORMANCE'
  | 'SLA_SWEEP'
  | 'ORDER_STATUS'
  | 'DISPATCH_WAYBILL'
  | 'MARKETING_ATTRIBUTION'
  | 'CANCEL'
  | 'HELP';

export const AdminIntentSchema = z.object({
  intent: z.enum([
    'ADD_PRODUCT',
    'UPDATE_PRICE',
    'UPDATE_MEASURES',
    'UPDATE_ORDER_PROGRESS',
    'MARK_PAID',
    'STOCK_CHECK',
    'OWNER_PULSE',
    'STAFF_PERFORMANCE',
    'SLA_SWEEP',
    'ORDER_STATUS',
    'DISPATCH_WAYBILL',
    'MARKETING_ATTRIBUTION',
    'CANCEL',
    'HELP',
  ]),
  sku: z.string().nullable().optional(),
  fabricQuery: z.string().nullable().optional(),
  newPriceKes: z.number().int().positive().nullable().optional(),
  priceDeltaKes: z.number().int().nullable().optional(),
  orderCode: z.string().nullable().optional(),
  leadCode: z.string().nullable().optional(),
  paymentAmountKes: z.number().int().positive().nullable().optional(),
  receiptRef: z.string().nullable().optional(),
  nextStage: z.enum(['cutting', 'tailoring', 'qc_ready', 'installed']).nullable().optional(),
  busCompany: z.string().nullable().optional(),
  plateNumber: z.string().nullable().optional(),
  driverPhone: z.string().nullable().optional(),
  lowStockOnly: z.boolean().optional(),
  confidence: z.number().min(0).max(1),
});

export type ClassifiedAdminIntent = z.infer<typeof AdminIntentSchema>;

export interface ParsedWindowMeasure {
  label: string;
  widthCm: number;
  heightCm: number;
  mainMeters?: number;
}

export interface AdminConversationSession {
  activeIntent: AdminBotCommandType;
  pendingDraftText?: string;
  pendingImages?: UploadedWhatsAppMedia[];
  pendingMeasures?: ParsedWindowMeasure[];
  candidateFabricIds?: string[];
  targetFabricId?: string;
  candidateOrderIds?: string[];
  candidateLeadIds?: string[];
  candidateTargets?: Array<{ kind: 'order' | 'lead'; id: string; code: string }>;
  targetOrderId?: string;
  updatedAt: string;
}

export interface AdminBotReply {
  authorized: boolean;
  commandType: AdminBotCommandType;
  intentStage: 'llm_gemini' | 'deterministic_regex_fallback' | 'session_followup';
  intentConfidence: number;
  awaitingFollowUp: boolean;
  quickReplies?: string[];
  replyText: string;
  catalogTrace?: CatalogIngestTrace;
  buttons?: string[];
}

export type IntentLlmOverride = (prompt: string, signal: AbortSignal) => Promise<string>;

// Store multi-turn conversation state per repo + normalized phone number
const repoSessions = new WeakMap<AtelierRepository, Map<string, AdminConversationSession>>();

function getSessionMap(repo: AtelierRepository): Map<string, AdminConversationSession> {
  let map = repoSessions.get(repo);
  if (!map) {
    map = new Map<string, AdminConversationSession>();
    repoSessions.set(repo, map);
  }
  return map;
}

export function clearWhatsAppAdminSessions(repo: AtelierRepository = db) {
  getSessionMap(repo).clear();
}

function extractFabricQueryKeyword(text: string): string | null {
  const match = text
    .toLowerCase()
    .match(/\b(velvet|linen|sheer|voile|blackout|blind|zebra|olive|emerald|charcoal|beige|champagne|sultan|bursa|turkish|turkey)\b/);
  return match ? match[1] : null;
}

const SWAHILI_ROOM_LABELS: Record<string, string> = {
  sebule: 'Living Room',
  sebuleni: 'Living Room',
  lounge: 'Lounge',
  living: 'Living Room',
  chumba: 'Bedroom',
  chumbani: 'Bedroom',
  bedroom: 'Bedroom',
  master: 'Master',
  jiko: 'Kitchen',
  jikoni: 'Kitchen',
  kitchen: 'Kitchen',
  dining: 'Dining',
  office: 'Office',
  balcony: 'Balcony',
};

function normalizeRoomLabel(raw: string): string {
  const cleaned = raw.trim().replace(/^[:,\s-]+|[:,\s-]+$/g, '');
  if (!cleaned) return 'Window';
  const words = cleaned.split(/\s+/).filter((w) => !/^(measures?|measurements?|vipimo|measured|sizes?|for|order|quote|update)$/i.test(w));
  const mapped = words.map((w) => {
    const low = w.toLowerCase();
    return SWAHILI_ROOM_LABELS[low] ?? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  });
  return mapped.join(' ').trim() || 'Window';
}

export function parseMeasurementsFromText(text: string): {
  windows: ParsedWindowMeasure[];
  rejected: string[];
} {
  // Strip target order/quote codes and leading command verbs so they don't confuse labels
  const cleaned = text
    .replace(/#?(?:ORD|QT)-\d{4}\b\s*:?\s*/gi, ' ')
    .replace(/\b(update\s+)?(measures?|measurements?|vipimo|measured|sizes?)\s*:?\s*/gi, ' ');

  const clauses = cleaned
    .split(/[,;\n]+/)
    .map((s) => s.replace(/^[:\s-]+/, '').trim())
    .filter(Boolean);

  const windows: ParsedWindowMeasure[] = [];
  const rejected: string[] = [];

  for (const clause of clauses) {
    const m = clause.match(
      /^([A-Za-z][A-Za-z0-9\s/-]{0,28}?)?\s*(\d{1,4}(?:\.\d{1,2})?)\s*(cm|m)?\s*(?:[x×*]|by|kwa)\s*(\d{1,4}(?:\.\d{1,2})?)\s*(cm|m)?\b/i
    );
    if (!m) continue;
    const rawLabel = m[1] || `Window ${windows.length + 1}`;
    let w = parseFloat(m[2]);
    const wUnit = (m[3] || '').toLowerCase();
    let h = parseFloat(m[4]);
    const hUnit = (m[5] || '').toLowerCase();

    if (wUnit === 'm' || hUnit === 'm' || (wUnit !== 'cm' && hUnit !== 'cm' && w <= 12 && h <= 12)) {
      w = Math.round(w * 100);
      h = Math.round(h * 100);
    } else {
      w = Math.round(w);
      h = Math.round(h);
    }

    if (w < 30 || w > 1200 || h < 30 || h > 1200) {
      rejected.push(`${rawLabel.trim()}: ${w}×${h}cm (must be 30–1200cm)`);
      continue;
    }

    windows.push({
      label: normalizeRoomLabel(rawLabel),
      widthCm: w,
      heightCm: h,
    });
  }

  return { windows, rejected };
}

function mapProgressStageFromText(text: string): 'cutting' | 'tailoring' | 'qc_ready' | 'installed' {
  const lower = text.toLowerCase();
  if (/\b(installed|delivered|done\s+installing|fitted)\b/.test(lower)) return 'installed';
  if (/\b(ready\s+for\s+install(?:ation)?|mark\s+ready|finished\s+sewing|sewing\s+done|tailoring\s+complete|fundi\s+finished|fundi\s+done|qc\s*ready)\b/.test(lower)) {
    return 'qc_ready';
  }
  if (/\b(sewing|tailoring|stitching)\b/.test(lower)) return 'tailoring';
  return 'cutting';
}

function applyMeasuresToOrderOrLead(
  target: { kind: 'order' | 'lead'; id: string },
  windows: ParsedWindowMeasure[],
  images: UploadedWhatsAppMedia[] | undefined,
  repo: AtelierRepository
): { ok: true; replyText: string } | { ok: false; replyText: string } {
  const shop = repo.getShop();
  const nowIso = new Date().toISOString();

  if (target.kind === 'order') {
    const order = repo.getOrderById(target.id);
    if (!order) return { ok: false, replyText: 'Order not found.' };
    const existingItems = repo.listOrderItems().filter((oi) => oi.orderId === order.id);

    const specWindows: WindowSpecInput[] = windows.map((w, idx) => {
      const matchedItem = existingItems[idx];
      const matchedFab = matchedItem ? repo.getFabricById(matchedItem.fabricId) : undefined;
      return {
        id: `meas-${idx}-${Date.now()}`,
        label: w.label,
        fabricId: matchedFab?.id ?? 'fab-trk-104',
        fabricSku: matchedFab?.sku ?? 'TRK-104',
        rollWidthCm: matchedFab?.rollWidthCm ?? 280,
        retailPriceKes: matchedFab?.retailPriceKes ?? 1850,
        widthCm: w.widthCm,
        heightCm: w.heightCm,
        fullness: matchedItem?.fullness ?? 2.5,
        pleatStyle: matchedItem?.pleatStyle ?? 'ripple_wave',
        hardwareType: matchedItem?.hardwareType ?? 'ceiling_track',
        includeSheer: matchedItem?.includeSheer ?? true,
        includeBlackoutLining: matchedItem?.includeBlackoutLining ?? false,
      };
    });

    const quote = calculateRoomQuote(specWindows, shop.pricingRules);
    const measuredWindows: ParsedWindowMeasure[] = windows.map((w, idx) => ({
      ...w,
      mainMeters: quote.perWindow[idx]?.mainMeters ?? 0,
    }));
    const totalMeters = measuredWindows.reduce((s, w) => s + (w.mainMeters ?? 0), 0);
    const summaryText = measuredWindows
      .map((w) => `${w.label} ${w.widthCm}×${w.heightCm}cm (${(w.mainMeters ?? 0).toFixed(1)}m)`)
      .join(', ');

    order.measuredWindows = measuredWindows;
    order.measuredSummary = `${summaryText} · Total: ${totalMeters.toFixed(1)}m`;
    if (order.status === 'visit_booked') {
      order.status = 'measured';
    }

    const firstImgUrl = images?.[0]?.dataUrl;
    order.milestonePhotos.push({
      stage: order.status,
      label: 'Measurements Updated',
      url: firstImgUrl || 'svg://measured-kilimani',
      timestamp: nowIso,
      note: order.measuredSummary,
    });

    return {
      ok: true,
      replyText: `Saved measures for ${order.orderCode}: ${summaryText} · Total: ${totalMeters.toFixed(1)}m · Stage: ${order.status.toUpperCase()} · Tracker: /track/${order.trackingToken}`,
    };
  }

  const lead = repo.getLeadById(target.id);
  if (!lead) return { ok: false, replyText: 'Quote lead not found.' };

  const defaultFab = repo.getFabricBySku('TRK-104') ?? repo.listFabrics(true)[0];
  const specWindows: WindowSpecInput[] = windows.map((w, idx) => ({
    id: `lead-meas-${idx}-${Date.now()}`,
    label: w.label,
    fabricId: defaultFab?.id ?? 'fab-trk-104',
    fabricSku: defaultFab?.sku ?? 'TRK-104',
    rollWidthCm: defaultFab?.rollWidthCm ?? 280,
    retailPriceKes: defaultFab?.retailPriceKes ?? 1850,
    widthCm: w.widthCm,
    heightCm: w.heightCm,
    fullness: 2.5,
    pleatStyle: 'ripple_wave',
    hardwareType: 'ceiling_track',
    includeSheer: true,
    includeBlackoutLining: false,
  }));
  const quote = calculateRoomQuote(specWindows, shop.pricingRules);
  const totalMeters = quote.perWindow.reduce((s, pw) => s + pw.mainMeters, 0);
  const summaryText = windows
    .map((w, idx) => `${w.label} ${w.widthCm}×${w.heightCm}cm (${(quote.perWindow[idx]?.mainMeters ?? 0).toFixed(1)}m)`)
    .join(', ');

  lead.measuredSummary = `${summaryText} · Total: ${totalMeters.toFixed(1)}m`;
  lead.estimatorSnapshot = {
    ...lead.estimatorSnapshot,
    windows: windows.map((w, idx) => ({ ...w, mainMeters: quote.perWindow[idx]?.mainMeters ?? 0 })),
  };
  lead.estMinKes = quote.minEstimateKes;
  lead.estMaxKes = quote.maxEstimateKes;

  return {
    ok: true,
    replyText: `Saved measures for ${lead.leadCode}: ${summaryText} · Total: ${totalMeters.toFixed(1)}m · Updated estimate: KES ${lead.estMinKes.toLocaleString()}–${lead.estMaxKes.toLocaleString()}`,
  };
}

export function deterministicClassifyAdminIntent(
  text: string,
  hasImages = false
): ClassifiedAdminIntent {
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();
  const skuMatch = trimmed.match(/\b([A-Z]{2,4}-\d{2,4})\b/i);
  const textWithoutSku = skuMatch ? trimmed.replace(skuMatch[0], '') : trimmed;
  const ordMatch = trimmed.match(/#?(ORD-\d{4})\b/i);
  const qtMatch = trimmed.match(/#?(QT-\d{4})\b/i);
  const plateMatch = trimmed.match(/\b(K[A-Z]{2}\s*\d{3}[A-Z])\b/i);
  const phoneMatch = trimmed.match(/\b((?:\+?254|0)[71]\d{8})\b/);
  const fabricQuery = extractFabricQueryKeyword(trimmed);
  const priceMatch =
    textWithoutSku.match(/(?:to|@|kes|shs?|bei|price|retail)\s*[:=]?\s*(\d{3,5})\b/i) ??
    textWithoutSku.match(/\b(\d{3,5})\s*(?:\/\s*m|per\s*met(?:er|re)|kes)\b/i) ??
    (skuMatch ? textWithoutSku.match(/\b(\d{3,5})\b/) : null);

  const deltaMatch = trimmed.match(/(increase|raise|add|up|reduce|lower|drop|discount)\b[^0-9+-]*([+-]?\d{2,4})/i);
  let priceDeltaKes: number | null = null;
  if (deltaMatch) {
    const mag = Math.abs(parseInt(deltaMatch[2], 10));
    priceDeltaKes = /reduce|lower|drop|discount/i.test(deltaMatch[1]) ? -mag : mag;
  }

  // 1. CANCEL / RESET
  if (/^(cancel|stop|nevermind|never mind|reset|acha|abort)\b/i.test(lower)) {
    return { intent: 'CANCEL', confidence: 0.96 };
  }

  // 2. GREETING / HELP (pure greeting without operational verbs)
  if (/^(hi|hello|hey|sasa|habari|help|menu|\?|what can you do)\s*[!?.]*$/i.test(lower)) {
    return { intent: 'HELP', confidence: 0.95 };
  }

  // 3. UPDATE_MEASURES — Admin forwards fundi measurements (English & Swahili)
  const hasMeasureKeyword = /\b(measures?|measurements?|vipimo|measured|sizes?)\b/i.test(lower);
  const parsedMeas = parseMeasurementsFromText(trimmed);
  if (
    hasMeasureKeyword ||
    (parsedMeas.windows.length > 0 &&
      (ordMatch || qtMatch || /\b(sebule|chumba|jiko|lounge|master|bedroom|kitchen|dining)\b/i.test(lower)))
  ) {
    return {
      intent: 'UPDATE_MEASURES',
      orderCode: ordMatch ? ordMatch[1].toUpperCase() : null,
      leadCode: qtMatch ? qtMatch[1].toUpperCase() : null,
      confidence: 0.94,
    };
  }

  // 3.1 UPDATE_ORDER_PROGRESS — Admin marks sewing done / ready for install / installed (+ optional photo)
  if (
    /\b(finished\s+sewing|sewing\s+done|tailoring\s+complete|ready\s+for\s+install(?:ation)?|fundi\s+finished|fundi\s+done|update\s+progress|mark\s+ready|installed)\b/i.test(
      lower
    )
  ) {
    return {
      intent: 'UPDATE_ORDER_PROGRESS',
      orderCode: ordMatch ? ordMatch[1].toUpperCase() : null,
      nextStage: mapProgressStageFromText(lower),
      confidence: 0.93,
    };
  }

  // 3.2 MARK_PAID — Admin logs deposit / full payment on #QT-XXXX or #ORD-XXXX
  const amountCandidate = trimmed.replace(/#?(?:ORD|QT)-\d{4}\b/gi, '').match(/\b(\d{3,6})\b/);
  const receiptMatch = trimmed.match(/\b([A-Z]{2}\d[A-Z0-9]{6,10})\b/);
  if (
    /\b(paid|deposit|lipa|payment\s+received)\b/i.test(lower) &&
    !/\b(how\s+much|today'?s?\s+sales|paid\s+orders|revenue|report|pulse|m-?pesa\s+today)\b/i.test(lower) &&
    (ordMatch || qtMatch || amountCandidate)
  ) {
    return {
      intent: 'MARK_PAID',
      orderCode: ordMatch ? ordMatch[1].toUpperCase() : null,
      leadCode: qtMatch ? qtMatch[1].toUpperCase() : null,
      paymentAmountKes: amountCandidate ? parseInt(amountCandidate[1], 10) : null,
      receiptRef: receiptMatch ? receiptMatch[1].toUpperCase() : null,
      confidence: 0.93,
    };
  }

  // 3.3 UPDATE_PRICE — anywhere in the sentence!
  if (
    /\b(change|update|edit|adjust|modify|set|raise|increase|reduce|lower|discount|reprice|publish)\b.*\b(prices?|pricing|bei|kes|cost|rate|curtains?|fabrics?|velvet|linen|sheer|[a-z]{2,4}-\d{2,4})\b/i.test(
      lower
    ) ||
    /\b(prices?|pricing|bei)\b.*\b(change|update|edit|adjust|modify|curtains?|fabrics?|velvet|linen|sheer)\b/i.test(
      lower
    ) ||
    /^(update|price|bei|publish)\b/i.test(lower)
  ) {
    return {
      intent: 'UPDATE_PRICE',
      sku: skuMatch ? skuMatch[1].toUpperCase() : null,
      fabricQuery,
      newPriceKes: priceMatch ? parseInt(priceMatch[1], 10) : null,
      priceDeltaKes,
      confidence: 0.9,
    };
  }

  // 4. DISPATCH_WAYBILL — ONLY when dispatch/waybill/cargo/bus/ship keywords appear!
  if (/\b(dispatch|waybill|ship|shipped|cargo|bus|tahmeed|easy coach|kampala|parcel|courier|driver)\b/i.test(lower)) {
    return {
      intent: 'DISPATCH_WAYBILL',
      orderCode: ordMatch ? ordMatch[1].toUpperCase() : null,
      busCompany: /easy/i.test(lower)
        ? 'Easy Coach'
        : /kampala/i.test(lower)
          ? 'Kampala Coaches'
          : /tahmeed/i.test(lower)
            ? 'Tahmeed Coach Cargo'
            : null,
      plateNumber: plateMatch ? plateMatch[1].replace(/\s+/g, ' ').toUpperCase() : null,
      driverPhone: phoneMatch ? phoneMatch[1] : null,
      confidence: 0.91,
    };
  }

  // 4.5 ORDER_STATUS — read-only order tracking lookup ("What is the status of #ORD-8821?", "Where is #ORD-8819?")
  if (ordMatch || /\b(order\s+status|orders?|where\s+is.*order|track(ing)?\s+#?ord)\b/i.test(lower)) {
    return {
      intent: 'ORDER_STATUS',
      orderCode: ordMatch ? ordMatch[1].toUpperCase() : null,
      confidence: 0.91,
    };
  }

  // 5. SLA_SWEEP — explicit request to run SLA sweep, escalate, or check unclaimed leads
  if (/\b(sla|sweep|unclaimed|reassign)\b/i.test(lower)) {
    return { intent: 'SLA_SWEEP', confidence: 0.91 };
  }

  // 5.5 STAFF_PERFORMANCE — diagnostic evaluation ("Is there a salesman who is doing bad", "How is the team performing?")
  if (
    /\b(salesm[ae]n|staff|team|fundi|employee|rep)\b/i.test(lower) ||
    /\b(who\s+is\s+(doing\s+(bad|poorly|well|best|worst)|slacking|lagging|slow))\b/i.test(lower) ||
    /\b(performing|performance)\b/i.test(lower)
  ) {
    return { intent: 'STAFF_PERFORMANCE', confidence: 0.91 };
  }

  // 6. MARKETING_ATTRIBUTION — TikTok/Instagram/Google/WhatsApp ROI & attribution
  if (/\b(marketing|channel|tiktok|instagram|google|attribution|roi|brings?\s+the\s+most|converting|ad\s+spend)\b/i.test(lower)) {
    return { intent: 'MARKETING_ATTRIBUTION', confidence: 0.91 };
  }

  // 6.5 OWNER_PULSE — M-Pesa total, sales today, revenue, pipeline, daily digest
  if (
    /\b(pulse|summary|digest|report|m-?pesa|sales|revenue|collected|earnings|income|mapato|today'?s?\s+(total|numbers|sales)|how did we do)\b/i.test(
      lower
    )
  ) {
    return { intent: 'OWNER_PULSE', confidence: 0.91 };
  }

  // 7. STOCK_CHECK — remaining meters, rolls left, inventory, low stock, list fabrics
  const hasArrivalCue = /\b(new\s+stock|arrived|arrival|offload|offloaded|added|incoming|container|installation\s+example)\b/i.test(
    lower
  );
  if (
    !hasImages &&
    !hasArrivalCue &&
    (/\b(stock|rolls?|inventory|meters?|metres?|remaining|left|available|running\s+low|out\s+of\s+stock|how\s+much|how\s+many|do\s+we\s+have|list|show\s+(me\s+)?(all\s+)?(curtains|fabrics|catalog))\b/i.test(
      lower
    ) ||
      Boolean(skuMatch && !/\d{3,5}/.test(textWithoutSku)))
  ) {
    return {
      intent: 'STOCK_CHECK',
      sku: skuMatch ? skuMatch[1].toUpperCase() : null,
      fabricQuery,
      lowStockOnly: /\b(low|running\s+out|short|alert|critical|<\s*6)\b/i.test(lower),
      confidence: 0.89,
    };
  }

  // 8. ADD_PRODUCT — images attached or mill arrival / new stock phrasing
  if (hasImages || hasArrivalCue || /\b(metres|meters|rolls|velvet|linen|sheer|blackout|curtains?|drapes?)\b/i.test(lower)) {
    return {
      intent: 'ADD_PRODUCT',
      sku: skuMatch ? skuMatch[1].toUpperCase() : null,
      fabricQuery,
      newPriceKes: priceMatch ? parseInt(priceMatch[1], 10) : null,
      confidence: 0.85,
    };
  }

  return { intent: 'HELP', confidence: 0.6 };
}

async function classifyAdminIntentWithGemini(
  text: string,
  session: AdminConversationSession | undefined,
  hasImages: boolean,
  options?: {
    llmOverride?: IntentLlmOverride;
    timeoutMs?: number;
    simulateFault?: 'none' | 'timeout' | 'malformed_json';
  }
): Promise<{ classified: ClassifiedAdminIntent; stage: 'llm_gemini' | 'deterministic_regex_fallback' }> {
  // Instant fast-path for unambiguous short explicit commands when no mock override is injected
  const isExplicitShortcut =
    /^(pulse|sla|low\s+stock|help|menu|\?)$/i.test(text.trim()) ||
    /^stock\s+[A-Z]{2,4}-\d{2,4}$/i.test(text.trim()) ||
    /^(?:update|publish)\s+[A-Z]{2,4}-\d{2,4}\s+\d{3,5}$/i.test(text.trim());
  if (!options?.llmOverride && options?.simulateFault !== 'timeout' && options?.simulateFault !== 'malformed_json' && isExplicitShortcut) {
    return {
      classified: deterministicClassifyAdminIntent(text, hasImages),
      stage: 'deterministic_regex_fallback',
    };
  }

  const timeoutMs = options?.timeoutMs ?? 4000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const promptPayload = [
    `Message: ${text}`,
    `AttachedImagesCount: ${hasImages ? '1+' : '0'}`,
    session ? `ActiveSessionIntent: ${session.activeIntent}` : 'ActiveSessionIntent: NONE',
  ].join('\n');

  try {
    let rawText = '';

    if (options?.simulateFault === 'timeout') {
      await new Promise((_, reject) => {
        const t = setTimeout(
          () => reject(new DOMException('Aborted after timeout', 'AbortError')),
          Math.min(timeoutMs, 30)
        );
        controller.signal.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    } else if (options?.simulateFault === 'malformed_json') {
      rawText = '{broken_intent_json:::';
    } else if (options?.llmOverride) {
      rawText = await options.llmOverride(promptPayload, controller.signal);
    } else if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY') {
      const apiKey = process.env.GEMINI_API_KEY;
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const interactionPromise = ai.interactions.create({
        model: 'gemini-4-hydrogen',
        system_instruction:
          'You are the intent classifier for Al-Noor Atelier Nairobi curtain merchant WhatsApp admin bot. Classify the admin message accurately into one intent: ADD_PRODUCT (adding new curtain arrivals/rolls/photos), UPDATE_PRICE (changing prices of existing curtains), UPDATE_MEASURES (admin recording window measurements/vipimo for an order or quote), UPDATE_ORDER_PROGRESS (admin updating sewing/tailoring/ready/installed status or forwarding a finished photo), MARK_PAID (recording deposit/payment on #QT-XXXX or #ORD-XXXX), STOCK_CHECK (checking meters/rolls/inventory/low stock), OWNER_PULSE (daily sales/M-Pesa/revenue/summary), STAFF_PERFORMANCE (asking how salesmen/staff/team are performing), SLA_SWEEP (running SLA sweep), ORDER_STATUS (read-only status check of an order like #ORD-8821), DISPATCH_WAYBILL (dispatching cargo/bus waybill), MARKETING_ATTRIBUTION (TikTok/Google/Instagram ROI), CANCEL, or HELP. Return JSON only.',
        input: promptPayload,
        store: false,
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              intent: {
                type: 'string',
                enum: [
                  'ADD_PRODUCT',
                  'UPDATE_PRICE',
                  'UPDATE_MEASURES',
                  'UPDATE_ORDER_PROGRESS',
                  'MARK_PAID',
                  'STOCK_CHECK',
                  'OWNER_PULSE',
                  'STAFF_PERFORMANCE',
                  'SLA_SWEEP',
                  'ORDER_STATUS',
                  'DISPATCH_WAYBILL',
                  'MARKETING_ATTRIBUTION',
                  'CANCEL',
                  'HELP',
                ],
              },
              sku: { type: 'string' },
              fabricQuery: { type: 'string' },
              newPriceKes: { type: 'integer' },
              priceDeltaKes: { type: 'integer' },
              orderCode: { type: 'string' },
              leadCode: { type: 'string' },
              paymentAmountKes: { type: 'integer' },
              receiptRef: { type: 'string' },
              nextStage: { type: 'string', enum: ['cutting', 'tailoring', 'qc_ready', 'installed'] },
              busCompany: { type: 'string' },
              plateNumber: { type: 'string' },
              driverPhone: { type: 'string' },
              lowStockOnly: { type: 'boolean' },
              confidence: { type: 'number' },
            },
            required: ['intent', 'confidence'],
          },
        },
      });

      const abortPromise = new Promise<never>((_, reject) => {
        if (controller.signal.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        controller.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
          once: true,
        });
      });

      const interaction = await Promise.race([interactionPromise, abortPromise]);
      rawText = interaction.output_text?.trim() || '';
    }

    if (rawText) {
      const parsed = AdminIntentSchema.safeParse(JSON.parse(rawText));
      if (parsed.success) {
        return { classified: parsed.data, stage: 'llm_gemini' };
      }
    }
  } catch {
    // Silent failover to deterministic intent classifier
  } finally {
    clearTimeout(timer);
  }

  return {
    classified: deterministicClassifyAdminIntent(text, hasImages),
    stage: 'deterministic_regex_fallback',
  };
}

function formatFabricListLine(
  idx: number,
  fab: Fabric & { totalUnreservedMeters?: number; rolls?: unknown[] }
): string {
  const meters = typeof fab.totalUnreservedMeters === 'number' ? ` · ${fab.totalUnreservedMeters.toFixed(0)}m left` : '';
  return `${idx + 1}. ${fab.sku} — ${fab.name} (KES ${fab.retailPriceKes.toLocaleString()}/m${meters})`;
}

/**
 * Parses follow-up replies during UPDATE_PRICE conversation such as:
 * - "1 to 2100"
 * - "TRK-104 1950"
 * - "1 to 2100, 2 to 2250"
 * - "increase all by 150" / "reduce all velvet by 100"
 */
function parsePriceUpdatesFromText(
  text: string,
  candidates: Fabric[],
  repo: AtelierRepository
): Array<{ fabric: Fabric; newPrice: number }> {
  const updates: Array<{ fabric: Fabric; newPrice: number }> = [];
  const lower = text.toLowerCase().trim();

  // Case A: Batch relative delta ("increase all by 150", "reduce by 100")
  const batchDelta = lower.match(/\b(increase|raise|add|reduce|lower|drop|discount)\b[^0-9]*(\d{2,4})\b/i);
  if (batchDelta && /\ball\b/i.test(lower)) {
    const sign = /reduce|lower|drop|discount/i.test(batchDelta[1]) ? -1 : 1;
    const delta = sign * parseInt(batchDelta[2], 10);
    for (const fab of candidates) {
      const nextPrice = Math.max(200, fab.retailPriceKes + delta);
      updates.push({ fabric: fab, newPrice: nextPrice });
    }
    return updates;
  }

  // Case B: Split clauses by comma, newline, or "and"
  const clauses = text
    .split(/[,;\n]|\band\b/i)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const clause of clauses) {
    const skuMatch = clause.match(/\b([A-Z]{2,4}-\d{2,4})\b/i);
    if (skuMatch) {
      const fab = repo.getFabricBySku(skuMatch[1]);
      const rest = clause.replace(skuMatch[0], '');
      const priceMatch = rest.match(/\b(\d{3,5})\b/);
      if (fab && priceMatch) {
        updates.push({ fabric: fab, newPrice: parseInt(priceMatch[1], 10) });
        continue;
      }
    }

    // Index-based e.g. "1 to 2100", "#2 2250", "1 = 1950", "1: 2000"
    const idxPriceMatch = clause.match(/^#?(\d{1,2})\s*(?:to|=|:|at|@|-|=>|->|\s)\s*(?:kes|shs?)?\s*(\d{3,5})\b/i);
    if (idxPriceMatch) {
      const idx = parseInt(idxPriceMatch[1], 10) - 1;
      const fab = candidates[idx];
      if (fab) {
        updates.push({ fabric: fab, newPrice: parseInt(idxPriceMatch[2], 10) });
      }
    }
  }

  return updates;
}

export async function handleWhatsAppAdminMessage(
  input: {
    senderPhone?: string;
    text: string;
    images?: UploadedWhatsAppMedia[];
    simulateFault?: 'none' | 'timeout' | 'malformed_json';
    pendingDraftText?: string;
    intentLlmOverride?: IntentLlmOverride;
    catalogLlmOverride?: (transcript: string, signal: AbortSignal) => Promise<string>;
    timeoutMs?: number;
  },
  repo: AtelierRepository = db
): Promise<AdminBotReply> {
  const sessionKey = input.senderPhone ? normalizeEastAfricaPhone(input.senderPhone) : '__default_admin__';

  // 1. Verify owner/salesman authorization, ADMIN_WHATSAPP_PHONES env allowlist, or shop.adminWhatsappPhones
  // Fundi SIMs and unknown numbers are strictly denied.
  if (input.senderPhone) {
    const sender = repo.getUserByPhone(sessionKey);
    const roleAuthorized = Boolean(sender && (sender.role === 'owner' || sender.role === 'salesman'));
    const envAuthorized = isEnvAllowlistedAdminPhone(sessionKey);
    const shopAllowlist = repo.getShop().adminWhatsappPhones ?? [];
    const shopAuthorized = shopAllowlist.includes(sessionKey);
    if (!roleAuthorized && !envAuthorized && !shopAuthorized) {
      return {
        authorized: false,
        commandType: 'HELP',
        intentStage: 'deterministic_regex_fallback',
        intentConfidence: 1,
        awaitingFollowUp: false,
        replyText: 'Unauthorized number. Only verified Al-Noor Atelier Admin SIMs can manage catalog & orders.',
      };
    }
  }

  // Respect Admin WhatsApp AI Bot feature flag
  if (repo.getShop().featureFlags?.enableWhatsappAdminBot === false) {
    return {
      authorized: true,
      commandType: 'HELP',
      intentStage: 'deterministic_regex_fallback',
      intentConfidence: 1,
      awaitingFollowUp: false,
      replyText: 'Admin WhatsApp AI Bot is currently turned off in Simple Settings.',
    };
  }

  const sessions = getSessionMap(repo);
  const existingSession = sessions.get(sessionKey);
  const text = input.text.trim();
  const lower = text.toLowerCase();
  const hasImages = Boolean(input.images && input.images.length > 0);

  // Explicit cancellation resets any multi-turn conversation
  if (/^(cancel|stop|nevermind|never mind|reset|acha|abort)\b/i.test(lower)) {
    sessions.delete(sessionKey);
    return {
      authorized: true,
      commandType: 'CANCEL',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: false,
      replyText: 'Okay, cancelled the active WhatsApp action. Send a photo, stock question, or command anytime.',
    };
  }

  // 2. Active 2-step pending NEW PRODUCT draft (caller-provided OR stored in server session)
  const pendingDraftText = input.pendingDraftText ?? existingSession?.pendingDraftText;
  const pendingImages =
    input.images && input.images.length > 0 ? input.images : existingSession?.pendingImages;

  if (pendingDraftText && /^(?:retail|kes|bei)?\s*\d{3,5}(?:\s+wholesale\s+\d{3,5})?$/i.test(text)) {
    const priceMatch = text.match(/(\d{3,5})/);
    const combined = `${pendingDraftText} retail ${priceMatch?.[1]}`;
    const trace = await ingestWhatsAppCatalogMessage(combined, {
      repo,
      images: pendingImages,
      llmOverride: input.catalogLlmOverride,
      timeoutMs: input.timeoutMs,
      simulateFault: input.simulateFault ?? 'none',
    });
    sessions.delete(sessionKey);
    return {
      authorized: true,
      commandType: 'ADD_PRODUCT',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: false,
      replyText: trace.whatsappConfirmationCard.body,
      catalogTrace: trace,
      buttons: trace.whatsappConfirmationCard.buttons,
    };
  }

  // 3. Active multi-turn UPDATE_PRICE session follow-up
  if (existingSession?.activeIntent === 'UPDATE_PRICE') {
    const candidates = (existingSession.candidateFabricIds ?? [])
      .map((id) => repo.getFabricById(id))
      .filter((f): f is Fabric => Boolean(f));
    const activeList = candidates.length > 0 ? candidates : repo.listFabrics(true);

    // 3a. Target fabric was already picked on previous turn, admin replies just a price e.g. "2100"
    if (existingSession.targetFabricId && /^(?:kes|retail|bei)?\s*\d{3,5}$/i.test(text)) {
      const fab = repo.getFabricById(existingSession.targetFabricId);
      const priceMatch = text.match(/(\d{3,5})/);
      if (fab && priceMatch) {
        const oldPrice = fab.retailPriceKes;
        const updated = repo.publishFabric(fab.id, parseInt(priceMatch[1], 10));
        sessions.delete(sessionKey);
        return {
          authorized: true,
          commandType: 'UPDATE_PRICE',
          intentStage: 'session_followup',
          intentConfidence: 0.99,
          awaitingFollowUp: false,
          replyText: `Updated ${updated?.sku} (${updated?.name}): KES ${oldPrice.toLocaleString()}/m → KES ${updated?.retailPriceKes.toLocaleString()}/m LIVE on storefront & estimator.`,
        };
      }
    }

    // 3b. Direct single or batch updates ("1 to 2100", "TRK-104 1950", "1 to 2100 and 2 to 2200", "increase all by 100")
    const batchUpdates = parsePriceUpdatesFromText(text, activeList, repo);
    if (batchUpdates.length > 0) {
      const lines: string[] = [];
      for (const u of batchUpdates) {
        const oldPrice = u.fabric.retailPriceKes;
        const updated = repo.publishFabric(u.fabric.id, u.newPrice);
        if (updated) {
          lines.push(`• ${updated.sku} (${updated.name}): KES ${oldPrice.toLocaleString()} → KES ${updated.retailPriceKes.toLocaleString()}/m`);
        }
      }
      sessions.delete(sessionKey);
      return {
        authorized: true,
        commandType: 'UPDATE_PRICE',
        intentStage: 'session_followup',
        intentConfidence: 0.98,
        awaitingFollowUp: false,
        replyText: `Updated ${lines.length} curtain price(s) LIVE:\n${lines.join('\n')}`,
      };
    }

    // 3c. Admin picked an index or SKU without a price yet (e.g. "1" or "TRK-104" or "Sultan Velvet")
    const idxOnly = text.match(/^#?(\d{1,2})$/);
    const skuOnly = text.match(/\b([A-Z]{2,4}-\d{2,4})\b/i);
    const chosen = idxOnly
      ? activeList[parseInt(idxOnly[1], 10) - 1]
      : skuOnly
        ? repo.getFabricBySku(skuOnly[1])
        : activeList.find((f) => f.name.toLowerCase().includes(lower));

    if (chosen) {
      sessions.set(sessionKey, {
        ...existingSession,
        targetFabricId: chosen.id,
        updatedAt: new Date().toISOString(),
      });
      return {
        authorized: true,
        commandType: 'UPDATE_PRICE',
        intentStage: 'session_followup',
        intentConfidence: 0.97,
        awaitingFollowUp: true,
        quickReplies: [
          `${chosen.retailPriceKes + 100}`,
          `${chosen.retailPriceKes + 200}`,
          `${Math.max(500, chosen.retailPriceKes - 100)}`,
        ],
        replyText: `Selected ${chosen.sku} — ${chosen.name} (currently KES ${chosen.retailPriceKes.toLocaleString()}/m). Reply with the new KES/meter price (e.g. "${chosen.retailPriceKes + 150}").`,
      };
    }
  }

  // 3.5 Active multi-turn STOCK_CHECK session follow-up (e.g., replying "1" or SKU to inspect dye-lot rolls)
  if (existingSession?.activeIntent === 'STOCK_CHECK' && /^#?(\d{1,2})$/.test(text)) {
    const idx = parseInt(text.replace('#', ''), 10) - 1;
    const targetId = existingSession.candidateFabricIds?.[idx];
    const fab = targetId ? repo.getFabricById(targetId) : undefined;
    if (fab) {
      const rolls = repo.listRolls(fab.id);
      const totalRem = rolls.reduce((s, r) => s + Math.max(0, r.availableMeters - r.reservedMeters), 0);
      sessions.delete(sessionKey);
      return {
        authorized: true,
        commandType: 'STOCK_CHECK',
        intentStage: 'session_followup',
        intentConfidence: 0.98,
        awaitingFollowUp: false,
        replyText: `${fab.sku} (${fab.name}) — ${totalRem.toFixed(1)}m total unreserved across ${rolls.length} roll(s):\n${rolls
          .slice(0, 6)
          .map((r) => `• ${r.rollCode} (${r.dyeLot}): ${(r.availableMeters - r.reservedMeters).toFixed(1)}m free`)
          .join('\n')}`,
      };
    }
  }

  // 3.6 Active multi-turn DISPATCH_WAYBILL session follow-up (e.g. "1 Tahmeed KDM 482Q 0722654321")
  if (existingSession?.activeIntent === 'DISPATCH_WAYBILL') {
    const idxMatch = text.match(/^#?(\d{1,2})\b/);
    const ordMatch = text.match(/#?(ORD-\d{4})/i);
    const chosenOrderId = ordMatch
      ? repo.getOrderByToken(ordMatch[1])?.id
      : idxMatch
        ? existingSession.candidateOrderIds?.[parseInt(idxMatch[1], 10) - 1]
        : existingSession.targetOrderId;

    if (chosenOrderId) {
      const order = repo.getOrderById(chosenOrderId);
      const plateMatch = text.match(/\b(K[A-Z]{2}\s*\d{3}[A-Z])\b/i);
      const phoneMatch = text.match(/\b((?:\+?254|0)[71]\d{8})\b/);
      if (order && (plateMatch || phoneMatch || /tahmeed|easy|kampala/i.test(lower))) {
        const updated = attachCargoWaybill(
          order.id,
          {
            busCompany: /easy/i.test(lower)
              ? 'Easy Coach'
              : /kampala/i.test(lower)
                ? 'Kampala Coaches'
                : 'Tahmeed Coach Cargo',
            destination: order.estateOrTown,
            plateNumber: plateMatch ? plateMatch[1].replace(/\s+/g, ' ').toUpperCase() : 'KDM 482Q',
            driverPhone: phoneMatch ? phoneMatch[1] : '0722654321',
            waybillCode: `WB-${Math.floor(10000 + Math.random() * 89999)}`,
          },
          repo
        );
        sessions.delete(sessionKey);
        return {
          authorized: true,
          commandType: 'DISPATCH_WAYBILL',
          intentStage: 'session_followup',
          intentConfidence: 0.98,
          awaitingFollowUp: false,
          replyText: `Waybill stamped for ${updated.orderCode} (${updated.waybillInfo?.busCompany} · ${updated.waybillInfo?.plateNumber}). Customer notified via WhatsApp + SMS.`,
        };
      }
    }
  }

  // 3.7 Active multi-turn UPDATE_MEASURES session follow-up (e.g. "1 Lounge 305x258" or "1")
  if (existingSession?.activeIntent === 'UPDATE_MEASURES') {
    const idxMatch = text.match(/^#?(\d{1,2})\b/);
    const ordM = text.match(/#?(ORD-\d{4})/i);
    const qtM = text.match(/#?(QT-\d{4})/i);
    let target: { kind: 'order' | 'lead'; id: string } | undefined;
    if (ordM) {
      const o = repo.getOrderByToken(ordM[1]);
      if (o) target = { kind: 'order', id: o.id };
    } else if (qtM) {
      const l = repo.getLeadByCode(qtM[1]);
      if (l) target = { kind: 'lead', id: l.id };
    } else if (idxMatch && existingSession.candidateTargets) {
      const picked = existingSession.candidateTargets[parseInt(idxMatch[1], 10) - 1];
      if (picked) target = { kind: picked.kind, id: picked.id };
    } else if (existingSession.targetOrderId) {
      target = { kind: 'order', id: existingSession.targetOrderId };
    }

    const stripped = idxMatch ? text.replace(/^#?\d{1,2}\s*/, '') : text;
    const parsed = parseMeasurementsFromText(stripped);
    const windowsToUse = parsed.windows.length > 0 ? parsed.windows : (existingSession.pendingMeasures ?? []);
    const imgs = input.images?.length ? input.images : existingSession.pendingImages;

    if (target && windowsToUse.length > 0) {
      const res = applyMeasuresToOrderOrLead(target, windowsToUse, imgs, repo);
      sessions.delete(sessionKey);
      return {
        authorized: true,
        commandType: 'UPDATE_MEASURES',
        intentStage: 'session_followup',
        intentConfidence: 0.98,
        awaitingFollowUp: false,
        replyText: res.replyText,
      };
    }
    if (target && windowsToUse.length === 0) {
      sessions.set(sessionKey, {
        ...existingSession,
        targetOrderId: target.kind === 'order' ? target.id : undefined,
        pendingImages: imgs,
        updatedAt: new Date().toISOString(),
      });
      return {
        authorized: true,
        commandType: 'UPDATE_MEASURES',
        intentStage: 'session_followup',
        intentConfidence: 0.96,
        awaitingFollowUp: true,
        replyText: 'Got it. Now send the measurements (e.g. "Lounge 305x258cm, Master 182x241cm" or "sebule 3.1 x 2.6").',
      };
    }
  }

  // 4. Unified Dual-Engine Intent Classifier (Gemini + Deterministic Regex Fallback)
  const { classified, stage: intentStage } = await classifyAdminIntentWithGemini(text, existingSession, hasImages, {
    llmOverride: input.intentLlmOverride,
    timeoutMs: input.timeoutMs,
    simulateFault: input.simulateFault ?? 'none',
  });

  // 5. Execute Classified Intent
  switch (classified.intent) {
    case 'OWNER_PULSE': {
      sessions.delete(sessionKey);
      const summary = buildExecutiveDailySummary(repo);
      return {
        authorized: true,
        commandType: 'OWNER_PULSE',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: false,
        replyText: summary.whatsappFormattedText,
        quickReplies: ['Run 15m SLA sweep', 'Any low stock rolls?'],
        buttons: ['Run 15m SLA Sweep', 'Check Low Rolls'],
      };
    }

    case 'STAFF_PERFORMANCE': {
      sessions.delete(sessionKey);
      const salesmen = repo.listUsers('salesman');
      const leads = repo.listLeads();
      const nowMs = Date.now();

      const rows = salesmen.map((s) => {
        const mine = leads.filter((l) => l.assignedTo === s.id);
        const claimed = mine.filter((l) => l.status !== 'new').length;
        const converted = mine.filter((l) => l.status === 'converted' || l.status === 'visit_booked').length;
        const unrespondedOver15m = mine.filter(
          (l) => l.status === 'new' && nowMs - new Date(l.createdAt).getTime() > 15 * 60_000
        );
        const escalatedCount = mine.filter((l) => Boolean(l.slaEscalatedAt)).length;
        return {
          name: s.fullName,
          desk: s.companyOrTown ?? 'Atelier Desk',
          total: mine.length,
          claimed,
          converted,
          overdue: unrespondedOver15m,
          escalatedCount,
        };
      });

      const flagging = rows.filter((r) => r.overdue.length > 0 || r.escalatedCount > 0 || (r.total > 0 && r.claimed === 0));
      const lines = rows.map(
        (r) =>
          `• ${r.name} (${r.desk}): ${r.claimed}/${r.total} claimed · ${r.converted} converted/visit · ${r.overdue.length} overdue (>15m)${
            r.escalatedCount > 0 ? ` · ${r.escalatedCount} escalated` : ''
          }`
      );

      const summaryNote =
        flagging.length > 0
          ? `Attention needed: ${flagging
              .map((f) => `${f.name} has ${f.overdue.length} unanswered >15m quote(s) (${f.overdue.map((l) => l.leadCode).join(', ') || 'escalated'})`)
              .join('; ')}.`
          : 'All salesmen are currently within the 15-minute response SLA.';

      return {
        authorized: true,
        commandType: 'STAFF_PERFORMANCE',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: false,
        quickReplies: flagging.length > 0 ? ['Run 15m SLA sweep', 'How much M-Pesa today?'] : ['How much M-Pesa today?'],
        replyText: `Salesman Performance Breakdown:\n${lines.join('\n')}\n\n${summaryNote}`,
      };
    }

    case 'MARKETING_ATTRIBUTION': {
      sessions.delete(sessionKey);
      const attribution = computeMarketingAttribution(repo);
      const sorted = [...attribution].sort(
        (a, b) => b.actualMpesaCollectedKes - a.actualMpesaCollectedKes || b.verifiedRevenueKes - a.verifiedRevenueKes
      );
      const topMpesa = sorted[0];
      const topBook = [...attribution].sort((a, b) => b.verifiedRevenueKes - a.verifiedRevenueKes)[0];
      const topConvPct =
        topMpesa && topMpesa.leadsCount > 0
          ? Math.round(((topMpesa.visitsBooked + topMpesa.paidOrders) / topMpesa.leadsCount) * 100)
          : 0;
      return {
        authorized: true,
        commandType: 'MARKETING_ATTRIBUTION',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: false,
        quickReplies: ['How much M-Pesa today?', 'Is there a salesman who is doing bad?'],
        replyText: [
          topMpesa
            ? `Top Channel by Actual M-Pesa: ${topMpesa.label} (KES ${topMpesa.actualMpesaCollectedKes.toLocaleString()} · ${topConvPct}% conv.)`
            : 'Marketing Attribution:',
          topBook
            ? `Top Channel by Order Book (incl. RTGS & 14d credit): ${topBook.label} (KES ${topBook.verifiedRevenueKes.toLocaleString()})`
            : '',
          ...sorted.map(
            (c) =>
              `• ${c.label}: KES ${c.actualMpesaCollectedKes.toLocaleString()} M-Pesa | KES ${c.verifiedRevenueKes.toLocaleString()} Order Book · ${c.leadsCount} quotes · ${c.paidOrders} paid`
          ),
        ]
          .filter(Boolean)
          .join('\n'),
      };
    }

    case 'ORDER_STATUS': {
      sessions.delete(sessionKey);
      const ordCode = classified.orderCode ?? text.match(/#?(ORD-\d{4})/i)?.[1];
      if (ordCode) {
        const order = repo.getOrderByToken(ordCode);
        if (!order) {
          return {
            authorized: true,
            commandType: 'ORDER_STATUS',
            intentStage,
            intentConfidence: classified.confidence,
            awaitingFollowUp: false,
            replyText: `Order ${ordCode.toUpperCase()} was not found.`,
          };
        }
        const balance = Math.max(0, order.totalAgreedKes - order.depositPaidKes);
        return {
          authorized: true,
          commandType: 'ORDER_STATUS',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: false,
          quickReplies:
            order.status !== 'dispatched' && order.status !== 'installed'
              ? [`dispatch ${order.orderCode} Tahmeed KDM 482Q 0722654321`]
              : undefined,
          replyText: [
            `${order.orderCode} — ${order.customerName} (${order.estateOrTown})`,
            `• Stage: ${order.status.toUpperCase()}`,
            `• Paid: KES ${order.depositPaidKes.toLocaleString()} / ${order.totalAgreedKes.toLocaleString()} (Balance: KES ${balance.toLocaleString()})`,
            `• Tracker: /track/${order.trackingToken}`,
            order.waybillInfo
              ? `• Cargo Waybill: ${order.waybillInfo.busCompany} · ${order.waybillInfo.plateNumber} (${order.waybillInfo.waybillCode})`
              : '• Cargo Waybill: Not dispatched yet',
          ].join('\n'),
        };
      }

      const orders = repo.listOrders().slice(0, 6);
      return {
        authorized: true,
        commandType: 'ORDER_STATUS',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: false,
        replyText: [
          'Active Orders Overview:',
          ...orders.map(
            (o) =>
              `• ${o.orderCode} — ${o.customerName} (${o.estateOrTown}) · ${o.status.toUpperCase()} · Bal KES ${Math.max(
                0,
                o.totalAgreedKes - o.depositPaidKes
              ).toLocaleString()}`
          ),
        ].join('\n'),
      };
    }

    case 'SLA_SWEEP': {
      sessions.delete(sessionKey);
      const sweep = runSlaSweep({ forceBusinessHours: true }, repo);
      return {
        authorized: true,
        commandType: 'SLA_SWEEP',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: false,
        replyText: `15-Min SLA Sweep Complete: ${sweep.escalatedCount} unclaimed lead(s) auto-reassigned.${
          sweep.escalatedLeads.length > 0
            ? ` Escalated: ${sweep.escalatedLeads.map((l) => l.leadCode).join(', ')}`
            : ' All active client quotes are currently within SLA.'
        }`,
      };
    }

    case 'UPDATE_PRICE': {
      const allFabrics = repo.listFabrics(true);
      const query = classified.fabricQuery?.toLowerCase() ?? extractFabricQueryKeyword(text);
      const matchedFabrics = query
        ? allFabrics.filter(
            (f) => f.name.toLowerCase().includes(query) || f.sku.toLowerCase().includes(query) || f.category.includes(query)
          )
        : allFabrics;
      const candidates = matchedFabrics.length > 0 ? matchedFabrics : allFabrics;

      // 5a. Direct single SKU + price ("update TRK-104 1950", "change TRK-104 price to 2050")
      if (classified.sku) {
        const fab = repo.getFabricBySku(classified.sku);
        if (!fab) {
          return {
            authorized: true,
            commandType: 'UPDATE_PRICE',
            intentStage,
            intentConfidence: classified.confidence,
            awaitingFollowUp: false,
            replyText: `SKU ${classified.sku.toUpperCase()} was not found in catalog.`,
          };
        }
        if (classified.newPriceKes) {
          const oldPrice = fab.retailPriceKes;
          const updated = repo.publishFabric(fab.id, classified.newPriceKes);
          sessions.delete(sessionKey);
          return {
            authorized: true,
            commandType: 'UPDATE_PRICE',
            intentStage,
            intentConfidence: classified.confidence,
            awaitingFollowUp: false,
            replyText: `Updated ${updated?.sku} (${updated?.name}): KES ${oldPrice.toLocaleString()}/m → KES ${updated?.retailPriceKes.toLocaleString()}/m LIVE.`,
          };
        }
        // SKU provided, price missing -> ask follow-up for that SKU
        sessions.set(sessionKey, {
          activeIntent: 'UPDATE_PRICE',
          candidateFabricIds: [fab.id],
          targetFabricId: fab.id,
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'UPDATE_PRICE',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: true,
          quickReplies: [`${fab.retailPriceKes + 100}`, `${fab.retailPriceKes + 200}`],
          replyText: `${fab.sku} — ${fab.name} is currently KES ${fab.retailPriceKes.toLocaleString()}/m. What new KES/meter price would you like to set?`,
        };
      }

      // 5b. Batch category price change in 1 message ("change all velvet prices by +150" or "make all velvet 2100")
      if (query && (classified.newPriceKes || classified.priceDeltaKes) && /\ball\b/i.test(lower)) {
        const lines: string[] = [];
        for (const fab of candidates) {
          const oldPrice = fab.retailPriceKes;
          const nextPrice = classified.newPriceKes ?? Math.max(200, oldPrice + (classified.priceDeltaKes ?? 0));
          const updated = repo.publishFabric(fab.id, nextPrice);
          if (updated) {
            lines.push(`• ${updated.sku} (${updated.name}): KES ${oldPrice.toLocaleString()} → KES ${updated.retailPriceKes.toLocaleString()}/m`);
          }
        }
        sessions.delete(sessionKey);
        return {
          authorized: true,
          commandType: 'UPDATE_PRICE',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: false,
          replyText: `Updated ${lines.length} "${query}" curtain price(s) LIVE:\n${lines.join('\n')}`,
        };
      }

      // 5c. Conversational prompt ("I want to change prices of some curtains" / "change velvet prices")
      const topCandidates = candidates.slice(0, 6);
      sessions.set(sessionKey, {
        activeIntent: 'UPDATE_PRICE',
        candidateFabricIds: topCandidates.map((f) => f.id),
        updatedAt: new Date().toISOString(),
      });

      return {
        authorized: true,
        commandType: 'UPDATE_PRICE',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: true,
        quickReplies: [
          `1 to ${topCandidates[0] ? topCandidates[0].retailPriceKes + 150 : 2000}`,
          `${topCandidates[0]?.sku ?? 'TRK-104'} 1950`,
          'cancel',
        ],
        replyText: [
          query
            ? `Sure — here are your ${query} curtains and their current retail prices:`
            : 'Sure — which curtain price would you like to update?',
          ...topCandidates.map((f, idx) => formatFabricListLine(idx, f)),
          'Reply with number or SKU + new KES price (e.g. "1 to 2100", "TRK-104 1950", or "1 to 2100 and 2 to 2200").',
        ].join('\n'),
      };
    }

    case 'STOCK_CHECK': {
      if (classified.sku) {
        const fab = repo.getFabricBySku(classified.sku);
        if (!fab) {
          return {
            authorized: true,
            commandType: 'STOCK_CHECK',
            intentStage,
            intentConfidence: classified.confidence,
            awaitingFollowUp: false,
            replyText: `SKU ${classified.sku.toUpperCase()} not found.`,
          };
        }
        const rolls = repo.listRolls(fab.id);
        const totalRem = rolls.reduce((s, r) => s + Math.max(0, r.availableMeters - r.reservedMeters), 0);
        sessions.delete(sessionKey);
        return {
          authorized: true,
          commandType: 'STOCK_CHECK',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: false,
          replyText: `${fab.sku} (${fab.name}): ${rolls.length} roll(s) · ${totalRem.toFixed(1)}m unreserved · Retail KES ${fab.retailPriceKes.toLocaleString()}/m`,
        };
      }

      if (classified.lowStockOnly) {
        const lowRolls = repo.listRolls().filter((r) => r.availableMeters - r.reservedMeters < 6.0);
        sessions.delete(sessionKey);
        return {
          authorized: true,
          commandType: 'STOCK_CHECK',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: false,
          replyText:
            lowRolls.length === 0
              ? 'All fabric rolls are healthy (>6.0m unreserved).'
              : `Low Stock Rolls (<6.0m):\n${lowRolls
                  .map((r) => `• ${r.rollCode} (${r.dyeLot}): ${(r.availableMeters - r.reservedMeters).toFixed(1)}m left`)
                  .join('\n')}`,
        };
      }

      // Natural query by material/color ("How many meters of velvet curtains do we have left?") or general overview
      const query = classified.fabricQuery?.toLowerCase() ?? extractFabricQueryKeyword(text);
      const allEnriched = repo.listFabrics(true);
      const matches = query
        ? allEnriched.filter((f) => f.name.toLowerCase().includes(query) || f.sku.toLowerCase().includes(query))
        : allEnriched.slice(0, 6);

      const listToShow = (matches.length > 0 ? matches : allEnriched).slice(0, 6);
      sessions.set(sessionKey, {
        activeIntent: 'STOCK_CHECK',
        candidateFabricIds: listToShow.map((f) => f.id),
        updatedAt: new Date().toISOString(),
      });

      return {
        authorized: true,
        commandType: 'STOCK_CHECK',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: true,
        quickReplies: ['1', 'Any low stock rolls?'],
        replyText: [
          query ? `Live stock for "${query}" curtains:` : 'Live Atelier Stock Summary:',
          ...listToShow.map(
            (f, i) => `${i + 1}. ${f.sku} (${f.name}): ${f.totalUnreservedMeters.toFixed(1)}m free across ${f.rolls.length} roll(s)`
          ),
          'Reply with a number (e.g. "1") to inspect roll-by-roll dye lots.',
        ].join('\n'),
      };
    }

    case 'DISPATCH_WAYBILL': {
      const ordCode = classified.orderCode ?? text.match(/#?(ORD-\d{4})/i)?.[1];
      if (ordCode) {
        const order = repo.getOrderByToken(ordCode);
        if (order) {
          const updated = attachCargoWaybill(
            order.id,
            {
              busCompany: classified.busCompany ?? 'Tahmeed Coach Cargo',
              destination: order.estateOrTown,
              plateNumber: classified.plateNumber ?? 'KDM 482Q',
              driverPhone: classified.driverPhone ?? '0722654321',
              waybillCode: `WB-${Math.floor(10000 + Math.random() * 89999)}`,
            },
            repo
          );
          sessions.delete(sessionKey);
          return {
            authorized: true,
            commandType: 'DISPATCH_WAYBILL',
            intentStage,
            intentConfidence: classified.confidence,
            awaitingFollowUp: false,
            replyText: `Waybill stamped for ${updated.orderCode} (${updated.waybillInfo?.busCompany} · ${updated.waybillInfo?.plateNumber}). Customer notified via WhatsApp + SMS.`,
          };
        }
      }

      // No order code mentioned -> list active orders and guide conversationally
      const activeOrders = repo.listOrders().filter((o) => o.status !== 'installed' && o.status !== 'cancelled').slice(0, 5);
      sessions.set(sessionKey, {
        activeIntent: 'DISPATCH_WAYBILL',
        candidateOrderIds: activeOrders.map((o) => o.id),
        updatedAt: new Date().toISOString(),
      });
      return {
        authorized: true,
        commandType: 'DISPATCH_WAYBILL',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: true,
        quickReplies: [
          activeOrders[0] ? `1 Tahmeed KDM 482Q 0722654321` : 'cancel',
        ],
        replyText: [
          'Which order are we dispatching on cargo?',
          ...activeOrders.map((o, i) => `${i + 1}. ${o.orderCode} — ${o.customerName} (${o.estateOrTown}, ${o.status})`),
          'Reply with order # + bus & plate (e.g. "1 Tahmeed KDM 482Q 0722654321").',
        ].join('\n'),
      };
    }

    case 'UPDATE_MEASURES': {
      const ordCode = classified.orderCode ?? text.match(/#?(ORD-\d{4})/i)?.[1];
      const qtCode = classified.leadCode ?? text.match(/#?(QT-\d{4})/i)?.[1];
      const parsed = parseMeasurementsFromText(text);

      let target: { kind: 'order' | 'lead'; id: string } | undefined;
      if (ordCode) {
        const order = repo.getOrderByToken(ordCode);
        if (order) target = { kind: 'order', id: order.id };
      } else if (qtCode) {
        const lead = repo.getLeadByCode(qtCode);
        if (lead) target = { kind: 'lead', id: lead.id };
      }

      if (!target) {
        const openOrders = repo
          .listOrders()
          .filter((o) => o.status !== 'installed' && o.status !== 'cancelled')
          .slice(0, 3)
          .map((o) => ({ kind: 'order' as const, id: o.id, code: o.orderCode, label: `${o.orderCode} — ${o.customerName}` }));
        const openLeads = repo
          .listLeads()
          .filter((l) => l.status !== 'converted' && l.status !== 'lost')
          .slice(0, Math.max(0, 5 - openOrders.length))
          .map((l) => ({ kind: 'lead' as const, id: l.id, code: l.leadCode, label: `${l.leadCode} — ${l.customerName || 'Client'}` }));
        const targets = [...openOrders, ...openLeads].slice(0, 5);
        sessions.set(sessionKey, {
          activeIntent: 'UPDATE_MEASURES',
          pendingMeasures: parsed.windows.length > 0 ? parsed.windows : undefined,
          pendingImages: input.images,
          candidateTargets: targets.map((t) => ({ kind: t.kind, id: t.id, code: t.code })),
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'UPDATE_MEASURES',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: true,
          quickReplies: targets[0] ? ['1 Lounge 305x258', 'cancel'] : ['cancel'],
          replyText: [
            'Which order or quote are these measurements for?',
            ...targets.map((t, idx) => `${idx + 1}. ${t.label}`),
            'Reply 1–5 (with dimensions if not yet sent, e.g. "1 Lounge 305x258").',
          ].join('\n'),
        };
      }

      if (parsed.windows.length === 0) {
        const rejNote = parsed.rejected.length > 0 ? ` Rejected out-of-range: ${parsed.rejected.join(', ')}.` : '';
        sessions.set(sessionKey, {
          activeIntent: 'UPDATE_MEASURES',
          targetOrderId: target.kind === 'order' ? target.id : undefined,
          pendingImages: input.images,
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'UPDATE_MEASURES',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: true,
          replyText: `Please include valid window sizes between 30cm and 1200cm (e.g. "Lounge 305x258cm, Master 182x241cm" or "sebule 3.1 x 2.6").${rejNote}`,
        };
      }

      const applied = applyMeasuresToOrderOrLead(target, parsed.windows, input.images, repo);
      sessions.delete(sessionKey);
      return {
        authorized: true,
        commandType: 'UPDATE_MEASURES',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: false,
        replyText:
          parsed.rejected.length > 0
            ? `${applied.replyText} (Skipped invalid: ${parsed.rejected.join('; ')})`
            : applied.replyText,
      };
    }

    case 'UPDATE_ORDER_PROGRESS': {
      sessions.delete(sessionKey);
      const ordCode = classified.orderCode ?? text.match(/#?(ORD-\d{4})/i)?.[1];
      if (!ordCode) {
        const openOrders = repo.listOrders().filter((o) => o.status !== 'installed' && o.status !== 'cancelled').slice(0, 5);
        return {
          authorized: true,
          commandType: 'UPDATE_ORDER_PROGRESS',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: false,
          replyText: `Please include an order number (e.g. "#ORD-8821 ready for installation"). Open orders: ${openOrders.map((o) => o.orderCode).join(', ')}`,
        };
      }
      const orderSummary = repo.getOrderByToken(ordCode);
      const order = orderSummary ? repo.getOrderById(orderSummary.id) : undefined;
      if (!order) {
        return {
          authorized: true,
          commandType: 'UPDATE_ORDER_PROGRESS',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: false,
          replyText: `Order ${ordCode.toUpperCase()} was not found.`,
        };
      }
      const nextStage: OrderStatus = classified.nextStage ?? mapProgressStageFromText(text);
      const stageLabels: Record<OrderStatus, string> = {
        visit_booked: 'Booked',
        measured: 'Measured',
        cutting: 'Cutting',
        tailoring: 'Sewing',
        qc_ready: 'Ready for Installation',
        dispatched: 'Dispatched',
        installed: 'Delivered & Installed',
        cancelled: 'Cancelled',
      };
      const photoUrl = input.images?.[0]?.dataUrl;
      order.status = nextStage;
      order.milestonePhotos.push({
        stage: nextStage,
        label: photoUrl ? `Finished Photo (${stageLabels[nextStage]})` : stageLabels[nextStage],
        url: photoUrl || 'svg://tailoring-pleats',
        timestamp: new Date().toISOString(),
        note: `Updated by Admin via WhatsApp: ${text.slice(0, 180)}`,
      });

      return {
        authorized: true,
        commandType: 'UPDATE_ORDER_PROGRESS',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: false,
        replyText: `Updated ${order.orderCode} to ${stageLabels[nextStage]}${photoUrl ? ' with photo attached' : ''}. Live tracker: /track/${order.trackingToken}`,
      };
    }

    case 'MARK_PAID': {
      sessions.delete(sessionKey);
      const ordCode = classified.orderCode ?? text.match(/#?(ORD-\d{4})/i)?.[1];
      const qtCode = classified.leadCode ?? text.match(/#?(QT-\d{4})/i)?.[1];
      const amountMatch = text.replace(/#?(?:ORD|QT)-\d{4}\b/gi, '').match(/\b(\d{3,6})\b/);
      const amountKes = classified.paymentAmountKes ?? (amountMatch ? parseInt(amountMatch[1], 10) : 0);
      const receiptRef = classified.receiptRef ?? text.match(/\b([A-Z]{2}\d[A-Z0-9]{6,10})\b/)?.[1] ?? '';

      if (qtCode) {
        const res = convertLeadToOrder(
          {
            leadCode: qtCode,
            depositPaidKes: amountKes,
            paymentMethod: /cash/i.test(lower) ? 'cash' : /rtgs|bank/i.test(lower) ? 'rtgs' : 'mpesa',
            receiptRef,
          },
          repo
        );
        if (!res.ok) {
          return {
            authorized: true,
            commandType: 'MARK_PAID',
            intentStage,
            intentConfidence: classified.confidence,
            awaitingFollowUp: false,
            replyText: res.error,
          };
        }
        return {
          authorized: true,
          commandType: 'MARK_PAID',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: false,
          replyText: `Payment recorded! ${qtCode.toUpperCase()} converted to ${res.order.orderCode} (Paid KES ${res.order.depositPaidKes.toLocaleString()} / ${res.order.totalAgreedKes.toLocaleString()}). Tracker: ${res.trackingUrl}`,
        };
      }

      if (ordCode) {
        const orderSummary = repo.getOrderByToken(ordCode);
        const order = orderSummary ? repo.getOrderById(orderSummary.id) : undefined;
        if (!order) {
          return {
            authorized: true,
            commandType: 'MARK_PAID',
            intentStage,
            intentConfidence: classified.confidence,
            awaitingFollowUp: false,
            replyText: `Order ${ordCode.toUpperCase()} was not found.`,
          };
        }
        const paidNow = amountKes > 0 ? amountKes : Math.max(0, order.totalAgreedKes - order.depositPaidKes);
        const method: 'mpesa' | 'cash' | 'rtgs' = /cash/i.test(lower) ? 'cash' : /rtgs|bank/i.test(lower) ? 'rtgs' : 'mpesa';
        order.depositPaidKes = Math.min(order.totalAgreedKes, order.depositPaidKes + paidNow);
        order.paymentMethod = method;
        const nowIso = new Date().toISOString();
        repo.getRawState().mpesaTransactions.unshift({
          id: `mp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          shopId: repo.getShop().id,
          orderId: order.id,
          leadId: order.leadId,
          mpesaReceipt: receiptRef || `${method.toUpperCase()}-${Date.now().toString().slice(-6)}`,
          phone: order.customerPhone,
          amountKes: paidNow,
          purpose: order.orderType === 'wholesale' ? 'b2b_invoice' : 'deposit',
          status: 'completed',
          createdAt: nowIso,
        });
        order.milestonePhotos.push({
          stage: order.status,
          label: `Payment Recorded (${method.toUpperCase()})`,
          url: 'svg://mpesa-receipt',
          timestamp: nowIso,
          note: `Recorded KES ${paidNow.toLocaleString()} via ${method.toUpperCase()}${receiptRef ? ` (Ref: ${receiptRef})` : ''}.`,
        });
        return {
          authorized: true,
          commandType: 'MARK_PAID',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: false,
          replyText: `Recorded KES ${paidNow.toLocaleString()} on ${order.orderCode}. Total Paid: KES ${order.depositPaidKes.toLocaleString()} / ${order.totalAgreedKes.toLocaleString()} · Tracker: /track/${order.trackingToken}`,
        };
      }

      return {
        authorized: true,
        commandType: 'MARK_PAID',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: false,
        replyText: 'Please include the quote or order code and amount (e.g. "paid #QT-4091 25000" or "paid #ORD-8821 15000").',
      };
    }

    case 'HELP': {
      sessions.delete(sessionKey);
      return {
        authorized: true,
        commandType: 'HELP',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: false,
        quickReplies: [
          'I want to change prices of some curtains',
          'How much velvet stock do we have left?',
          'How much M-Pesa today?',
        ],
        replyText: [
          'Al-Noor WhatsApp Admin Assistant — just text naturally or send photos:',
          '• Add stock: Send 1+ photos + caption (e.g. "Turkish velvet curtains 1800metres new stock, installation example pics are above")',
          '• Change prices: "I want to change prices of some curtains" or "update TRK-104 1950"',
          '• Check stock: "How much velvet do we have left?" or "low stock"',
          '• Sales & SLA: "How did we do today?" or "Any unclaimed leads?"',
          '• Dispatch: "Send cargo waybill for #ORD-8823"',
        ].join('\n'),
      };
    }

    case 'ADD_PRODUCT':
    default: {
      const trace = await ingestWhatsAppCatalogMessage(text, {
        repo,
        images: input.images,
        llmOverride: input.catalogLlmOverride,
        timeoutMs: input.timeoutMs,
        simulateFault: input.simulateFault ?? 'none',
      });

      if (trace.whatsappConfirmationCard.statusLabel === 'BLOCKED_MISSING_PRICE') {
        sessions.set(sessionKey, {
          activeIntent: 'ADD_PRODUCT',
          pendingDraftText: text,
          pendingImages: input.images,
          updatedAt: new Date().toISOString(),
        });
      } else {
        sessions.delete(sessionKey);
      }

      return {
        authorized: true,
        commandType: 'ADD_PRODUCT',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: trace.whatsappConfirmationCard.statusLabel === 'BLOCKED_MISSING_PRICE',
        quickReplies:
          trace.whatsappConfirmationCard.statusLabel === 'BLOCKED_MISSING_PRICE'
            ? ['1850', '1950', 'cancel']
            : undefined,
        replyText: `${trace.whatsappConfirmationCard.title}\n${trace.whatsappConfirmationCard.body}`,
        catalogTrace: trace,
        buttons: trace.whatsappConfirmationCard.buttons,
      };
    }
  }
}
