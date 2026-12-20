import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { db, SHOP_ID, type AtelierRepository } from '../db/repository.ts';
import type { Fabric, FabricCategory, InstallationGalleryItem } from '../db/types.ts';
import { recordAiTelemetry } from '../telemetry.ts';

export const ParsedCatalogSchema = z.object({
  sku: z.string().min(3).max(24),
  name: z.string().min(3).max(120),
  category: z.enum(['main_curtain', 'sheer', 'blackout_lining', 'blinds']),
  origin: z.string().min(2).max(40),
  rollWidthCm: z.union([z.literal(140), z.literal(280), z.literal(300)]),
  blackoutRating: z.number().int().min(0).max(100),
  retailPriceKes: z.number().int().positive().nullable().optional().transform((v) => v ?? null),
  wholesaleBaseKes: z.number().int().positive().nullable().optional().transform((v) => v ?? null),
  rollCount: z.number().int().positive().nullable().optional().transform((v) => v ?? null),
  totalMeters: z.number().positive().nullable().optional(),
  hasInstallationExamples: z.boolean().optional(),
  confidenceScore: z.number().min(0).max(1),
});

export type ParsedCatalog = z.infer<typeof ParsedCatalogSchema>;

export interface UploadedWhatsAppMedia {
  name: string;
  dataUrl?: string;
  roleHint?: 'product' | 'installation';
}

export interface CatalogIngestTrace {
  rawTranscript: string;
  stageUsed: 'llm_gemini' | 'deterministic_regex_fallback';
  latencyMs: number;
  timeoutTriggered: boolean;
  llmError?: string;
  parsed: ParsedCatalog;
  autoPublishEligible: boolean;
  savedFabric: Fabric | null;
  savedInstallation: InstallationGalleryItem | null;
  rollsCreated: number;
  attachedImagesCount: number;
  whatsappConfirmationCard: {
    title: string;
    body: string;
    buttons: ['Publish Now', 'Edit Price', 'Cancel'];
    statusLabel: 'AUTO_PUBLISHED' | 'DRAFT_NEEDS_CONFIRMATION' | 'BLOCKED_MISSING_PRICE';
  };
}

export type LlmClientOverride = (transcript: string, signal: AbortSignal) => Promise<string>;

const SWAHILI_NUMBERS: Record<string, number> = {
  moja: 1,
  mbili: 2,
  tatu: 3,
  nne: 4,
  tano: 5,
  sita: 6,
  saba: 7,
  nane: 8,
  tisa: 9,
  kumi: 10,
  ishirini: 20,
  thelathini: 30,
  arobaini: 40,
  hamsini: 50,
  sitini: 60,
  sabini: 70,
  themanini: 80,
  tisini: 90,
};

function parseSwahiliNumberPhrase(fragment: string): number | null {
  const lower = fragment.toLowerCase().trim();
  const numericDirect = lower.match(/\b(\d[\d,]{0,6})\b/);
  if (numericDirect) return parseInt(numericDirect[1].replace(/,/g, ''), 10);

  let total = 0;
  let matched = false;

  const elfuMatch = lower.match(/elfu\s+([a-z]+)/);
  if (elfuMatch) {
    const mult = SWAHILI_NUMBERS[elfuMatch[1]] ?? 1;
    total += mult * 1000;
    matched = true;
  }

  const miaMatch = lower.match(/mia\s+([a-z]+)/);
  if (miaMatch) {
    const mult = SWAHILI_NUMBERS[miaMatch[1]] ?? 1;
    total += mult * 100;
    matched = true;
  }

  if (!matched) {
    for (const [word, val] of Object.entries(SWAHILI_NUMBERS)) {
      if (new RegExp(`\\b${word}\\b`).test(lower)) {
        total += val;
        matched = true;
      }
    }
  }

  return matched && total > 0 ? total : null;
}

