import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { calculateRoomQuote, type WindowSpecInput } from '../curtain-math.ts';
import { db, formatRollBreakdown, getFabricStandardRollMeters, type AtelierRepository } from '../db/repository.ts';
import type { Fabric, OrderStatus } from '../db/types.ts';
import {
  buildDailyReportControlsInteractive,
  buildDailyReportPauseListInteractive,
  buildDailyReportScheduleTimeListInteractive,
  buildExecutiveDailySummary,
  formatDailyReportPauseConfirmation,
  formatTeamScorecardForWhatsApp,
  isDailyReportPausedNow,
} from '../daily-summary.ts';
import {
  recordManualSaleAtomic,
  releaseOrderStockReservationAtomic,
  settleOrderStockDeductionAtomic,
} from '../inventory.ts';
import {
  computeMarketingAttribution,
  convertLeadToOrder,
  reserveStockForConvertedOrder,
  runSlaSweep,
} from '../leads.ts';
import {
  isEnvAllowlistedAdminPhone,
  type WhatsAppInteractivePayload,
} from '../integrations/whatsapp-client.ts';
import { getFabricLowStockState, isRollLowStock, LOW_STOCK_THRESHOLD_METERS } from '../metrics.ts';
import { normalizeEastAfricaPhone } from '../phone.ts';
import { resolveOrderLifecycleStage, toLifecycleStage } from '../order-lifecycle.ts';
import { attachCargoWaybill } from '../wholesale.ts';
import {
  ingestWhatsAppCatalogMessage,
  type CatalogIngestTrace,
  type ParsedCatalog,
  type UploadedWhatsAppMedia,
} from './catalog-parser.ts';
import { runExecutiveInquiry } from './executive-inquiry.ts';

export type AdminBotCommandType =
  | 'ADD_PRODUCT'
  | 'ADD_INVENTORY_ROLLS'
  | 'RECORD_SALE'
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
  | 'REPORT_SCHEDULE'
  | 'GENERAL_INQUIRY'
  | 'CANCEL'
  | 'HELP';