export function deterministicRegexParse(transcript: string): ParsedCatalog {
  const text = transcript.trim();
  const lower = text.toLowerCase();

  // SKU: e.g. TRK-205, BLK-201, SHR-401, LIN-140
  const skuMatch = text.match(/\b([A-Z]{2,4}-\d{2,4})\b/i);

  // Category detection
  let category: FabricCategory = 'main_curtain';
  if (/\b(sheer|voile|lace|transparent)\b/i.test(lower)) category = 'sheer';
  else if (/\b(lining|backing|thermal)\b/i.test(lower)) category = 'blackout_lining';
  else if (/\b(blind|zebra|roller)\b/i.test(lower)) category = 'blinds';

  // Origin
  const origin = /\bbelgi(?:um|an)\b/i.test(lower)
    ? 'Belgium'
    : /\bkorean?\b/i.test(lower)
      ? 'Korea'
      : /\bdubai\b/i.test(lower)
        ? 'Dubai'
        : /\bchina|guangzhou\b/i.test(lower)
          ? 'Guangzhou'
          : 'Turkey';

  const skuPrefix =
    category === 'sheer' ? 'SHR' : category === 'blackout_lining' ? 'LNR' : category === 'blinds' ? 'BLD' : 'TRK';
  const sku = skuMatch ? skuMatch[1].toUpperCase() : `${skuPrefix}-${Math.floor(400 + Math.random() * 500)}`;

  // Roll width
  let rollWidthCm: 140 | 280 | 300 = 280;
  if (/\b140\s*cm?\b/i.test(lower) || /\bnarrow\b/i.test(lower)) rollWidthCm = 140;
  else if (/\b300\s*cm?\b/i.test(lower)) rollWidthCm = 300;

  // Blackout rating
  let blackoutRating = category === 'sheer' ? 20 : /\bvelvet\b/i.test(lower) ? 96 : 85;
  const boMatch = text.match(/(\d{1,3})\s*%?\s*(?:blackout|dimout|bo)\b/i) || text.match(/blackout\s*(\d{1,3})\s*%?/i);
  if (boMatch) {
    blackoutRating = Math.min(100, Math.max(0, parseInt(boMatch[1], 10)));
  }

  // Detect Installation Examples phrase ("installation example pics", "installed photo", "client house pic")
  const hasInstallationExamples = /\b(install(ation|ed)?|example\s+pics?|client\s+house|finished\s+look|showroom\s+pic)\b/i.test(
    lower
  );

  // Total meters variation: e.g. "1800metres", "1800 meters", "1,800m", "1800 mita"
  // Distinguish carefully from "1800/m" or "1800 per meter" (which is PRICE per meter!)
  let totalMeters: number | null = null;
  const metersMatch =
    text.match(/\b(\d[\d,]{0,5})\s*(?:metres|meters|mita)\b/i) || text.match(/\b(\d[\d,]{0,5})\s*m\b(?!\s*\/)/i);
  if (metersMatch) {
    const val = parseInt(metersMatch[1].replace(/,/g, ''), 10);
    if (val >= 15) {
      totalMeters = val;
    }
  }

  // Retail Price variations:
  // 1) Explicit "retail / bei / kes / shs" keyword
  // 2) Price-per-meter syntax: "1800/m", "1800 per meter", "1800 per metre", "@ 1800", "kes 1800"
  let retailPriceKes: number | null = null;
  const retailSegment = text.match(
    /(?:retail|bei|kes|shs?|price)\s*[:=@]?\s*([a-z0-9,\s]{1,28}?)(?=[,|.]|\bwholesale\b|\brolls?\b|\bblackout\b|$)/i
  );
  if (retailSegment) {
    retailPriceKes = parseSwahiliNumberPhrase(retailSegment[1]);
  }
  if (!retailPriceKes) {
    const perMeterMatch = text.match(
      /(?:@|kes|shs?)?\s*(\d[\d,]{2,4})\s*(?:\/\s*m\b|per\s*(?:meter|metre|m)\b|a\s*meter\b)/i
    );
    if (perMeterMatch) {
      retailPriceKes = parseInt(perMeterMatch[1].replace(/,/g, ''), 10);
    }
  }
  if (!retailPriceKes) {
    const atPriceMatch = text.match(/@\s*(\d[\d,]{2,4})\b/);
    if (atPriceMatch) {
      retailPriceKes = parseInt(atPriceMatch[1].replace(/,/g, ''), 10);
    }
  }

  // Wholesale Price
  let wholesaleBaseKes: number | null = null;
  const wholesaleSegment = text.match(
    /(?:wholesale|jumla|b2b)\s*[:=@]?\s*([a-z0-9,\s]{1,28}?)(?=[,|.]|\bretail\b|\brolls?\b|\bblackout\b|$)/i
  );
  if (wholesaleSegment) {
    wholesaleBaseKes = parseSwahiliNumberPhrase(wholesaleSegment[1]);
  }

  // Roll Count (explicit rolls OR derived from totalMeters / 30m standard Turkish roll)
  let rollCount: number | null = null;
  const rollsBefore = text.match(/\b(\d{1,3})\s*rolls?\b/i);
  const rollsAfter = text.match(
    /\brolls?\s*[:=]?\s*([a-z0-9\s]{1,18}?)(?=[,|.]|\bblackout\b|\bretail\b|\bwholesale\b|$)/i
  );
  if (rollsBefore) {
    rollCount = parseInt(rollsBefore[1], 10);
  } else if (rollsAfter) {
    rollCount = parseSwahiliNumberPhrase(rollsAfter[1]);
  } else if (totalMeters && totalMeters >= 15) {
    rollCount = Math.max(1, Math.round(totalMeters / 30));
  }

  // Name extraction
  let name = 'Turkish Atelier Drape';
  const pipeParts = text
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  if (pipeParts.length >= 2 && !/^(retail|wholesale|rolls|\d)/i.test(pipeParts[1])) {
    name = pipeParts[1];
  } else {
    const colorMatches = text.match(
      /\b(turkish|sultan|bursa|ottoman|royal|velvet|linen|silk|voile|blackout|curtains?|drapes?|chenille|olive|emerald|beige|charcoal|espresso|champagne|ivory|sand|navy|gold)\b/gi
    );
    if (colorMatches && colorMatches.length > 0) {
      const uniqueWords = Array.from(
        new Set(colorMatches.map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()))
      );
      name = uniqueWords.slice(0, 4).join(' ');
    }
  }

  // Compute deterministic confidence
  const isCleanStructured = text.includes('|') && Boolean(skuMatch) && retailPriceKes !== null && rollCount !== null;
  let confidenceScore = 0.55;
  if (skuMatch) confidenceScore += 0.12;
  if (retailPriceKes !== null) confidenceScore += 0.15;
  if (wholesaleBaseKes !== null) confidenceScore += 0.06;
  if (rollCount !== null) confidenceScore += 0.06;
  if (isCleanStructured) confidenceScore = Math.max(confidenceScore, 0.93);

  if (!isCleanStructured && confidenceScore >= 0.85) {
    confidenceScore = 0.82;
  }

  return {
    sku,
    name,
    category,
    origin,
    rollWidthCm,
    blackoutRating,
    retailPriceKes,
    wholesaleBaseKes,
    rollCount,
    totalMeters,
    hasInstallationExamples,
    confidenceScore: Number(Math.min(0.99, confidenceScore).toFixed(2)),
  };
}