export const AdminIntentSchema = z.object({
  intent: z.enum([
    'ADD_PRODUCT',
    'ADD_INVENTORY_ROLLS',
    'RECORD_SALE',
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
    'GENERAL_INQUIRY',
    'CANCEL',
    'HELP',
  ]),
  sku: z.string().nullable().optional(),
  fabricQuery: z.string().nullable().optional(),
  newPriceKes: z.number().int().positive().nullable().optional(),
  priceDeltaKes: z.number().int().nullable().optional(),
  rollCount: z.number().int().positive().nullable().optional(),
  metersPerRoll: z.number().positive().nullable().optional(),
  dyeLot: z.string().nullable().optional(),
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
  pendingAddRolls?: {
    fabricId?: string;
    rollCount?: number | null;
    metersPerRoll?: number | null;
    dyeLot?: string | null;
  };
  addRollsStep?: 'choose_mode' | 'choose_fabric' | 'choose_qty' | 'confirm' | 'edit_lot' | 'edit_qty' | 'edit_len';
  pendingSale?: {
    fabricId: string;
    rollCode?: string | null;
    metersSold: number;
    paymentMethod?: 'cash' | 'mpesa' | 'rtgs' | 'other';
    note?: string | null;
  };
  saleStep?: 'choose_qty' | 'confirm';
  newProductStep?: 'collect_details' | 'duplicate_check' | 'confirm' | 'edit_price';
  duplicateCandidateFabricId?: string;
  pendingParsed?: ParsedCatalog;
  pendingParsedStage?: 'llm_gemini' | 'deterministic_regex_fallback';
  candidateFabricIds?: string[];
  targetFabricId?: string;
  candidateOrderIds?: string[];
  candidateLeadIds?: string[];
  candidateTargets?: Array<{ kind: 'order' | 'lead'; id: string; code: string }>;
  targetOrderId?: string;
  reportScheduleStep?: 'custom_time' | 'custom_pause';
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
  interactive?: WhatsAppInteractivePayload;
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

export function parseAddRollsDetails(text: string, defaultMetersPerRoll = 30): {
  rollCount: number | null;
  metersPerRoll: number | null;
  totalMeters: number | null;
  dyeLot: string | null;
  sku: string | null;
} {
  const skuMatch = text.match(/\b([A-Z]{2,4}-\d{2,4})\b/i);
  const lotMatch = text.match(/\b(?:dye\s*)?lot\s*[:#-]?\s*([A-Z0-9-]{2,16})\b/i);

  // Explicit meters per roll e.g. "30m each", "50m per roll", "3 rolls x 35m", "3 rolls 50m"
  const perRollMatch =
    text.match(/\b(\d{1,3}(?:\.\d{1,2})?)\s*m(?:eters?|etres?)?\s*(?:each|per\s*roll|\/\s*roll)\b/i) ??
    text.match(/\b\d{1,3}\s*(?:new\s*)?rolls?\s*(?:x|×|of|@|\s)\s*(\d{1,3}(?:\.\d{1,2})?)\s*m\b/i);

  const rollCountMatch =
    text.match(/(?:^|[\s,+])(\d{1,2})\s*(?:new\s+|more\s+|extra\s+)?rolls?\b/i) ??
    text.match(/\brolls?\s*[:=]?\s*(\d{1,2})\b/i);

  let rollCount = rollCountMatch ? parseInt(rollCountMatch[1], 10) : null;
  let metersPerRoll = perRollMatch ? parseFloat(perRollMatch[1]) : null;

  // Total meters e.g. "add 150m to TRK-104" or "1200m 24 rolls"
  let totalMeters: number | null = null;
  const metersMatch =
    text.match(/\b(\d[\d,]{0,4}(?:\.\d{1,2})?)\s*(?:metres|meters|mita)\b/i) ||
    text.match(/\b(\d[\d,]{0,4}(?:\.\d{1,2})?)\s*m\b(?!\s*(?:\/|each\b|per\s*roll\b))/i);
  if (metersMatch) {
    const val = parseFloat(metersMatch[1].replace(/,/g, ''));
    if (Number.isFinite(val) && val >= 5 && val <= 5000) {
      totalMeters = val;
      if (rollCount && rollCount > 0 && val > 200) {
        // E.g. "24 rolls 1200m" -> val is totalMeters, derive exact meters per roll (50m)!
        const derived = Number((val / rollCount).toFixed(1));
        if (derived >= 5 && derived <= 200) {
          metersPerRoll = derived;
        }
      } else if (rollCount && rollCount > 0 && !metersPerRoll) {
        const derived = Number((val / rollCount).toFixed(1));
        if (derived >= 5 && derived <= 200) {
          metersPerRoll = derived;
        }
      } else if (rollCount === null && !metersPerRoll) {
        rollCount = Math.max(1, Math.round(val / Math.max(5, defaultMetersPerRoll)));
        const derived = Number((val / rollCount).toFixed(1));
        if (derived >= 5 && derived <= 200) {
          metersPerRoll = derived;
        }
      }
    }
  }

  return {
    rollCount: rollCount && rollCount >= 1 && rollCount <= 50 ? rollCount : null,
    metersPerRoll: metersPerRoll && metersPerRoll > 0 && metersPerRoll <= 200 ? metersPerRoll : null,
    totalMeters,
    dyeLot: lotMatch ? lotMatch[1].toUpperCase() : null,
    sku: skuMatch ? skuMatch[1].toUpperCase() : null,
  };
}

function findExistingFabricsFromText(
  text: string,
  repo: AtelierRepository
): Array<Fabric & { rolls: ReturnType<AtelierRepository['listRolls']>; totalAvailableMeters: number; totalUnreservedMeters: number }> {
  const all = repo.listFabrics(true);
  const skuMatch = text.match(/\b([A-Z]{2,4}-\d{2,4})\b/i);
  if (skuMatch) {
    const bySku = all.filter((f) => f.sku.toUpperCase() === skuMatch[1].toUpperCase());
    if (bySku.length > 0) return bySku;
  }

  const stopWords = new Set([
    'add', 'added', 'new', 'more', 'extra', 'roll', 'rolls', 'stock', 'inventory',
    'restock', 'existing', 'curtain', 'curtains', 'fabric', 'fabrics', 'drape', 'drapes',
    'to', 'of', 'for', 'the', 'in', 'on', 'with', 'each', 'per', 'meter', 'meters',
    'metre', 'metres', 'mita', 'lot', 'dye', 'received', 'arrived', 'plus', 'and', 'please',
    'i', 'want', 'we', 'have', 'some', 'my',
  ]);
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !/^\d/.test(t) && !stopWords.has(t));

  if (tokens.length === 0) return [];

  const scored = all
    .map((fab) => {
      const hay = `${fab.sku} ${fab.name} ${fab.origin} ${fab.category.replace('_', ' ')}`.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (hay.includes(tok)) {
          score += fab.name.toLowerCase().includes(tok) ? 2 : 1;
        }
      }
      return { fab, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return [];
  const topScore = scored[0].score;
  const topMatches = scored.filter((x) => x.score === topScore).map((x) => x.fab);
  return topMatches;
}

function formatAddedRollsReceipt(
  result: Extract<ReturnType<AtelierRepository['addRollsToFabric']>, { ok: true }>,
  metersPerRoll: number,
  defaultedMeters: boolean,
  repo: AtelierRepository
): string {
  const allRolls = repo.listRolls(result.fabric.id);
  const stdRollM = getFabricStandardRollMeters(result.fabric, allRolls);
  const fabState = getFabricLowStockState(result.fabric, allRolls, LOW_STOCK_THRESHOLD_METERS);
  const addedMeters = Number((result.addedRolls.length * metersPerRoll).toFixed(1));
  const rollCodes = result.addedRolls.map((r) => r.rollCode);
  const rollPreview =
    rollCodes.length <= 5 ? rollCodes.join(', ') : `${rollCodes.slice(0, 4).join(', ')} … +${rollCodes.length - 4} more`;
  const lotCode = result.addedRolls[0]?.dyeLot ?? 'AUTO';
  const statusLine = fabState.physicallyLow
    ? `Low Stock (<${LOW_STOCK_THRESHOLD_METERS}m in best lot)`
    : result.fabric.lowStockManual
      ? 'In Stock (manual Low flag still on — clear it in Admin if restocked)'
      : 'In Stock';

  return [
    `✅ *Stock Added — Existing Curtain*`,
    `• *SKU:* ${result.fabric.sku}`,
    `• *Curtain:* ${result.fabric.name}`,
    `• *Added:* +${result.addedRolls.length} roll${result.addedRolls.length === 1 ? '' : 's'} × ${metersPerRoll}m = *+${addedMeters}m*${defaultedMeters ? ` _(std ${stdRollM}m/roll)_` : ''}`,
    `• *Dye Lot:* ${lotCode}`,
    `• *New Rolls:* ${rollPreview}`,
    `• *Updated Total:* *${result.totalUnreservedMeters.toFixed(1)}m in stock* (${formatRollBreakdown(allRolls, stdRollM)})`,
    `• *Status:* ${statusLine}`,
  ].join('\n');
}

function formatExistingCurtainsPickerPrompt(
  fabrics: Array<Fabric & { rolls: ReturnType<AtelierRepository['listRolls']>; totalUnreservedMeters: number }>,
  presetRollCount?: number | null
): string {
  const qtyNote = presetRollCount ? ` (+${presetRollCount} roll${presetRollCount === 1 ? '' : 's'})` : '';
  return [
    `*Add Rolls to Existing Curtain*${qtyNote}`,
    `Which curtain received new stock?`,
    ...fabrics.map((f, i) => {
      const stdM = getFabricStandardRollMeters(f, f.rolls);
      return `${i + 1}. *${f.sku}* — ${f.name} _(${f.totalUnreservedMeters.toFixed(1)}m in stock · ${formatRollBreakdown(f.rolls, stdM)})_`;
    }),
    presetRollCount
      ? `_Reply with a number (e.g. "1") or SKU (e.g. "${fabrics[0]?.sku ?? 'TRK-104'}") to add ${presetRollCount} roll${presetRollCount === 1 ? '' : 's'}._`
      : `_Reply with a number or SKU + rolls (e.g. "1, 3 rolls" or "${fabrics[0]?.sku ?? 'TRK-104'} 3 rolls 30m")._`,
  ].join('\n');
}

function formatInventoryModeMenu(): string {
  return [
    `*Inventory & Catalog Update*`,
    `What would you like to do?`,
    `1. *Add rolls to an existing curtain* _(e.g. +3 new rolls)_`,
    `2. *Add a brand-new curtain* _(not in catalog yet)_`,
    ``,
    `_Reply *1* or *2*, or type directly:_`,
    `• _Existing:_ "add 3 rolls to TRK-104"`,
    `• _New:_ "Seashell embossed Curtain, cream, 1950/m, 10 rolls"`,
  ].join('\n');
}

function formatNewCurtainGuide(): string {
  return [
    `*Add Brand-New Curtain*`,
    `Send the photo (optional) along with:`,
    `• *Name & color* _(e.g. "Seashell embossed Curtain, cream")_`,
    `• *Price per meter* _(e.g. "1950/m")_`,
    `• *Stock quantity* _(e.g. "10 rolls" or "300m")_`,
    `• *Optional:* width (140cm / 280cm / 300cm), origin, blackout %`,
    ``,
    `_Example:_ *"Seashell embossed Curtain, cream, 1950/m, 10 rolls"*`,
  ].join('\n');
}

export function findPossibleDuplicateFabric(
  name: string,
  sku: string | null | undefined,
  repo: AtelierRepository
): Fabric | null {
  const all = repo.listFabrics(true);
  if (sku) {
    const exactSku = all.find((f) => f.sku.toUpperCase() === sku.trim().toUpperCase());
    if (exactSku) return exactSku;
  }

  const normalizedInput = name.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalizedInput) return null;

  const exactName = all.find(
    (f) => f.name.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim() === normalizedInput
  );
  if (exactName) return exactName;

  const genericWords = new Set([
    'new', 'stock', 'arrival', 'curtain', 'curtains', 'drape', 'drapes', 'fabric', 'fabrics',
    'turkish', 'turkey', 'belgian', 'belgium', 'korean', 'korea', 'dubai', 'china', 'guangzhou',
    'velvet', 'linen', 'sheer', 'voile', 'blackout', 'dimout', 'blind', 'blinds', 'zebra',
    'silk', 'cotton', 'heavy', 'royal', 'luxury', 'designer', 'heritage', 'atelier', 'look',
    'roll', 'rolls', 'meter', 'meters', 'metre', 'metres', 'with', 'and', 'the', 'for', 'from',
  ]);
  const materialWords = new Set(['velvet', 'linen', 'sheer', 'voile', 'blackout', 'dimout', 'chenille', 'blinds', 'zebra']);

  const inputWords = normalizedInput.split(' ').filter((w) => w.length >= 3);
  const inputDistinctive = inputWords.filter((w) => !genericWords.has(w));
  const inputMaterials = inputWords.filter((w) => materialWords.has(w));

  let best: { fab: Fabric; score: number } | null = null;
  for (const fab of all) {
    const fabWords = fab.name.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 3);
    const fabWordSet = new Set(fabWords);
    const fabDistinctive = fabWords.filter((w) => !genericWords.has(w));
    const fabMaterials = fabWords.filter((w) => materialWords.has(w));

    const sharedDistinctive = inputDistinctive.filter((w) => fabWordSet.has(w));
    const sharedMaterials = inputMaterials.filter((w) => fabMaterials.includes(w));

    const overlapRatio =
      inputDistinctive.length > 0 ? sharedDistinctive.length / inputDistinctive.length : 0;
    const fabOverlapRatio =
      fabDistinctive.length > 0 ? sharedDistinctive.length / fabDistinctive.length : 0;

    // Flag as likely duplicate only when distinctive identity genuinely matches:
    // (a) >=2 shared distinctive words covering >=50% of either name, OR
    // (b) 1 shared distinctive brand/estate/color word + shared material word (e.g. "Bursa Velvet" -> TRK-104)
    const isLikelyDup =
      (sharedDistinctive.length >= 2 && (overlapRatio >= 0.5 || fabOverlapRatio >= 0.5)) ||
      (sharedDistinctive.length >= 1 && sharedMaterials.length >= 1 && inputDistinctive.length <= 2);

    if (isLikelyDup) {
      const score = sharedDistinctive.length * 3 + sharedMaterials.length;
      if (!best || score > best.score) {
        best = { fab, score };
      }
    }
  }

  return best?.fab ?? null;
}

function buildInventoryModeInteractive(): WhatsAppInteractivePayload {
  return {
    kind: 'buttons',
    footer: 'Al-Noor Atelier Admin',
    buttons: [
      { id: 'inv_mode_existing', title: 'Add Rolls' },
      { id: 'inv_mode_new', title: 'New Curtain' },
      { id: 'inv_cancel', title: 'Cancel' },
    ],
  };
}

function buildCurtainsListInteractive(
  fabrics: Array<Fabric & { rolls: ReturnType<AtelierRepository['listRolls']>; totalUnreservedMeters: number }>
): WhatsAppInteractivePayload {
  return {
    kind: 'list',
    buttonLabel: 'Select Curtain',
    sectionTitle: 'Existing Catalog',
    footer: 'Tap a curtain to add rolls',
    rows: fabrics.slice(0, 10).map((f) => {
      const stdM = getFabricStandardRollMeters(f, f.rolls);
      return {
        id: `inv_pick:${f.sku}`,
        title: `${f.sku} ${f.name}`.slice(0, 24),
        description: `In stock: ${f.totalUnreservedMeters.toFixed(1)}m (${formatRollBreakdown(f.rolls, stdM)}) · KES ${f.retailPriceKes.toLocaleString()}/m`.slice(0, 72),
      };
    }),
  };
}

function buildConfirmAddRollsInteractive(): WhatsAppInteractivePayload {
  return {
    kind: 'buttons',
    footer: 'Or reply "12", "50m", or "lot 26B"',
    buttons: [
      { id: 'inv_confirm_rolls', title: 'Confirm & Save' },
      { id: 'inv_edit_menu', title: 'Edit Details' },
      { id: 'inv_cancel', title: 'Cancel' },
    ],
  };
}

function buildEditAddRollsMenuInteractive(
  currentRollCount: number,
  currentMetersPerRoll: number
): WhatsAppInteractivePayload {
  return {
    kind: 'list',
    buttonLabel: 'Edit Details',
    footer: 'Or type any qty, size (e.g. "45m"), or lot',
    sections: [
      {
        title: 'Roll Count',
        rows: [
          ...[1, 5, 10].map((n) => ({
            id: `inv_set_rolls:${n}`,
            title: `${n} roll${n === 1 ? '' : 's'}`,
            description: `${n} × ${currentMetersPerRoll}m = +${Number((n * currentMetersPerRoll).toFixed(1))}m total`.slice(0, 72),
          })),
          {
            id: 'inv_custom_rolls',
            title: 'Custom Qty',
            description: 'Type any exact count (e.g. 6, 7, 8, 14)',
          },
        ],
      },
      {
        title: 'Meters per Roll',
        rows: [
          ...[30, 40, 50].map((len) => ({
            id: `inv_set_len:${len}`,
            title: `${len}m / roll`,
            description: `${currentRollCount} × ${len}m = +${Number((currentRollCount * len).toFixed(1))}m total`.slice(0, 72),
          })),
          {
            id: 'inv_custom_len',
            title: 'Custom Size',
            description: 'Type any meters/roll (e.g. 35m, 45m, 60m)',
          },
        ],
      },
      {
        title: 'Other',
        rows: [
          { id: 'inv_set_lot', title: 'Set Dye Lot', description: 'Assign a custom lot e.g. LOT-26B' },
          { id: 'inv_cancel', title: 'Cancel', description: 'Discard this stock update' },
        ],
      },
    ],
  };
}

function buildDuplicateWarningInteractive(existingSku: string): WhatsAppInteractivePayload {
  return {
    kind: 'buttons',
    footer: 'Prevent duplicate SKUs',
    buttons: [
      { id: `dup_add_existing:${existingSku}`, title: `Add to ${existingSku}`.slice(0, 20) },
      { id: 'dup_create_new', title: 'Create New' },
      { id: 'inv_cancel', title: 'Cancel' },
    ],
  };
}

function buildConfirmNewProductInteractive(): WhatsAppInteractivePayload {
  return {
    kind: 'buttons',
    footer: 'Nothing published until confirmed',
    buttons: [
      { id: 'np_confirm_publish', title: 'Confirm & Publish' },
      { id: 'np_edit_price', title: 'Edit Price' },
      { id: 'inv_cancel', title: 'Cancel' },
    ],
  };
}

function buildConfirmSaleInteractive(): WhatsAppInteractivePayload {
  return {
    kind: 'buttons',
    footer: 'Or reply qty (e.g. "8m") or "mpesa"',
    buttons: [
      { id: 'sale_confirm', title: 'Confirm Deduction' },
      { id: 'sale_edit_menu', title: 'Edit Details' },
      { id: 'inv_cancel', title: 'Cancel' },
    ],
  };
}

function buildEditSaleMenuInteractive(
  stdRollMeters = 30
): WhatsAppInteractivePayload {
  return {
    kind: 'list',
    buttonLabel: 'Edit Sale',
    footer: 'Or type any qty (e.g. "8.5m") or method',
    sections: [
      {
        title: 'Meters Sold',
        rows: [
          { id: 'sale_set_m:6', title: '6m', description: 'Deduct 6 meters' },
          { id: 'sale_set_m:12', title: '12m', description: 'Deduct 12 meters' },
          { id: 'sale_set_m:18', title: '18m', description: 'Deduct 18 meters' },
          { id: `sale_set_m:${stdRollMeters}`, title: `1 roll (${stdRollMeters}m)`, description: `Deduct 1 full roll (${stdRollMeters}m)` },
        ],
      },
      {
        title: 'Payment Method',
        rows: [
          { id: 'sale_set_pay:cash', title: 'Cash', description: 'Mark as walk-in cash sale' },
          { id: 'sale_set_pay:mpesa', title: 'M-Pesa', description: 'Mark as M-Pesa payment' },
          { id: 'sale_set_pay:rtgs', title: 'RTGS / Bank', description: 'Mark as bank / RTGS transfer' },
        ],
      },
      {
        title: 'Other',
        rows: [
          { id: 'sale_change_qty', title: 'Custom Qty', description: 'Type any exact meters sold' },
          { id: 'inv_cancel', title: 'Cancel', description: 'Discard this sale entry' },
        ],
      },
    ],
  };
}

function buildCancelOrMenuInteractive(footer = 'Al-Noor Atelier Admin'): WhatsAppInteractivePayload {
  return {
    kind: 'buttons',
    footer,
    buttons: [
      { id: 'nav_menu', title: 'Main Menu' },
      { id: 'inv_cancel', title: 'Cancel' },
    ],
  };
}

function buildPostActionButtons(
  primary: { id: string; title: string },
  secondary?: { id: string; title: string },
  footer = 'What would you like to do next?'
): WhatsAppInteractivePayload {
  const buttons: Array<{ id: string; title: string }> = [
    { id: primary.id, title: primary.title.slice(0, 20) },
  ];
  if (secondary) buttons.push({ id: secondary.id, title: secondary.title.slice(0, 20) });
  buttons.push({ id: 'nav_menu', title: 'Main Menu' });
  return { kind: 'buttons', footer, buttons: buttons.slice(0, 3) };
}

function buildMainMenuInteractive(): WhatsAppInteractivePayload {
  return {
    kind: 'list',
    buttonLabel: 'Open Menu',
    footer: 'Al-Noor Atelier Admin · Tap an action',
    sections: [
      {
        title: 'Stock & Catalog',
        rows: [
          { id: 'menu_add_rolls', title: 'Add Rolls', description: 'Restock existing curtain rolls' },
          { id: 'menu_new_curtain', title: 'New Curtain', description: 'Upload photo + curtain details' },
          { id: 'menu_record_sale', title: 'Record Sale', description: 'Walk-in or manual deduction' },
          { id: 'menu_low_stock', title: 'Low Stock', description: 'Check low rolls & meters' },
        ],
      },
      {
        title: 'Orders & Payments',
        rows: [
          { id: 'menu_open_orders', title: 'Open Orders', description: 'View active client orders' },
          { id: 'menu_update_stage', title: 'Update Stage', description: 'Cutting, sewing, ready, done' },
          { id: 'menu_mark_paid', title: 'Record Payment', description: 'Log M-Pesa, cash, or RTGS' },
        ],
      },
      {
        title: 'Reports & Alerts',
        rows: [
          { id: 'menu_pulse', title: "Today's Pulse", description: 'Revenue, leads & stock summary' },
          { id: 'menu_sla_sweep', title: 'SLA Sweep', description: 'Escalate unclaimed client leads' },
          { id: 'menu_team', title: 'Team Scorecard', description: 'Sales & response performance' },
        ],
      },
    ],
  };
}

function formatMainMenuText(): string {
  return [
    '*Al-Noor Atelier — WhatsApp Admin Hub*',
    'Tap *Open Menu* below to jump straight into any pipeline, or just type a message / send a curtain photo.',
    '',
    '• *Stock & Catalog:* Add Rolls · New Curtain · Record Sale · Low Stock',
    '• *Orders & Payments:* Open Orders · Update Stage · Record Payment',
    '• *Reports & Alerts:* Today\'s Pulse · SLA Sweep · Team Scorecard',
  ].join('\n');
}

function formatHelpText(): string {
  return [
    '*Al-Noor WhatsApp Admin Assistant*',
    'Tap *Open Menu* below to navigate any pipeline with buttons, or type naturally:',
    '• *Add Rolls (Existing):* "add 3 rolls to TRK-104" or "add stock"',
    '• *Manual / Walk-in Sale:* "sold 12m TRK-104 cash" or "sold 1 roll BLK-201"',
    '• *Stock Ledger:* "ledger" or "ledger TRK-104"',
    '• *Add New Curtain:* "Seashell embossed, cream, 1950/m, 10 rolls" or photo + caption',
    '• *Edit Roll Meters:* "restock BLK-201-R02 30m"',
    '• *Change Prices:* "update TRK-104 1950" or "change velvet prices"',
    '• *Check Stock:* "low stock" or "How much velvet do we have left?"',
    '• *Sales & SLA:* "How did we do today?" or "Any unclaimed leads?"',
    '• *Dispatch:* "Send cargo waybill for #ORD-8823"',
    '• *Ask anything:* "Who owes us balances?", "How is Kilimani looking?", or "What should we prioritize today?"',
  ].join('\n');
}

function buildFabricPickerInteractive(
  fabrics: Array<Fabric & { rolls: ReturnType<AtelierRepository['listRolls']>; totalUnreservedMeters: number }>,
  prefix: 'inv_pick' | 'sale_pick' | 'price_pick' | 'stock_pick',
  buttonLabel: string,
  sectionTitle: string,
  footer: string
): WhatsAppInteractivePayload {
  return {
    kind: 'list',
    buttonLabel: buttonLabel.slice(0, 20),
    sectionTitle: sectionTitle.slice(0, 24),
    footer: footer.slice(0, 60),
    rows: fabrics.slice(0, 10).map((f) => {
      const stdM = getFabricStandardRollMeters(f, f.rolls);
      return {
        id: `${prefix}:${f.sku}`,
        title: `${f.sku} ${f.name}`.slice(0, 24),
        description: `In stock: ${f.totalUnreservedMeters.toFixed(1)}m (${formatRollBreakdown(f.rolls, stdM)})`.slice(0, 72),
      };
    }),
  };
}

function buildOrdersListInteractive(
  orders: ReturnType<AtelierRepository['listOrders']>,
  prefix: 'ord_view' | 'prog_pick' | 'pay_pick' | 'disp_pick' | 'meas_pick',
  buttonLabel: string,
  sectionTitle: string,
  footer: string
): WhatsAppInteractivePayload {
  return {
    kind: 'list',
    buttonLabel: buttonLabel.slice(0, 20),
    sectionTitle: sectionTitle.slice(0, 24),
    footer: footer.slice(0, 60),
    rows: orders.slice(0, 10).map((o) => {
      const bal = Math.max(0, o.totalAgreedKes - o.depositPaidKes);
      return {
        id: `${prefix}:${o.orderCode}`,
        title: `${o.orderCode} ${o.customerName}`.slice(0, 24),
        description: `${o.status.toUpperCase()} · ${o.estateOrTown} · Bal KES ${bal.toLocaleString()}`.slice(0, 72),
      };
    }),
  };
}

const ORDER_STAGE_LABELS: Record<OrderStatus, string> = {
  visit_booked: 'Booked',
  measured: 'Measured',
  cutting: 'Cutting',
  tailoring: 'Sewing',
  qc_ready: 'Ready for Install',
  dispatched: 'Dispatched',
  installed: 'Installed & Done',
  cancelled: 'Cancelled',
};

function buildStageListInteractive(orderCode: string, currentStage: OrderStatus): WhatsAppInteractivePayload {
  const stageOptions: Array<{ status: OrderStatus; title: string; desc: string }> = [
    { status: 'cutting', title: 'Cutting', desc: 'Deducts reserved meters from rolls' },
    { status: 'tailoring', title: 'Sewing / Tailoring', desc: 'In workshop production' },
    { status: 'qc_ready', title: 'Ready for Install', desc: 'Passed QC, ready for client' },
    { status: 'dispatched', title: 'Dispatched', desc: 'On transit / cargo waybill' },
    { status: 'installed', title: 'Installed & Done', desc: 'Delivered and completed' },
    { status: 'cancelled', title: 'Cancel Order', desc: 'Releases reserved meters to stock' },
  ];
  return {
    kind: 'list',
    buttonLabel: 'Pick Stage',
    sectionTitle: `${orderCode} Stage`.slice(0, 24),
    footer: `Current: ${ORDER_STAGE_LABELS[currentStage] ?? currentStage}`.slice(0, 60),
    rows: stageOptions.map((s) => ({
      id: `stage_set:${orderCode}:${s.status}`,
      title: (s.status === currentStage ? `• ${s.title}` : s.title).slice(0, 24),
      description: s.desc.slice(0, 72),
    })),
  };
}

function formatSingleOrderCard(order: ReturnType<AtelierRepository['listOrders']>[number]): string {
  const balance = Math.max(0, order.totalAgreedKes - order.depositPaidKes);
  return [
    `*${order.orderCode}* — ${order.customerName} _(${order.estateOrTown})_`,
    `• Stage: *${order.status.toUpperCase()}*`,
    `• Paid: *KES ${order.depositPaidKes.toLocaleString()}* / KES ${order.totalAgreedKes.toLocaleString()} _(Balance: KES ${balance.toLocaleString()})_`,
    `• Tracker: /track/${order.trackingToken}`,
    order.waybillInfo
      ? `• Cargo Waybill: ${order.waybillInfo.busCompany} · ${order.waybillInfo.plateNumber} _(${order.waybillInfo.waybillCode})_`
      : '• Cargo Waybill: Not dispatched yet',
  ].join('\n');
}

function buildOrderActionButtons(order: ReturnType<AtelierRepository['listOrders']>[number]): WhatsAppInteractivePayload {
  const balance = Math.max(0, order.totalAgreedKes - order.depositPaidKes);
  if (balance > 0 && order.status !== 'cancelled') {
    return buildPostActionButtons(
      { id: `ord_stage_menu:${order.orderCode}`, title: 'Update Stage' },
      { id: `ord_pay_start:${order.orderCode}`, title: 'Record Payment' },
      `${order.orderCode} actions`
    );
  }
  if (order.status !== 'installed' && order.status !== 'cancelled') {
    return buildPostActionButtons(
      { id: `ord_stage_menu:${order.orderCode}`, title: 'Update Stage' },
      { id: `disp_pick:${order.orderCode}`, title: 'Cargo Waybill' },
      `${order.orderCode} actions`
    );
  }
  return buildPostActionButtons(
    { id: 'menu_open_orders', title: 'Open Orders' },
    { id: 'menu_pulse', title: "Today's Pulse" },
    `${order.orderCode} actions`
  );
}

function formatFabricDetailCard(fab: Fabric, repo: AtelierRepository): string {
  const rolls = repo.listRolls(fab.id);
  const totalRem = rolls.reduce((s, r) => s + Math.max(0, r.availableMeters - r.reservedMeters), 0);
  const totalReserved = rolls.reduce((s, r) => s + Math.max(0, r.reservedMeters), 0);
  const flagNote = fab.lowStockManual ? ' · [Flagged Low]' : '';
  const headerLines = [
    `*${fab.sku} — ${fab.name}*${flagNote}`,
    `Total in stock: *${totalRem.toFixed(1)}m* (${rolls.length} roll${rolls.length === 1 ? '' : 's'})`,
    `Price: KES ${fab.retailPriceKes.toLocaleString()}/m`,
  ];
  if (totalReserved > 0) {
    headerLines.push(`Reserved for orders: ${totalReserved.toFixed(1)}m`);
  }
  if (rolls.length === 0) {
    return `${headerLines.join('\n')}\n\n_No rolls recorded yet. Tap *Add Rolls* below to add stock._`;
  }

  const shortCode = (rollCode: string) =>
    rollCode.toUpperCase().startsWith(`${fab.sku.toUpperCase()}-`)
      ? rollCode.slice(fab.sku.length + 1)
      : rollCode;

  // Group rolls by dye lot so every roll and meter is transparently accounted for
  const byLot = new Map<string, typeof rolls>();
  for (const r of rolls) {
    const key = r.dyeLot || 'UNLABELED';
    const list = byLot.get(key);
    if (list) list.push(r);
    else byLot.set(key, [r]);
  }

  const lotBlocks: string[] = [];
  const lotTotals: number[] = [];
  for (const [lot, lotRolls] of byLot.entries()) {
    const lotRem = lotRolls.reduce((s, r) => s + Math.max(0, r.availableMeters - r.reservedMeters), 0);
    lotTotals.push(Number(lotRem.toFixed(1)));
    const lines: string[] = [
      `• *${lot}* (${lotRolls.length} roll${lotRolls.length === 1 ? '' : 's'} · *${lotRem.toFixed(1)}m*):`,
    ];

    const fullBySize = new Map<number, typeof rolls>();
    const detailRolls: typeof rolls = [];
    for (const r of lotRolls) {
      const avail = Math.max(0, r.availableMeters - r.reservedMeters);
      const isFullUntouched = r.reservedMeters === 0 && Math.abs(avail - r.initialMeters) < 0.05;
      if (isFullUntouched) {
        const list = fullBySize.get(r.initialMeters);
        if (list) list.push(r);
        else fullBySize.set(r.initialMeters, [r]);
      } else {
        detailRolls.push(r);
      }
    }

    for (const r of detailRolls) {
      const avail = Math.max(0, r.availableMeters - r.reservedMeters);
      const sc = shortCode(r.rollCode);
      if (isRollLowStock(r, LOW_STOCK_THRESHOLD_METERS)) {
        lines.push(`  – ${sc}: *${avail.toFixed(1)}m* of ${r.initialMeters}m _(short <${LOW_STOCK_THRESHOLD_METERS}m)_`);
      } else if (r.reservedMeters > 0) {
        lines.push(`  – ${sc}: *${avail.toFixed(1)}m* of ${r.initialMeters}m _(${r.reservedMeters.toFixed(1)}m reserved)_`);
      } else {
        lines.push(`  – ${sc}: *${avail.toFixed(1)}m* of ${r.initialMeters}m _(open)_`);
      }
    }

    for (const [size, group] of fullBySize.entries()) {
      if (group.length >= 2) {
        const codes = group.map((r) => shortCode(r.rollCode));
        const nums = codes.map((c) => {
          const m = c.match(/^R(\d+)$/i);
          return m ? parseInt(m[1], 10) : NaN;
        });
        const isContiguous =
          nums.every((n) => Number.isFinite(n)) &&
          nums.every((n, i) => i === 0 || n === nums[i - 1] + 1);
        const label = isContiguous
          ? `${codes[0]}–${codes[codes.length - 1]}`
          : codes.length <= 5
            ? codes.join(', ')
            : `${codes.slice(0, 4).join(', ')} +${codes.length - 4} more`;
        lines.push(`  – ${group.length} full rolls × ${size}m (${label})`);
      } else {
        const only = group[0];
        lines.push(`  – ${shortCode(only.rollCode)}: *${only.availableMeters.toFixed(1)}m* full`);
      }
    }

    lotBlocks.push(lines.join('\n'));
  }

  const mathLine =
    lotTotals.length >= 2
      ? `\n_Total: ${lotTotals.map((t) => `${t.toFixed(1)}m`).join(' + ')} = ${totalRem.toFixed(1)}m_`
      : '';
  const sampleRoll = rolls[0];
  const footer = `_To fix a roll's meters: "restock ${sampleRoll.rollCode} ${sampleRoll.initialMeters}m"_`;

  return `${headerLines.join('\n')}\n\n*By Dye Lot:*\n${lotBlocks.join('\n')}${mathLine}\n\n${footer}`;
}

function buildPaymentAmountButtons(orderCode: string, balanceKes: number): WhatsAppInteractivePayload {
  const half = Math.max(100, Math.round(balanceKes / 2));
  return {
    kind: 'buttons',
    footer: 'Or type any custom KES amount',
    buttons: [
      { id: `pay_amt:${orderCode}:${balanceKes}`, title: `Full ${balanceKes.toLocaleString()}`.slice(0, 20) },
      { id: `pay_amt:${orderCode}:${half}`, title: `Half ${half.toLocaleString()}`.slice(0, 20) },
      { id: 'inv_cancel', title: 'Cancel' },
    ],
  };
}

function buildSaleQuickQtyButtons(sku: string, stdRollMeters = 30): WhatsAppInteractivePayload {
  return {
    kind: 'list',
    buttonLabel: 'Select Qty',
    footer: `Or type any qty sold from ${sku}`,
    sections: [
      {
        title: 'Meters Sold',
        rows: [3, 6, 9, 12, 15, 20, 25].map((m) => ({
          id: `sale_qty:${sku}:${m}`,
          title: `${m}m`,
          description: `Deduct ${m}m from ${sku}`.slice(0, 72),
        })),
      },
      {
        title: 'Full Rolls',
        rows: [
          { id: `sale_qty:${sku}:${stdRollMeters}`, title: '1 roll', description: `${stdRollMeters}m from ${sku}`.slice(0, 72) },
          { id: `sale_qty:${sku}:${stdRollMeters * 2}`, title: '2 rolls', description: `${stdRollMeters * 2}m from ${sku}`.slice(0, 72) },
          { id: 'inv_cancel', title: 'Cancel', description: 'Cancel this sale entry' },
        ],
      },
    ],
  };
}

function buildRollsQuickQtyButtons(sku: string, stdRollMeters = 30): WhatsAppInteractivePayload {
  return {
    kind: 'list',
    buttonLabel: 'Pick Rolls',
    footer: `Or type any number e.g. "6", "7", "8"`,
    sections: [
      {
        title: 'Roll Count',
        rows: [
          ...[1, 2, 3, 5, 10, 15].map((n) => ({
            id: `inv_qty:${sku}:${n}`,
            title: `${n} roll${n === 1 ? '' : 's'}`,
            description: `+${Number((n * stdRollMeters).toFixed(1))}m total (${n} × ${stdRollMeters}m/roll)`.slice(0, 72),
          })),
          {
            id: `inv_custom_rolls:${sku}`,
            title: 'Custom Qty',
            description: 'Type any exact roll count (e.g. 6, 7, 8, 14)',
          },
        ],
      },
      {
        title: 'Different Roll Size',
        rows: [30, 40, 50].map((len) => ({
          id: `inv_pick_len:${sku}:${len}`,
          title: `Use ${len}m rolls`,
          description: `Switch roll size to ${len}m/roll before picking count`.slice(0, 72),
        })),
      },
    ],
  };
}

function parseManualSaleDetails(text: string): {
  metersSold: number | null;
  rollCount: number | null;
  sku: string | null;
  rollCode: string | null;
  paymentMethod: 'cash' | 'mpesa' | 'rtgs' | 'other';
} {
  const rollCodeMatch = text.match(/\b([A-Z]{2,5}-\d{3,4}-R\d{2,3})\b/i);
  const skuMatch = rollCodeMatch ? null : text.match(/\b([A-Z]{2,4}-\d{2,4})\b/i);
  const lower = text.toLowerCase();
  const paymentMethod: 'cash' | 'mpesa' | 'rtgs' | 'other' = /m-?pesa/i.test(lower)
    ? 'mpesa'
    : /rtgs|bank/i.test(lower)
      ? 'rtgs'
      : /cash|counter|walk-?in/i.test(lower)
        ? 'cash'
        : 'other';

  const metersMatch =
    text.match(/\b(\d{1,4}(?:\.\d{1,2})?)\s*(?:m|meters?|metres?|mita)\b(?!\s*\/)/i);
  const rollMatch = text.match(/\b(\d{1,2})\s*(?:full\s+)?rolls?\b/i);

  const rollCount = rollMatch ? parseInt(rollMatch[1], 10) : null;
  const metersSold = metersMatch
    ? parseFloat(metersMatch[1])
    : rollCount
      ? Number((rollCount * 30).toFixed(1))
      : null;

  return {
    metersSold: metersSold && metersSold > 0 && metersSold <= 2000 ? metersSold : null,
    rollCount: rollCount && rollCount >= 1 && rollCount <= 50 ? rollCount : null,
    sku: skuMatch ? skuMatch[1].toUpperCase() : null,
    rollCode: rollCodeMatch ? rollCodeMatch[1].toUpperCase() : null,
    paymentMethod,
  };
}

function formatConfirmSaleCard(
  fab: Fabric,
  metersSold: number,
  rollCode: string | null | undefined,
  paymentMethod: 'cash' | 'mpesa' | 'rtgs' | 'other' | undefined,
  repo: AtelierRepository
): string {
  const rolls = repo.listRolls(fab.id);
  const currentFree = rolls.reduce((s, r) => s + Math.max(0, r.availableMeters - r.reservedMeters), 0);
  const currentReserved = rolls.reduce((s, r) => s + r.reservedMeters, 0);
  const projectedFree = Math.max(0, Number((currentFree - metersSold).toFixed(1)));
  const targetLine = rollCode ? `\n• *Target Roll:* ${rollCode}` : '\n• *Allocation:* Single dye lot (unreserved stock only)';
  const payLine = paymentMethod && paymentMethod !== 'other' ? paymentMethod.toUpperCase() : 'Walk-in / Manual';
  return [
    `📋 *Confirm Manual Sale Deduction*`,
    `• *SKU:* ${fab.sku} — ${fab.name}`,
    `• *Deduct:* *-${metersSold}m*${targetLine}`,
    `• *Payment:* ${payLine}`,
    `• *Available Stock:* ${currentFree.toFixed(1)}m → *${projectedFree.toFixed(1)}m in stock*${currentReserved > 0 ? ` _(${currentReserved.toFixed(1)}m reserved untouched)_` : ''}`,
    ``,
    `_Tap *Confirm Deduction* (or reply *"confirm"*) to update inventory._`,
  ].join('\n');
}

function formatSaleReceipt(
  result: Extract<Awaited<ReturnType<typeof recordManualSaleAtomic>>, { ok: true }>,
  paymentMethod: 'cash' | 'mpesa' | 'rtgs' | 'other' | undefined
): string {
  const allocSummary = result.allocations
    .map((a) => `${a.rollCode} (-${a.metersDeducted}m, Lot ${a.dyeLot})`)
    .join(', ');
  const lowNote =
    result.lowStockTriggered.length > 0
      ? `\n• *Alert:* ⚠️ Low stock triggered on ${result.lowStockTriggered.map((x) => `${x.rollCode} (${x.remainingMeters.toFixed(1)}m)`).join(', ')}`
      : '';
  return [
    `✅ *Manual Sale Deducted*`,
    `• *SKU:* ${result.fabric.sku} — ${result.fabric.name}`,
    `• *Deducted:* *-${result.deductedMeters}m* (${paymentMethod && paymentMethod !== 'other' ? paymentMethod.toUpperCase() : 'Counter Sale'})`,
    `• *Rolls Used:* ${allocSummary}`,
    `• *Remaining Stock:* *${result.totalUnreservedMeters.toFixed(1)}m in stock* (${result.totalAvailableMeters.toFixed(1)}m total)${lowNote}`,
    `• *Logged:* Added to Stock Movement Ledger _(reserved order stock untouched)_.`,
  ].join('\n');
}

function formatConfirmAddRollsCard(
  fab: Fabric,
  rollCount: number,
  metersPerRoll: number,
  defaultedMeters: boolean,
  dyeLot: string | null | undefined,
  repo: AtelierRepository
): string {
  const rolls = repo.listRolls(fab.id);
  const stdRollM = getFabricStandardRollMeters(fab, rolls);
  const currentFree = rolls.reduce((s, r) => s + Math.max(0, r.availableMeters - r.reservedMeters), 0);
  const addedMeters = Number((rollCount * metersPerRoll).toFixed(1));
  const projectedFree = Number((currentFree + addedMeters).toFixed(1));
  return [
    `📋 *Confirm Stock Addition*`,
    `• *SKU:* ${fab.sku}`,
    `• *Curtain:* ${fab.name}`,
    `• *Add:* +${rollCount} roll${rollCount === 1 ? '' : 's'} × ${metersPerRoll}m = *+${addedMeters}m*${defaultedMeters ? ` _(std ${stdRollM}m/roll)_` : ''}`,
    `• *Dye Lot:* ${dyeLot ? dyeLot.toUpperCase() : 'Auto-assigned'}`,
    `• *Stock Change:* ${currentFree.toFixed(1)}m → *${projectedFree.toFixed(1)}m in stock*`,
    ``,
    `_Tap *Confirm & Save* to update, *Edit Details* to change rolls/size/lot, or reply e.g. *"12"*, *"50m"*, *"lot 26B"*._`,
  ].join('\n');
}

function formatConfirmNewProductCard(trace: CatalogIngestTrace): string {
  const p = trace.parsed;
  const wholesaleBase = p.wholesaleBaseKes ?? (p.retailPriceKes ? Math.round((p.retailPriceKes * 0.58) / 10) * 10 : 0);
  const rollLen =
    p.metersPerRoll && p.metersPerRoll >= 5 && p.metersPerRoll <= 200
      ? Number(p.metersPerRoll.toFixed(1))
      : p.totalMeters && p.rollCount && p.rollCount > 0
        ? Number((p.totalMeters / p.rollCount).toFixed(1))
        : 30;
  const stockSummary =
    p.totalMeters && p.rollCount
      ? `${p.rollCount} roll${p.rollCount === 1 ? '' : 's'} × ${rollLen}m/roll = ${p.totalMeters.toLocaleString()}m`
      : p.totalMeters
        ? `${p.totalMeters.toLocaleString()}m (~${p.rollCount ?? '?'} rolls)`
        : `${p.rollCount ?? '?'} roll${p.rollCount === 1 ? '' : 's'} × ${rollLen}m/roll = ${((p.rollCount ?? 0) * rollLen).toLocaleString()}m`;
  const slotLabels = trace.photoSummary?.roles.map((r) => r.label).join(' · ');
  const mediaNote =
    trace.attachedImagesCount > 0
      ? `\n• *Photos:* ${trace.attachedImagesCount} attached${slotLabels ? ` (${slotLabels})` : ''}`
      : '';
  const warnNote =
    trace.photoSummary && trace.photoSummary.warnings.length > 0
      ? `\n• *Photo Tip:* ${trace.photoSummary.warnings[0]}`
      : '';
  return [
    `📋 *Confirm New Curtain Before Publishing*`,
    `• *Proposed SKU:* ${p.sku}`,
    `• *Name:* ${p.name}`,
    `• *Specs:* ${p.category.replace('_', ' ')} · ${p.rollWidthCm}cm ${p.origin} · ${p.blackoutRating}% Blackout`,
    `• *Retail Price:* *KES ${p.retailPriceKes?.toLocaleString()}/m* _(B2B Tier 1: KES ${wholesaleBase.toLocaleString()}/m)_`,
    `• *Initial Stock:* ${stockSummary}${mediaNote}${warnNote}`,
    ``,
    `_Nothing has been saved yet. Tap *Confirm & Publish* (or reply *"confirm"*) to go live._`,
  ].join('\n');
}

function formatDuplicateWarningCard(existingFab: Fabric, trace: CatalogIngestTrace, repo: AtelierRepository): string {
  const rolls = repo.listRolls(existingFab.id);
  const freeMeters = rolls.reduce((s, r) => s + Math.max(0, r.availableMeters - r.reservedMeters), 0);
  const p = trace.parsed;
  return [
    `⚠️ *Possible Duplicate Curtain Detected*`,
    `You entered *"${p.name}"*, which looks similar to an existing curtain:`,
    `• *Existing SKU:* ${existingFab.sku} — ${existingFab.name}`,
    `• *Current Stock:* ${freeMeters.toFixed(1)}m in stock (${rolls.length} roll${rolls.length === 1 ? '' : 's'}) · KES ${existingFab.retailPriceKes.toLocaleString()}/m`,
    ``,
    `Did you want to *add ${p.rollCount ?? '?'} roll(s) to ${existingFab.sku}* instead of creating a new listing?`,
  ].join('\n');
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
  // Strip target order/quote/SKU codes and leading command verbs so they don't confuse labels or width digits
  const cleaned = text
    .replace(/#?(?:ORD|QT)-\d{4}\b\s*:?\s*/gi, ' ')
    .replace(/\b[A-Z]{2,4}-\d{2,4}\b/gi, ' ')
    .replace(/\b(update\s+)?(measures?|measurements?|vipimo|measured|sizes?)\s*:?\s*/gi, ' ');

  const clauses = cleaned
    .split(/[,;\n]+|\s+and\s+/i)
    .map((s) => s.replace(/^[:\s-]+/, '').trim())
    .filter(Boolean);

  const windows: ParsedWindowMeasure[] = [];
  const rejected: string[] = [];

  for (const clause of clauses) {
    const dimMatch = clause.match(
      /(\d{1,4}(?:\.\d{1,2})?)\s*(cm|m)?\s*(?:[x×*]|by|kwa)\s*(\d{1,4}(?:\.\d{1,2})?)\s*(cm|m)?\b/i
    );
    if (!dimMatch) continue;

    const dimIndex = dimMatch.index ?? 0;
    const prefix = clause.slice(0, dimIndex).replace(/[:\s-]+/g, ' ').trim();
    const rawLabel = prefix || `Window ${windows.length + 1}`;

    let w = parseFloat(dimMatch[1]);
    const wUnit = (dimMatch[2] || '').toLowerCase();
    let h = parseFloat(dimMatch[3]);
    const hUnit = (dimMatch[4] || '').toLowerCase();

    const bothUnitlessSmall = wUnit === '' && hUnit === '' && w <= 12 && h <= 12;
    const wIsMeters = wUnit === 'm' || bothUnitlessSmall || (wUnit === '' && hUnit === 'm' && w <= 12);
    const hIsMeters = hUnit === 'm' || bothUnitlessSmall || (hUnit === '' && wUnit === 'm' && h <= 12);

    w = wIsMeters ? Math.round(w * 100) : Math.round(w);
    h = hIsMeters ? Math.round(h * 100) : Math.round(h);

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

    // Sync order_items so tracker/admin/cut-sheets never stay stale after measurement updates
    const rawState = repo.getRawState();
    measuredWindows.forEach((mw, idx) => {
      const spec = specWindows[idx];
      const existing = existingItems[idx];
      if (existing) {
        existing.windowLabel = mw.label;
        existing.widthCm = mw.widthCm;
        existing.heightCm = mw.heightCm;
        existing.metersAllocated = mw.mainMeters ?? existing.metersAllocated;
      } else {
        rawState.orderItems.push({
          id: `oi-${order.id}-${Date.now()}-${idx}`,
          ticketCode: repo.nextTicketCode(),
          orderId: order.id,
          fabricId: spec?.fabricId ?? 'fab-trk-104',
          windowLabel: mw.label,
          widthCm: mw.widthCm,
          heightCm: mw.heightCm,
          fullness: spec?.fullness ?? 2.5,
          pleatStyle: spec?.pleatStyle ?? 'ripple_wave',
          hardwareType: spec?.hardwareType ?? 'ceiling_track',
          includeSheer: spec?.includeSheer ?? true,
          includeBlackoutLining: spec?.includeBlackoutLining ?? false,
          metersAllocated: mw.mainMeters ?? 0,
          fundiDone: false,
        });
      }
    });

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

  // 2. GREETING / HELP / EMPTY / EMOJI-ONLY / PUNCTUATION-ONLY
  if (
    !trimmed ||
    !/[\p{L}\p{N}]/u.test(trimmed) ||
    /^(hi|hello|hey|sasa|habari|help|menu|\?|what can you do)\s*[!?.]*$/i.test(lower)
  ) {
    return { intent: 'HELP', confidence: 0.95 };
  }

  // 3. UPDATE_MEASURES — Admin forwards fundi measurements (English & Swahili)
  const isHypothetical = /\b(what\s+if|suppose|if\s+(?:i|we|they|an?\s+order)|how\s+much\s+(?:would|more|extra|profit|margin))\b/i.test(
    lower
  );
  const hasMeasureKeyword = /\b(measures?|measurements?|vipimo|measured|sizes?)\b/i.test(lower);
  const parsedMeas = parseMeasurementsFromText(trimmed);
  if (
    !isHypothetical &&
    (hasMeasureKeyword ||
      (parsedMeas.windows.length > 0 &&
        (ordMatch || qtMatch || /\b(sebule|chumba|jiko|lounge|master|bedroom|kitchen|dining)\b/i.test(lower))))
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
    !isHypothetical &&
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

  // 3.25 OPEN-ENDED / HYPOTHETICAL / GENERATIVE / INTERPOLATIVE PROMPTS -> GENERAL_INQUIRY (never hijack with rigid templates or accidental price/stock mutations)
  const isDirectImperativeMutation = /^(update|change|edit|adjust|set|raise|increase|reduce|lower|discount|reprice|publish|dispatch|ship|restock)\b/i.test(
    lower
  );
  const isAnalyticalOrGenerative =
    !hasImages &&
    (isHypothetical ||
      /\b(margin|profit|worth|value\s+of|how\s+much\s+more|difference\s+between|enough\s+(?:meters?|metres?|stock|rolls?)\s+(?:for|to)|calculate)\b/i.test(
        lower
      ) ||
      /\b(draft|write|compose|reminder|remind|in\s+(?:kiswahili|swahili|sheng)|explain\s+why|why\s+(?:is|are|did|do)|recommend|advise|advice|suggest|strategy|bottleneck|risk|priorit(?:y|ies)|focus\s+on|in\s+a\s+hurry|tips?)\b/i.test(
        lower
      ) ||
      (!isDirectImperativeMutation &&
        !/\btiktok\s+vs\.?\s+google\b/i.test(lower) &&
        /\b(compare|versus|highest|lowest|biggest|cheapest|most\s+expensive|above\s+\d+|over\s+\d+k?|under\s+\d+k?|more\s+than\s+\d+|less\s+than\s+\d+)\b/i.test(
          lower
        )));
  if (isAnalyticalOrGenerative) {
    return { intent: 'GENERAL_INQUIRY', confidence: 0.92 };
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

  // 4. DISPATCH_WAYBILL — imperative dispatch/waybill actions and explicit "need cargo dispatch" prompt (never generic "waiting for a driver?")
  const isReadOnlyLogisticsQuestion =
    /^(which|what|who|how\s+many|any|are\s+there|do\s+we\s+have|list|show)\b/i.test(lower) &&
    !/\bneed(s)?\s+(?:cargo\s+)?dispatch\b/i.test(lower);
  if (
    !isReadOnlyLogisticsQuestion &&
    /\b(dispatch|waybill|ship|shipped|cargo|bus|tahmeed|easy coach|kampala|parcel|courier|driver)\b/i.test(lower)
  ) {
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

  // 4.5 ORDER_STATUS — read-only lookup for a specific order (#ORD-XXXX) or explicit order status request (never analytical "how many orders closed?" / "which order owes most?")
  const hasOrderWord = /\borders?\b/i.test(lower);
  const isAnalyticalOrderQuestion =
    hasOrderWord &&
    /\b(how\s+many|most|highest|lowest|biggest|total\s+value|breakdown|by\s+estate|this\s+month|this\s+week|waiting\s+for|unpaid|owe[sd]?|balance|closed|won|revenue|sales)\b/i.test(
      lower
    );
  if (
    !isAnalyticalOrderQuestion &&
    (ordMatch ||
      /\b(order\s+status|where\s+is.*order|track(ing)?\s+#?ord|(?:list|show)\s+(?:open\s+|active\s+)?orders)\b/i.test(lower) ||
      /^orders?\s*\??$/i.test(lower))
  ) {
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

  // 5.2 TAILORING FLOOR / FUNDI TICKETS -> GENERAL_INQUIRY (ledger-grounded fundi ticket breakdown)
  if (
    /\b(fundi\s+(tickets?|jobs?|floor|progress|status)|tailor(?:ing)?\s+(floor|tickets?|jobs?|progress|status))\b/i.test(
      lower
    )
  ) {
    return { intent: 'GENERAL_INQUIRY', confidence: 0.9 };
  }

  // 5.5 STAFF_PERFORMANCE — diagnostic evaluation ("Is there a salesman who is doing bad", "How is the team performing?")
  const isStaffAssignmentQuestion = /\b(send\s+to|assign|handle|best\s+suited|most\s+appr?opriate|which\s+(?:staff|salesm[ae]n|rep)(?:\s+member)?\s+(?:should|to|is\s+best|can\s+handle)|who\s+(?:should|to\s+send)|(?:pending|unconverted|open)\s+(?:unconverted\s+)?(?:inquir(?:y|ies)|leads?|quotes?))\b/i.test(
    lower
  );
  if (isStaffAssignmentQuestion) {
    return { intent: 'GENERAL_INQUIRY', confidence: 0.93 };
  }
  if (
    /\b(salesm[ae]n|staff|team|fundi|employee|rep)\b/i.test(lower) ||
    /\b(who\s+is\s+(doing\s+(bad|poorly|well|best|worst)|slacking|lagging|slow))\b/i.test(lower) ||
    /\b(performing|performance|underperform\w*)\b/i.test(lower)
  ) {
    return { intent: 'STAFF_PERFORMANCE', confidence: 0.91 };
  }

  // 6. MARKETING_ATTRIBUTION — direct ROI / channel attribution queries (advice/strategy goes to GENERAL_INQUIRY)
  const isStrategyQuestion = /^(should\s+we|what\s+should|how\s+should|can\s+we)\b/i.test(lower);
  if (
    !isStrategyQuestion &&
    /\b(marketing|channel|tiktok|instagram|google|attribution|roi|brings?\s+the\s+most|converting|ad\s+spend)\b/i.test(lower)
  ) {
    return { intent: 'MARKETING_ATTRIBUTION', confidence: 0.91 };
  }

  // 6.5 OWNER_PULSE — daily sales/M-Pesa summary (specific filtered queries or staff/lead questions go to GENERAL_INQUIRY)
  const isSpecificFilterQuestion = /\b(from\s+[a-z]+|by\s+[a-z]+|which\s+(?:fabric|curtain|sku|order|client|customer|estate|channel|staff|rep|salesm[ae]n)|did\s+(?:we|she|he|[a-z]+)\s+(?:get|receive|pay)|most\s+sales|best[- ]selling|top[- ]selling|pending|unconverted|inquir(?:y|ies)|leads?|quotes?|who\s+is|who\s+should)\b/i.test(
    lower
  );
  if (
    !isSpecificFilterQuestion &&
    /\b(pulse|summary|digest|report|m-?pesa|sales|revenue|collected|earnings|income|mapato|today'?s?\s+(total|numbers|sales)|how did we do)\b/i.test(
      lower
    )
  ) {
    return { intent: 'OWNER_PULSE', confidence: 0.91 };
  }

  // 6.8 GENERAL_INQUIRY — explicit analytical questions (unpaid balances, customer debts, estates, priorities, retail vs wholesale, tasks, deliveries, specific filters)
  const hasInventoryWord = /\b(stock(?:ed|s)?|rolls?|inventory|meters?|metres?|velvet|linen|sheer|blackout|chenille|dimout|curtains?|drapes?|fabrics?|catalog(?:ue)?|dye\s*lots?)\b/i.test(
    lower
  );
  const isNonStockOperationalQuestion = /\b(tasks?|to-?do|deliver(?:y|ies)|unpaid|customers?|clients?|invoices?|overdue|pending|urgent|driver|waybill|orders?\s+(?:closed|waiting|ready)|m-?pesa\s+from|from\s+[a-z]+\s*\??$|best[- ]selling|most\s+popular|most\s+sales|selling\s+better)\b/i.test(
    lower
  );
  if (
    isSpecificFilterQuestion ||
    isStrategyQuestion ||
    isAnalyticalOrderQuestion ||
    (isNonStockOperationalQuestion && !hasInventoryWord) ||
    /\b(unpaid|owe[sd]?|owing|who\s+owes|balances?|still\s+due|remaining\s+to\s+pay|debt|credit\s+limit|b2b\s+credit|kilimani|westlands|runda|karen|kileleshwa|lavington|pipeline|quotes?\s+pipeline|priorit(?:y|ies)|focus\s+on|tomorrow\s+morning|retail\s+vs\.?\s+wholesale|wholesale\s+vs\.?\s+retail|has\s+[a-z]+\s+paid|did\s+[a-z]+\s+pay)\b/i.test(
      lower
    ) ||
    (/\b(how\s+much)\b/i.test(lower) && !hasInventoryWord)
  ) {
    return { intent: 'GENERAL_INQUIRY', confidence: 0.91 };
  }

  // 6.90 RECORD_SALE — manual counter / walk-in / offline sale deduction
  const isManualSaleRequest =
    !hasImages &&
    (/\b(sold|walk-?in\s+sale|counter\s+sale|manual\s+sale|record\s+sale|deduct\s+stock|deduct)\b/i.test(lower) &&
      (/\d/.test(lower) || Boolean(skuMatch)));
  if (isManualSaleRequest) {
    const saleParsed = parseManualSaleDetails(trimmed);
    return {
      intent: 'RECORD_SALE',
      sku: saleParsed.sku ?? (saleParsed.rollCode ? saleParsed.rollCode.replace(/-R\d+$/i, '') : null),
      fabricQuery,
      rollCount: saleParsed.rollCount,
      metersPerRoll: saleParsed.metersSold,
      confidence: 0.94,
    };
  }

  // 6.95 ADD_INVENTORY_ROLLS — structured two-path inventory menu OR adding new rolls to an existing curtain
  // Never steal photo arrivals, "new stock" arrival notices, or priced new-curtain entries ("Seashell embossed Curtain, 1950/m, 10 rolls").
  const hasExplicitNewCurtainSpec = Boolean(priceMatch) && !/\bexisting\b/i.test(lower);
  const hasArrivalCue = /\b(new\s+stock|arrived|arrival|offload|offloaded|incoming|container|installation\s+example)\b/i.test(
    lower
  );
  const isInventoryModeMenuRequest =
    !hasImages &&
    !hasExplicitNewCurtainSpec &&
    /^(?:i\s+want\s+to\s+|please\s+|can\s+(?:i|we)\s+)?(?:add|create|update)\s+(?:new\s+)?(?:stock|inventory|rolls?|curtain\s+stock|product|curtain)\s*[!?.]*$/i.test(
      lower
    );
  const isAddNewCurtainOnlyRequest =
    !hasImages &&
    !hasExplicitNewCurtainSpec &&
    /^(?:i\s+want\s+to\s+|please\s+)?(?:add|create)\s+(?:a\s+)?(?:brand[- ]?new|new)\s+(?:curtain|fabric|product)\s*[!?.]*$/i.test(
      lower
    );
  const isAddRollsToExistingRequest =
    !hasImages &&
    !hasExplicitNewCurtainSpec &&
    !hasArrivalCue &&
    (/\b(?:add|plus|\+|receive|received|top\s*up|restock|added)\s+(?:\d{1,2}\s+)?(?:new\s+|more\s+|extra\s+)?rolls?\b/i.test(
      lower
    ) ||
      /^\+\s*\d{1,2}\s*rolls?\b/i.test(lower) ||
      /\badd\s+\d{1,4}(?:\.\d{1,2})?\s*(?:m|meters?|metres?)\s+(?:to|for|of)\b/i.test(lower) ||
      /\b(?:restock|top\s*up|add\s+stock\s+(?:to|for)|add\s+inventory\s+(?:to|for))\s+(?:existing\b|#?[a-z]{2,4}-\d{2,4}\b)/i.test(
        lower
      ));

  if (isAddNewCurtainOnlyRequest) {
    return {
      intent: 'ADD_PRODUCT',
      confidence: 0.94,
    };
  }

  if (isInventoryModeMenuRequest || isAddRollsToExistingRequest) {
    const rollParsed = parseAddRollsDetails(trimmed);
    return {
      intent: 'ADD_INVENTORY_ROLLS',
      sku: rollParsed.sku,
      fabricQuery,
      rollCount: rollParsed.rollCount,
      metersPerRoll: rollParsed.metersPerRoll,
      dyeLot: rollParsed.dyeLot,
      confidence: 0.93,
    };
  }

  // 7. STOCK_CHECK — remaining meters, rolls left, inventory, low stock, list fabrics (never hijack "tasks left", "list unpaid customers", "do we have urgent deliveries")
  const hasAnyArrivalOrAdded = hasArrivalCue || /\badded\b/i.test(lower);
  const isExplicitCatalogList = /\b(list|show)\s+(me\s+)?(all\s+)?(our\s+)?(?:[a-z]+\s+)?(curtains?|fabrics?|catalog(?:ue)?|stock|rolls?|inventory|low\s+stock)\b/i.test(
    lower
  );
  const isBareListCommand = /^(list|catalog(?:ue)?|stock|inventory)\s*$/i.test(lower);
  if (
    !hasImages &&
    !hasAnyArrivalOrAdded &&
    !isNonStockOperationalQuestion &&
    !/\b\d{3,5}\s*\/\s*m\b/i.test(lower) &&
    !priceMatch &&
    (/\b(stock(?:ed|s)?|rolls?|inventory|meters?|metres?|running\s+low|out\s+of\s+stock)\b/i.test(lower) ||
      (/\b(remaining|left|available|how\s+much|how\s+many|do\s+we\s+have)\b/i.test(lower) && hasInventoryWord) ||
      isExplicitCatalogList ||
      isBareListCommand ||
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

  // 8. ADD_PRODUCT — images attached or explicit mill arrival / new stock phrasing (never hijack questions about velvet/linen!)
  const isProductQuestion = /^(which|what|who|how|is|are|do|does|did|can|should|why)\b/i.test(lower) || lower.endsWith('?');
  if (
    hasImages ||
    hasAnyArrivalOrAdded ||
    (!isProductQuestion && /\b(metres|meters|rolls|velvet|linen|sheer|blackout|curtains?|drapes?)\b/i.test(lower))
  ) {
    return {
      intent: 'ADD_PRODUCT',
      sku: skuMatch ? skuMatch[1].toUpperCase() : null,
      fabricQuery,
      newPriceKes: priceMatch ? parseInt(priceMatch[1], 10) : null,
      confidence: 0.85,
    };
  }

  return { intent: 'GENERAL_INQUIRY', confidence: 0.72 };
}

function isStrictFastPathCommand(text: string, hasImages: boolean): boolean {
  if (hasImages) return true; // Photo uploads always go directly to ADD_PRODUCT / catalog parser
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed || !/[\p{L}\p{N}]/u.test(trimmed)) return true; // Empty / emoji-only -> HELP
  if (/^(hi|hello|hey|sasa|habari|help|menu|\?|what can you do)\s*[!?.]*$/i.test(lower)) return true;
  if (/^(cancel|stop|nevermind|never mind|reset|acha|abort)\b/i.test(lower)) return true;
  // Exact short operational shortcuts
  if (/^(pulse|owner\s+pulse|summary|daily\s+summary|digest|report|daily\s+report|mapato\s+ya\s+leo)\s*[!?.]*$/i.test(lower)) {
    return true;
  }
  if (/^(low\s+stock|stock|inventory|inventory\s+check|list\s+fabrics|list\s+curtains)\s*[!?.]*$/i.test(lower)) {
    return true;
  }
  if (/^(check|stock|low\s+stock)\s+#?[a-z]{2,4}-\d{2,4}\s*[!?.]*$/i.test(lower)) return true;
  if (/^(sla|sla\s+sweep|run\s+sla(\s+sweep)?)\s*[!?.]*$/i.test(lower)) return true;
  // Strict single-order status lookup (e.g. "#ORD-8821", "status of #ORD-8821", "check order ORD-8821")
  if (/^(?:check\s+order|order\s+status|status\s+(?:of\s+)?|track\s+|where\s+is\s+)?#?ord-\d{4}\s*[!?.]*$/i.test(lower)) {
    return true;
  }
  // Strict mutations requiring explicit IDs / SKUs
  if (/^(paid|deposit|lipa)\s+#?(?:ord|qt)-\d{4}\b/i.test(lower)) return true;
  if (/^(?:update|change|set|reprice|bei(?:\s+ya)?|price(?:\s+of)?)\s+#?[a-z]{2,4}-\d{2,4}\b/i.test(lower)) return true;
  if (/^#?[a-z]{2,4}-\d{2,4}\s+(?:to\s+|@\s*)?\d{3,5}\s*$/i.test(lower)) return true;
  if (/^(?:dispatch|waybill|ship)\s+#?ord-\d{4}\b/i.test(lower)) return true;
  if (/\b(vipimo|measurements?|measures?)\b/i.test(lower) && /\d/.test(lower)) return true;
  if (
    /\b(finished\s+sewing|sewing\s+done|tailoring\s+complete|ready\s+for\s+install(?:ation)?|fundi\s+finished|fundi\s+done|mark\s+ready|installed)\b/i.test(
      lower
    ) &&
    /#?ord-\d{4}\b/i.test(lower)
  ) {
    return true;
  }
  if (/^(?:add|create|update)\s+(?:new\s+)?(?:stock|inventory|rolls?|product|curtain)\s*[!?.]*$/i.test(lower)) {
    return true;
  }
  if (/^(?:add|create)\s+(?:a\s+)?(?:brand[- ]?new|new)\s+(?:curtain|fabric|product)\s*[!?.]*$/i.test(lower)) {
    return true;
  }
  if (/^(?:add|\+|receive|received|top\s*up)\s+\d{1,2}\s+(?:new\s+|more\s+|extra\s+)?rolls?\b/i.test(lower)) {
    return true;
  }
  if (/^(?:add|top\s*up)\s+\d{1,4}(?:\.\d{1,2})?\s*(?:m|meters?|metres?)\s+(?:to|for|of)\b/i.test(lower)) {
    return true;
  }
  if (/^(?:restock|top\s*up)\s+(?:existing\b|#?[a-z]{2,4}-\d{2,4}\b)/i.test(lower)) {
    return true;
  }
  if (/^(?:sold|walk-?in\s+sale|counter\s+sale|manual\s+sale|record\s+sale|deduct)\b/i.test(lower)) {
    return true;
  }
  if (/^(?:stock\s+)?ledger(?:\s+#?[a-z]{2,4}-\d{2,4})?\s*$/i.test(lower) || /^(?:recent\s+)?movements?\s*$/i.test(lower)) {
    return true;
  }
  return false;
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
  // Fast-path ONLY for unambiguous exact commands, greetings, cancellations, and photo uploads.
  // All natural-language questions go straight to Gemini when configured so keywords never hijack intent.
  if (
    !options?.llmOverride &&
    options?.simulateFault !== 'timeout' &&
    options?.simulateFault !== 'malformed_json' &&
    isStrictFastPathCommand(text, hasImages)
  ) {
    return {
      classified: deterministicClassifyAdminIntent(text, hasImages),
      stage: 'deterministic_regex_fallback',
    };
  }

  const timeoutMs = options?.timeoutMs ?? 7000;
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
        model: 'gemini-3.5-flash-lite',
        system_instruction:
          'You are the intent classifier for Al-Noor Atelier Nairobi curtain merchant WhatsApp admin bot. Prefer GENERAL_INQUIRY whenever the message is an open-ended question, analytical/filtered query, multi-entity lookup, comparison, advice/strategy question, task/delivery question, debt/balance question, staff-assignment/lead-routing question (e.g. "who is the most appropriate staff to handle pending unconverted inquiries"), or message/reminder draft (including Swahili). Reserve action/template intents strictly for direct requests: ADD_INVENTORY_ROLLS (adding new rolls/meters to an EXISTING curtain SKU/name in inventory, or asking "add stock"/"add inventory"/"add rolls" menu), ADD_PRODUCT (adding a brand-new curtain/product arrival not yet in catalog, or photo uploads), UPDATE_PRICE (mutating prices of existing curtains), UPDATE_MEASURES (recording window measurements/vipimo for an order or quote), UPDATE_ORDER_PROGRESS (updating sewing/tailoring/ready/installed status on an order), MARK_PAID (recording a deposit/payment on #QT-XXXX or #ORD-XXXX), DISPATCH_WAYBILL (actually issuing/attaching a cargo/bus waybill for an order — NOT asking which orders await a driver), ORDER_STATUS (checking status of a specific #ORD-XXXX — NOT asking how many orders closed or which order owes most), STOCK_CHECK (checking curtain fabric meters/rolls/low stock — NOT tasks left, unpaid customers, or deliveries), OWNER_PULSE (broad daily sales/M-Pesa overview — NOT specific filtered questions like M-Pesa from Westlands, which fabric sells best, or who should handle pending inquiries), STAFF_PERFORMANCE (overall salesman/team SLA scorecard — NOT lead assignment recommendations), SLA_SWEEP (running SLA sweep/escalation), MARKETING_ATTRIBUTION (overall channel ROI table — NOT strategic advice questions), CANCEL, or HELP (greetings/menu). Return JSON only.',
        input: promptPayload,
        store: false,
        generation_config: { thinking_level: 'minimal' },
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
                  'ADD_INVENTORY_ROLLS',
                  'RECORD_SALE',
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
                  'GENERAL_INQUIRY',
                  'CANCEL',
                  'HELP',
                ],
              },
              sku: { type: 'string' },
              fabricQuery: { type: 'string' },
              newPriceKes: { type: 'integer' },
              priceDeltaKes: { type: 'integer' },
              rollCount: { type: 'integer' },
              metersPerRoll: { type: 'number' },
              dyeLot: { type: 'string' },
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

async function buildNewProductPreviewOrDuplicateReply(params: {
  combinedText: string;
  images?: UploadedWhatsAppMedia[];
  repo: AtelierRepository;
  sessions: Map<string, AdminConversationSession>;
  sessionKey: string;
  intentStage: AdminBotReply['intentStage'];
  intentConfidence: number;
  skipDuplicateCheck?: boolean;
  llmOverride?: (transcript: string, signal: AbortSignal) => Promise<string>;
  timeoutMs?: number;
  simulateFault?: 'none' | 'timeout' | 'malformed_json';
}): Promise<AdminBotReply> {
  const {
    combinedText,
    images,
    repo,
    sessions,
    sessionKey,
    intentStage,
    intentConfidence,
    skipDuplicateCheck,
  } = params;

  const trace = await ingestWhatsAppCatalogMessage(combinedText, {
    repo,
    images,
    llmOverride: params.llmOverride,
    timeoutMs: params.timeoutMs,
    simulateFault: params.simulateFault ?? 'none',
    dryRun: true,
  });

  const isBlocked = trace.whatsappConfirmationCard.statusLabel.startsWith('BLOCKED_');
  if (isBlocked) {
    sessions.set(sessionKey, {
      activeIntent: 'ADD_PRODUCT',
      newProductStep: 'collect_details',
      pendingDraftText: combinedText,
      pendingImages: images,
      updatedAt: new Date().toISOString(),
    });
    const quickReplies =
      trace.whatsappConfirmationCard.statusLabel === 'BLOCKED_MISSING_PRICE'
        ? ['1850', '1950', 'cancel']
        : trace.whatsappConfirmationCard.statusLabel === 'BLOCKED_MISSING_STOCK'
          ? ['5 rolls', '10 rolls', '300m']
          : trace.whatsappConfirmationCard.statusLabel === 'BLOCKED_MISSING_PRICE_AND_STOCK'
            ? ['1950/m, 10 rolls', 'cancel']
            : ['cancel'];
    return {
      authorized: true,
      commandType: 'ADD_PRODUCT',
      intentStage,
      intentConfidence,
      awaitingFollowUp: true,
      quickReplies,
      replyText: `${trace.whatsappConfirmationCard.title}\n${trace.whatsappConfirmationCard.body}`,
      catalogTrace: trace,
      buttons: trace.whatsappConfirmationCard.buttons,
      interactive: {
        kind: 'buttons',
        footer: 'Reply with missing info',
        buttons: [{ id: 'inv_cancel', title: 'Cancel' }],
      },
    };
  }

  // Upgrade 3: Duplicate-name / SKU detection before creating a brand-new listing
  if (!skipDuplicateCheck) {
    const duplicate = findPossibleDuplicateFabric(trace.parsed.name, trace.parsed.sku, repo);
    if (duplicate) {
      sessions.set(sessionKey, {
        activeIntent: 'ADD_PRODUCT',
        newProductStep: 'duplicate_check',
        duplicateCandidateFabricId: duplicate.id,
        pendingDraftText: combinedText,
        pendingImages: images,
        pendingAddRolls: {
          fabricId: duplicate.id,
          rollCount: trace.parsed.rollCount ?? null,
          metersPerRoll: 30,
          dyeLot: null,
        },
        updatedAt: new Date().toISOString(),
      });
      return {
        authorized: true,
        commandType: 'ADD_PRODUCT',
        intentStage,
        intentConfidence,
        awaitingFollowUp: true,
        quickReplies: [`Add to ${duplicate.sku}`, 'Create New', 'cancel'],
        replyText: formatDuplicateWarningCard(duplicate, trace, repo),
        catalogTrace: trace,
        buttons: [`Add to ${duplicate.sku}`, 'Create New', 'Cancel'],
        interactive: buildDuplicateWarningInteractive(duplicate.sku),
      };
    }
  }

  // Upgrade 2: Mandatory confirm-before-write preview for brand-new curtains
  sessions.set(sessionKey, {
    activeIntent: 'ADD_PRODUCT',
    newProductStep: 'confirm',
    pendingDraftText: combinedText,
    pendingImages: images,
    pendingParsed: trace.parsed,
    pendingParsedStage: trace.stageUsed,
    updatedAt: new Date().toISOString(),
  });
  return {
    authorized: true,
    commandType: 'ADD_PRODUCT',
    intentStage,
    intentConfidence,
    awaitingFollowUp: true,
    quickReplies: ['confirm', 'edit price', 'cancel'],
    replyText: formatConfirmNewProductCard(trace),
    catalogTrace: trace,
    buttons: ['Confirm & Publish', 'Edit Price', 'Cancel'],
    interactive: buildConfirmNewProductInteractive(),
  };
}

export async function handleWhatsAppAdminMessage(
  input: {
    senderPhone?: string;
    text: string;
    interactiveReplyId?: string;
    images?: UploadedWhatsAppMedia[];
    simulateFault?: 'none' | 'timeout' | 'malformed_json';
    pendingDraftText?: string;
    intentLlmOverride?: IntentLlmOverride;
    catalogLlmOverride?: (transcript: string, signal: AbortSignal) => Promise<string>;
    timeoutMs?: number;
  },
  repo: AtelierRepository = db
): Promise<AdminBotReply> {
  let sessionKey = '__default_admin__';
  if (input.senderPhone) {
    try {
      sessionKey = normalizeEastAfricaPhone(input.senderPhone);
    } catch (err) {
      if (isEnvAllowlistedAdminPhone(input.senderPhone)) {
        sessionKey = input.senderPhone.replace(/[^\d]/g, '');
      } else {
        throw err;
      }
    }
  }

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
  const replyId = input.interactiveReplyId?.trim() || '';
  const hasImages = Boolean(input.images && input.images.length > 0);

  // Daily Report Schedule, Pause, Turn Off & Resume Controls (keywords, natural prompts & native buttons)
  const formatReportTimeLabel = (cfg: { sendHourEat: number; sendMinuteEat: number }) => {
    const hh = String(cfg.sendHourEat).padStart(2, '0');
    const mm = String(cfg.sendMinuteEat).padStart(2, '0');
    const h12 = cfg.sendHourEat % 12 === 0 ? 12 : cfg.sendHourEat % 12;
    const ampm = cfg.sendHourEat >= 12 ? 'PM' : 'AM';
    return `${h12}:${mm} ${ampm} EAT (${hh}:${mm})`;
  };

  const parseCustomTimeEat = (raw: string): { hour: number; minute: number } | null => {
    const m12 = raw.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
    if (m12) {
      let hour = parseInt(m12[1], 10);
      const minute = m12[2] ? parseInt(m12[2], 10) : 0;
      const isPm = m12[3].toLowerCase() === 'pm';
      if (hour < 1 || hour > 12 || minute < 0 || minute > 59) return null;
      if (isPm && hour < 12) hour += 12;
      if (!isPm && hour === 12) hour = 0;
      return { hour, minute };
    }
    const m24 = raw.match(/\b(\d{1,2}):(\d{2})\b/);
    if (m24) {
      const hour = parseInt(m24[1], 10);
      const minute = parseInt(m24[2], 10);
      if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
      return { hour, minute };
    }
    const mBare = raw.match(/^\s*(\d{1,2})\s*$/);
    if (mBare) {
      const hour = parseInt(mBare[1], 10);
      if (hour < 0 || hour > 23) return null;
      return { hour, minute: 0 };
    }
    return null;
  };

  const parsePauseDays = (raw: string): number | null => {
    const wk = raw.match(/\b(\d{1,2})\s*w(?:eeks?|ks?)?\b/i);
    if (wk) {
      const d = parseInt(wk[1], 10) * 7;
      return d >= 1 && d <= 365 ? d : null;
    }
    const mo = raw.match(/\b(\d{1,2})\s*mo(?:nths?)?\b/i);
    if (mo) {
      const d = parseInt(mo[1], 10) * 30;
      return d >= 1 && d <= 365 ? d : null;
    }
    const dy = raw.match(/\b(\d{1,3})\s*d(?:ays?)?\b/i) ?? raw.match(/^\s*(\d{1,3})\s*$/);
    if (dy) {
      const d = parseInt(dy[1], 10);
      return d >= 1 && d <= 365 ? d : null;
    }
    if (/\ba\s+week\b|\bone\s+week\b/i.test(raw)) return 7;
    if (/\ba\s+month\b|\bone\s+month\b/i.test(raw)) return 30;
    if (/\btomorrow\b|\bone\s+day\b|\ba\s+day\b/i.test(raw)) return 1;
    return null;
  };

  const reportPauseState = isDailyReportPausedNow(repo.getDailySummaryConfig());
  const isExplicitResumePrompt =
    replyId === 'rep_resume' ||
    /^\/?(resume|unpause|enable\s+(?:daily\s+)?reports?|resume\s+(?:daily\s+)?reports?|start\s+(?:daily\s+)?reports?)\s*[!?.]*$/i.test(lower) ||
    /\b(?:turn|switch)\s+(?:the\s+)?(?:daily\s+)?(?:\d{1,2}(?::\d{2})?\s*(?:am|pm)?\s+)?reports?\s+(?:back\s+)?on\b/i.test(lower) ||
    (reportPauseState.blocked && /^\/?start\s*[!?.]*$/i.test(lower));

  if (isExplicitResumePrompt) {
    sessions.delete(sessionKey);
    const updatedCfg = repo.updateDailySummaryConfig({
      autoSendEnabled: true,
      pausedIndefinitely: false,
      pausedUntilIso: null,
    });
    return {
      authorized: true,
      commandType: 'REPORT_SCHEDULE',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: false,
      replyText: `✅ *Daily Automated Report Enabled*\nYour daily text summary will now broadcast automatically at *${formatReportTimeLabel(updatedCfg)}*.\n\n_Note: Full Report and colorful PDF Report remain on-demand only._`,
      interactive: buildDailyReportControlsInteractive(updatedCfg),
    };
  }

  if (replyId === 'rep_change_time') {
    sessions.delete(sessionKey);
    const cfg = repo.getDailySummaryConfig();
    return {
      authorized: true,
      commandType: 'REPORT_SCHEDULE',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: true,
      replyText: `*Change Daily Report Time*\nCurrent schedule: *${formatReportTimeLabel(cfg)}*.\nTap *Pick Time* below or reply with any exact time (e.g. *"21:30"* or *"7:30am"*).`,
      interactive: buildDailyReportScheduleTimeListInteractive(),
    };
  }

  if (replyId.startsWith('rep_set_time:')) {
    const timePart = replyId.slice('rep_set_time:'.length);
    const parsed = parseCustomTimeEat(timePart);
    if (parsed) {
      sessions.delete(sessionKey);
      const updatedCfg = repo.updateDailySummaryConfig({
        autoSendEnabled: true,
        pausedIndefinitely: false,
        pausedUntilIso: null,
        sendHourEat: parsed.hour,
        sendMinuteEat: parsed.minute,
      });
      return {
        authorized: true,
        commandType: 'REPORT_SCHEDULE',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: false,
        replyText: `⏰ *Daily Report Time Updated*\nYour automated daily text summary is now scheduled for *${formatReportTimeLabel(updatedCfg)}*.`,
        interactive: buildDailyReportControlsInteractive(updatedCfg),
      };
    }
  }

  if (replyId === 'rep_custom_time') {
    sessions.set(sessionKey, {
      activeIntent: 'REPORT_SCHEDULE',
      reportScheduleStep: 'custom_time',
      updatedAt: new Date().toISOString(),
    });
    return {
      authorized: true,
      commandType: 'REPORT_SCHEDULE',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: true,
      replyText: 'Reply with the exact EAT time for your daily text report (e.g. *"21:30"*, *"7:30pm"*, or *"08:00"*).',
      interactive: buildCancelOrMenuInteractive('Custom Report Time'),
    };
  }

  if (replyId === 'rep_pause_menu') {
    sessions.delete(sessionKey);
    const cfg = repo.getDailySummaryConfig();
    return {
      authorized: true,
      commandType: 'REPORT_SCHEDULE',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: true,
      replyText: `*Pause Daily Automated Report*\nCurrent schedule: *${formatReportTimeLabel(cfg)}*.\nChoose how long to pause it, or switch it off indefinitely:`,
      interactive: buildDailyReportPauseListInteractive(),
    };
  }

  if (replyId.startsWith('rep_pause:')) {
    const daysRaw = replyId.slice('rep_pause:'.length);
    const days = parsePauseDays(daysRaw);
    if (days) {
      sessions.delete(sessionKey);
      const resumesAtIso = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
      const updatedCfg = repo.updateDailySummaryConfig({
        autoSendEnabled: true,
        pausedIndefinitely: false,
        pausedUntilIso: resumesAtIso,
      });
      return {
        authorized: true,
        commandType: 'REPORT_SCHEDULE',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: false,
        replyText: formatDailyReportPauseConfirmation({
          mode: 'paused',
          config: updatedCfg,
          pauseDays: days,
          resumesAtIso,
        }),
        interactive: buildPostActionButtons(
          { id: 'rep_resume', title: 'Resume Now' },
          { id: 'rep_change_time', title: 'Change Time' },
          'Reply START or RESUME anytime'
        ),
      };
    }
  }

  if (replyId === 'rep_pause_custom') {
    sessions.set(sessionKey, {
      activeIntent: 'REPORT_SCHEDULE',
      reportScheduleStep: 'custom_pause',
      updatedAt: new Date().toISOString(),
    });
    return {
      authorized: true,
      commandType: 'REPORT_SCHEDULE',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: true,
      replyText: 'Reply with how long to pause the daily text report (e.g. *"2 days"*, *"5d"*, *"2 weeks"*, or *"1 month"*).',
      interactive: buildCancelOrMenuInteractive('Custom Pause Duration'),
    };
  }

  if (replyId === 'rep_turn_off') {
    sessions.delete(sessionKey);
    const updatedCfg = repo.updateDailySummaryConfig({
      autoSendEnabled: false,
      pausedIndefinitely: true,
      pausedUntilIso: null,
    });
    return {
      authorized: true,
      commandType: 'REPORT_SCHEDULE',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: false,
      replyText: formatDailyReportPauseConfirmation({
        mode: 'off',
        config: updatedCfg,
      }),
      interactive: buildPostActionButtons(
        { id: 'rep_resume', title: 'Resume Now' },
        { id: 'rep_change_time', title: 'Change Time' },
        'Reply START or RESUME anytime'
      ),
    };
  }

  // Handle follow-up replies for Custom Time / Custom Pause Duration
  if (
    existingSession?.activeIntent === 'REPORT_SCHEDULE' &&
    existingSession.reportScheduleStep &&
    !replyId &&
    !/^(cancel|stop|nevermind|never mind|reset|acha|abort|menu|\/menu|help|\/help)\b/i.test(lower)
  ) {
    if (existingSession.reportScheduleStep === 'custom_time') {
      const parsed = parseCustomTimeEat(text);
      if (parsed) {
        sessions.delete(sessionKey);
        const updatedCfg = repo.updateDailySummaryConfig({
          autoSendEnabled: true,
          pausedIndefinitely: false,
          pausedUntilIso: null,
          sendHourEat: parsed.hour,
          sendMinuteEat: parsed.minute,
        });
        return {
          authorized: true,
          commandType: 'REPORT_SCHEDULE',
          intentStage: 'session_followup',
          intentConfidence: 1,
          awaitingFollowUp: false,
          replyText: `⏰ *Daily Report Time Updated*\nYour automated daily text summary is now scheduled for *${formatReportTimeLabel(updatedCfg)}*.`,
          interactive: buildDailyReportControlsInteractive(updatedCfg),
        };
      }
      return {
        authorized: true,
        commandType: 'REPORT_SCHEDULE',
        intentStage: 'session_followup',
        intentConfidence: 0.9,
        awaitingFollowUp: true,
        replyText: 'Please enter a valid EAT time (e.g. *"21:30"*, *"7:30pm"*, or *"08:00"*), or tap *Cancel*.',
        interactive: buildCancelOrMenuInteractive('Custom Report Time'),
      };
    }

    if (existingSession.reportScheduleStep === 'custom_pause') {
      const days = parsePauseDays(text);
      if (days) {
        sessions.delete(sessionKey);
        const resumesAtIso = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
        const updatedCfg = repo.updateDailySummaryConfig({
          autoSendEnabled: true,
          pausedIndefinitely: false,
          pausedUntilIso: resumesAtIso,
        });
        return {
          authorized: true,
          commandType: 'REPORT_SCHEDULE',
          intentStage: 'session_followup',
          intentConfidence: 1,
          awaitingFollowUp: false,
          replyText: formatDailyReportPauseConfirmation({
            mode: 'paused',
            config: updatedCfg,
            pauseDays: days,
            resumesAtIso,
          }),
          interactive: buildPostActionButtons(
            { id: 'rep_resume', title: 'Resume Now' },
            { id: 'rep_change_time', title: 'Change Time' },
            'Reply START or RESUME anytime'
          ),
        };
      }
      return {
        authorized: true,
        commandType: 'REPORT_SCHEDULE',
        intentStage: 'session_followup',
        intentConfidence: 0.9,
        awaitingFollowUp: true,
        replyText: 'Please enter a valid duration (e.g. *"2 days"*, *"5d"*, or *"2 weeks"*), or tap *Cancel*.',
        interactive: buildCancelOrMenuInteractive('Custom Pause Duration'),
      };
    }
  }

  // Natural language commands for pausing / turning off / changing report time anytime
  if (
    !replyId &&
    /\b(?:stop|turn\s+off|switch\s+off|disable|pause|mute)\b/i.test(lower) &&
    /\b(?:daily\s+)?(?:text\s+)?(?:reports?|summary|summaries|pulse|briefing)\b/i.test(lower)
  ) {
    sessions.delete(sessionKey);
    const days = parsePauseDays(lower);
    if (days && /\bpause|mute|skip\b/i.test(lower)) {
      const resumesAtIso = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
      const updatedCfg = repo.updateDailySummaryConfig({
        autoSendEnabled: true,
        pausedIndefinitely: false,
        pausedUntilIso: resumesAtIso,
      });
      return {
        authorized: true,
        commandType: 'REPORT_SCHEDULE',
        intentStage: 'session_followup',
        intentConfidence: 0.98,
        awaitingFollowUp: false,
        replyText: formatDailyReportPauseConfirmation({ mode: 'paused', config: updatedCfg, pauseDays: days, resumesAtIso }),
        interactive: buildPostActionButtons({ id: 'rep_resume', title: 'Resume Now' }, { id: 'rep_change_time', title: 'Change Time' }, 'Reply START or RESUME anytime'),
      };
    }
    const updatedCfg = repo.updateDailySummaryConfig({
      autoSendEnabled: false,
      pausedIndefinitely: true,
      pausedUntilIso: null,
    });
    return {
      authorized: true,
      commandType: 'REPORT_SCHEDULE',
      intentStage: 'session_followup',
      intentConfidence: 0.98,
      awaitingFollowUp: false,
      replyText: formatDailyReportPauseConfirmation({ mode: 'off', config: updatedCfg }),
      interactive: buildPostActionButtons({ id: 'rep_resume', title: 'Resume Now' }, { id: 'rep_change_time', title: 'Change Time' }, 'Reply START or RESUME anytime'),
    };
  }

  if (
    !replyId &&
    /\b(?:change|set|move|schedule|reschedule)\b/i.test(lower) &&
    /\b(?:daily\s+)?(?:report|summary|pulse|briefing)\b/i.test(lower) &&
    /\b(?:time|\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b/i.test(lower)
  ) {
    const parsed = parseCustomTimeEat(lower);
    if (parsed) {
      sessions.delete(sessionKey);
      const updatedCfg = repo.updateDailySummaryConfig({
        autoSendEnabled: true,
        pausedIndefinitely: false,
        pausedUntilIso: null,
        sendHourEat: parsed.hour,
        sendMinuteEat: parsed.minute,
      });
      return {
        authorized: true,
        commandType: 'REPORT_SCHEDULE',
        intentStage: 'session_followup',
        intentConfidence: 0.98,
        awaitingFollowUp: false,
        replyText: `⏰ *Daily Report Time Updated*\nYour automated daily text summary is now scheduled for *${formatReportTimeLabel(updatedCfg)}*.`,
        interactive: buildDailyReportControlsInteractive(updatedCfg),
      };
    }
  }

  // Explicit cancellation (typed OR native button tap) resets any multi-turn conversation
  if (
    replyId === 'inv_cancel' ||
    /^(cancel|stop|nevermind|never mind|reset|acha|abort)\b/i.test(lower)
  ) {
    sessions.delete(sessionKey);
    return {
      authorized: true,
      commandType: 'CANCEL',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: false,
      replyText: 'Okay, cancelled the active WhatsApp action. Tap *Main Menu* below or send a command anytime.',
      interactive: buildPostActionButtons(
        { id: 'menu_add_rolls', title: 'Add Rolls' },
        { id: 'menu_low_stock', title: 'Low Stock' },
        'Action cancelled'
      ),
    };
  }

  // Unified Main Menu Hub (native button OR typed "Menu"/"/menu"/"home"/"start")
  if (replyId === 'nav_menu' || /^\/?(menu|home|main\s+menu|start|commands)\s*[!?.]*$/i.test(lower)) {
    sessions.delete(sessionKey);
    return {
      authorized: true,
      commandType: 'HELP',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: false,
      quickReplies: ['add stock', 'low stock', 'pulse'],
      replyText: formatMainMenuText(),
      interactive: buildMainMenuInteractive(),
    };
  }

  // Instant Help & Command Guide (typed "Help"/"/help"/"guide"/"?" — works even mid-session)
  if (/^\/?(help|guide|\?+)\s*[!?.]*$/i.test(lower)) {
    sessions.delete(sessionKey);
    return {
      authorized: true,
      commandType: 'HELP',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: false,
      quickReplies: [
        'add stock',
        'How much velvet stock do we have left?',
        'How much M-Pesa today?',
      ],
      replyText: formatHelpText(),
      interactive: buildMainMenuInteractive(),
    };
  }

  // Global native interactive mode & menu buttons work cleanly from ANY state
  if (replyId === 'inv_mode_existing' || replyId === 'menu_add_rolls') {
    const list = repo.listFabrics(true).slice(0, 10);
    sessions.set(sessionKey, {
      activeIntent: 'ADD_INVENTORY_ROLLS',
      addRollsStep: 'choose_fabric',
      candidateFabricIds: list.map((f) => f.id),
      pendingAddRolls: replyId === 'inv_mode_existing' ? existingSession?.pendingAddRolls : undefined,
      updatedAt: new Date().toISOString(),
    });
    return {
      authorized: true,
      commandType: 'ADD_INVENTORY_ROLLS',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: true,
      quickReplies: list.length > 0 ? ['1, 3 rolls', `${list[0].sku} 3 rolls`, 'cancel'] : ['cancel'],
      replyText: formatExistingCurtainsPickerPrompt(
        list,
        replyId === 'inv_mode_existing' ? existingSession?.pendingAddRolls?.rollCount : undefined
      ),
      interactive: buildCurtainsListInteractive(list),
    };
  }
  if (replyId === 'inv_mode_new' || replyId === 'menu_new_curtain') {
    sessions.set(sessionKey, {
      activeIntent: 'ADD_PRODUCT',
      newProductStep: 'collect_details',
      pendingDraftText: '',
      pendingImages: input.images,
      updatedAt: new Date().toISOString(),
    });
    return {
      authorized: true,
      commandType: 'ADD_PRODUCT',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: true,
      quickReplies: ['cancel'],
      replyText: formatNewCurtainGuide(),
      interactive: buildCancelOrMenuInteractive('Send photo + details'),
    };
  }
  if (replyId === 'menu_record_sale') {
    sessions.delete(sessionKey);
    const list = repo.listFabrics(true).slice(0, 10);
    return {
      authorized: true,
      commandType: 'RECORD_SALE',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: true,
      quickReplies: list.length > 0 ? [`sold 12m ${list[0].sku} cash`, 'cancel'] : ['cancel'],
      replyText: '*Record Walk-In / Manual Sale*\nTap a curtain below to choose how many meters or rolls were sold (protected from reserved orders).',
      interactive: buildFabricPickerInteractive(list, 'sale_pick', 'Select Curtain', 'Curtain Stock', 'Tap sold curtain'),
    };
  }
  if (replyId.startsWith('sale_pick:')) {
    const sku = replyId.slice('sale_pick:'.length);
    const fab = repo.getFabricBySku(sku);
    if (fab) {
      const fabRolls = repo.listRolls(fab.id);
      const stdRollM = getFabricStandardRollMeters(fab, fabRolls);
      const freeMeters = fabRolls.reduce((s, r) => s + Math.max(0, r.availableMeters - r.reservedMeters), 0);
      sessions.set(sessionKey, {
        activeIntent: 'RECORD_SALE',
        saleStep: 'choose_qty',
        pendingSale: { fabricId: fab.id, metersSold: 0, paymentMethod: 'cash' },
        updatedAt: new Date().toISOString(),
      });
      return {
        authorized: true,
        commandType: 'RECORD_SALE',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: true,
        quickReplies: ['6m', '12m', '1 roll', 'cancel'],
        replyText: `Selected *${fab.sku} — ${fab.name}* _(${freeMeters.toFixed(1)}m in stock)_.\nTap *Select Qty* below or reply with any exact meters/rolls sold (e.g. *"8m"* or *"1 roll mpesa"*).`,
        interactive: buildSaleQuickQtyButtons(fab.sku, stdRollM),
      };
    }
  }
  if (replyId.startsWith('sale_qty:')) {
    const [, sku, qtyStr] = replyId.split(':');
    const fab = sku ? repo.getFabricBySku(sku) : undefined;
    const metersSold = Number(qtyStr);
    if (fab && Number.isFinite(metersSold) && metersSold > 0) {
      sessions.set(sessionKey, {
        activeIntent: 'RECORD_SALE',
        saleStep: 'confirm',
        pendingSale: { fabricId: fab.id, metersSold, paymentMethod: 'cash' },
        updatedAt: new Date().toISOString(),
      });
      return {
        authorized: true,
        commandType: 'RECORD_SALE',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: true,
        quickReplies: ['confirm', 'change qty', 'cancel'],
        replyText: formatConfirmSaleCard(fab, metersSold, null, 'cash', repo),
        buttons: ['Confirm Deduction', 'Change Qty', 'Cancel'],
        interactive: buildConfirmSaleInteractive(),
      };
    }
  }
  if (replyId.startsWith('inv_pick:')) {
    const sku = replyId.slice('inv_pick:'.length);
    const fab = repo.getFabricBySku(sku);
    if (fab) {
      const priorPending =
        existingSession?.activeIntent === 'ADD_INVENTORY_ROLLS' ? existingSession.pendingAddRolls : undefined;
      const rollCount = priorPending?.rollCount ?? null;
      const metersPerRoll = priorPending?.metersPerRoll ?? null;
      const dyeLot = priorPending?.dyeLot ?? null;
      const fabRolls = repo.listRolls(fab.id);
      const stdRollM = getFabricStandardRollMeters(fab, fabRolls);
      if (rollCount) {
        const finalMeters = metersPerRoll ?? stdRollM;
        sessions.set(sessionKey, {
          activeIntent: 'ADD_INVENTORY_ROLLS',
          addRollsStep: 'confirm',
          targetFabricId: fab.id,
          pendingAddRolls: { fabricId: fab.id, rollCount, metersPerRoll, dyeLot },
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage: 'session_followup',
          intentConfidence: 1,
          awaitingFollowUp: true,
          quickReplies: ['confirm', 'change qty', 'cancel'],
          replyText: formatConfirmAddRollsCard(fab, rollCount, finalMeters, metersPerRoll === null, dyeLot, repo),
          buttons: ['Confirm & Save', 'Change Qty', 'Cancel'],
          interactive: buildConfirmAddRollsInteractive(),
        };
      }
      const inStockMeters = fabRolls.reduce((s, r) => s + Math.max(0, r.availableMeters - r.reservedMeters), 0);
      sessions.set(sessionKey, {
        activeIntent: 'ADD_INVENTORY_ROLLS',
        addRollsStep: 'choose_qty',
        targetFabricId: fab.id,
        pendingAddRolls: { fabricId: fab.id, metersPerRoll, dyeLot },
        updatedAt: new Date().toISOString(),
      });
      return {
        authorized: true,
        commandType: 'ADD_INVENTORY_ROLLS',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: true,
        quickReplies: ['3 rolls', '5 rolls', 'cancel'],
        replyText: [
          `Selected *${fab.sku} — ${fab.name}* _(${inStockMeters.toFixed(1)}m in stock · ${formatRollBreakdown(fabRolls, stdRollM)})_.`,
          `How many new rolls arrived? _(Std ${stdRollM}m/roll — e.g. *"3 rolls"*, *"3 rolls ${stdRollM}m"*, or *"${stdRollM * 3}m"*.)_`,
        ].join('\n'),
        interactive: buildRollsQuickQtyButtons(fab.sku, stdRollM),
      };
    }
  }
  if (replyId.startsWith('inv_pick_len:')) {
    const [, sku, lenStr] = replyId.split(':');
    const fab = sku ? repo.getFabricBySku(sku) : undefined;
    const chosenLen = Number(lenStr);
    if (fab && Number.isFinite(chosenLen) && chosenLen >= 5 && chosenLen <= 200) {
      const priorLot = existingSession?.activeIntent === 'ADD_INVENTORY_ROLLS' ? existingSession.pendingAddRolls?.dyeLot ?? null : null;
      sessions.set(sessionKey, {
        activeIntent: 'ADD_INVENTORY_ROLLS',
        addRollsStep: 'choose_qty',
        targetFabricId: fab.id,
        pendingAddRolls: { fabricId: fab.id, rollCount: null, metersPerRoll: chosenLen, dyeLot: priorLot },
        updatedAt: new Date().toISOString(),
      });
      return {
        authorized: true,
        commandType: 'ADD_INVENTORY_ROLLS',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: true,
        quickReplies: ['3 rolls', '5 rolls', 'cancel'],
        replyText: `Roll size set to *${chosenLen}m/roll* for *${fab.sku} — ${fab.name}*.\nTap *Pick Rolls* below or type any exact count (e.g. *"7"* or *"24 rolls"*).`,
        interactive: buildRollsQuickQtyButtons(fab.sku, chosenLen),
      };
    }
  }
  if (replyId.startsWith('inv_custom_rolls:')) {
    const sku = replyId.slice('inv_custom_rolls:'.length);
    const fab = sku ? repo.getFabricBySku(sku) : undefined;
    if (fab) {
      const stdRollM = getFabricStandardRollMeters(fab, repo.listRolls(fab.id));
      const priorMeters =
        existingSession?.activeIntent === 'ADD_INVENTORY_ROLLS' && existingSession.targetFabricId === fab.id
          ? existingSession.pendingAddRolls?.metersPerRoll ?? null
          : null;
      const priorLot =
        existingSession?.activeIntent === 'ADD_INVENTORY_ROLLS' && existingSession.targetFabricId === fab.id
          ? existingSession.pendingAddRolls?.dyeLot ?? null
          : null;
      const activeMeters = priorMeters ?? stdRollM;
      sessions.set(sessionKey, {
        activeIntent: 'ADD_INVENTORY_ROLLS',
        addRollsStep: 'edit_qty',
        targetFabricId: fab.id,
        pendingAddRolls: { fabricId: fab.id, rollCount: null, metersPerRoll: priorMeters, dyeLot: priorLot },
        updatedAt: new Date().toISOString(),
      });
      return {
        authorized: true,
        commandType: 'ADD_INVENTORY_ROLLS',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: true,
        quickReplies: ['6', '7', '8', 'cancel'],
        replyText: `Reply with the exact number of rolls (1–50) to add to *${fab.sku} — ${fab.name}* (e.g. *6*, *7*, *8*, or *14*).\n_Roll size: ${activeMeters}m/roll — or include size like *"7 rolls 40m"*._`,
        interactive: buildCancelOrMenuInteractive(`Custom Qty · ${fab.sku}`),
      };
    }
  }
  if (replyId.startsWith('inv_qty:')) {
    const [, sku, qtyStr] = replyId.split(':');
    const fab = sku ? repo.getFabricBySku(sku) : undefined;
    const rollCount = Math.round(Number(qtyStr));
    if (fab && rollCount >= 1 && rollCount <= 50) {
      const stdRollM = getFabricStandardRollMeters(fab, repo.listRolls(fab.id));
      const priorMeters =
        existingSession?.activeIntent === 'ADD_INVENTORY_ROLLS' && existingSession.targetFabricId === fab.id
          ? existingSession.pendingAddRolls?.metersPerRoll ?? null
          : null;
      const priorLot =
        existingSession?.activeIntent === 'ADD_INVENTORY_ROLLS' && existingSession.targetFabricId === fab.id
          ? existingSession.pendingAddRolls?.dyeLot ?? null
          : null;
      const finalMeters = priorMeters ?? stdRollM;
      sessions.set(sessionKey, {
        activeIntent: 'ADD_INVENTORY_ROLLS',
        addRollsStep: 'confirm',
        targetFabricId: fab.id,
        pendingAddRolls: { fabricId: fab.id, rollCount, metersPerRoll: priorMeters, dyeLot: priorLot },
        updatedAt: new Date().toISOString(),
      });
      return {
        authorized: true,
        commandType: 'ADD_INVENTORY_ROLLS',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: true,
        quickReplies: ['confirm', 'edit details', 'cancel'],
        replyText: formatConfirmAddRollsCard(fab, rollCount, finalMeters, priorMeters === null, priorLot, repo),
        buttons: ['Confirm & Save', 'Edit Details', 'Cancel'],
        interactive: buildConfirmAddRollsInteractive(),
      };
    }
  }
  if (replyId.startsWith('stock_pick:')) {
    const fab = repo.getFabricBySku(replyId.slice('stock_pick:'.length));
    if (fab) {
      sessions.delete(sessionKey);
      return {
        authorized: true,
        commandType: 'STOCK_CHECK',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: false,
        replyText: formatFabricDetailCard(fab, repo),
        interactive: buildPostActionButtons(
          { id: `inv_pick:${fab.sku}`, title: 'Add Rolls' },
          { id: `sale_pick:${fab.sku}`, title: 'Record Sale' },
          `${fab.sku} stock actions`
        ),
      };
    }
  }
  if (replyId === 'menu_change_price') {
    const list = repo.listFabrics(true).slice(0, 10);
    sessions.set(sessionKey, {
      activeIntent: 'UPDATE_PRICE',
      candidateFabricIds: list.map((f) => f.id),
      updatedAt: new Date().toISOString(),
    });
    return {
      authorized: true,
      commandType: 'UPDATE_PRICE',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: true,
      replyText: '*Update Curtain Price*\nTap a curtain below to change its live retail KES/meter price.',
      interactive: buildFabricPickerInteractive(list, 'price_pick', 'Pick Curtain', 'Curtain Prices', 'Tap curtain to reprice'),
    };
  }
  if (replyId.startsWith('price_pick:')) {
    const fab = repo.getFabricBySku(replyId.slice('price_pick:'.length));
    if (fab) {
      sessions.set(sessionKey, {
        activeIntent: 'UPDATE_PRICE',
        candidateFabricIds: [fab.id],
        targetFabricId: fab.id,
        updatedAt: new Date().toISOString(),
      });
      return {
        authorized: true,
        commandType: 'UPDATE_PRICE',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: true,
        quickReplies: [`${fab.retailPriceKes + 100}`, `${fab.retailPriceKes + 200}`, 'cancel'],
        replyText: `Selected *${fab.sku} — ${fab.name}* (currently *KES ${fab.retailPriceKes.toLocaleString()}/m*).\nReply with the new KES/meter price (e.g. *"${fab.retailPriceKes + 150}"*).`,
        interactive: buildCancelOrMenuInteractive(`Reprice ${fab.sku}`),
      };
    }
  }
  if (replyId === 'menu_low_stock') {
    sessions.delete(sessionKey);
    const allFabricsEnriched = repo.listFabrics(true);
    const flaggedFabrics = allFabricsEnriched.filter((f) => getFabricLowStockState(f, f.rolls, LOW_STOCK_THRESHOLD_METERS).physicallyLow || f.lowStockManual);
    const body =
      flaggedFabrics.length === 0
        ? `*Stock Healthy — No Urgent Reorders Needed*\n• All *${allFabricsEnriched.length}* items have healthy stock (≥${LOW_STOCK_THRESHOLD_METERS}m in stock).`
        : [
            `*Low Stock Alert — ${flaggedFabrics.length} Curtain(s)*`,
            ...flaggedFabrics.slice(0, 8).map((f) => {
              const tag = f.lowStockManual && f.totalUnreservedMeters >= LOW_STOCK_THRESHOLD_METERS ? ' [Flagged]' : '';
              return `• *${f.sku}* — ${f.name}: *${f.totalUnreservedMeters.toFixed(1)}m in stock*${tag}`;
            }),
          ].join('\n');
    return {
      authorized: true,
      commandType: 'STOCK_CHECK',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: false,
      replyText: body,
      interactive: buildPostActionButtons(
        { id: 'menu_add_rolls', title: 'Add Rolls' },
        { id: 'menu_record_sale', title: 'Record Sale' },
        'Stock actions'
      ),
    };
  }
  if (replyId === 'menu_open_orders') {
    sessions.delete(sessionKey);
    const orders = repo.listOrders().filter((o) => o.status !== 'cancelled').slice(0, 10);
    if (orders.length === 0) {
      return {
        authorized: true,
        commandType: 'ORDER_STATUS',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: false,
        replyText: 'No active orders right now.',
        interactive: buildPostActionButtons({ id: 'menu_pulse', title: "Today's Pulse" }, { id: 'menu_low_stock', title: 'Low Stock' }),
      };
    }
    return {
      authorized: true,
      commandType: 'ORDER_STATUS',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: false,
      replyText: [
        `*Active Orders (${orders.length})*`,
        ...orders.slice(0, 6).map((o) => `• *${o.orderCode}* — ${o.customerName} · *${o.status.toUpperCase()}* · Bal *KES ${Math.max(0, o.totalAgreedKes - o.depositPaidKes).toLocaleString()}*`),
        '',
        '_Tap *View Order* below to update stage, record payment, or dispatch._',
      ].join('\n'),
      interactive: buildOrdersListInteractive(orders, 'ord_view', 'View Order', 'Active Orders', 'Tap an order for actions'),
    };
  }
  if (replyId.startsWith('ord_view:')) {
    const order = repo.getOrderByToken(replyId.slice('ord_view:'.length));
    if (order) {
      sessions.delete(sessionKey);
      return {
        authorized: true,
        commandType: 'ORDER_STATUS',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: false,
        replyText: formatSingleOrderCard(order),
        interactive: buildOrderActionButtons(order),
      };
    }
  }
  if (replyId === 'menu_update_stage') {
    sessions.delete(sessionKey);
    const orders = repo.listOrders().filter((o) => o.status !== 'installed' && o.status !== 'cancelled').slice(0, 10);
    if (orders.length === 0) {
      return {
        authorized: true,
        commandType: 'UPDATE_ORDER_PROGRESS',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: false,
        replyText: 'No open orders waiting for stage updates.',
        interactive: buildPostActionButtons({ id: 'menu_open_orders', title: 'All Orders' }, { id: 'menu_pulse', title: "Today's Pulse" }),
      };
    }
    return {
      authorized: true,
      commandType: 'UPDATE_ORDER_PROGRESS',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: true,
      replyText: '*Update Order Stage*\nTap the order you want to move forward (cutting, sewing, ready, dispatched, installed, or cancel).',
      interactive: buildOrdersListInteractive(orders, 'prog_pick', 'Select Order', 'Open Orders', 'Tap order to change stage'),
    };
  }
  if (replyId.startsWith('prog_pick:') || replyId.startsWith('ord_stage_menu:')) {
    const ordCode = replyId.split(':')[1] || '';
    const order = repo.getOrderByToken(ordCode);
    if (order) {
      sessions.delete(sessionKey);
      return {
        authorized: true,
        commandType: 'UPDATE_ORDER_PROGRESS',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: true,
        replyText: `*${order.orderCode}* — ${order.customerName}\nCurrent stage: *${ORDER_STAGE_LABELS[order.status] ?? order.status}*\n\nTap *Pick Stage* below to update it immediately.`,
        interactive: buildStageListInteractive(order.orderCode, order.status),
      };
    }
  }
  if (replyId.startsWith('stage_set:')) {
    const [, ordCode, nextStageRaw] = replyId.split(':');
    const orderSummary = ordCode ? repo.getOrderByToken(ordCode) : undefined;
    const order = orderSummary ? repo.getOrderById(orderSummary.id) : undefined;
    const allowedStages: OrderStatus[] = ['cutting', 'tailoring', 'qc_ready', 'dispatched', 'installed', 'cancelled'];
    const nextStage = allowedStages.includes(nextStageRaw as OrderStatus) ? (nextStageRaw as OrderStatus) : null;
    if (order && nextStage) {
      sessions.delete(sessionKey);
      order.status = nextStage;
      order.lifecycleStage = toLifecycleStage(nextStage);
      let stockNote = '';
      if (nextStage === 'cancelled') {
        const released = await releaseOrderStockReservationAtomic(order.id, 'WhatsApp Admin Cancel', `Stage button ${nextStage}`, repo);
        if (released.releasedMeters > 0) stockNote = ` · Released ${released.releasedMeters}m back to free stock`;
      } else if (['cutting', 'tailoring', 'qc_ready', 'dispatched', 'installed'].includes(nextStage)) {
        const settled = await settleOrderStockDeductionAtomic(order.id, 'WhatsApp Admin Progress', repo);
        if (settled.deductedMeters > 0) stockNote = ` · Permanently deducted ${settled.deductedMeters}m from rolls`;
      }
      order.milestonePhotos.push({
        stage: nextStage,
        label: ORDER_STAGE_LABELS[nextStage],
        url: 'svg://tailoring-pleats',
        timestamp: new Date().toISOString(),
        note: `Updated by Admin via WhatsApp button to ${ORDER_STAGE_LABELS[nextStage]}.`,
      });
      return {
        authorized: true,
        commandType: 'UPDATE_ORDER_PROGRESS',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: false,
        replyText: `Updated *${order.orderCode}* to *${ORDER_STAGE_LABELS[nextStage]}*${stockNote}.\nTracker: /track/${order.trackingToken}`,
        interactive: buildOrderActionButtons(order),
      };
    }
  }
  if (replyId === 'menu_mark_paid') {
    sessions.delete(sessionKey);
    const unpaid = repo
      .listOrders()
      .filter((o) => o.status !== 'cancelled' && o.totalAgreedKes > o.depositPaidKes)
      .slice(0, 10);
    if (unpaid.length === 0) {
      return {
        authorized: true,
        commandType: 'MARK_PAID',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: false,
        replyText: 'All active orders are fully paid!',
        interactive: buildPostActionButtons({ id: 'menu_open_orders', title: 'Open Orders' }, { id: 'menu_pulse', title: "Today's Pulse" }),
      };
    }
    return {
      authorized: true,
      commandType: 'MARK_PAID',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: true,
      replyText: '*Record Payment*\nTap an order below to log a full balance, 50% deposit, or custom KES amount.',
      interactive: buildOrdersListInteractive(unpaid, 'pay_pick', 'Pick Order', 'Balance Due Orders', 'Tap order to record payment'),
    };
  }
  if (replyId.startsWith('pay_pick:') || replyId.startsWith('ord_pay_start:')) {
    const ordCode = replyId.split(':')[1] || '';
    const order = repo.getOrderByToken(ordCode);
    if (order) {
      const bal = Math.max(0, order.totalAgreedKes - order.depositPaidKes);
      if (bal <= 0) {
        return {
          authorized: true,
          commandType: 'MARK_PAID',
          intentStage: 'session_followup',
          intentConfidence: 1,
          awaitingFollowUp: false,
          replyText: `*${order.orderCode}* is already fully paid (KES ${order.depositPaidKes.toLocaleString()}).`,
          interactive: buildOrderActionButtons(order),
        };
      }
      sessions.delete(sessionKey);
      return {
        authorized: true,
        commandType: 'MARK_PAID',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: true,
        quickReplies: [`paid ${order.orderCode} ${bal}`, `paid ${order.orderCode} ${Math.round(bal / 2)}`, 'cancel'],
        replyText: `*Record Payment — ${order.orderCode}*\n• Customer: ${order.customerName}\n• Balance due: *KES ${bal.toLocaleString()}*\n\nTap a quick amount below, or reply e.g. *"paid ${order.orderCode} 15000 cash"*.`,
        interactive: buildPaymentAmountButtons(order.orderCode, bal),
      };
    }
  }
  if (replyId.startsWith('pay_amt:')) {
    const [, ordCode, amountStr] = replyId.split(':');
    const orderSummary = ordCode ? repo.getOrderByToken(ordCode) : undefined;
    const order = orderSummary ? repo.getOrderById(orderSummary.id) : undefined;
    const paidNow = Math.round(Number(amountStr));
    if (order && Number.isFinite(paidNow) && paidNow > 0) {
      const applied = Math.min(Math.max(0, order.totalAgreedKes - order.depositPaidKes), paidNow);
      if (applied <= 0) {
        return {
          authorized: true,
          commandType: 'MARK_PAID',
          intentStage: 'session_followup',
          intentConfidence: 1,
          awaitingFollowUp: false,
          replyText: `*${order.orderCode}* has no remaining balance.`,
          interactive: buildOrderActionButtons(order),
        };
      }
      order.depositPaidKes += applied;
      order.paymentMethod = 'mpesa';
      const nowIso = new Date().toISOString();
      const paidReceipt = `MPESA-${Date.now().toString().slice(-6)}`;
      repo.getRawState().mpesaTransactions.unshift({
        id: `mp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        shopId: repo.getShop().id,
        orderId: order.id,
        leadId: order.leadId,
        mpesaReceipt: paidReceipt,
        phone: order.customerPhone,
        amountKes: applied,
        purpose: order.orderType === 'wholesale' ? 'b2b_invoice' : 'deposit',
        status: 'completed',
        createdAt: nowIso,
      });
      repo.addOrderPayment({
        id: `op-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        orderId: order.id,
        amountKes: applied,
        method: 'MPESA',
        purpose: order.orderType === 'wholesale' ? 'b2b_invoice' : 'deposit',
        reference: paidReceipt,
        payerPhone: order.customerPhone,
        recordedBy: 'WhatsApp Admin',
        createdAt: nowIso,
      });
      if (order.depositPaidKes > 0 && resolveOrderLifecycleStage(order) === 'QUOTED') {
        order.lifecycleStage = 'DEPOSIT_PAID';
      }
      order.milestonePhotos.push({
        stage: order.status,
        label: 'Payment Recorded (MPESA)',
        url: 'svg://mpesa-receipt',
        timestamp: nowIso,
        note: `Recorded KES ${applied.toLocaleString()} via WhatsApp quick button (${paidReceipt}).`,
      });
      sessions.delete(sessionKey);
      return {
        authorized: true,
        commandType: 'MARK_PAID',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: false,
        replyText: `Recorded *KES ${applied.toLocaleString()}* on *${order.orderCode}* (${paidReceipt}).\nTotal Paid: *KES ${order.depositPaidKes.toLocaleString()}* / KES ${order.totalAgreedKes.toLocaleString()}\nTracker: /track/${order.trackingToken}`,
        interactive: buildOrderActionButtons(order),
      };
    }
  }
  if (replyId.startsWith('disp_pick:')) {
    const order = repo.getOrderByToken(replyId.slice('disp_pick:'.length));
    if (order) {
      sessions.set(sessionKey, {
        activeIntent: 'DISPATCH_WAYBILL',
        targetOrderId: order.id,
        candidateOrderIds: [order.id],
        updatedAt: new Date().toISOString(),
      });
      return {
        authorized: true,
        commandType: 'DISPATCH_WAYBILL',
        intentStage: 'session_followup',
        intentConfidence: 1,
        awaitingFollowUp: true,
        quickReplies: [`${order.orderCode} Tahmeed KDM 482Q 0722654321`, 'cancel'],
        replyText: `*Cargo Waybill — ${order.orderCode} (${order.estateOrTown})*\nReply with bus company, plate & driver phone:\n_Example: "Tahmeed KDM 482Q 0722654321"_`,
        interactive: buildCancelOrMenuInteractive(`Dispatch ${order.orderCode}`),
      };
    }
  }
  if (replyId === 'menu_pulse') {
    sessions.delete(sessionKey);
    const summary = buildExecutiveDailySummary(repo);
    return {
      authorized: true,
      commandType: 'OWNER_PULSE',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: false,
      quickReplies: ['Change Time', 'Pause Report', 'Turn Off'],
      replyText: summary.whatsappFormattedText,
      buttons: ['Change Time', 'Pause Report', 'Turn Off'],
      interactive: buildDailyReportControlsInteractive(summary.config),
    };
  }
  if (replyId === 'menu_sla_sweep') {
    sessions.delete(sessionKey);
    const sweep = runSlaSweep({ forceBusinessHours: true }, repo);
    return {
      authorized: true,
      commandType: 'SLA_SWEEP',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: false,
      replyText: `*15-Min SLA Sweep Complete*\n• *${sweep.escalatedCount} unclaimed lead(s) auto-reassigned.*${
        sweep.escalatedLeads.length > 0
          ? `\n• Escalated: *${sweep.escalatedLeads.map((l) => l.leadCode).join(', ')}*`
          : '\n• All active client quotes are within SLA.'
      }`,
      interactive: buildPostActionButtons(
        { id: 'menu_team', title: 'Team Scorecard' },
        { id: 'menu_pulse', title: "Today's Pulse" },
        'SLA sweep complete'
      ),
    };
  }
  if (replyId === 'menu_team') {
    sessions.delete(sessionKey);
    const summary = buildExecutiveDailySummary(repo);
    const scorecard = formatTeamScorecardForWhatsApp(summary.staffSla);
    return {
      authorized: true,
      commandType: 'STAFF_PERFORMANCE',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: false,
      quickReplies: scorecard.hasOverdue ? ['Run 15m SLA sweep', 'How much M-Pesa today?'] : ['How much M-Pesa today?'],
      replyText: scorecard.text,
      interactive: buildPostActionButtons(
        scorecard.hasOverdue ? { id: 'menu_sla_sweep', title: 'Run SLA Sweep' } : { id: 'menu_pulse', title: "Today's Pulse" },
        { id: 'menu_open_orders', title: 'Open Orders' },
        'Team SLA scorecard'
      ),
    };
  }

  // 2. Active multi-turn NEW PRODUCT draft (caller-provided OR stored in server session)
  // Always enforces duplicate-name check + mandatory confirm-before-write before touching the DB!
  const pendingDraftText = input.pendingDraftText ?? existingSession?.pendingDraftText;
  const pendingImages =
    input.images && input.images.length > 0 ? input.images : existingSession?.pendingImages;

  const isBarePriceReply = /^(?:retail|kes|bei)?\s*\d{3,5}(?:\s+wholesale\s+\d{3,5})?$/i.test(text);
  const isConfirmWord = /^(confirm|yes|save|publish|publish\s+now|confirm\s*&?\s*(?:publish|save)|go\s+live|ok|okay|sawa)\s*[!?.]*$/i.test(
    lower
  );

  if (existingSession?.activeIntent === 'ADD_PRODUCT' && pendingDraftText !== undefined) {
    const step = existingSession.newProductStep ?? 'collect_details';

    // Step: Duplicate Warning -> "Add to <SKU>" OR "Create New"
    if (step === 'duplicate_check') {
      const dupFab = existingSession.duplicateCandidateFabricId
        ? repo.getFabricById(existingSession.duplicateCandidateFabricId)
        : undefined;
      const wantsAddExisting =
        replyId.startsWith('dup_add_existing:') ||
        (dupFab &&
          new RegExp(`^(?:add\\s+to\\s+${dupFab.sku}|add\\s+to\\s+existing|existing|1)\\b`, 'i').test(lower));

      if (wantsAddExisting && dupFab) {
        const skuFromBtn = replyId.startsWith('dup_add_existing:') ? replyId.slice('dup_add_existing:'.length) : '';
        const targetFab = (skuFromBtn ? repo.getFabricBySku(skuFromBtn) : undefined) ?? dupFab;
        const presetRollCount = existingSession.pendingAddRolls?.rollCount ?? null;

        if (presetRollCount) {
          sessions.set(sessionKey, {
            activeIntent: 'ADD_INVENTORY_ROLLS',
            addRollsStep: 'confirm',
            targetFabricId: targetFab.id,
            pendingAddRolls: {
              fabricId: targetFab.id,
              rollCount: presetRollCount,
              metersPerRoll: getFabricStandardRollMeters(targetFab, repo.listRolls(targetFab.id)),
              dyeLot: null,
            },
            updatedAt: new Date().toISOString(),
          });
          const dupStdM = getFabricStandardRollMeters(targetFab, repo.listRolls(targetFab.id));
          return {
            authorized: true,
            commandType: 'ADD_INVENTORY_ROLLS',
            intentStage: 'session_followup',
            intentConfidence: 0.99,
            awaitingFollowUp: true,
            quickReplies: ['confirm', 'change qty', 'cancel'],
            replyText: formatConfirmAddRollsCard(targetFab, presetRollCount, dupStdM, true, null, repo),
            buttons: ['Confirm & Save', 'Change Qty', 'Cancel'],
            interactive: buildConfirmAddRollsInteractive(),
          };
        }

        const fabRolls = repo.listRolls(targetFab.id);
        const dupStdM = getFabricStandardRollMeters(targetFab, fabRolls);
        const freeMeters = fabRolls.reduce((s, r) => s + Math.max(0, r.availableMeters - r.reservedMeters), 0);
        sessions.set(sessionKey, {
          activeIntent: 'ADD_INVENTORY_ROLLS',
          addRollsStep: 'choose_qty',
          targetFabricId: targetFab.id,
          pendingAddRolls: { fabricId: targetFab.id, metersPerRoll: null, dyeLot: null },
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage: 'session_followup',
          intentConfidence: 0.99,
          awaitingFollowUp: true,
          quickReplies: ['3 rolls', '5 rolls', 'cancel'],
          replyText: [
            `Selected *${targetFab.sku} — ${targetFab.name}* _(${freeMeters.toFixed(1)}m in stock · ${formatRollBreakdown(fabRolls, dupStdM)})_.`,
            `How many new rolls arrived? _(Std ${dupStdM}m/roll — e.g. *"3 rolls"*, *"3 rolls ${dupStdM}m"*, or *"${dupStdM * 3}m"*.)_`,
          ].join('\n'),
          interactive: buildRollsQuickQtyButtons(targetFab.sku, dupStdM),
        };
      }

      if (replyId === 'dup_create_new' || /^(?:create\s+new|new|2)\b/i.test(lower)) {
        return buildNewProductPreviewOrDuplicateReply({
          combinedText: pendingDraftText,
          images: pendingImages,
          repo,
          sessions,
          sessionKey,
          intentStage: 'session_followup',
          intentConfidence: 0.99,
          skipDuplicateCheck: true,
          llmOverride: input.catalogLlmOverride,
          timeoutMs: input.timeoutMs,
          simulateFault: input.simulateFault ?? 'none',
        });
      }
    }

    // Step: Confirm New Curtain -> write ONLY when explicitly confirmed!
    if (step === 'confirm') {
      if (replyId === 'np_confirm_publish' || isConfirmWord) {
        const trace = await ingestWhatsAppCatalogMessage(pendingDraftText, {
          repo,
          images: pendingImages,
          llmOverride: input.catalogLlmOverride,
          timeoutMs: input.timeoutMs,
          simulateFault: input.simulateFault ?? 'none',
          dryRun: false,
          forcePublish: true,
          preParsed: existingSession.pendingParsed,
          preParsedStage: existingSession.pendingParsedStage,
        });
        sessions.delete(sessionKey);
        return {
          authorized: true,
          commandType: 'ADD_PRODUCT',
          intentStage: 'session_followup',
          intentConfidence: 1,
          awaitingFollowUp: false,
          replyText: `${trace.whatsappConfirmationCard.title}\n${trace.whatsappConfirmationCard.body}`,
          catalogTrace: trace,
          buttons: trace.whatsappConfirmationCard.buttons,
          interactive: buildPostActionButtons(
            { id: 'menu_new_curtain', title: 'New Curtain' },
            { id: 'menu_add_rolls', title: 'Add Rolls' },
            'Published live'
          ),
        };
      }

      if (replyId === 'np_edit_price' || /^(?:edit\s+price|change\s+price|edit|price)\b/i.test(lower)) {
        sessions.set(sessionKey, {
          ...existingSession,
          newProductStep: 'edit_price',
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_PRODUCT',
          intentStage: 'session_followup',
          intentConfidence: 0.99,
          awaitingFollowUp: true,
          quickReplies: ['1850', '2100', 'cancel'],
          replyText: 'Reply with the new retail price per meter in KES (e.g. *"1850"* or *"2100/m"*).',
          interactive: {
            kind: 'buttons',
            footer: 'Update price before publishing',
            buttons: [{ id: 'inv_cancel', title: 'Cancel' }],
          },
        };
      }

      if (isBarePriceReply) {
        const priceNum = text.match(/(\d{3,5})/)?.[1];
        const updatedDraft = pendingDraftText.replace(
          /\b(?:retail|bei|kes|shs?|price)\b\s*[:=@]?\s*\d[\d,]{1,4}|\b\d[\d,]{2,4}\s*(?:\/\s*m|per\s*(?:meter|metre|m))/gi,
          `retail ${priceNum}`
        );
        const combined = updatedDraft !== pendingDraftText ? updatedDraft : `${pendingDraftText} retail ${priceNum}`;
        return buildNewProductPreviewOrDuplicateReply({
          combinedText: combined,
          images: pendingImages,
          repo,
          sessions,
          sessionKey,
          intentStage: 'session_followup',
          intentConfidence: 0.99,
          skipDuplicateCheck: true,
          llmOverride: input.catalogLlmOverride,
          timeoutMs: input.timeoutMs,
          simulateFault: input.simulateFault ?? 'none',
        });
      }

      return {
        authorized: true,
        commandType: 'ADD_PRODUCT',
        intentStage: 'session_followup',
        intentConfidence: 0.95,
        awaitingFollowUp: true,
        quickReplies: ['confirm', 'edit price', 'cancel'],
        replyText: 'Please tap *Confirm & Publish* (or reply *"confirm"*), *Edit Price*, or *Cancel*. Nothing has been saved yet.',
        interactive: buildConfirmNewProductInteractive(),
      };
    }

    // Step: Edit Price -> update price inside pending draft and re-show confirmation card
    if (step === 'edit_price') {
      const priceNum = text.match(/(\d{3,5})/)?.[1];
      if (priceNum) {
        const updatedDraft = pendingDraftText.replace(
          /\b(?:retail|bei|kes|shs?|price)\b\s*[:=@]?\s*\d[\d,]{1,4}|\b\d[\d,]{2,4}\s*(?:\/\s*m|per\s*(?:meter|metre|m))/gi,
          `retail ${priceNum}`
        );
        const combined = updatedDraft !== pendingDraftText ? updatedDraft : `${pendingDraftText} retail ${priceNum}`;
        return buildNewProductPreviewOrDuplicateReply({
          combinedText: combined,
          images: pendingImages,
          repo,
          sessions,
          sessionKey,
          intentStage: 'session_followup',
          intentConfidence: 0.99,
          skipDuplicateCheck: true,
          llmOverride: input.catalogLlmOverride,
          timeoutMs: input.timeoutMs,
          simulateFault: input.simulateFault ?? 'none',
        });
      }
      return {
        authorized: true,
        commandType: 'ADD_PRODUCT',
        intentStage: 'session_followup',
        intentConfidence: 0.94,
        awaitingFollowUp: true,
        quickReplies: ['1850', '2100', 'cancel'],
        replyText: 'Please enter a valid KES/meter price (e.g. *"1950"*), or reply *cancel*.',
      };
    }
  }

  // Caller-provided pendingDraftText OR active collect_details follow-up
  if (pendingDraftText && isBarePriceReply) {
    const priceMatch = text.match(/(\d{3,5})/);
    const combined = `${pendingDraftText} retail ${priceMatch?.[1]}`;
    return buildNewProductPreviewOrDuplicateReply({
      combinedText: combined,
      images: pendingImages,
      repo,
      sessions,
      sessionKey,
      intentStage: 'session_followup',
      intentConfidence: 1,
      llmOverride: input.catalogLlmOverride,
      timeoutMs: input.timeoutMs,
      simulateFault: input.simulateFault ?? 'none',
    });
  }

  // 2.0 Captionless photo uploaded (either inside ADD_PRODUCT, starting fresh, or replacing a stale non-product session)
  // Save the photo(s) onto the session and reply IMMEDIATELY instead of feeding fake placeholder text to Gemini or HELP.
  const isCaptionlessPhoto = hasImages && (!text || lower === 'new curtain stock photo');
  if (isCaptionlessPhoto) {
    const isSameAddProduct = existingSession?.activeIntent === 'ADD_PRODUCT';
    const mergedImages = [
      ...(isSameAddProduct ? existingSession?.pendingImages ?? [] : []),
      ...(input.images ?? []),
    ];
    const priorDraft = isSameAddProduct ? (existingSession?.pendingDraftText ?? '').trim() : '';
    if (priorDraft) {
      return buildNewProductPreviewOrDuplicateReply({
        combinedText: priorDraft,
        images: mergedImages,
        repo,
        sessions,
        sessionKey,
        intentStage: 'session_followup',
        intentConfidence: 0.99,
        llmOverride: input.catalogLlmOverride,
        timeoutMs: input.timeoutMs,
        simulateFault: input.simulateFault ?? 'none',
      });
    }
    sessions.set(sessionKey, {
      activeIntent: 'ADD_PRODUCT',
      newProductStep: 'collect_details',
      pendingDraftText: '',
      pendingImages: mergedImages,
      updatedAt: new Date().toISOString(),
    });
    const photoCount = mergedImages.length;
    return {
      authorized: true,
      commandType: 'ADD_PRODUCT',
      intentStage: existingSession ? 'session_followup' : 'deterministic_regex_fallback',
      intentConfidence: 0.99,
      awaitingFollowUp: true,
      quickReplies: ['cancel'],
      replyText: [
        `📸 *Photo received!* _(${photoCount} photo${photoCount === 1 ? '' : 's'} attached — #1 Hero Drape · #2 Weave Macro · #3+ Installed Room)_`,
        ``,
        `Now reply with the curtain details:`,
        `• *Name & color* (e.g. "Seashell embossed, cream")`,
        `• *Retail price per meter* (e.g. "1950/m")`,
        `• *Stock quantity* (e.g. "10 rolls" or "300m")`,
        ``,
        `_Example: "Seashell embossed Curtain, cream, 1950/m, 10 rolls"_`,
        `_Or send another photo — nothing is published until you confirm._`,
      ].join('\n'),
      interactive: {
        kind: 'buttons',
        footer: 'Send details or another photo',
        buttons: [{ id: 'inv_cancel', title: 'Cancel' }],
      },
    };
  }

  // Also preserve prior session images across follow-up turns
  const mergedPendingImages =
    input.images && input.images.length > 0
      ? [...(existingSession?.pendingImages ?? []), ...input.images]
      : existingSession?.pendingImages;

  const isNewProductFollowUp =
    existingSession?.activeIntent === 'ADD_PRODUCT' &&
    pendingDraftText !== undefined &&
    !isStrictFastPathCommand(text, false);

  if (isNewProductFollowUp) {
    const combined = pendingDraftText.trim() ? `${pendingDraftText.trim()}, ${text}` : text;
    return buildNewProductPreviewOrDuplicateReply({
      combinedText: combined,
      images: mergedPendingImages,
      repo,
      sessions,
      sessionKey,
      intentStage: 'session_followup',
      intentConfidence: 0.99,
      llmOverride: input.catalogLlmOverride,
      timeoutMs: input.timeoutMs,
      simulateFault: input.simulateFault ?? 'none',
    });
  }

  // 2.5 Active multi-turn ADD_INVENTORY_ROLLS session follow-up
  // Menu choice -> pick existing curtain (list picker) -> roll count -> MANDATORY CONFIRM-BEFORE-WRITE
  if (existingSession?.activeIntent === 'ADD_INVENTORY_ROLLS') {
    const step = existingSession.addRollsStep ?? 'choose_mode';

    // Step 1: Choose between Existing Curtain (1) vs Brand-New Curtain (2)
    if (step === 'choose_mode') {
      if (/^(?:1|existing|existing\s+curtain|add\s+rolls?)\b/i.test(lower)) {
        const list = repo.listFabrics(true).slice(0, 10);
        sessions.set(sessionKey, {
          activeIntent: 'ADD_INVENTORY_ROLLS',
          addRollsStep: 'choose_fabric',
          candidateFabricIds: list.map((f) => f.id),
          pendingAddRolls: existingSession.pendingAddRolls,
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage: 'session_followup',
          intentConfidence: 0.99,
          awaitingFollowUp: true,
          quickReplies: list.length > 0 ? [`1, 3 rolls`, `${list[0].sku} 3 rolls`, 'cancel'] : ['cancel'],
          replyText: formatExistingCurtainsPickerPrompt(list, existingSession.pendingAddRolls?.rollCount),
          interactive: buildCurtainsListInteractive(list),
        };
      }
      if (/^(?:2|new|brand[- ]?new|new\s+curtain|new\s+product)\b/i.test(lower)) {
        sessions.set(sessionKey, {
          activeIntent: 'ADD_PRODUCT',
          newProductStep: 'collect_details',
          pendingDraftText: '',
          pendingImages: input.images,
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_PRODUCT',
          intentStage: 'session_followup',
          intentConfidence: 0.99,
          awaitingFollowUp: true,
          quickReplies: ['cancel'],
          replyText: formatNewCurtainGuide(),
          interactive: {
            kind: 'buttons',
            footer: 'Send photo + details',
            buttons: [{ id: 'inv_cancel', title: 'Cancel' }],
          },
        };
      }
    }

    // Step 2: Pick an existing curtain (via native list reply ID "inv_pick:SKU", index, SKU, or name)
    if (step === 'choose_fabric') {
      const candidates = (existingSession.candidateFabricIds ?? [])
        .map((id) => repo.getFabricById(id))
        .filter((f): f is Fabric => Boolean(f));
      const pool = candidates.length > 0 ? candidates : repo.listFabrics(true).slice(0, 10);

      const pickedFromListId = replyId.startsWith('inv_pick:') ? replyId.slice('inv_pick:'.length) : null;
      const rollDetails = parseAddRollsDetails(text);
      const idxMatch = text.match(/^#?(\d{1,2})\b/);
      let picked: Fabric | undefined;

      if (pickedFromListId) {
        picked = repo.getFabricBySku(pickedFromListId);
      }
      if (!picked && rollDetails.sku) {
        picked = repo.getFabricBySku(rollDetails.sku);
      }
      if (!picked && idxMatch) {
        const idxNum = parseInt(idxMatch[1], 10);
        const looksLikeQtyOnly = /^\d{1,2}\s*(?:new\s+)?rolls?\b/i.test(text);
        if (!looksLikeQtyOnly && idxNum >= 1 && idxNum <= pool.length) {
          picked = pool[idxNum - 1];
        }
      }
      if (!picked) {
        const nameMatches = findExistingFabricsFromText(text, repo);
        if (nameMatches.length === 1) picked = nameMatches[0];
      }

      if (picked) {
        const strippedForQty =
          idxMatch && !rollDetails.sku && !/^\d{1,2}\s*(?:new\s+)?rolls?\b/i.test(text)
            ? text.replace(/^#?\d{1,2}\s*[,:-]?\s*/, '')
            : text;
        const qtyDetails = pickedFromListId ? { rollCount: null, metersPerRoll: null, dyeLot: null } : parseAddRollsDetails(strippedForQty);
        const rollCount = qtyDetails.rollCount ?? existingSession.pendingAddRolls?.rollCount ?? null;
        const metersPerRoll = qtyDetails.metersPerRoll ?? existingSession.pendingAddRolls?.metersPerRoll ?? null;
        const dyeLot = qtyDetails.dyeLot ?? existingSession.pendingAddRolls?.dyeLot ?? null;

        if (rollCount) {
          const pickedStdM = getFabricStandardRollMeters(picked, repo.listRolls(picked.id));
          const finalMeters = metersPerRoll ?? pickedStdM;
          sessions.set(sessionKey, {
            activeIntent: 'ADD_INVENTORY_ROLLS',
            addRollsStep: 'confirm',
            targetFabricId: picked.id,
            pendingAddRolls: { fabricId: picked.id, rollCount, metersPerRoll, dyeLot },
            updatedAt: new Date().toISOString(),
          });
          return {
            authorized: true,
            commandType: 'ADD_INVENTORY_ROLLS',
            intentStage: 'session_followup',
            intentConfidence: 0.99,
            awaitingFollowUp: true,
            quickReplies: ['confirm', 'change qty', 'cancel'],
            replyText: formatConfirmAddRollsCard(picked, rollCount, finalMeters, metersPerRoll === null, dyeLot, repo),
            buttons: ['Confirm & Save', 'Change Qty', 'Cancel'],
            interactive: buildConfirmAddRollsInteractive(),
          };
        }

        const fabRolls = repo.listRolls(picked.id);
        const pickedStdM = getFabricStandardRollMeters(picked, fabRolls);
        const freeMeters = fabRolls.reduce((s, r) => s + Math.max(0, r.availableMeters - r.reservedMeters), 0);
        sessions.set(sessionKey, {
          activeIntent: 'ADD_INVENTORY_ROLLS',
          addRollsStep: 'choose_qty',
          targetFabricId: picked.id,
          pendingAddRolls: { fabricId: picked.id, metersPerRoll, dyeLot },
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage: 'session_followup',
          intentConfidence: 0.98,
          awaitingFollowUp: true,
          quickReplies: ['3 rolls', '5 rolls', 'cancel'],
          replyText: [
            `Selected *${picked.sku} — ${picked.name}* _(${freeMeters.toFixed(1)}m in stock · ${formatRollBreakdown(fabRolls, pickedStdM)})_.`,
            `How many new rolls arrived? _(Std ${pickedStdM}m/roll — e.g. *"3 rolls"*, *"3 rolls ${pickedStdM}m"*, or *"${pickedStdM * 3}m"*.)_`,
          ].join('\n'),
          interactive: buildRollsQuickQtyButtons(picked.sku, pickedStdM),
        };
      }
    }

    // Step 3: Receive roll count -> show mandatory confirm-before-write preview card!
    if (step === 'choose_qty' && existingSession.targetFabricId) {
      const fab = repo.getFabricById(existingSession.targetFabricId);
      const fabStdM = fab ? getFabricStandardRollMeters(fab, repo.listRolls(fab.id)) : 30;
      const bareCountMatch = text.match(/^\+?\s*(\d{1,2})\s*$/);
      const qtyParsed = parseAddRollsDetails(text, fabStdM);
      const rollCount = qtyParsed.rollCount ?? (bareCountMatch ? parseInt(bareCountMatch[1], 10) : null);
      const metersPerRoll = qtyParsed.metersPerRoll ?? existingSession.pendingAddRolls?.metersPerRoll ?? null;
      const dyeLot = qtyParsed.dyeLot ?? existingSession.pendingAddRolls?.dyeLot ?? null;

      if (fab && rollCount && rollCount >= 1 && rollCount <= 50) {
        const finalMeters = metersPerRoll ?? fabStdM;
        sessions.set(sessionKey, {
          activeIntent: 'ADD_INVENTORY_ROLLS',
          addRollsStep: 'confirm',
          targetFabricId: fab.id,
          pendingAddRolls: { fabricId: fab.id, rollCount, metersPerRoll, dyeLot },
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage: 'session_followup',
          intentConfidence: 0.99,
          awaitingFollowUp: true,
          quickReplies: ['confirm', 'edit details', 'cancel'],
          replyText: formatConfirmAddRollsCard(fab, rollCount, finalMeters, metersPerRoll === null, dyeLot, repo),
          buttons: ['Confirm & Save', 'Edit Details', 'Cancel'],
          interactive: buildConfirmAddRollsInteractive(),
        };
      }

      if (fab) {
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage: 'session_followup',
          intentConfidence: 0.95,
          awaitingFollowUp: true,
          quickReplies: ['3 rolls', '5 rolls', 'cancel'],
          replyText: `Please reply with the number of new rolls (1–50) to add to *${fab.sku} — ${fab.name}* (e.g. *"3"*, *"3 rolls"*, or *"3 rolls ${fabStdM}m"*), or type *cancel*.`,
          interactive: buildRollsQuickQtyButtons(fab.sku, fabStdM),
        };
      }
    }

    // Step 3a-1: Receive custom exact roll count (e.g. 6, 7, 8, 14) -> show confirm card!
    if (step === 'edit_qty' && existingSession.targetFabricId) {
      const fab = repo.getFabricById(existingSession.targetFabricId);
      const fabStdM = fab ? getFabricStandardRollMeters(fab, repo.listRolls(fab.id)) : 30;
      const bareCountMatch = text.match(/^\+?\s*(\d{1,2})\s*$/);
      const qtyParsed = parseAddRollsDetails(text, existingSession.pendingAddRolls?.metersPerRoll ?? fabStdM);
      const rollCount = qtyParsed.rollCount ?? (bareCountMatch ? parseInt(bareCountMatch[1], 10) : null);
      const metersPerRoll = qtyParsed.metersPerRoll ?? existingSession.pendingAddRolls?.metersPerRoll ?? null;
      const dyeLot = qtyParsed.dyeLot ?? existingSession.pendingAddRolls?.dyeLot ?? null;
      if (fab && rollCount && rollCount >= 1 && rollCount <= 50) {
        const finalMeters = metersPerRoll ?? fabStdM;
        sessions.set(sessionKey, {
          ...existingSession,
          addRollsStep: 'confirm',
          pendingAddRolls: { fabricId: fab.id, rollCount, metersPerRoll, dyeLot },
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage: 'session_followup',
          intentConfidence: 0.99,
          awaitingFollowUp: true,
          quickReplies: ['confirm', 'edit details', 'cancel'],
          replyText: formatConfirmAddRollsCard(fab, rollCount, finalMeters, metersPerRoll === null, dyeLot, repo),
          buttons: ['Confirm & Save', 'Edit Details', 'Cancel'],
          interactive: buildConfirmAddRollsInteractive(),
        };
      }
      return {
        authorized: true,
        commandType: 'ADD_INVENTORY_ROLLS',
        intentStage: 'session_followup',
        intentConfidence: 0.95,
        awaitingFollowUp: true,
        quickReplies: ['6', '7', '8', 'cancel'],
        replyText: `Please reply with a whole number of rolls from *1 to 50* (e.g. *6*, *7*, *8*, or *"7 rolls 40m"*), or tap *Cancel*.`,
        interactive: buildCancelOrMenuInteractive('Custom Roll Count'),
      };
    }

    // Step 3a-2: Receive custom meters per roll (e.g. 35, 45m, 60m) -> show confirm card!
    if (step === 'edit_len' && existingSession.targetFabricId && existingSession.pendingAddRolls?.rollCount) {
      const fab = repo.getFabricById(existingSession.targetFabricId);
      const lenMatch = text.match(/^(\d{1,3}(?:\.\d{1,2})?)\s*m?(?:eters?|etres?)?(?:\s*(?:each|per\s*roll|\/\s*roll))?$/i);
      const nextLen = lenMatch ? parseFloat(lenMatch[1]) : NaN;
      if (fab && Number.isFinite(nextLen) && nextLen >= 5 && nextLen <= 200) {
        sessions.set(sessionKey, {
          ...existingSession,
          addRollsStep: 'confirm',
          pendingAddRolls: { ...existingSession.pendingAddRolls, metersPerRoll: nextLen },
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage: 'session_followup',
          intentConfidence: 0.99,
          awaitingFollowUp: true,
          quickReplies: ['confirm', 'edit details', 'cancel'],
          replyText: formatConfirmAddRollsCard(fab, existingSession.pendingAddRolls.rollCount, nextLen, false, existingSession.pendingAddRolls.dyeLot, repo),
          buttons: ['Confirm & Save', 'Edit Details', 'Cancel'],
          interactive: buildConfirmAddRollsInteractive(),
        };
      }
      return {
        authorized: true,
        commandType: 'ADD_INVENTORY_ROLLS',
        intentStage: 'session_followup',
        intentConfidence: 0.95,
        awaitingFollowUp: true,
        replyText: 'Please reply with a valid roll length between *5m and 200m* (e.g. *35*, *45m*, or *60m*), or tap *Cancel*.',
        interactive: buildCancelOrMenuInteractive('Custom Roll Size'),
      };
    }

    // Step 3b: Receive custom dye lot -> return updated confirm card!
    if (step === 'edit_lot' && existingSession.targetFabricId && existingSession.pendingAddRolls?.rollCount) {
      const fab = repo.getFabricById(existingSession.targetFabricId);
      const fabStdM = fab ? getFabricStandardRollMeters(fab, repo.listRolls(fab.id)) : 30;
      const cleanedLot = text.replace(/^(?:dye\s*)?lot\s*(?:[:#]\s*|\s+)/i, '').trim().toUpperCase().slice(0, 18);
      if (fab && cleanedLot.length >= 2) {
        const finalMeters = existingSession.pendingAddRolls.metersPerRoll ?? fabStdM;
        sessions.set(sessionKey, {
          ...existingSession,
          addRollsStep: 'confirm',
          pendingAddRolls: { ...existingSession.pendingAddRolls, dyeLot: cleanedLot },
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage: 'session_followup',
          intentConfidence: 0.99,
          awaitingFollowUp: true,
          quickReplies: ['confirm', 'edit details', 'cancel'],
          replyText: formatConfirmAddRollsCard(fab, existingSession.pendingAddRolls.rollCount, finalMeters, existingSession.pendingAddRolls.metersPerRoll === null, cleanedLot, repo),
          buttons: ['Confirm & Save', 'Edit Details', 'Cancel'],
          interactive: buildConfirmAddRollsInteractive(),
        };
      }
      return {
        authorized: true,
        commandType: 'ADD_INVENTORY_ROLLS',
        intentStage: 'session_followup',
        intentConfidence: 0.95,
        awaitingFollowUp: true,
        replyText: 'Reply with a dye lot code (e.g. *"LOT-26B"* or *"26B"*), or tap *Cancel*.',
        interactive: buildCancelOrMenuInteractive('Set Dye Lot'),
      };
    }

    // Step 4: Confirm-before-write -> save ONLY on explicit confirm, or edit ANY field inline/via Edit Details list!
    if (step === 'confirm' && existingSession.targetFabricId && existingSession.pendingAddRolls?.rollCount) {
      const fab = repo.getFabricById(existingSession.targetFabricId);
      const fabStdM = fab ? getFabricStandardRollMeters(fab, repo.listRolls(fab.id)) : 30;
      const currentRollCount = existingSession.pendingAddRolls.rollCount;
      const currentMetersPerRoll = existingSession.pendingAddRolls.metersPerRoll ?? fabStdM;

      // Open flexible 3-section Edit Details list picker
      if (fab && (replyId === 'inv_edit_menu' || /^(?:edit(?:\s+details)?|change\s+details|modify|options?)\b/i.test(lower))) {
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage: 'session_followup',
          intentConfidence: 1,
          awaitingFollowUp: true,
          replyText: `*Edit ${fab.sku} Stock Addition*\nCurrent: *+${currentRollCount} roll${currentRollCount === 1 ? '' : 's'} × ${currentMetersPerRoll}m = +${Number((currentRollCount * currentMetersPerRoll).toFixed(1))}m*${existingSession.pendingAddRolls.dyeLot ? ` · Lot ${existingSession.pendingAddRolls.dyeLot}` : ''}\n\nTap *Edit Details* below to adjust roll count, meters/roll, or dye lot — or just type e.g. *"12"*, *"50m"*, or *"lot 26B"*.`,
          interactive: buildEditAddRollsMenuInteractive(currentRollCount, currentMetersPerRoll),
        };
      }

      // Edit roll count from Edit Details list
      if (fab && replyId.startsWith('inv_set_rolls:')) {
        const nextRolls = Math.round(Number(replyId.slice('inv_set_rolls:'.length)));
        if (nextRolls >= 1 && nextRolls <= 50) {
          sessions.set(sessionKey, {
            ...existingSession,
            addRollsStep: 'confirm',
            pendingAddRolls: { ...existingSession.pendingAddRolls, rollCount: nextRolls },
            updatedAt: new Date().toISOString(),
          });
          return {
            authorized: true,
            commandType: 'ADD_INVENTORY_ROLLS',
            intentStage: 'session_followup',
            intentConfidence: 1,
            awaitingFollowUp: true,
            quickReplies: ['confirm', 'edit details', 'cancel'],
            replyText: formatConfirmAddRollsCard(fab, nextRolls, currentMetersPerRoll, existingSession.pendingAddRolls.metersPerRoll === null, existingSession.pendingAddRolls.dyeLot, repo),
            buttons: ['Confirm & Save', 'Edit Details', 'Cancel'],
            interactive: buildConfirmAddRollsInteractive(),
          };
        }
      }

      // Edit meters/roll from Edit Details list
      if (fab && replyId.startsWith('inv_set_len:')) {
        const nextLen = Number(replyId.slice('inv_set_len:'.length));
        if (Number.isFinite(nextLen) && nextLen >= 5 && nextLen <= 200) {
          sessions.set(sessionKey, {
            ...existingSession,
            addRollsStep: 'confirm',
            pendingAddRolls: { ...existingSession.pendingAddRolls, metersPerRoll: nextLen },
            updatedAt: new Date().toISOString(),
          });
          return {
            authorized: true,
            commandType: 'ADD_INVENTORY_ROLLS',
            intentStage: 'session_followup',
            intentConfidence: 1,
            awaitingFollowUp: true,
            quickReplies: ['confirm', 'edit details', 'cancel'],
            replyText: formatConfirmAddRollsCard(fab, currentRollCount, nextLen, false, existingSession.pendingAddRolls.dyeLot, repo),
            buttons: ['Confirm & Save', 'Edit Details', 'Cancel'],
            interactive: buildConfirmAddRollsInteractive(),
          };
        }
      }

      // Prompt for custom exact roll count (e.g. 6, 7, 8, 14)
      if (fab && replyId === 'inv_custom_rolls') {
        sessions.set(sessionKey, {
          ...existingSession,
          addRollsStep: 'edit_qty',
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage: 'session_followup',
          intentConfidence: 1,
          awaitingFollowUp: true,
          quickReplies: ['6', '7', '8', 'cancel'],
          replyText: `Reply with the exact number of rolls (1–50) to add to *${fab.sku}* (e.g. *6*, *7*, *8*, or *14*).\n_Roll size stays ${currentMetersPerRoll}m/roll — or type e.g. *"7 rolls 40m"*._`,
          interactive: buildCancelOrMenuInteractive(`Custom Qty · ${fab.sku}`),
        };
      }

      // Prompt for custom meters per roll (e.g. 35, 45m, 60m)
      if (fab && replyId === 'inv_custom_len') {
        sessions.set(sessionKey, {
          ...existingSession,
          addRollsStep: 'edit_len',
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage: 'session_followup',
          intentConfidence: 1,
          awaitingFollowUp: true,
          replyText: `Reply with the exact meters per roll (5m–200m) for *${fab.sku}* (e.g. *35*, *45m*, or *60m*).`,
          interactive: buildCancelOrMenuInteractive(`Custom Size · ${fab.sku}`),
        };
      }

      // Prompt for custom dye lot
      if (fab && replyId === 'inv_set_lot') {
        sessions.set(sessionKey, {
          ...existingSession,
          addRollsStep: 'edit_lot',
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage: 'session_followup',
          intentConfidence: 1,
          awaitingFollowUp: true,
          replyText: `Reply with the dye lot code for this *${fab.sku}* delivery (e.g. *"LOT-26B"* or *"26B"*).`,
          interactive: buildCancelOrMenuInteractive('Set Dye Lot'),
        };
      }

      if (replyId === 'inv_change_qty' || /^(?:change\s+qty|change|qty)\b/i.test(lower)) {
        sessions.set(sessionKey, {
          ...existingSession,
          addRollsStep: 'choose_qty',
          pendingAddRolls: {
            fabricId: existingSession.targetFabricId,
            rollCount: null,
            metersPerRoll: existingSession.pendingAddRolls.metersPerRoll,
            dyeLot: existingSession.pendingAddRolls.dyeLot,
          },
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage: 'session_followup',
          intentConfidence: 0.99,
          awaitingFollowUp: true,
          quickReplies: ['3 rolls', '5 rolls', 'cancel'],
          replyText: `Okay — how many new rolls should we add to *${fab?.sku ?? 'this curtain'}*? _(Std ${currentMetersPerRoll}m/roll — e.g. *"7 rolls"* or *"4 rolls 50m"*.)_`,
          interactive: fab ? buildRollsQuickQtyButtons(fab.sku, currentMetersPerRoll) : buildCancelOrMenuInteractive('Add Rolls'),
        };
      }

      // Direct inline typed edits right on the Confirm card ("12", "50m", "12 rolls 50m", "lot 26B")!
      if (fab && !replyId && !isConfirmWord) {
        const inlineBareLen = text.match(/^(\d{1,3}(?:\.\d{1,2})?)\s*m(?:eters?|etres?)?(?:\s*(?:each|per\s*roll|\/\s*roll))?$/i);
        const inlineBareRolls = text.match(/^\+?\s*(\d{1,2})\s*$/);
        const inlineParsed = parseAddRollsDetails(text, currentMetersPerRoll);
        let nextRollCount = existingSession.pendingAddRolls.rollCount ?? currentRollCount;
        let nextMetersPerRoll = existingSession.pendingAddRolls.metersPerRoll;
        let nextLot = existingSession.pendingAddRolls.dyeLot;
        let edited = false;

        if (inlineBareLen) {
          const val = parseFloat(inlineBareLen[1]);
          if (val >= 5 && val <= 200) {
            nextMetersPerRoll = val;
            edited = true;
          } else if (val > 200 && val <= 5000) {
            const derivedRolls = Math.max(1, Math.round(val / currentMetersPerRoll));
            nextRollCount = derivedRolls;
            nextMetersPerRoll = Number((val / derivedRolls).toFixed(1));
            edited = true;
          }
        } else {
          if (inlineParsed.rollCount) {
            nextRollCount = inlineParsed.rollCount;
            edited = true;
          } else if (inlineBareRolls) {
            const n = parseInt(inlineBareRolls[1], 10);
            if (n >= 1 && n <= 50) {
              nextRollCount = n;
              edited = true;
            }
          }
          if (inlineParsed.metersPerRoll) {
            nextMetersPerRoll = inlineParsed.metersPerRoll;
            edited = true;
          }
          if (inlineParsed.dyeLot) {
            nextLot = inlineParsed.dyeLot;
            edited = true;
          }
        }

        if (edited) {
          const displayMeters = nextMetersPerRoll ?? fabStdM;
          sessions.set(sessionKey, {
            ...existingSession,
            addRollsStep: 'confirm',
            pendingAddRolls: {
              fabricId: fab.id,
              rollCount: nextRollCount,
              metersPerRoll: nextMetersPerRoll,
              dyeLot: nextLot,
            },
            updatedAt: new Date().toISOString(),
          });
          return {
            authorized: true,
            commandType: 'ADD_INVENTORY_ROLLS',
            intentStage: 'session_followup',
            intentConfidence: 0.99,
            awaitingFollowUp: true,
            quickReplies: ['confirm', 'edit details', 'cancel'],
            replyText: formatConfirmAddRollsCard(fab, nextRollCount, displayMeters, nextMetersPerRoll === null, nextLot, repo),
            buttons: ['Confirm & Save', 'Edit Details', 'Cancel'],
            interactive: buildConfirmAddRollsInteractive(),
          };
        }
      }

      if (fab && (replyId === 'inv_confirm_rolls' || isConfirmWord)) {
        const { rollCount, metersPerRoll, dyeLot } = existingSession.pendingAddRolls;
        const finalMeters = metersPerRoll ?? fabStdM;
        const res = repo.addRollsToFabric(fab.id, rollCount, finalMeters, dyeLot ?? undefined);
        sessions.delete(sessionKey);
        if (!res.ok) {
          return {
            authorized: true,
            commandType: 'ADD_INVENTORY_ROLLS',
            intentStage: 'session_followup',
            intentConfidence: 0.98,
            awaitingFollowUp: false,
            replyText: res.error,
          };
        }
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage: 'session_followup',
          intentConfidence: 1,
          awaitingFollowUp: false,
          replyText: formatAddedRollsReceipt(res, finalMeters, metersPerRoll === null, repo),
          interactive: buildPostActionButtons(
            { id: 'menu_add_rolls', title: 'Add More Rolls' },
            { id: `stock_pick:${fab.sku}`, title: 'Check Stock' },
            `${fab.sku} restocked`
          ),
        };
      }

      if (fab) {
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage: 'session_followup',
          intentConfidence: 0.95,
          awaitingFollowUp: true,
          quickReplies: ['confirm', 'change qty', 'cancel'],
          replyText: 'Please tap *Confirm & Save* (or reply *"confirm"*), *Change Qty*, or *Cancel*. Nothing has been saved yet.',
          interactive: buildConfirmAddRollsInteractive(),
        };
      }
    }
  }

  // 2.75 Active multi-turn RECORD_SALE session (mandatory confirm-before-write!)
  if (existingSession?.activeIntent === 'RECORD_SALE' && existingSession.pendingSale) {
    const fab = repo.getFabricById(existingSession.pendingSale.fabricId);
    const step = existingSession.saleStep ?? 'confirm';

    if (step === 'choose_qty' && fab) {
      const parsed = parseManualSaleDetails(text);
      const bareNum = !parsed.metersSold ? text.match(/^(\d{1,4}(?:\.\d{1,2})?)$/) : null;
      const metersSold = parsed.metersSold ?? (bareNum ? parseFloat(bareNum[1]) : null);
      if (metersSold && metersSold > 0) {
        sessions.set(sessionKey, {
          activeIntent: 'RECORD_SALE',
          saleStep: 'confirm',
          pendingSale: {
            ...existingSession.pendingSale,
            metersSold,
            paymentMethod: parsed.paymentMethod !== 'other' ? parsed.paymentMethod : existingSession.pendingSale.paymentMethod,
          },
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'RECORD_SALE',
          intentStage: 'session_followup',
          intentConfidence: 0.99,
          awaitingFollowUp: true,
          quickReplies: ['confirm', 'change qty', 'cancel'],
          replyText: formatConfirmSaleCard(
            fab,
            metersSold,
            existingSession.pendingSale.rollCode,
            parsed.paymentMethod !== 'other' ? parsed.paymentMethod : existingSession.pendingSale.paymentMethod,
            repo
          ),
          buttons: ['Confirm Deduction', 'Change Qty', 'Cancel'],
          interactive: buildConfirmSaleInteractive(),
        };
      }
      const fabStdM = getFabricStandardRollMeters(fab, repo.listRolls(fab.id));
      return {
        authorized: true,
        commandType: 'RECORD_SALE',
        intentStage: 'session_followup',
        intentConfidence: 0.95,
        awaitingFollowUp: true,
        quickReplies: ['6m', '12m', '1 roll', 'cancel'],
        replyText: `Reply with how many meters or rolls were sold from *${fab.sku}* (e.g. *"12m"* or *"1 roll"*).`,
        interactive: buildSaleQuickQtyButtons(fab.sku, fabStdM),
      };
    }

    if (step === 'confirm' && fab) {
      const fabStdM = getFabricStandardRollMeters(fab, repo.listRolls(fab.id));
      if (replyId === 'sale_edit_menu' || /^(?:edit(?:\s+details)?|change\s+details|modify|options?)\b/i.test(lower)) {
        return {
          authorized: true,
          commandType: 'RECORD_SALE',
          intentStage: 'session_followup',
          intentConfidence: 1,
          awaitingFollowUp: true,
          replyText: `*Edit ${fab.sku} Sale Deduction*\nCurrent: *-${existingSession.pendingSale.metersSold}m* · *${(existingSession.pendingSale.paymentMethod ?? 'cash').toUpperCase()}*\n\nTap *Edit Sale* below or type any qty (e.g. *"8.5m"*) or payment method (e.g. *"mpesa"*).`,
          interactive: buildEditSaleMenuInteractive(fabStdM),
        };
      }

      if (replyId.startsWith('sale_set_m:')) {
        const nextMeters = Number(replyId.slice('sale_set_m:'.length));
        if (Number.isFinite(nextMeters) && nextMeters > 0) {
          sessions.set(sessionKey, {
            ...existingSession,
            pendingSale: { ...existingSession.pendingSale, metersSold: nextMeters },
            updatedAt: new Date().toISOString(),
          });
          return {
            authorized: true,
            commandType: 'RECORD_SALE',
            intentStage: 'session_followup',
            intentConfidence: 1,
            awaitingFollowUp: true,
            quickReplies: ['confirm', 'edit details', 'cancel'],
            replyText: formatConfirmSaleCard(fab, nextMeters, existingSession.pendingSale.rollCode, existingSession.pendingSale.paymentMethod, repo),
            buttons: ['Confirm Deduction', 'Edit Details', 'Cancel'],
            interactive: buildConfirmSaleInteractive(),
          };
        }
      }

      if (replyId.startsWith('sale_set_pay:')) {
        const nextPay = replyId.slice('sale_set_pay:'.length) as 'cash' | 'mpesa' | 'rtgs';
        if (['cash', 'mpesa', 'rtgs'].includes(nextPay)) {
          sessions.set(sessionKey, {
            ...existingSession,
            pendingSale: { ...existingSession.pendingSale, paymentMethod: nextPay },
            updatedAt: new Date().toISOString(),
          });
          return {
            authorized: true,
            commandType: 'RECORD_SALE',
            intentStage: 'session_followup',
            intentConfidence: 1,
            awaitingFollowUp: true,
            quickReplies: ['confirm', 'edit details', 'cancel'],
            replyText: formatConfirmSaleCard(fab, existingSession.pendingSale.metersSold, existingSession.pendingSale.rollCode, nextPay, repo),
            buttons: ['Confirm Deduction', 'Edit Details', 'Cancel'],
            interactive: buildConfirmSaleInteractive(),
          };
        }
      }

      if (replyId === 'sale_change_qty' || /^(?:change\s+qty|qty|change)\b/i.test(lower)) {
        sessions.set(sessionKey, {
          ...existingSession,
          saleStep: 'choose_qty',
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'RECORD_SALE',
          intentStage: 'session_followup',
          intentConfidence: 0.99,
          awaitingFollowUp: true,
          quickReplies: ['6m', '12m', '1 roll', 'cancel'],
          replyText: `Okay — how many meters or rolls were sold from *${fab.sku}*? _(e.g. *"8m"* or *"1 roll"*.)_`,
          interactive: buildSaleQuickQtyButtons(fab.sku, fabStdM),
        };
      }

      // Direct inline typed edits right on the Record Sale confirm card ("8.5m", "mpesa", "cash", "rtgs")
      if (!replyId && !isConfirmWord) {
        const parsedInline = parseManualSaleDetails(text);
        const bareNum = !parsedInline.metersSold ? text.match(/^(\d{1,4}(?:\.\d{1,2})?)$/) : null;
        const nextMeters = parsedInline.metersSold ?? (bareNum ? parseFloat(bareNum[1]) : null);
        const nextPay = parsedInline.paymentMethod !== 'other' ? parsedInline.paymentMethod : existingSession.pendingSale.paymentMethod;
        if ((nextMeters && nextMeters > 0) || parsedInline.paymentMethod !== 'other') {
          const updatedMeters = nextMeters && nextMeters > 0 ? nextMeters : existingSession.pendingSale.metersSold;
          sessions.set(sessionKey, {
            ...existingSession,
            pendingSale: { ...existingSession.pendingSale, metersSold: updatedMeters, paymentMethod: nextPay },
            updatedAt: new Date().toISOString(),
          });
          return {
            authorized: true,
            commandType: 'RECORD_SALE',
            intentStage: 'session_followup',
            intentConfidence: 0.99,
            awaitingFollowUp: true,
            quickReplies: ['confirm', 'edit details', 'cancel'],
            replyText: formatConfirmSaleCard(fab, updatedMeters, existingSession.pendingSale.rollCode, nextPay, repo),
            buttons: ['Confirm Deduction', 'Edit Details', 'Cancel'],
            interactive: buildConfirmSaleInteractive(),
          };
        }
      }

      if (replyId === 'sale_confirm' || isConfirmWord) {
        const sale = existingSession.pendingSale;
        const res = await recordManualSaleAtomic(
          {
            fabricIdOrSku: fab.id,
            metersSold: sale.metersSold,
            rollCode: sale.rollCode ?? undefined,
            paymentMethod: sale.paymentMethod ?? 'cash',
            referenceType: 'whatsapp_admin',
            actor: 'WhatsApp Admin',
            note: sale.note ?? `Manual sale via WhatsApp (${(sale.paymentMethod ?? 'cash').toUpperCase()})`,
          },
          repo
        );
        sessions.delete(sessionKey);
        if (!res.ok) {
          return {
            authorized: true,
            commandType: 'RECORD_SALE',
            intentStage: 'session_followup',
            intentConfidence: 0.99,
            awaitingFollowUp: false,
            replyText: `Could not deduct stock: ${res.message}`,
          };
        }
        return {
          authorized: true,
          commandType: 'RECORD_SALE',
          intentStage: 'session_followup',
          intentConfidence: 1,
          awaitingFollowUp: false,
          replyText: formatSaleReceipt(res, sale.paymentMethod),
          interactive: buildPostActionButtons(
            { id: 'menu_record_sale', title: 'Record Another' },
            { id: `stock_pick:${fab.sku}`, title: 'Check Stock' },
            `${fab.sku} sale recorded`
          ),
        };
      }

      return {
        authorized: true,
        commandType: 'RECORD_SALE',
        intentStage: 'session_followup',
        intentConfidence: 0.95,
        awaitingFollowUp: true,
        quickReplies: ['confirm', 'change qty', 'cancel'],
        replyText: 'Please tap *Confirm Deduction* (or reply *"confirm"*), *Change Qty*, or *Cancel*. Nothing has been deducted yet.',
        interactive: buildConfirmSaleInteractive(),
      };
    }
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
          interactive: buildPostActionButtons(
            { id: 'menu_change_price', title: 'Change Another' },
            updated ? { id: `stock_pick:${updated.sku}`, title: 'Check Stock' } : undefined,
            'Price updated live'
          ),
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
        interactive: buildPostActionButtons(
          { id: 'menu_change_price', title: 'Change Another' },
          { id: 'menu_low_stock', title: 'Low Stock' },
          'Prices updated live'
        ),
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
        interactive: buildCancelOrMenuInteractive(`Reprice ${chosen.sku}`),
      };
    }
  }

  // Guard: If a user taps a session-only confirmation/edit button after the session expired or restarted,
  // respond clearly instead of letting the LLM misinterpret the button label as a general question.
  if (
    /^(inv_confirm_rolls|inv_change_qty|inv_edit_menu|inv_custom_rolls|inv_custom_len|inv_set_lot|sale_confirm|sale_change_qty|sale_edit_menu|np_confirm_publish|np_edit_price|dup_create_new)$/.test(replyId) ||
    /^(inv_set_rolls:|inv_set_len:|sale_set_m:|sale_set_pay:|dup_add_existing:)/.test(replyId)
  ) {
    sessions.delete(sessionKey);
    return {
      authorized: true,
      commandType: 'HELP',
      intentStage: 'session_followup',
      intentConfidence: 1,
      awaitingFollowUp: false,
      replyText: 'That previous prompt expired, so nothing was changed. Tap *Add Rolls*, *Record Sale*, or *Main Menu* below to start fresh.',
      interactive: buildPostActionButtons(
        { id: 'menu_add_rolls', title: 'Add Rolls' },
        { id: 'menu_record_sale', title: 'Record Sale' },
        'Start fresh'
      ),
    };
  }

  // 3.45 Direct WhatsApp Restock / Edit Roll Meters (e.g. "restock BLK-201-R02 30m" or "restock BLK-201 to 30m")
  const restockMatch = text.match(
    /^(?:restock|set\s+stock|update\s+meters?)\s+([A-Z]{2,5}-\d{3,4}(?:-R\d{2,3})?)\s+(?:to\s+)?(\d+(?:\.\d+)?)\s*m?\b/i
  );
  if (restockMatch) {
    const code = restockMatch[1].toUpperCase();
    const newMeters = Number(restockMatch[2]);
    if (!Number.isFinite(newMeters) || newMeters < 0 || newMeters > 500) {
      return {
        authorized: true,
        commandType: 'STOCK_CHECK',
        intentStage: 'deterministic_regex_fallback',
        intentConfidence: 0.99,
        awaitingFollowUp: false,
        replyText: 'Please provide roll meters between 0 and 500 (e.g. "restock BLK-201-R02 30m").',
      };
    }
    const rawState = repo.getRawState();
    const rollByCode = rawState.fabricRolls.find((r) => r.rollCode.toUpperCase() === code);
    const fab = rollByCode
      ? rawState.fabrics.find((f) => f.id === rollByCode.fabricId)
      : rawState.fabrics.find((f) => f.sku.toUpperCase() === code);
    const targetRoll = rollByCode ?? (fab ? rawState.fabricRolls.find((r) => r.fabricId === fab.id) : undefined);
    if (!fab || !targetRoll) {
      return {
        authorized: true,
        commandType: 'STOCK_CHECK',
        intentStage: 'deterministic_regex_fallback',
        intentConfidence: 0.98,
        awaitingFollowUp: false,
        replyText: `Could not find roll or SKU "${code}". Check stock first with "low stock" or "stock".`,
      };
    }
    const prevAvailable = targetRoll.availableMeters;
    const nextAvailable = Number(newMeters.toFixed(1));
    const delta = Number((nextAvailable - prevAvailable).toFixed(2));
    targetRoll.availableMeters = nextAvailable;
    const unreserved = Number((targetRoll.availableMeters - targetRoll.reservedMeters).toFixed(1));
    targetRoll.status =
      unreserved <= 0 ? 'depleted' : unreserved < LOW_STOCK_THRESHOLD_METERS ? 'low' : 'in_stock';
    targetRoll.updatedAt = new Date().toISOString();

    if (delta !== 0) {
      repo.recordStockMovement({
        fabricId: fab.id,
        fabricSku: fab.sku,
        rollId: targetRoll.id,
        rollCode: targetRoll.rollCode,
        dyeLot: targetRoll.dyeLot,
        type: 'stocktake_adjust',
        availableDelta: delta,
        reservedDelta: 0,
        referenceType: 'whatsapp_admin',
        referenceCode: targetRoll.rollCode,
        actor: 'WhatsApp Admin',
        note: `WhatsApp stocktake edit: ${prevAvailable.toFixed(1)}m → ${nextAvailable.toFixed(1)}m`,
        createdAt: targetRoll.updatedAt,
      });
    }

    const fabRolls = rawState.fabricRolls.filter((r) => r.fabricId === fab.id);
    const fabRollIds = new Set(fabRolls.map((r) => r.id));
    const fabState = getFabricLowStockState(fab, fabRolls, LOW_STOCK_THRESHOLD_METERS);

    rawState.lowStockAlerts = rawState.lowStockAlerts.filter((a) => !fabRollIds.has(a.rollId));
    if (fabState.physicallyLow) {
      rawState.lowStockAlerts.unshift({
        id: `alert-${targetRoll.id}-${Date.now()}`,
        rollId: targetRoll.id,
        rollCode: targetRoll.rollCode,
        fabricSku: fab.sku,
        remainingMeters: fabState.totalUnreservedMeters,
        createdAt: targetRoll.updatedAt,
      });
    }
    sessions.delete(sessionKey);
    const statusLabel = fabState.physicallyLow
      ? `Low Stock (<${LOW_STOCK_THRESHOLD_METERS}m in SKU)`
      : fab.lowStockManual
        ? 'Flagged Low (manual flag still on)'
        : isRollLowStock(targetRoll, LOW_STOCK_THRESHOLD_METERS)
          ? `In Stock (${fabState.totalUnreservedMeters.toFixed(1)}m total; this bolt is a remnant)`
          : 'In Stock';
    return {
      authorized: true,
      commandType: 'STOCK_CHECK',
      intentStage: 'deterministic_regex_fallback',
      intentConfidence: 0.99,
      awaitingFollowUp: false,
      replyText: `Updated ${targetRoll.rollCode} (${fab.sku}) to ${targetRoll.availableMeters.toFixed(1)}m (${Math.max(0, unreserved).toFixed(1)}m unreserved) · Status: ${statusLabel}.`,
    };
  }

  // 3.47 Direct Stock Movement Ledger readout ("ledger", "stock ledger TRK-104", "recent movements")
  const ledgerMatch = text.match(/^(?:stock\s+)?(?:ledger|recent\s+movements?|movements?)(?:\s+#?([A-Z]{2,4}-\d{2,4}))?\s*$/i);
  if (ledgerMatch) {
    sessions.delete(sessionKey);
    const skuFilter = ledgerMatch[1]?.toUpperCase();
    const movements = repo.listStockMovements({ fabricSku: skuFilter, limit: 8 });
    if (movements.length === 0) {
      return {
        authorized: true,
        commandType: 'STOCK_CHECK',
        intentStage: 'deterministic_regex_fallback',
        intentConfidence: 0.99,
        awaitingFollowUp: false,
        replyText: skuFilter
          ? `No stock movements recorded yet for *${skuFilter}*.`
          : 'No stock movements recorded yet. Movements log automatically on restocks, orders, cuts, cancellations, and manual sales.',
      };
    }
    const labelMap: Record<string, string> = {
      add_rolls: 'Restock',
      reserve: 'Reserved',
      cut_deduct: 'Cut/Settled',
      manual_sale: 'Manual Sale',
      cancel_release: 'Released',
      stocktake_adjust: 'Stocktake',
    };
    const lines = movements.map((m) => {
      const sign = m.freeDelta > 0 ? '+' : '';
      const ref = m.referenceCode ? ` · ${m.referenceCode}` : '';
      return `• *${m.fabricSku}* ${labelMap[m.type] ?? m.type}: *${sign}${m.freeDelta}m*${ref} _(${m.actor})_`;
    });
    return {
      authorized: true,
      commandType: 'STOCK_CHECK',
      intentStage: 'deterministic_regex_fallback',
      intentConfidence: 0.99,
      awaitingFollowUp: false,
      replyText: [`*Stock Movement Ledger${skuFilter ? ` — ${skuFilter}` : ''}*`, ...lines].join('\n'),
    };
  }

  // 3.5 Active multi-turn STOCK_CHECK session follow-up (e.g., replying "1" or SKU to inspect dye-lot rolls)
  if (existingSession?.activeIntent === 'STOCK_CHECK' && /^#?(\d{1,2})$/.test(text)) {
    const idx = parseInt(text.replace('#', ''), 10) - 1;
    const targetId = existingSession.candidateFabricIds?.[idx];
    const fab = targetId ? repo.getFabricById(targetId) : undefined;
    if (fab) {
      sessions.delete(sessionKey);
      return {
        authorized: true,
        commandType: 'STOCK_CHECK',
        intentStage: 'session_followup',
        intentConfidence: 0.98,
        awaitingFollowUp: false,
        replyText: formatFabricDetailCard(fab, repo),
        interactive: buildPostActionButtons(
          { id: `inv_pick:${fab.sku}`, title: 'Add Rolls' },
          { id: `sale_pick:${fab.sku}`, title: 'Record Sale' },
          `${fab.sku} stock actions`
        ),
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
          interactive: buildOrderActionButtons(updated),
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
        quickReplies: ['Change Time', 'Pause Report', 'Turn Off'],
        buttons: ['Change Time', 'Pause Report', 'Turn Off'],
        interactive: buildDailyReportControlsInteractive(summary.config),
      };
    }

    case 'STAFF_PERFORMANCE': {
      sessions.delete(sessionKey);
      const summary = buildExecutiveDailySummary(repo);
      const scorecard = formatTeamScorecardForWhatsApp(summary.staffSla);
      const hasEscalated = summary.staffSla.salesmen.some((s) => s.escalatedCount > 0);
      const needsSweep = scorecard.hasOverdue && !hasEscalated;

      return {
        authorized: true,
        commandType: 'STAFF_PERFORMANCE',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: false,
        quickReplies:
          scorecard.hasOverdue || needsSweep
            ? ['Run 15m SLA sweep', 'How much M-Pesa today?']
            : ['How much M-Pesa today?'],
        replyText: scorecard.text,
        interactive: buildPostActionButtons(
          scorecard.hasOverdue || needsSweep ? { id: 'menu_sla_sweep', title: 'Run SLA Sweep' } : { id: 'menu_pulse', title: "Today's Pulse" },
          { id: 'menu_open_orders', title: 'Open Orders' },
          'Team SLA scorecard'
        ),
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
          `*Marketing Attribution*`,
          topMpesa
            ? `• Top Channel by Actual M-Pesa: ${topMpesa.label} (KES ${topMpesa.actualMpesaCollectedKes.toLocaleString()} · ${topConvPct}% conv.)`
            : '',
          topBook
            ? `• Top Channel by Order Book (incl. RTGS & 14d credit): ${topBook.label} (KES ${topBook.verifiedRevenueKes.toLocaleString()})`
            : '',
          ``,
          ...sorted.map(
            (c) =>
              `• *${c.label}*: *KES ${c.actualMpesaCollectedKes.toLocaleString()}* M-Pesa · KES ${c.verifiedRevenueKes.toLocaleString()} book _(${c.leadsCount} quotes · ${c.paidOrders} paid)_`
          ),
        ]
          .filter((line, i, arr) => line !== '' || (i > 0 && arr[i - 1] !== ''))
          .join('\n'),
        interactive: buildPostActionButtons(
          { id: 'menu_pulse', title: "Today's Pulse" },
          { id: 'menu_team', title: 'Team Scorecard' },
          'Channel attribution'
        ),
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
            replyText: `Order *${ordCode.toUpperCase()}* was not found.`,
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
            `*${order.orderCode}* — ${order.customerName} _(${order.estateOrTown})_`,
            `• Stage: *${order.status.toUpperCase()}*`,
            `• Paid: *KES ${order.depositPaidKes.toLocaleString()}* / KES ${order.totalAgreedKes.toLocaleString()} _(Balance: KES ${balance.toLocaleString()})_`,
            `• Tracker: /track/${order.trackingToken}`,
            order.waybillInfo
              ? `• Cargo Waybill: ${order.waybillInfo.busCompany} · ${order.waybillInfo.plateNumber} _(${order.waybillInfo.waybillCode})_`
              : '• Cargo Waybill: Not dispatched yet',
          ].join('\n'),
          interactive: buildOrderActionButtons(order),
        };
      }

      const orders = repo.listOrders().slice(0, 10);
      return {
        authorized: true,
        commandType: 'ORDER_STATUS',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: false,
        replyText: [
          '*Active Orders Overview*',
          ...orders.slice(0, 6).map(
            (o) =>
              `• *${o.orderCode}* — ${o.customerName} (${o.estateOrTown}) · *${o.status.toUpperCase()}* · Bal *KES ${Math.max(
                0,
                o.totalAgreedKes - o.depositPaidKes
              ).toLocaleString()}*`
          ),
        ].join('\n'),
        interactive:
          orders.length > 0
            ? buildOrdersListInteractive(orders, 'ord_view', 'View Order', 'Active Orders', 'Tap an order for actions')
            : buildPostActionButtons({ id: 'menu_pulse', title: "Today's Pulse" }),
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
        replyText: `*15-Min SLA Sweep Complete*\n• *${sweep.escalatedCount} unclaimed lead(s) auto-reassigned.*${
          sweep.escalatedLeads.length > 0
            ? `\n• Escalated: *${sweep.escalatedLeads.map((l) => l.leadCode).join(', ')}*`
            : '\n• All active client quotes are within SLA.'
        }`,
        interactive: buildPostActionButtons(
          { id: 'menu_team', title: 'Team Scorecard' },
          { id: 'menu_pulse', title: "Today's Pulse" },
          'SLA sweep complete'
        ),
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
            interactive: buildPostActionButtons(
              { id: 'menu_change_price', title: 'Change Another' },
              updated ? { id: `stock_pick:${updated.sku}`, title: 'Check Stock' } : undefined,
              'Price updated live'
            ),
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
          interactive: buildCancelOrMenuInteractive(`Reprice ${fab.sku}`),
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
          interactive: buildPostActionButtons(
            { id: 'menu_change_price', title: 'Change Another' },
            { id: 'menu_low_stock', title: 'Low Stock' },
            'Prices updated live'
          ),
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
        interactive: buildFabricPickerInteractive(topCandidates, 'price_pick', 'Pick Curtain', 'Curtain Prices', 'Tap curtain to reprice'),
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
        const stockState = getFabricLowStockState(fab, rolls, LOW_STOCK_THRESHOLD_METERS);
        const badge = stockState.physicallyLow && stockState.flaggedLow
          ? ` [Under ${LOW_STOCK_THRESHOLD_METERS}m + Flagged Low]`
          : stockState.physicallyLow
            ? ` [Under ${LOW_STOCK_THRESHOLD_METERS}m]`
            : stockState.flaggedLow
              ? ' [Flagged Low]'
              : ' [In Stock]';
        sessions.delete(sessionKey);
        return {
          authorized: true,
          commandType: 'STOCK_CHECK',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: false,
          replyText: `${fab.sku} (${fab.name})${badge}: ${rolls.length} roll(s) · ${totalRem.toFixed(1)}m unreserved · Retail KES ${fab.retailPriceKes.toLocaleString()}/m`,
          interactive: buildPostActionButtons(
            { id: `inv_pick:${fab.sku}`, title: 'Add Rolls' },
            { id: `sale_pick:${fab.sku}`, title: 'Record Sale' },
            `${fab.sku} stock`
          ),
        };
      }

      if (classified.lowStockOnly) {
        const allFabricsEnriched = repo.listFabrics(true);
        const lowSkuRows: Array<{
          sku: string;
          name: string;
          totalFree: number;
          bestLot: string | null;
          bestLotMeters: number;
          rollCount: number;
        }> = [];
        const lowSkuKeys = new Set<string>();
        const flaggedBySku = new Map<string, { sku: string; name: string; freeMeters: number }>();
        const remnantRows: Array<{
          rollCode: string;
          fabricName: string;
          rollFree: number;
          otherMeters: number;
          otherRollCount: number;
          skuTotal: number;
        }> = [];

        for (const f of allFabricsEnriched) {
          const st = getFabricLowStockState(f, f.rolls, LOW_STOCK_THRESHOLD_METERS);
          const key = f.sku.toUpperCase();
          if (st.physicallyLow) {
            if (!lowSkuKeys.has(key)) {
              lowSkuKeys.add(key);
              lowSkuRows.push({
                sku: f.sku,
                name: f.name,
                totalFree: st.totalUnreservedMeters,
                bestLot: st.bestDyeLot,
                bestLotMeters: st.maxDyeLotMeters,
                rollCount: f.rolls.length,
              });
            }
          } else {
            for (const r of st.remnantRolls) {
              const remNum = Math.max(0, r.availableMeters - r.reservedMeters);
              const otherHealthyCount = f.rolls.filter(
                (pr) => pr.id !== r.id && Math.max(0, pr.availableMeters - pr.reservedMeters) > 0
              ).length;
              remnantRows.push({
                rollCode: r.rollCode,
                fabricName: f.name,
                rollFree: remNum,
                otherMeters: Number(Math.max(0, st.totalUnreservedMeters - remNum).toFixed(1)),
                otherRollCount: otherHealthyCount,
                skuTotal: st.totalUnreservedMeters,
              });
            }
            if (st.flaggedLow && !flaggedBySku.has(key)) {
              flaggedBySku.set(key, {
                sku: f.sku,
                name: f.name,
                freeMeters: st.totalUnreservedMeters,
              });
            }
          }
        }

        lowSkuRows.sort((a, b) => a.totalFree - b.totalFree || a.bestLotMeters - b.bestLotMeters);
        const flaggedFabrics = [...flaggedBySku.values()].filter((f) => !lowSkuKeys.has(f.sku.toUpperCase()));
        const lowestHealthy = allFabricsEnriched
          .slice()
          .sort((a, b) => a.totalUnreservedMeters - b.totalUnreservedMeters)[0];

        sessions.delete(sessionKey);
        const parts: string[] = [];
        if (lowSkuRows.length > 0) {
          parts.push(
            `*Low Stock Items (<${LOW_STOCK_THRESHOLD_METERS}m in best dye lot — Reorder Needed)*\n${lowSkuRows
              .map(
                (item) =>
                  `• *${item.sku}* — ${item.name}: *${item.totalFree.toFixed(1)}m total left* _(best lot ${item.bestLot ?? 'N/A'}: ${item.bestLotMeters.toFixed(1)}m across ${item.rollCount} roll${item.rollCount === 1 ? '' : 's'})_`
              )
              .join('\n')}`
          );
        }
        if (flaggedFabrics.length > 0) {
          parts.push(
            `*Flagged Low (Manual)*\n${flaggedFabrics
              .map((f) => `• *${f.sku}* — ${f.name}: *${f.freeMeters.toFixed(1)}m available* _(marked low manually)_`)
              .join('\n')}`
          );
        }
        if (remnantRows.length > 0) {
          parts.push(
            `*End-of-Roll Remnants (Cut First — SKU Still In Stock)*\n${remnantRows
              .map(
                (r) =>
                  `• *${r.rollCode}* — ${r.fabricName}: *${r.rollFree.toFixed(1)}m on this bolt* _(${r.otherMeters.toFixed(1)}m left on ${r.otherRollCount} other roll${r.otherRollCount === 1 ? '' : 's'} · ${r.skuTotal.toFixed(1)}m SKU total)_`
              )
              .join('\n')}`
          );
        }

        const hasTrueLow = lowSkuRows.length > 0 || flaggedFabrics.length > 0;
        const header = hasTrueLow
          ? `*Low Stock Alert* — ${lowSkuRows.length} item(s) under ${LOW_STOCK_THRESHOLD_METERS}m${
              flaggedFabrics.length > 0 ? ` · ${flaggedFabrics.length} SKU flagged manually` : ''
            }`
          : `*Stock Healthy — No Urgent Reorders Needed*\n• All *${allFabricsEnriched.length}* items have healthy stock (≥${LOW_STOCK_THRESHOLD_METERS}m available in a single dye lot).${
              lowestHealthy
                ? ` Lowest overall is *${lowestHealthy.sku}* (${lowestHealthy.name}) at *${lowestHealthy.totalUnreservedMeters.toFixed(1)}m*.`
                : ''
            }`;

        return {
          authorized: true,
          commandType: 'STOCK_CHECK',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: false,
          replyText: parts.length === 0 ? header : `${header}\n\n${parts.join('\n\n')}`,
          interactive: buildPostActionButtons(
            { id: 'menu_add_rolls', title: 'Add Rolls' },
            { id: 'menu_record_sale', title: 'Record Sale' },
            'Stock actions'
          ),
        };
      }

      // Natural query by material/color ("How many meters of velvet curtains do we have left?") or general overview
      const query = classified.fabricQuery?.toLowerCase() ?? extractFabricQueryKeyword(text);
      const dedupBySku = new Map<string, ReturnType<typeof repo.listFabrics>[number]>();
      for (const f of repo.listFabrics(true)) {
        const key = f.sku.toUpperCase();
        if (!dedupBySku.has(key)) dedupBySku.set(key, f);
      }
      const allEnriched = [...dedupBySku.values()];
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
          query ? `*Live Stock: "${query}" curtains*` : '*Live Atelier Stock Summary*',
          ...listToShow.map((f, i) => {
            const st = getFabricLowStockState(f, f.rolls, LOW_STOCK_THRESHOLD_METERS);
            const tag = st.physicallyLow
              ? ` _[Under ${LOW_STOCK_THRESHOLD_METERS}m]_`
              : st.flaggedLow
                ? ' _[Flagged Low]_'
                : '';
            return `${i + 1}. *${f.sku}* — ${f.name}: *${f.totalUnreservedMeters.toFixed(1)}m available* (${f.rolls.length} roll${f.rolls.length === 1 ? '' : 's'})${tag}`;
          }),
          '_Reply with a number (e.g. "1") to inspect roll-by-roll dye lots._',
        ].join('\n'),
        interactive: buildFabricPickerInteractive(listToShow, 'stock_pick', 'Inspect Rolls', 'Live Stock', 'Tap curtain for dye-lot rolls'),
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
            interactive: buildOrderActionButtons(updated),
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
        interactive: activeOrders.length > 0
          ? buildOrdersListInteractive(activeOrders, 'disp_pick', 'Pick Order', 'Active Orders', 'Tap order to dispatch')
          : buildCancelOrMenuInteractive('No open orders'),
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
          interactive:
            openOrders.length > 0
              ? buildOrdersListInteractive(openOrders, 'prog_pick', 'Select Order', 'Open Orders', 'Tap order to change stage')
              : buildPostActionButtons({ id: 'menu_open_orders', title: 'All Orders' }),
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
      order.lifecycleStage = toLifecycleStage(nextStage);
      let stockNote = '';
      const nextStageStr: string = nextStage;
      if (nextStageStr === 'cancelled') {
        const released = await releaseOrderStockReservationAtomic(order.id, 'WhatsApp Admin Cancel', text.slice(0, 120), repo);
        if (released.releasedMeters > 0) {
          stockNote = ` · Released ${released.releasedMeters}m back to free stock`;
        }
      } else if (['cutting', 'tailoring', 'qc_ready', 'dispatched', 'installed'].includes(nextStageStr)) {
        const settled = await settleOrderStockDeductionAtomic(order.id, 'WhatsApp Admin Progress', repo);
        if (settled.deductedMeters > 0) {
          stockNote = ` · Permanently deducted ${settled.deductedMeters}m from rolls`;
        }
      }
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
        replyText: `Updated ${order.orderCode} to ${stageLabels[nextStage]}${photoUrl ? ' with photo attached' : ''}${stockNote}. Live tracker: /track/${order.trackingToken}`,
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
        const lead = repo.getLeadByCode(qtCode);
        const stockRes = lead
          ? await reserveStockForConvertedOrder(res.order, lead, 'WhatsApp MARK_PAID', repo)
          : { reserved: [], shortages: [] };
        const stockLine =
          stockRes.reserved.length > 0
            ? ` · Reserved: ${stockRes.reserved.map((r) => `${r.meters}m ${r.fabricSku}`).join(', ')}`
            : stockRes.shortages.length > 0
              ? ` · Stock warning: ${stockRes.shortages.map((s) => `${s.fabricSku} short (${s.metersNeeded}m needed)`).join(', ')}`
              : '';
        return {
          authorized: true,
          commandType: 'MARK_PAID',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: false,
          replyText: `Payment recorded! ${qtCode.toUpperCase()} converted to ${res.order.orderCode} (Paid KES ${res.order.depositPaidKes.toLocaleString()} / ${res.order.totalAgreedKes.toLocaleString()})${stockLine}. Tracker: ${res.trackingUrl}`,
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
        const paidReceipt = receiptRef || `${method.toUpperCase()}-${Date.now().toString().slice(-6)}`;
        repo.getRawState().mpesaTransactions.unshift({
          id: `mp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          shopId: repo.getShop().id,
          orderId: order.id,
          leadId: order.leadId,
          mpesaReceipt: paidReceipt,
          phone: order.customerPhone,
          amountKes: paidNow,
          purpose: order.orderType === 'wholesale' ? 'b2b_invoice' : 'deposit',
          status: 'completed',
          createdAt: nowIso,
        });
        repo.addOrderPayment({
          id: `op-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          orderId: order.id,
          amountKes: paidNow,
          method: method === 'cash' ? 'CASH_DRAWER' : method === 'rtgs' ? 'RTGS' : 'MPESA',
          purpose: order.orderType === 'wholesale' ? 'b2b_invoice' : 'deposit',
          reference: paidReceipt,
          payerPhone: order.customerPhone,
          recordedBy: 'WhatsApp Admin',
          createdAt: nowIso,
        });
        if (order.depositPaidKes > 0 && resolveOrderLifecycleStage(order) === 'QUOTED') {
          order.lifecycleStage = 'DEPOSIT_PAID';
        }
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
          interactive: buildOrderActionButtons(order),
        };
      }

      const unpaidOrders = repo
        .listOrders()
        .filter((o) => o.status !== 'cancelled' && o.totalAgreedKes > o.depositPaidKes)
        .slice(0, 10);
      return {
        authorized: true,
        commandType: 'MARK_PAID',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: false,
        replyText: 'Please include the quote or order code and amount (e.g. "paid #QT-4091 25000" or "paid #ORD-8821 15000").',
        interactive:
          unpaidOrders.length > 0
            ? buildOrdersListInteractive(unpaidOrders, 'pay_pick', 'Pick Order', 'Balance Due Orders', 'Tap order to record payment')
            : buildPostActionButtons({ id: 'menu_open_orders', title: 'Open Orders' }),
      };
    }

    case 'GENERAL_INQUIRY': {
      sessions.delete(sessionKey);
      const isFaultSim = input.simulateFault === 'timeout' || input.simulateFault === 'malformed_json';
      const inquiry = await runExecutiveInquiry(text, {
        repo,
        timeoutMs: input.timeoutMs ?? 12000,
        llmOverride: isFaultSim
          ? async () => {
              throw new Error(`Simulated ${input.simulateFault}`);
            }
          : undefined,
      });
      return {
        authorized: true,
        commandType: 'GENERAL_INQUIRY',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: false,
        quickReplies: inquiry.followUps.slice(0, 3),
        replyText: inquiry.answer,
        interactive: buildPostActionButtons(
          { id: 'menu_pulse', title: "Today's Pulse" },
          { id: 'menu_low_stock', title: 'Low Stock' },
          'Quick actions'
        ),
      };
    }

    case 'ADD_INVENTORY_ROLLS': {
      const parsedRolls = parseAddRollsDetails(text);
      const rollCount = classified.rollCount ?? parsedRolls.rollCount ?? null;
      const metersPerRoll = classified.metersPerRoll ?? parsedRolls.metersPerRoll ?? null;
      const dyeLot = classified.dyeLot ?? parsedRolls.dyeLot ?? null;
      const skuToFind = classified.sku ?? parsedRolls.sku ?? null;

      const matched = skuToFind
        ? repo.listFabrics(true).filter((f) => f.sku.toUpperCase() === skuToFind.toUpperCase())
        : findExistingFabricsFromText(text, repo);

      if (skuToFind && matched.length === 0) {
        sessions.set(sessionKey, {
          activeIntent: 'ADD_INVENTORY_ROLLS',
          addRollsStep: 'choose_mode',
          pendingAddRolls: { rollCount, metersPerRoll, dyeLot },
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: true,
          quickReplies: ['1', '2', 'cancel'],
          replyText: [
            `SKU *${skuToFind.toUpperCase()}* was not found in your catalog.`,
            ``,
            formatInventoryModeMenu(),
          ].join('\n'),
          interactive: buildInventoryModeInteractive(),
        };
      }

      // Case 1: Single matching existing curtain + roll count -> MANDATORY CONFIRM-BEFORE-WRITE preview!
      if (matched.length === 1 && rollCount) {
        const fab = matched[0];
        const fabStdM = getFabricStandardRollMeters(fab, fab.rolls);
        const reparsed = parseAddRollsDetails(text, fabStdM);
        const effectiveRollCount = reparsed.rollCount ?? rollCount;
        const effectiveMetersPerRoll = reparsed.metersPerRoll ?? metersPerRoll;
        const finalMeters = effectiveMetersPerRoll ?? fabStdM;
        sessions.set(sessionKey, {
          activeIntent: 'ADD_INVENTORY_ROLLS',
          addRollsStep: 'confirm',
          targetFabricId: fab.id,
          pendingAddRolls: { fabricId: fab.id, rollCount: effectiveRollCount, metersPerRoll: effectiveMetersPerRoll, dyeLot },
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: true,
          quickReplies: ['confirm', 'change qty', 'cancel'],
          replyText: formatConfirmAddRollsCard(fab, effectiveRollCount, finalMeters, effectiveMetersPerRoll === null, dyeLot, repo),
          buttons: ['Confirm & Save', 'Change Qty', 'Cancel'],
          interactive: buildConfirmAddRollsInteractive(),
        };
      }

      // Case 2: Single matching existing curtain, roll count missing -> ask quantity
      if (matched.length === 1 && !rollCount) {
        const fab = matched[0];
        const fabStdM = getFabricStandardRollMeters(fab, fab.rolls);
        sessions.set(sessionKey, {
          activeIntent: 'ADD_INVENTORY_ROLLS',
          addRollsStep: 'choose_qty',
          targetFabricId: fab.id,
          pendingAddRolls: { fabricId: fab.id, metersPerRoll, dyeLot },
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: true,
          quickReplies: ['3 rolls', '5 rolls', 'cancel'],
          replyText: [
            `Selected *${fab.sku} — ${fab.name}* _(${fab.totalUnreservedMeters.toFixed(1)}m in stock · ${formatRollBreakdown(fab.rolls, fabStdM)})_.`,
            `How many new rolls arrived? _(Std ${fabStdM}m/roll — e.g. *"3 rolls"*, *"3 rolls ${fabStdM}m"*, or *"${fabStdM * 3}m"*.)_`,
          ].join('\n'),
          interactive: buildRollsQuickQtyButtons(fab.sku, fabStdM),
        };
      }

      // Case 3: Roll count known or multiple name matches -> native Meta list picker!
      if (rollCount || matched.length > 1 || /\bexisting\b/i.test(lower)) {
        const list = (matched.length > 0 ? matched : repo.listFabrics(true)).slice(0, 10);
        sessions.set(sessionKey, {
          activeIntent: 'ADD_INVENTORY_ROLLS',
          addRollsStep: 'choose_fabric',
          candidateFabricIds: list.map((f) => f.id),
          pendingAddRolls: { rollCount, metersPerRoll, dyeLot },
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_INVENTORY_ROLLS',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: true,
          quickReplies: list.length > 0 ? [rollCount ? '1' : '1, 3 rolls', `${list[0].sku} 3 rolls`, 'cancel'] : ['cancel'],
          replyText: formatExistingCurtainsPickerPrompt(list, rollCount),
          interactive: buildCurtainsListInteractive(list),
        };
      }

      // Case 4: Generic "add stock" / "add inventory" / "add rolls" -> native Meta 3-button menu!
      sessions.set(sessionKey, {
        activeIntent: 'ADD_INVENTORY_ROLLS',
        addRollsStep: 'choose_mode',
        updatedAt: new Date().toISOString(),
      });
      return {
        authorized: true,
        commandType: 'ADD_INVENTORY_ROLLS',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: true,
        quickReplies: ['1', '2', 'cancel'],
        replyText: formatInventoryModeMenu(),
        interactive: buildInventoryModeInteractive(),
      };
    }

    case 'RECORD_SALE': {
      const parsed = parseManualSaleDetails(text);
      const rollCode = parsed.rollCode;
      const skuLookup = rollCode ? rollCode.replace(/-R\d+$/i, '') : parsed.sku ?? classified.sku ?? null;
      const matched = skuLookup
        ? repo.listFabrics(true).filter((f) => f.sku.toUpperCase() === skuLookup.toUpperCase())
        : findExistingFabricsFromText(text, repo);

      if (matched.length !== 1) {
        return {
          authorized: true,
          commandType: 'RECORD_SALE',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: false,
          replyText:
            matched.length > 1
              ? `Multiple curtains match: ${matched.slice(0, 5).map((f) => `*${f.sku}* (${f.name})`).join(', ')}. Include the exact SKU — e.g. *"sold 12m ${matched[0].sku} cash"*.`
              : 'Include the curtain SKU and meters/rolls sold — e.g. *"sold 12m TRK-104 cash"* or *"sold 1 roll BLK-201 mpesa"*.',
        };
      }

      const fab = matched[0];
      const fabStdM = getFabricStandardRollMeters(fab, fab.rolls);
      const metersSold = parsed.metersSold ?? classified.metersPerRoll ?? (classified.rollCount ? classified.rollCount * fabStdM : null);
      if (!metersSold || metersSold <= 0) {
        sessions.set(sessionKey, {
          activeIntent: 'RECORD_SALE',
          saleStep: 'choose_qty',
          pendingSale: {
            fabricId: fab.id,
            rollCode,
            metersSold: 0,
            paymentMethod: parsed.paymentMethod,
          },
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'RECORD_SALE',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: true,
          quickReplies: ['6m', '12m', '1 roll', 'cancel'],
          replyText: `How many meters or rolls were sold from *${fab.sku} — ${fab.name}*? _(e.g. *"12m"* or *"1 roll"*.)_`,
        };
      }

      // Check free stock availability before even prompting confirm
      const freeOnTarget = rollCode
        ? Math.max(
            0,
            (fab.rolls.find((r) => r.rollCode.toUpperCase() === rollCode.toUpperCase())?.availableMeters ?? 0) -
              (fab.rolls.find((r) => r.rollCode.toUpperCase() === rollCode.toUpperCase())?.reservedMeters ?? 0)
          )
        : fab.totalUnreservedMeters;
      if (freeOnTarget < metersSold) {
        return {
          authorized: true,
          commandType: 'RECORD_SALE',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: false,
          replyText: `Cannot deduct *${metersSold}m* from *${rollCode ?? fab.sku}*: only *${freeOnTarget.toFixed(1)}m free* (reserved order stock is protected).`,
        };
      }

      sessions.set(sessionKey, {
        activeIntent: 'RECORD_SALE',
        saleStep: 'confirm',
        pendingSale: {
          fabricId: fab.id,
          rollCode,
          metersSold,
          paymentMethod: parsed.paymentMethod,
          note: text.slice(0, 140),
        },
        updatedAt: new Date().toISOString(),
      });
      return {
        authorized: true,
        commandType: 'RECORD_SALE',
        intentStage,
        intentConfidence: classified.confidence,
        awaitingFollowUp: true,
        quickReplies: ['confirm', 'change qty', 'cancel'],
        replyText: formatConfirmSaleCard(fab, metersSold, rollCode, parsed.paymentMethod, repo),
        buttons: ['Confirm Deduction', 'Change Qty', 'Cancel'],
        interactive: buildConfirmSaleInteractive(),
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
          'add stock',
          'How much velvet stock do we have left?',
          'How much M-Pesa today?',
        ],
        replyText: formatHelpText(),
        interactive: buildMainMenuInteractive(),
      };
    }

    case 'ADD_PRODUCT':
    default: {
      if (
        !hasImages &&
        /^(?:i\s+want\s+to\s+|please\s+)?(?:add|create)\s+(?:a\s+)?(?:brand[- ]?new|new)\s+(?:curtain|fabric|product)\s*[!?.]*$/i.test(
          lower
        )
      ) {
        sessions.set(sessionKey, {
          activeIntent: 'ADD_PRODUCT',
          newProductStep: 'collect_details',
          pendingDraftText: '',
          updatedAt: new Date().toISOString(),
        });
        return {
          authorized: true,
          commandType: 'ADD_PRODUCT',
          intentStage,
          intentConfidence: classified.confidence,
          awaitingFollowUp: true,
          quickReplies: ['cancel'],
          replyText: formatNewCurtainGuide(),
          interactive: {
            kind: 'buttons',
            footer: 'Send photo + details',
            buttons: [{ id: 'inv_cancel', title: 'Cancel' }],
          },
        };
      }

      return buildNewProductPreviewOrDuplicateReply({
        combinedText: text,
        images: input.images,
        repo,
        sessions,
        sessionKey,
        intentStage,
        intentConfidence: classified.confidence,
        llmOverride: input.catalogLlmOverride,
        timeoutMs: input.timeoutMs,
        simulateFault: input.simulateFault ?? 'none',
      });
    }
  }
}