async function callGeminiWithTimeout(transcript: string, signal: AbortSignal): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('NO_GEMINI_KEY');
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const interactionPromise = ai.interactions.create({
    model: 'gemini-4-hydrogen',
    system_instruction:
      'Extract curtain fabric catalog metadata from Eastleigh Nairobi merchant WhatsApp text or voice notes (English, Swahili, Sheng). Note: "1800metres" without "/m" means total stock meters (convert to 30m rolls); "1800/m" or "kes 1800" means retailPriceKes. Detect if installation example photos are mentioned. Return strict JSON only. Never invent retailPriceKes.',
    input: transcript,
    store: false,
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          sku: { type: 'string' },
          name: { type: 'string' },
          category: { type: 'string', enum: ['main_curtain', 'sheer', 'blackout_lining', 'blinds'] },
          origin: { type: 'string' },
          rollWidthCm: { type: 'integer', enum: [140, 280, 300] },
          blackoutRating: { type: 'integer' },
          retailPriceKes: { type: 'integer' },
          wholesaleBaseKes: { type: 'integer' },
          rollCount: { type: 'integer' },
          totalMeters: { type: 'number' },
          hasInstallationExamples: { type: 'boolean' },
          confidenceScore: { type: 'number' },
        },
        required: ['sku', 'name', 'category', 'origin', 'rollWidthCm', 'blackoutRating', 'confidenceScore'],
      },
    },
  });

  const abortPromise = new Promise<never>((_, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  });

  const startedAt = Date.now();
  try {
    const interaction = await Promise.race([interactionPromise, abortPromise]);
    recordAiTelemetry({
      feature: 'catalog_parser',
      model: 'gemini-4-hydrogen',
      latencyMs: Date.now() - startedAt,
      fallbackUsed: false,
      ok: true,
    });
    return interaction.output_text?.trim() || '';
  } catch (err) {
    recordAiTelemetry({
      feature: 'catalog_parser',
      model: 'gemini-4-hydrogen',
      latencyMs: Date.now() - startedAt,
      fallbackUsed: true,
      ok: false,
      errorSummary: (err as Error)?.message,
    });
    throw err;
  }
}

export async function ingestWhatsAppCatalogMessage(
  rawTranscript: string,
  options?: {
    repo?: AtelierRepository;
    llmOverride?: LlmClientOverride;
    timeoutMs?: number;
    simulateFault?: 'none' | 'timeout' | 'malformed_json';
    images?: UploadedWhatsAppMedia[];
  }
): Promise<CatalogIngestTrace> {
  const repo = options?.repo ?? db;
  const timeoutMs = options?.timeoutMs ?? 4000;
  const start = Date.now();
  const images = options?.images ?? [];

  let parsed: ParsedCatalog | null = null;
  let stageUsed: 'llm_gemini' | 'deterministic_regex_fallback' = 'deterministic_regex_fallback';
  let timeoutTriggered = false;
  let llmError: string | undefined;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let rawJsonText = '';
    if (options?.simulateFault === 'timeout') {
      await new Promise((_, reject) => {
        const t = setTimeout(() => reject(new DOMException('Aborted after 4000ms', 'AbortError')), Math.min(timeoutMs, 30));
        controller.signal.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    } else if (options?.simulateFault === 'malformed_json') {
      rawJsonText = '<<<BROKEN_NON_JSON_OUTPUT>>> {sku: ???';
    } else if (options?.llmOverride) {
      rawJsonText = await options.llmOverride(rawTranscript, controller.signal);
    } else if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY') {
      rawJsonText = await callGeminiWithTimeout(rawTranscript, controller.signal);
    }

    if (rawJsonText) {
      const jsonObj = JSON.parse(rawJsonText);
      const validated = ParsedCatalogSchema.safeParse(jsonObj);
      if (validated.success) {
        parsed = validated.data;
        stageUsed = 'llm_gemini';
      } else {
        llmError = 'Zod schema validation failed on LLM output';
      }
    }
  } catch (err) {
    const errObj = err as Error;
    if (errObj?.name === 'AbortError' || /abort|timeout/i.test(errObj?.message ?? '')) {
      timeoutTriggered = true;
      llmError = `LLM hard timeout (${timeoutMs}ms) — switched to deterministic regex fallback`;
    } else if (errObj?.message !== 'NO_GEMINI_KEY') {
      llmError = errObj?.message || 'Malformed LLM response';
    }
  } finally {
    clearTimeout(timer);
  }

  if (!parsed) {
    parsed = deterministicRegexParse(rawTranscript);
    stageUsed = 'deterministic_regex_fallback';
  }

  const missingPrice = !parsed.retailPriceKes || parsed.retailPriceKes <= 0;
  const autoPublishEligible = !missingPrice && parsed.rollCount !== null && parsed.confidenceScore >= 0.85;

  let savedFabric: Fabric | null = null;
  let savedInstallation: InstallationGalleryItem | null = null;
  let rollsCreated = 0;

  const swatchPalette: Record<string, [string, string]> = {
    emerald: ['#1F4938', '#122E23'],
    olive: ['#6F735B', '#505440'],
    beige: ['#C8B9A6', '#A79680'],
    charcoal: ['#27292C', '#151618'],
  };
  const matchedHue = Object.entries(swatchPalette).find(
    ([key]) => parsed!.name.toLowerCase().includes(key) || rawTranscript.toLowerCase().includes(key)
  );

  // Split multi-image uploads: photo #1 -> Product swatch; photo #2+ -> Installation examples when mentioned or >=2 pics
  const productPhoto = images.find((i) => i.roleHint === 'product')?.dataUrl ?? images[0]?.dataUrl;
  const installPhotos =
    images.filter((i) => i.roleHint === 'installation').length > 0
      ? images.filter((i) => i.roleHint === 'installation').map((i) => i.dataUrl).filter((u): u is string => Boolean(u))
      : parsed.hasInstallationExamples && images.length >= 2
        ? images.slice(1).map((i) => i.dataUrl).filter((u): u is string => Boolean(u))
        : [];

  if (!missingPrice) {
    const retailKes = parsed.retailPriceKes!;
    const wholesaleBase = parsed.wholesaleBaseKes ?? Math.round((retailKes * 0.58) / 10) * 10;
    const newFabric: Fabric = {
      id: `fab-${parsed.sku.toLowerCase()}-${Date.now()}`,
      shopId: SHOP_ID,
      sku: parsed.sku,
      name: parsed.name,
      category: parsed.category,
      origin: parsed.origin,
      rollWidthCm: parsed.rollWidthCm,
      blackoutRating: parsed.blackoutRating,
      retailPriceKes: retailKes,
      wholesaleTiers: {
        tier1_1_4: wholesaleBase,
        tier2_5_14: Math.round((wholesaleBase * 0.92) / 10) * 10,
        tier3_15_plus: Math.round((wholesaleBase * 0.85) / 10) * 10,
      },
      media: {
        swatchHex: matchedHue ? matchedHue[1][0] : '#4F473E',
        secondaryHex: matchedHue ? matchedHue[1][1] : '#2F2A24',
        textureKind: parsed.category === 'sheer' ? 'sheer' : parsed.category === 'blinds' ? 'blinds' : 'velvet',
        styleTag: `${parsed.origin} ${parsed.rollWidthCm}cm Arrival`,
        torchTestNote: `${parsed.blackoutRating}% blackout verified via Eastleigh WhatsApp bot.`,
        lightPassPercent: Math.max(0, 100 - parsed.blackoutRating),
        uploadedPhotoUrl: productPhoto,
        installationPhotoUrls: installPhotos,
      },
      estateTags: ['Eastleigh', 'Kilimani'],
      isPublished: autoPublishEligible,
      isNewArrival: true,
      createdAt: new Date().toISOString(),
    };

    const res = repo.addOrUpdateFabric(newFabric, parsed.rollCount ?? 10, 30);
    savedFabric = res.fabric;
    rollsCreated = res.rollsCreated;

    // If installation example photos were attached, auto-create a shoppable hotspot card in Lookbook!
    if (parsed.hasInstallationExamples || installPhotos.length > 0) {
      const lookItem: InstallationGalleryItem = {
        id: `gal-wa-${Date.now()}`,
        shopId: SHOP_ID,
        title: `${newFabric.name} — Client Installation`,
        estate: 'Kilimani',
        propertyType: 'WhatsApp Verified Look',
        windowCount: 4,
        turnaroundHours: 48,
        palettePrimary: newFabric.media.swatchHex,
        paletteSecondary: '#F3EFE6',
        paletteAccent: '#B8925A',
        uploadedImageUrl: installPhotos[0] ?? productPhoto,
        hotspots: [
          {
            id: `hs-wa-${Date.now()}`,
            xPercent: 32,
            yPercent: 46,
            label: newFabric.name,
            fabricId: newFabric.id,
            fabricSku: newFabric.sku,
            pricePerM: newFabric.retailPriceKes,
            fullness: 2.5,
            pleatStyle: 'ripple_wave',
            includeSheer: true,
          },
        ],
        createdAt: new Date().toISOString(),
      };
      repo.getRawState().installationGallery.unshift(lookItem);
      savedInstallation = lookItem;
    }
  }

  const statusLabel = missingPrice
    ? 'BLOCKED_MISSING_PRICE'
    : autoPublishEligible
      ? 'AUTO_PUBLISHED'
      : 'DRAFT_NEEDS_CONFIRMATION';

  const metersSummary = parsed.totalMeters ? `${parsed.totalMeters}m (~${parsed.rollCount ?? '?'} rolls)` : `${parsed.rollCount ?? '?'} rolls`;
  const installNote =
    parsed.hasInstallationExamples || installPhotos.length > 0
      ? ` + ${Math.max(1, installPhotos.length)} installation example photo routed to Lookbook`
      : '';

  return {
    rawTranscript,
    stageUsed,
    latencyMs: Date.now() - start,
    timeoutTriggered,
    llmError,
    parsed,
    autoPublishEligible,
    savedFabric,
    savedInstallation,
    rollsCreated,
    attachedImagesCount: images.length,
    whatsappConfirmationCard: {
      title: missingPrice
        ? `Draft Blocked — Missing KES/m Price (${parsed.sku})`
        : autoPublishEligible
          ? `Published Live: ${parsed.sku} — ${parsed.name}`
          : `Confirm New Arrival Draft (${parsed.sku})`,
      body: missingPrice
        ? `Detected ${parsed.name} (${metersSummary}${installNote}${
            images.length ? `, ${images.length} photo(s) staged` : ''
          }). Could not verify retail KES/meter price — reply with price (e.g. "retail 1850") to save & publish.`
        : `${parsed.name} · ${parsed.rollWidthCm}cm ${parsed.origin} · Retail KES ${parsed.retailPriceKes?.toLocaleString()}/m · ${metersSummary} · ${parsed.blackoutRating}% Blackout${installNote} (Confidence ${(parsed.confidenceScore * 100).toFixed(0)}%).`,
      buttons: ['Publish Now', 'Edit Price', 'Cancel'],
      statusLabel,
    },
  };
}
