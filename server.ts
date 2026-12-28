import 'dotenv/config';
import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import { dbSql, isSqlConfigured } from './src/db/index.ts';
import {
  claimWebhookIdempotencyKey,
  deleteFabricFromSql,
  ensureHydratedFromSql,
  getHeroImageUrlFromSql,
  insertMpesaTxSql,
  insertOrderPaymentSql,
  loadWebhookEventsSql,
  loadWhatsappWabaIdSql,
  persistFullStateToSql,
  saveWebhookEventsSql,
  saveWhatsappWabaIdSql,
  scheduleSqlPersist,
  setHeroImageUrlInSql,
  upsertShopSettingsSql,
  upsertSingleFabricSql,
  upsertSingleLeadSql,
  upsertSingleOrderSql,
  type WebhookEventRecord,
} from './src/db/persistence.ts';
import { mediaAssets } from './src/db/schema.ts';
import {
  addOrApproveStaffEmail,
  getOrCreateStaffUser,
  listAllStaffUsers,
  revokeStaffAccess,
} from './src/db/users.ts';
import {
  changeExecutivePassword,
  claimInitialExecutivePassword,
  extractBearerToken,
  getAuthStatus,
  getClientRateLimitKey,
  issueDealerSessionToken,
  issueExecutiveSessionToken,
  issueOrderTrackerToken,
  requireExecutiveAuth,
  verifyDealerSessionToken,
  verifyExecutivePasscode,
  verifyExecutiveSessionToken,
  verifyOrderTrackerPhoneLast4,
  verifyOrderTrackerToken,
} from './src/lib/admin-auth.ts';
import { ingestWhatsAppCatalogMessage } from './src/lib/ai/catalog-parser.ts';
import { runExecutiveInquiry } from './src/lib/ai/executive-inquiry.ts';
import { handleWhatsAppAdminMessage } from './src/lib/ai/whatsapp-admin-router.ts';
import { calculateRoomQuote, type WindowSpecInput } from './src/lib/curtain-math.ts';
import {
  buildExecutiveDailySummary,
  checkAndRunScheduledDailySummaryAsync,
  dispatchDailySummaryToWhatsAppAsync,
  startDailySummaryScheduler,
} from './src/lib/daily-summary.ts';
import { buildComprehensiveAnalyticsBundle } from './src/lib/reporting/analytics-engine.ts';
import {
  computeMerchantMetrics,
  computePaymentAndFundiSummary,
  computeRepAttribution,
  getFabricLowStockState,
  getLeadMidpointKes,
  getLeadPeriodLabel,
  isLeadCalledStatus,
  isLeadClosedStatus,
  isLeadInPeriod,
  isLeadNeedingReply,
  isLeadOverdue,
  isLeadVisitBookedStatus,
  isOpenQuoteLead,
  isRollLowStock,
  LOW_STOCK_THRESHOLD_METERS,
  normalizeLeadPeriod,
} from './src/lib/metrics.ts';
import { db } from './src/lib/db/repository.ts';
import { adminAuth } from './src/lib/firebase-admin.ts';
import {
  recordManualSaleAtomic,
  releaseOrderStockReservationAtomic,
  reserveFabricMetersAtomic,
  settleOrderStockDeductionAtomic,
} from './src/lib/inventory.ts';
import { getDarajaConfig, queryDarajaStkLive } from './src/lib/integrations/daraja-client.ts';
import {
  downloadWhatsAppMediaAsDataUrl,
  getAllowedAdminWhatsAppPhones,
  isEnvAllowlistedAdminPhone,
  isMetaWhatsAppConfigured,
  sendSmsLive,
  sendWhatsAppMessageLive,
} from './src/lib/integrations/whatsapp-client.ts';
import {
  buildDailyOwnerPulseDigest,
  computeMarketingAttribution,
  convertLeadToOrder,
  createLeadWithRouting,
  reserveStockForConvertedOrder,
  runSlaSweep,
} from './src/lib/leads.ts';
import { logError, requestLoggerMiddleware } from './src/lib/logger.ts';
import {
  buildOptimizedCloudinaryUrl,
  getCloudinaryStatus,
  uploadImageToCloudinary,
  validateSafeHttpsImageUrl,
} from './src/lib/media/cloudinary.ts';
import {
  assessPhotoQuality,
  buildCloudinaryPublicId,
  buildFabricPhotoAltText,
  PHOTO_SLOT_SPECS,
  removeFabricPhotoAsset,
  upsertFabricPhotoAsset,
} from './src/lib/media/photo-standards.ts';
import type { FabricPhotoAsset, PhotoRole } from './src/lib/db/types.ts';
import {
  initiateStkPushAsync,
  processC2bPaybill,
  processDarajaCallback,
  queryStkStatus,
  reconcilePendingStkPayments,
} from './src/lib/mpesa.ts';
import {
  formatExternalFundiSpecSheet,
  getDispatchGuardStatus,
  isOwnerRole,
  resolveFulfillmentType,
  resolveOrderLifecycleStage,
  summarizeOrderPayments,
  toLegacyOrderStatus,
  toLifecycleStage,
} from './src/lib/order-lifecycle.ts';
import { normalizeEastAfricaPhone, PhoneValidationError } from './src/lib/phone.ts';
import { listAiTelemetry } from './src/lib/telemetry.ts';
import {
  advanceOrderMilestone,
  attachCargoWaybill,
  createWholesaleDealer,
  isSandboxOtpAllowed,
  issueDealerOtp,
  listWholesaleDealersSummary,
  overrideWholesaleOrderPrice,
  setWholesaleDealerPassword,
  submitWholesaleRfq,
  updateWholesaleDealer,
  verifyDealerOtp,
  verifyDealerPassword,
} from './src/lib/wholesale.ts';
import {
  requireCronSecret,
  requireStaffRole,
  securityHeadersMiddleware,
  tryVerifyStaffBearer,
  verifyMetaWebhookSignature,
  type AuthenticatedRequest,
} from './src/middleware/auth.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type RawBodyRequest = Request & { rawBody?: Buffer };

let fallbackHeroImageUrl: string | null = null;

// --- Shared Zod Validation Schemas ---
const fabricCategorySchema = z.enum(['main_curtain', 'sheer', 'blackout_lining', 'blinds']);
const rollWidthSchema = z.union([z.literal(140), z.literal(280), z.literal(300)]);
const wholesaleTiersSchema = z.object({
  tier1_1_4: z.coerce.number().finite().min(100).optional(),
  tier2_5_14: z.coerce.number().finite().min(100).optional(),
  tier3_15_plus: z.coerce.number().finite().min(100).optional(),
});
const createFabricSchema = z.object({
  name: z.string().trim().min(1, 'Curtain name and SKU are required.').max(120),
  sku: z.string().trim().min(1, 'Curtain name and SKU are required.').max(40),
  retailPriceKes: z.coerce.number().finite().min(100, 'Enter a valid retail price (minimum KES 100/m).'),
  wholesalePriceKes: z.coerce.number().finite().min(100).optional(),
  wholesaleTiers: wholesaleTiersSchema.optional(),
  rollWidthCm: z.coerce.number().optional(),
  rollLengthM: z.coerce.number().finite().min(5).max(200).optional(),
  rollCount: z.coerce.number().finite().min(1).max(50).optional(),
  category: z.string().optional(),
  origin: z.string().trim().max(60).optional(),
  blackoutRating: z.coerce.number().finite().min(0).max(100).optional(),
  styleTag: z.string().trim().max(60).optional(),
  swatchHex: z.string().trim().optional(),
  photoUrl: z.string().trim().optional(),
  isPublished: z.boolean().optional(),
});
const patchFabricSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  retailPriceKes: z.coerce.number().finite().min(100, 'Retail price must be at least KES 100/m.').optional(),
  wholesalePriceKes: z.coerce.number().finite().min(100, 'Wholesale price must be at least KES 100/m.').optional(),
  wholesaleTiers: wholesaleTiersSchema.optional(),
  rollWidthCm: z.coerce.number().optional(),
  rollLengthM: z.coerce.number().finite().min(5, 'Roll length must be between 5m and 200m.').max(200, 'Roll length must be between 5m and 200m.').optional(),
  isPublished: z.boolean().optional(),
});
const stockToggleSchema = z.object({
  status: z.enum(['low', 'in_stock']).optional(),
});
const patchMetersSchema = z.object({
  rollId: z.string().trim().min(1).optional(),
  availableMeters: z.coerce.number().finite().min(0).max(500),
});
const markPaidSchema = z.object({
  amountKes: z.coerce.number().finite().positive('Enter a valid KES payment amount.'),
  method: z.enum(['mpesa', 'cash', 'rtgs']).optional(),
  receiptRef: z.string().trim().max(64).optional(),
});
const manualConvertSchema = z.object({
  leadId: z.string().trim().optional(),
  leadCode: z.string().trim().optional(),
  depositPaidKes: z.coerce.number().finite().min(0, 'Enter a valid deposit amount (0 or higher).').default(0),
  totalAgreedKes: z.union([z.literal(''), z.coerce.number().finite().positive('Enter a valid total order amount.')]).optional(),
  paymentMethod: z.enum(['mpesa', 'cash', 'rtgs']).optional(),
  receiptRef: z.string().trim().max(64).optional(),
});
const orderStatusEnum = z.enum([
  'visit_booked',
  'measured',
  'cutting',
  'tailoring',
  'qc_ready',
  'dispatched',
  'installed',
  'cancelled',
]);
const orderDetailsSchema = z.object({
  status: orderStatusEnum.optional(),
  measuredSummary: z.string().max(600).optional(),
  deliveryNote: z.string().max(400).optional(),
  photoUrl: z.string().max(1000).optional(),
});
const shopSettingsSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  mpesaShortcode: z.string().trim().min(1).max(32).optional(),
  whatsappOfficialNumber: z.string().trim().min(1).max(32).optional(),
  visitFeeKes: z.coerce.number().finite().min(0, 'Home visit fee must be between KES 0 and KES 20,000.').max(20000, 'Home visit fee must be between KES 0 and KES 20,000.').optional(),
  adminWhatsappPhones: z.union([z.array(z.string()), z.string()]).optional(),
  featureFlags: z
    .object({
      enableStaffDesk: z.boolean().optional(),
      enableStaffLeadLogging: z.boolean().optional(),
      enableDarajaStk: z.boolean().optional(),
      enableFundiWorkbench: z.boolean().optional(),
      enableWholesaleCredit: z.boolean().optional(),
      enableWhatsappAdminBot: z.boolean().optional(),
      enableExecutiveVault: z.boolean().optional(),
    })
    .optional(),
});
const addStaffSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.'),
  fullName: z.string().trim().max(80).optional(),
  role: z.enum(['owner', 'rep', 'staff', 'fundi']).optional(),
});

const leadStatusPatchSchema = z.object({
  status: z.enum(['new', 'contacted', 'visit_booked', 'converted', 'lost', 'needs_followup', 'called', 'booked']),
  nextActionAt: z.string().trim().max(64).optional().nullable(),
  lostReason: z.string().trim().max(160).optional().nullable(),
});

const lifecycleStageEnum = z.enum([
  'QUOTED',
  'DEPOSIT_PAID',
  'AT_FUNDI',
  'QC_CHECK',
  'READY_FOR_BALANCE',
  'DISPATCHED',
  'COMPLETED',
]);

const orderLifecyclePatchSchema = z.object({
  lifecycleStage: lifecycleStageEnum.optional(),
  fulfillmentType: z.enum(['CUSTOM_SEWN', 'FABRIC_ONLY']).optional(),
  qcReworkFlag: z.boolean().optional(),
  qcReworkNote: z.string().trim().max(400).optional(),
  externalFundiCost: z.coerce.number().finite().min(0).max(5_000_000).optional(),
  fundiPaidFrom: z.enum(['MPESA', 'CASH_DRAWER', 'PENDING']).optional(),
});

const orderPaymentCreateSchema = z.object({
  amountKes: z.coerce.number().finite().positive('Enter a valid KES payment amount.'),
  method: z.enum(['MPESA', 'CASH_DRAWER', 'RTGS']),
  purpose: z.enum(['visit_fee', 'deposit', 'balance', 'b2b_invoice']).optional(),
  reference: z.string().trim().max(64).optional(),
  payerPhone: z.string().trim().max(32).optional(),
});

const specAmendmentSchema = z.object({
  summary: z.string().trim().min(3, 'Describe the fabric or spec change.').max(400),
  newTotalAgreedKes: z.coerce.number().finite().positive().optional(),
  previousFabricSku: z.string().trim().max(40).optional(),
  newFabricSku: z.string().trim().max(40).optional(),
  measuredSummary: z.string().trim().max(600).optional(),
});

export function createApp() {
  const app = express();
  app.set('trust proxy', true);
  app.use(securityHeadersMiddleware);
  app.use(requestLoggerMiddleware);

  app.use(
    express.json({
      limit: '12mb',
      verify: (req, _res, buf) => {
        (req as RawBodyRequest).rawBody = buf;
      },
    })
  );

  // Strict same-origin / non-wildcard handling for API calls
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && req.path.startsWith('/api/')) {
      res.setHeader('Vary', 'Origin');
    }
    next();
  });

  // Lazy Cloud SQL hydration & debounced write-through persistence for live runtime
  app.use(async (req, res, next) => {
    if (!req.path.startsWith('/api/') || req.path === '/api/health') {
      return next();
    }
    if (isSqlConfigured() && !process.env.VITEST) {
      try {
        await ensureHydratedFromSql(db);
      } catch (err) {
        logError('sql_hydrate_error', err, { path: req.path });
        return res.status(503).json({ error: 'Database is waking up or unavailable. Please retry.' });
      }
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        res.on('finish', () => {
          if (res.statusCode < 400 && !res.locals.skipFullSqlPersist) {
            scheduleSqlPersist(db);
          }
        });
      }
    }
    next();
  });

  // --- Public Health & Storefront ---
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'al-noor-atelier',
      postgresConfigured: isSqlConfigured(),
      cloudinaryConfigured: getCloudinaryStatus().configured,
      whatsappLiveConfigured: isMetaWhatsAppConfigured(),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/storefront', async (_req, res) => {
    const shop = db.getShop();
    const fabrics = db.listFabrics(false);
    const gallery = db.listGallery();
    const sqlHero = await getHeroImageUrlFromSql(shop.id);
    const heroImageUrl = sqlHero ?? fallbackHeroImageUrl;
    const featureFlags = {
      enableDarajaStk: Boolean(shop.featureFlags?.enableDarajaStk),
      enableStaffDesk: Boolean(shop.featureFlags?.enableStaffDesk),
      enableWholesaleCredit: Boolean(shop.featureFlags?.enableWholesaleCredit),
      enableFundiWorkbench: Boolean(shop.featureFlags?.enableFundiWorkbench),
    };
    res.json({
      shop: {
        id: shop.id,
        slug: shop.slug,
        name: shop.name,
        whatsappOfficialNumber: shop.whatsappOfficialNumber,
        mpesaShortcode: shop.mpesaShortcode,
        visitFeeKes: shop.visitFeeKes,
        pricingRules: shop.pricingRules,
        featureFlags,
      },
      featureFlags,
      fabrics,
      gallery,
      heroImageUrl,
    });
  });

  app.get('/api/fabrics', (req, res, next) => {
    const includeUnpublished = req.query.all === 'true';
    if (!includeUnpublished) {
      return res.json({ fabrics: db.listFabrics(false) });
    }
    return requireStaffRole(['owner'])(req, res, () => {
      res.json({ fabrics: db.listFabrics(true) });
    });
  });

  // --- Staff Session Identity Check ---
  app.get('/api/auth/me', requireStaffRole(['owner', 'staff', 'fundi']), (req: AuthenticatedRequest, res) => {
    res.json({
      ok: true,
      user: req.staffUser,
      authSource: req.authSource,
    });
  });

  // --- Protected Catalog & Photo Endpoints ---
  app.post('/api/fabrics/:id/publish', requireStaffRole(['owner']), (req, res) => {
    const { retailPriceKes } = req.body ?? {};
    const fab = db.publishFabric(req.params.id, retailPriceKes ? Number(retailPriceKes) : undefined);
    if (!fab) return res.status(404).json({ error: 'Fabric not found' });
    res.json({ ok: true, fabric: fab });
  });

  app.post('/api/fabrics', requireStaffRole(['owner']), async (req, res) => {
    const parsed = createFabricSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid fabric payload.' });
    }
    const body = parsed.data;
    const name = body.name;
    const rawSku = body.sku.toUpperCase();
    const retailPriceKes = Math.round(body.retailPriceKes);
    const wholesaleBase = Math.round(body.wholesalePriceKes ?? body.wholesaleTiers?.tier1_1_4 ?? retailPriceKes * 0.65);
    const rollWidthRaw = Number(body.rollWidthCm ?? 280);
    const rollWidthCm: 140 | 280 | 300 = rollWidthSchema.safeParse(rollWidthRaw).success
      ? (rollWidthRaw as 140 | 280 | 300)
      : 280;
    const rollLengthM = Math.max(5, Math.min(200, body.rollLengthM ?? 30));
    const rollCount = Math.max(1, Math.min(50, Math.round(body.rollCount ?? 5)));
    const categoryParsed = fabricCategorySchema.safeParse(body.category ?? 'main_curtain');
    const category = categoryParsed.success ? categoryParsed.data : 'main_curtain';

    if (db.getFabricBySku(rawSku)) {
      return res.status(409).json({ error: `A fabric with SKU ${rawSku} already exists.` });
    }

    const safeWholesale = Math.max(100, Math.min(retailPriceKes, wholesaleBase));
    const explicitTiers = body.wholesaleTiers;
    const tier1 = Math.max(100, Math.round(explicitTiers?.tier1_1_4 ?? safeWholesale));
    const tier2 = Math.max(100, Math.round(explicitTiers?.tier2_5_14 ?? tier1 * 0.94));
    const tier3 = Math.max(100, Math.round(explicitTiers?.tier3_15_plus ?? tier1 * 0.88));

    const id = `fab-${rawSku.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`;
    let safePhotoUrl: string | undefined;
    if (body.photoUrl) {
      const check = validateSafeHttpsImageUrl(body.photoUrl);
      if (!check.ok || !check.url) return res.status(400).json({ error: check.error });
      safePhotoUrl = buildOptimizedCloudinaryUrl(check.url);
    }

    const swatchHex = body.swatchHex && /^#[0-9a-fA-F]{6}$/.test(body.swatchHex) ? body.swatchHex : '#6E6256';
    const fabric = {
      id,
      shopId: db.getShop().id,
      sku: rawSku,
      name,
      category,
      origin: body.origin || 'Turkey',
      rollWidthCm,
      blackoutRating: Math.max(0, Math.min(100, body.blackoutRating ?? 85)),
      retailPriceKes,
      wholesaleTiers: {
        tier1_1_4: tier1,
        tier2_5_14: tier2,
        tier3_15_plus: tier3,
      },
      media: {
        swatchHex,
        secondaryHex: '#463D34',
        textureKind:
          category === 'sheer'
            ? ('sheer' as const)
            : category === 'blinds'
            ? ('blinds' as const)
            : ('velvet' as const),
        styleTag: body.styleTag || 'Shop Addition',
        torchTestNote: 'Added via Fabrics & Prices manager.',
        lightPassPercent: category === 'sheer' ? 75 : 10,
        uploadedPhotoUrl: safePhotoUrl,
      },
      estateTags: ['Kilimani', 'Eastleigh'],
      isPublished: body.isPublished !== false,
      isNewArrival: true,
      standardRollMeters: rollLengthM,
      createdAt: new Date().toISOString(),
    };

    const result = db.addOrUpdateFabric(fabric, rollCount, rollLengthM);
    res.locals.skipFullSqlPersist = true;
    await upsertSingleFabricSql(result.fabric, db.listRolls(result.fabric.id));
    res.status(201).json({
      ok: true,
      fabric: db.listFabrics(true).find((f) => f.id === result.fabric.id) ?? result.fabric,
      rollsCreated: result.rollsCreated,
    });
  });

  app.patch('/api/fabrics/:id', requireStaffRole(['owner']), async (req, res) => {
    const parsed = patchFabricSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid fabric update.' });
    }
    const rawState = db.getRawState();
    const fab = rawState.fabrics.find((f) => f.id === req.params.id);
    if (!fab) return res.status(404).json({ error: 'Fabric not found' });
    const body = parsed.data;

    if (body.name) {
      fab.name = body.name;
    }
    if (body.retailPriceKes !== undefined) {
      fab.retailPriceKes = Math.round(body.retailPriceKes);
    }
    if (body.wholesaleTiers) {
      // Explicit tier editing preserves untouched tiers and never forces 94%/88% recalculation
      fab.wholesaleTiers = {
        tier1_1_4: Math.round(body.wholesaleTiers.tier1_1_4 ?? fab.wholesaleTiers.tier1_1_4),
        tier2_5_14: Math.round(body.wholesaleTiers.tier2_5_14 ?? fab.wholesaleTiers.tier2_5_14),
        tier3_15_plus: Math.round(body.wholesaleTiers.tier3_15_plus ?? fab.wholesaleTiers.tier3_15_plus),
      };
    } else if (body.wholesalePriceKes !== undefined) {
      // Only update tier 1; preserve custom tier2/tier3 pricing
      fab.wholesaleTiers = {
        ...fab.wholesaleTiers,
        tier1_1_4: Math.round(body.wholesalePriceKes),
      };
    }
    if (body.rollWidthCm !== undefined && (body.rollWidthCm === 140 || body.rollWidthCm === 280 || body.rollWidthCm === 300)) {
      fab.rollWidthCm = body.rollWidthCm;
    }
    if (typeof body.isPublished === 'boolean') {
      fab.isPublished = body.isPublished;
    }
    let updatedRolls: typeof rawState.fabricRolls | undefined;
    if (body.rollLengthM !== undefined) {
      const len = body.rollLengthM;
      fab.standardRollMeters = len;
      const fabRolls = rawState.fabricRolls.filter((r) => r.fabricId === fab.id);
      if (fabRolls.length === 0) {
        const created = {
          id: `roll-${fab.sku}-1-${Date.now()}`,
          fabricId: fab.id,
          rollCode: `${fab.sku}-R01`,
          dyeLot: 'LOT-SHOP',
          initialMeters: len,
          availableMeters: len,
          reservedMeters: 0,
          status: 'in_stock' as const,
          updatedAt: new Date().toISOString(),
        };
        rawState.fabricRolls.push(created);
        updatedRolls = [created];
      } else {
        for (const r of fabRolls) {
          const oldInitial = r.initialMeters;
          r.initialMeters = len;
          if (r.reservedMeters === 0 && r.availableMeters === oldInitial) {
            r.availableMeters = len;
          }
          r.updatedAt = new Date().toISOString();
        }
        updatedRolls = fabRolls;
      }
    }

    res.locals.skipFullSqlPersist = true;
    await upsertSingleFabricSql(fab, updatedRolls);
    res.json({
      ok: true,
      fabric: db.listFabrics(true).find((f) => f.id === fab.id) ?? fab,
    });
  });

  app.patch('/api/fabrics/:id/stock-toggle', requireStaffRole(['owner']), async (req, res) => {
    const parsed = stockToggleSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid stock status.' });
    }
    const rawState = db.getRawState();
    const fab = rawState.fabrics.find((f) => f.id === req.params.id);
    if (!fab) return res.status(404).json({ error: 'Fabric not found' });
    const fabRolls = rawState.fabricRolls.filter((r) => r.fabricId === fab.id);
    const stockState = getFabricLowStockState(fab, fabRolls, LOW_STOCK_THRESHOLD_METERS);
    const physicallyLow = stockState.physicallyLow;
    const nextStatus = parsed.data.status ?? (fab.lowStockManual ? 'in_stock' : physicallyLow ? 'in_stock' : 'low');

    // Non-destructive manual low-stock flag: never overwrite real warehouse availableMeters
    fab.lowStockManual = nextStatus === 'low';
    res.locals.skipFullSqlPersist = true;
    await upsertSingleFabricSql(fab);

    res.json({
      ok: true,
      status: fab.lowStockManual || physicallyLow ? 'low' : 'in_stock',
      lowStockManual: fab.lowStockManual,
      physicallyLow,
      fabric: db.listFabrics(true).find((f) => f.id === fab.id) ?? fab,
    });
  });

  app.patch('/api/fabrics/:id/meters', requireStaffRole(['owner']), async (req: AuthenticatedRequest, res) => {
    const parsed = patchMetersSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter valid roll meters (0–500).' });
    }
    const rawState = db.getRawState();
    const fab = rawState.fabrics.find((f) => f.id === req.params.id);
    if (!fab) return res.status(404).json({ error: 'Fabric not found' });
    const fabRolls = rawState.fabricRolls.filter((r) => r.fabricId === fab.id);
    const targetRoll = parsed.data.rollId
      ? fabRolls.find((r) => r.id === parsed.data.rollId)
      : fabRolls[0];
    if (!targetRoll) return res.status(404).json({ error: 'Roll not found for this fabric.' });
    const prevAvailable = targetRoll.availableMeters;
    const nextAvailable = Number(parsed.data.availableMeters.toFixed(1));
    const delta = Number((nextAvailable - prevAvailable).toFixed(2));
    targetRoll.availableMeters = nextAvailable;
    const unreserved = Number((targetRoll.availableMeters - targetRoll.reservedMeters).toFixed(1));
    targetRoll.status = unreserved <= 0 ? 'depleted' : unreserved < LOW_STOCK_THRESHOLD_METERS ? 'low' : 'in_stock';
    targetRoll.updatedAt = new Date().toISOString();

    if (delta !== 0) {
      db.recordStockMovement({
        fabricId: fab.id,
        fabricSku: fab.sku,
        rollId: targetRoll.id,
        rollCode: targetRoll.rollCode,
        dyeLot: targetRoll.dyeLot,
        type: 'stocktake_adjust',
        availableDelta: delta,
        reservedDelta: 0,
        referenceType: 'admin_portal',
        referenceCode: targetRoll.rollCode,
        actor: req.staffUser?.fullName || req.staffUser?.email || 'Owner Admin',
        note: `Stocktake edit: ${prevAvailable.toFixed(1)}m → ${nextAvailable.toFixed(1)}m`,
        createdAt: targetRoll.updatedAt,
      });
    }

    const fabState = getFabricLowStockState(fab, fabRolls, LOW_STOCK_THRESHOLD_METERS);
    const fabRollIds = new Set(fabRolls.map((r) => r.id));

    // Keep Insights & Receipts Low Stock Alerts strictly synchronized with SKU-level shortages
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

    res.locals.skipFullSqlPersist = true;
    await upsertSingleFabricSql(fab, [targetRoll]);
    res.json({
      ok: true,
      roll: targetRoll,
      physicallyLow: fabState.physicallyLow,
      rollRemnant: isRollLowStock(targetRoll, LOW_STOCK_THRESHOLD_METERS) && !fabState.physicallyLow,
      lowStockManual: Boolean(fab.lowStockManual),
      fabric: db.listFabrics(true).find((f) => f.id === fab.id) ?? fab,
    });
  });

  app.post('/api/fabrics/:id/manual-sale', requireStaffRole(['owner', 'rep', 'staff']), async (req: AuthenticatedRequest, res) => {
    const meters = Number(req.body?.metersSold);
    const rollCode = req.body?.rollCode ? String(req.body.rollCode).trim() : undefined;
    const preferredRollId = req.body?.rollId ? String(req.body.rollId).trim() : undefined;
    const paymentMethodRaw = String(req.body?.paymentMethod ?? 'cash').toLowerCase();
    const paymentMethod =
      paymentMethodRaw === 'mpesa' || paymentMethodRaw === 'rtgs' || paymentMethodRaw === 'other'
        ? paymentMethodRaw
        : 'cash';
    const note = req.body?.note ? String(req.body.note).trim().slice(0, 200) : undefined;
    const referenceCode = req.body?.referenceCode ? String(req.body.referenceCode).trim().slice(0, 64) : undefined;

    const result = await recordManualSaleAtomic(
      {
        fabricIdOrSku: req.params.id,
        metersSold: meters,
        preferredRollId,
        rollCode,
        paymentMethod,
        referenceType: 'admin_portal',
        referenceCode,
        actor: req.staffUser?.fullName || req.staffUser?.email || 'Counter Staff',
        note,
      },
      db
    );
    if (!result.ok) {
      const status = result.code === 'NOT_FOUND' ? 404 : result.code === 'INSUFFICIENT_DYELOT_STOCK' ? 409 : 400;
      return res.status(status).json({ error: result.message, code: result.code, availableMaxMeters: result.availableMaxMeters });
    }
    const touchedIds = new Set(result.allocations.map((a) => a.rollId));
    const touchedRolls = db.listRolls(result.fabric.id).filter((r) => touchedIds.has(r.id));
    res.locals.skipFullSqlPersist = true;
    await upsertSingleFabricSql(result.fabric, touchedRolls);
    res.status(201).json({
      ...result,
      fabric: db.listFabrics(true).find((f) => f.id === result.fabric.id) ?? result.fabric,
    });
  });

  app.get('/api/inventory/movements', requireStaffRole(['owner', 'rep', 'staff']), (req, res) => {
    const fabricId = req.query.fabricId ? String(req.query.fabricId) : undefined;
    const fabricSku = req.query.sku ? String(req.query.sku) : undefined;
    const type = req.query.type ? (String(req.query.type) as any) : undefined;
    const limit = req.query.limit ? Number(req.query.limit) : 100;
    res.json({
      ok: true,
      movements: db.listStockMovements({ fabricId, fabricSku, type, limit }),
    });
  });

  app.patch('/api/fabrics/:id/photo', requireStaffRole(['owner']), async (req, res) => {
    const rawState = db.getRawState();
    const fab = rawState.fabrics.find((f) => f.id === req.params.id);
    if (!fab) return res.status(404).json({ error: 'Fabric not found' });
    const rawUrl = String(req.body?.photoUrl ?? '').trim();
    if (!rawUrl) {
      fab.media.uploadedPhotoUrl = undefined;
      res.locals.skipFullSqlPersist = true;
      await upsertSingleFabricSql(fab);
      return res.json({ ok: true, fabric: fab });
    }
    const check = validateSafeHttpsImageUrl(rawUrl);
    if (!check.ok || !check.url) return res.status(400).json({ error: check.error });
    const optimized = buildOptimizedCloudinaryUrl(check.url);
    fab.media.uploadedPhotoUrl = optimized;
    res.locals.skipFullSqlPersist = true;
    await upsertSingleFabricSql(fab);
    res.json({ ok: true, fabric: fab, photoUrl: optimized });
  });

  app.delete('/api/fabrics/:id', requireStaffRole(['owner']), async (req, res) => {
    const result = db.deleteFabric(req.params.id);
    if (!result.ok) {
      return res.status(result.code === 'NOT_FOUND' ? 404 : 409).json({ error: result.error });
    }
    res.locals.skipFullSqlPersist = true;
    await deleteFabricFromSql(req.params.id);
    res.json({ ok: true, id: req.params.id, sku: result.fabric.sku });
  });

  app.patch('/api/gallery/:id/photo', requireStaffRole(['owner']), (req, res) => {
    const rawState = db.getRawState();
    const item = rawState.installationGallery.find((g) => g.id === req.params.id);
    if (!item) return res.status(404).json({ error: 'Lookbook item not found' });
    const rawUrl = String(req.body?.photoUrl ?? '').trim();
    if (!rawUrl) {
      item.uploadedImageUrl = undefined;
      return res.json({ ok: true, item });
    }
    const check = validateSafeHttpsImageUrl(rawUrl);
    if (!check.ok || !check.url) return res.status(400).json({ error: check.error });
    const optimized = buildOptimizedCloudinaryUrl(check.url);
    item.uploadedImageUrl = optimized;
    res.json({ ok: true, item, photoUrl: optimized });
  });

  app.patch('/api/storefront/hero-image', requireStaffRole(['owner']), async (req, res) => {
    const rawUrl = String(req.body?.heroImageUrl ?? '').trim();
    if (!rawUrl) {
      fallbackHeroImageUrl = null;
      await setHeroImageUrlInSql(db.getShop().id, null);
      return res.json({ ok: true, heroImageUrl: null });
    }
    const check = validateSafeHttpsImageUrl(rawUrl);
    if (!check.ok || !check.url) return res.status(400).json({ error: check.error });
    const optimized = buildOptimizedCloudinaryUrl(check.url);
    fallbackHeroImageUrl = optimized;
    await setHeroImageUrlInSql(db.getShop().id, optimized);
    res.json({ ok: true, heroImageUrl: optimized });
  });

  // --- Cloudinary Real Image Upload Pipeline ---
  app.get('/api/media/status', requireStaffRole(['owner', 'staff', 'fundi']), (_req, res) => {
    res.json(getCloudinaryStatus());
  });

  app.get('/api/media', requireStaffRole(['owner', 'staff']), async (_req, res) => {
    if (!isSqlConfigured()) return res.json({ assets: [] });
    try {
      const rows = await dbSql.select().from(mediaAssets).limit(100);
      res.json({ assets: rows });
    } catch (err) {
      logError('media_list_error', err);
      res.status(500).json({ error: 'Could not load uploaded media.' });
    }
  });

  app.post('/api/media/upload', requireStaffRole(['owner', 'staff', 'fundi']), async (req: AuthenticatedRequest, res) => {
    const { dataUrl, folder, targetType, targetId, externalUrl, role, altText, width: clientWidth, height: clientHeight } = req.body ?? {};
    const normalizedTargetType = String(targetType || 'general').trim().toLowerCase();
    if (
      (normalizedTargetType === 'hero' || normalizedTargetType === 'fabric' || normalizedTargetType === 'lookbook') &&
      req.staffUser?.role !== 'owner'
    ) {
      return res.status(403).json({
        error: 'Only the shop owner can upload or replace storefront hero, fabric, or lookbook photos.',
      });
    }

    const validRoles = new Set<PhotoRole>(['hero', 'macro', 'light_test', 'installation']);
    const requestedRole: PhotoRole =
      typeof role === 'string' && validRoles.has(role as PhotoRole)
        ? (role as PhotoRole)
        : normalizedTargetType === 'lookbook'
          ? 'installation'
          : 'hero';

    const rawState = db.getRawState();
    const targetFabric =
      normalizedTargetType === 'fabric' && typeof targetId === 'string'
        ? rawState.fabrics.find((f) => f.id === targetId)
        : undefined;

    let finalProvider = 'cloudinary';
    let finalPublicId: string | null = null;
    let finalUrl = '';
    let finalOptimizedUrl = '';
    let finalMime = 'image/jpeg';
    let finalBytes = 0;
    let finalWidth: number | undefined = typeof clientWidth === 'number' && clientWidth > 0 ? clientWidth : undefined;
    let finalHeight: number | undefined = typeof clientHeight === 'number' && clientHeight > 0 ? clientHeight : undefined;

    if (typeof externalUrl === 'string' && externalUrl.trim()) {
      const check = validateSafeHttpsImageUrl(externalUrl);
      if (!check.ok || !check.url) {
        return res.status(400).json({ error: check.error });
      }
      finalProvider = 'external_url';
      finalUrl = check.url;
      finalOptimizedUrl = buildOptimizedCloudinaryUrl(check.url);
    } else if (typeof dataUrl === 'string' && dataUrl.trim()) {
      const seq = targetFabric ? (targetFabric.media.installationPhotoUrls?.length ?? 0) + 1 : 1;
      const structuredFolder = targetFabric
        ? `fabrics/${targetFabric.sku.replace(/[^A-Za-z0-9_-]/g, '')}`
        : typeof folder === 'string'
          ? folder
          : String(targetType || 'general');
      const structuredHint = targetFabric
        ? buildCloudinaryPublicId(targetFabric.sku, requestedRole, seq)
        : typeof targetId === 'string'
          ? targetId
          : undefined;
      const uploaded = await uploadImageToCloudinary({
        dataUrl,
        folder: structuredFolder,
        publicIdHint: structuredHint,
      });
      if (!uploaded.ok) {
        return res.status(uploaded.status).json({ error: uploaded.error });
      }
      finalPublicId = uploaded.publicId;
      finalUrl = uploaded.url;
      finalOptimizedUrl = uploaded.optimizedUrl;
      finalMime = uploaded.mimeType;
      finalBytes = uploaded.sizeBytes;
      if (uploaded.width) finalWidth = uploaded.width;
      if (uploaded.height) finalHeight = uploaded.height;
    } else {
      return res.status(400).json({ error: 'Provide either a photo file (dataUrl) or an external https:// URL.' });
    }

    const quality = assessPhotoQuality({
      width: finalWidth,
      height: finalHeight,
      role: requestedRole,
      sizeBytes: finalBytes || undefined,
    });

    const assetId = `med-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    if (isSqlConfigured()) {
      try {
        await dbSql.insert(mediaAssets).values({
          id: assetId,
          provider: finalProvider,
          publicId: finalPublicId,
          url: finalUrl,
          optimizedUrl: finalOptimizedUrl,
          folder: String(folder || targetType || 'general'),
          targetType: String(targetType || 'general'),
          targetId: typeof targetId === 'string' ? targetId : null,
          mimeType: finalMime,
          sizeBytes: finalBytes,
          uploadedByUid: req.staffUser?.uid ?? null,
        });
      } catch (err) {
        logError('media_db_insert_error', err);
      }
    }

    // Optional immediate attachment to Fabric / Lookbook / Hero
    let savedPhotoAsset: FabricPhotoAsset | null = null;
    if (targetFabric) {
      savedPhotoAsset = {
        id: assetId,
        role: requestedRole,
        url: finalOptimizedUrl,
        altText:
          typeof altText === 'string' && altText.trim()
            ? altText.trim().slice(0, 180)
            : buildFabricPhotoAltText(targetFabric, requestedRole),
        width: finalWidth,
        height: finalHeight,
        uploadedVia: finalProvider === 'external_url' ? 'external' : 'admin',
        qualityWarnings: quality.warnings.length > 0 ? quality.warnings : undefined,
        uploadedAt: new Date().toISOString(),
      };
      targetFabric.media = upsertFabricPhotoAsset(targetFabric.media, savedPhotoAsset);
      res.locals.skipFullSqlPersist = true;
      await upsertSingleFabricSql(targetFabric, db.listRolls(targetFabric.id));
    } else if (targetType === 'lookbook' && typeof targetId === 'string') {
      const gal = rawState.installationGallery.find((g) => g.id === targetId);
      if (gal) gal.uploadedImageUrl = finalOptimizedUrl;
    } else if (targetType === 'hero') {
      fallbackHeroImageUrl = finalOptimizedUrl;
      await setHeroImageUrlInSql(db.getShop().id, finalOptimizedUrl);
    }

    res.status(201).json({
      ok: true,
      asset: {
        id: assetId,
        provider: finalProvider,
        url: finalUrl,
        optimizedUrl: finalOptimizedUrl,
        targetType: targetType || 'general',
        targetId: targetId || null,
        role: requestedRole,
        slotLabel: PHOTO_SLOT_SPECS[requestedRole].shortLabel,
        width: finalWidth,
        height: finalHeight,
      },
      photoAsset: savedPhotoAsset,
      qualityWarnings: quality.warnings,
      media: targetFabric?.media ?? null,
    });
  });

  app.delete('/api/fabrics/:id/photos', requireStaffRole(['owner']), async (req, res) => {
    const fab = db.getFabricById(req.params.id);
    if (!fab) return res.status(404).json({ error: 'Fabric not found.' });
    const assetIdOrUrl = String(req.body?.assetId || req.body?.url || req.query.assetId || '').trim();
    if (!assetIdOrUrl) {
      return res.status(400).json({ error: 'Provide assetId or url to remove.' });
    }
    fab.media = removeFabricPhotoAsset(fab.media, assetIdOrUrl);
    res.locals.skipFullSqlPersist = true;
    await upsertSingleFabricSql(fab, db.listRolls(fab.id));
    res.json({ ok: true, media: fab.media });
  });

  // --- Public Customer Lead Submission ---
  app.post('/api/leads', async (req, res) => {
    try {
      const result = await createLeadWithRouting(req.body);
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof PhoneValidationError) {
        return res.status(400).json({ error: err.message });
      }
      logError('lead_create_error', err);
      res.status(500).json({ error: 'Could not save quote. Please retry.' });
    }
  });

  // --- Protected Staff / Owner Lead Routes ---
  app.get('/api/leads', requireStaffRole(['owner', 'rep', 'staff']), (_req, res) => {
    res.json({ leads: db.listLeads(), users: db.listUsers() });
  });

  app.patch('/api/leads/:id/claim', requireStaffRole(['owner', 'rep', 'staff']), (req: AuthenticatedRequest, res) => {
    const lead = db.getLeadById(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    lead.status = 'contacted';
    lead.claimedAt = lead.claimedAt ?? new Date().toISOString();
    if (!lead.ownerId && req.staffUser?.fullName) {
      lead.ownerId = req.staffUser.fullName;
    }
    res.json({ ok: true, lead });
  });

  app.patch('/api/leads/:id/takeover', requireStaffRole(['owner', 'rep', 'staff']), async (req: AuthenticatedRequest, res) => {
    const lead = db.getLeadById(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    const nextOwner = String(req.body?.ownerId ?? req.staffUser?.fullName ?? req.staffUser?.email ?? 'Rep').trim();
    lead.ownerId = nextOwner;
    lead.assignedTo = nextOwner;
    lead.claimedAt = lead.claimedAt ?? new Date().toISOString();
    if (lead.status === 'new' || lead.status === 'needs_followup') {
      lead.status = 'contacted';
    }
    res.locals.skipFullSqlPersist = true;
    await upsertSingleLeadSql(lead);
    res.json({ ok: true, lead });
  });

  app.patch('/api/leads/:id/reassign', requireStaffRole(['owner']), (req, res) => {
    const lead = db.getLeadById(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    const { userId } = req.body ?? {};
    const user = db.getUserById(userId);
    if (!user) return res.status(404).json({ error: 'Target staff not found' });
    lead.assignedTo = user.id;
    lead.ownerId = user.id;
    res.json({ ok: true, lead, assignedToName: user.fullName });
  });

  app.post('/api/leads/sla-sweep', requireStaffRole(['owner', 'rep', 'staff']), (req, res) => {
    const forceBusinessHours = req.body?.forceBusinessHours ?? true;
    const sweep = runSlaSweep({ forceBusinessHours });
    res.json(sweep);
  });

  // --- Lightweight Generalist Staff Desk Endpoints (Gated by enableStaffDesk) ---
  app.get('/api/staff/leads', (_req, res, next) => {
    if (!db.getShop().featureFlags?.enableStaffDesk) {
      return res.status(404).json({ error: 'Staff Desk is not enabled.' });
    }
    next();
  }, requireStaffRole(['owner', 'rep', 'staff']), (_req, res) => {
    res.json({
      leads: db.listLeads(),
      requireLeadLogging: Boolean(db.getShop().featureFlags?.enableStaffLeadLogging),
    });
  });

  app.get('/api/staff/desk', (_req, res, next) => {
    if (!db.getShop().featureFlags?.enableStaffDesk) {
      return res.status(404).json({ error: 'Staff Desk is not enabled.' });
    }
    next();
  }, requireStaffRole(['owner', 'rep', 'staff']), (_req, res) => {
    const allOrders = db.listOrders().map((order) => {
      const payments = db.listOrderPayments(order.id);
      return {
        ...order,
        lifecycleStage: resolveOrderLifecycleStage(order),
        fulfillmentType: resolveFulfillmentType(order),
        payments,
        paymentSummary: summarizeOrderPayments(payments, order),
        dispatchGuard: getDispatchGuardStatus(order),
      };
    });
    res.json({
      leads: db.listLeads(),
      orders: allOrders,
      fabrics: db.listFabrics(false),
      users: db.listUsers().map(({ passwordHash: _ph, passwordSalt: _ps, ...safe }) => safe),
      shop: {
        name: db.getShop().name,
        mpesaShortcode: db.getShop().mpesaShortcode,
        visitFeeKes: db.getShop().visitFeeKes,
        enableDarajaStk: Boolean(db.getShop().featureFlags?.enableDarajaStk),
      },
      requireLeadLogging: Boolean(db.getShop().featureFlags?.enableStaffLeadLogging),
    });
  });

  app.patch('/api/staff/leads/:id/status', (_req, res, next) => {
    if (!db.getShop().featureFlags?.enableStaffDesk) {
      return res.status(404).json({ error: 'Staff Desk is not enabled.' });
    }
    next();
  }, requireStaffRole(['owner', 'rep', 'staff']), (req: AuthenticatedRequest, res) => {
    const lead = db.getLeadById(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Inquiry not found' });
    const status = String(req.body?.status ?? '');
    if (status !== 'needs_followup' && status !== 'called' && status !== 'booked' && status !== 'lost') {
      return res.status(400).json({ error: 'Status must be needs_followup, called, booked, or lost.' });
    }
    lead.status = status;
    if (status === 'called' || status === 'booked') {
      lead.claimedAt = lead.claimedAt ?? new Date().toISOString();
      if (!lead.ownerId && req.staffUser?.fullName) {
        lead.ownerId = req.staffUser.fullName;
      }
    }
    if (status === 'lost' && typeof req.body?.lostReason === 'string') {
      lead.lostReason = req.body.lostReason.trim().slice(0, 160);
    }
    if (typeof req.body?.nextActionAt === 'string' && req.body.nextActionAt.trim()) {
      lead.nextActionAt = req.body.nextActionAt.trim();
    } else if (req.body?.nextActionAt === null) {
      lead.nextActionAt = undefined;
    }
    res.json({ ok: true, lead });
  });

  // --- M-Pesa Daraja Payment Routes ---
  app.post('/api/mpesa/stk-push', async (req, res) => {
    try {
      const result = await initiateStkPushAsync(req.body);
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof PhoneValidationError) {
        return res.status(400).json({ error: err.message });
      }
      res.status(400).json({ error: (err as Error).message });
    }
  });

  const verifyDarajaWebhookSecret = (req: Request): { ok: boolean; status?: number; error?: string } => {
    const expected = process.env.DARAJA_WEBHOOK_SECRET?.trim();
    if (!expected) return { ok: true };
    const providedRaw =
      (req.headers['x-daraja-webhook-secret'] as string | undefined) ??
      (req.headers['x-webhook-secret'] as string | undefined) ??
      (typeof req.query.secret === 'string' ? req.query.secret : undefined);
    if (!providedRaw) {
      return { ok: false, status: 401, error: 'Missing Daraja webhook secret.' };
    }
    const hashA = crypto.createHash('sha256').update(providedRaw.trim()).digest();
    const hashB = crypto.createHash('sha256').update(expected).digest();
    if (!crypto.timingSafeEqual(hashA, hashB)) {
      return { ok: false, status: 401, error: 'Invalid Daraja webhook secret.' };
    }
    return { ok: true };
  };

  app.post('/api/mpesa/callback', async (req, res) => {
    try {
      const darajaCfg = getDarajaConfig();
      const isProd = process.env.NODE_ENV === 'production';
      const secretCheck = verifyDarajaWebhookSecret(req);
      if (!secretCheck.ok) {
        return res.status(secretCheck.status ?? 401).json({ error: secretCheck.error });
      }

      if (isProd && darajaCfg.mode !== 'live' && !process.env.DARAJA_WEBHOOK_SECRET?.trim()) {
        return res.status(503).json({
          error: 'Unauthenticated Daraja callbacks are disabled in production without DARAJA_WEBHOOK_SECRET.',
        });
      }

      // Server-side STK Query verification before trusting resultCode === 0 in live Daraja mode
      const checkoutRequestId = req.body?.checkoutRequestId ? String(req.body.checkoutRequestId) : '';
      if (darajaCfg.mode === 'live' && Number(req.body?.resultCode) === 0 && checkoutRequestId) {
        const liveStatus = await queryDarajaStkLive(checkoutRequestId);
        if (liveStatus.resultCode !== 0) {
          return res.status(401).json({
            error: 'Payment verification failed against Safaricom Daraja STK Query.',
          });
        }
      }

      const eventId = String(req.body?.eventId ?? '');
      if (eventId && isSqlConfigured() && !process.env.VITEST) {
        const claimed = await claimWebhookIdempotencyKey(`daraja_stk:${eventId}`);
        if (!claimed) {
          return res.json({ ok: true, deduplicated: true, reason: 'Duplicate webhook event_id (persistent)' });
        }
      }
      const result = await processDarajaCallback(req.body);
      res.json(result);
    } catch (err) {
      logError('mpesa_callback_error', err);
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/mpesa/c2b', async (req, res) => {
    try {
      const isProd = process.env.NODE_ENV === 'production';
      const secretCheck = verifyDarajaWebhookSecret(req);
      if (!secretCheck.ok) {
        return res.status(secretCheck.status ?? 401).json({ error: secretCheck.error });
      }
      if (isProd && !process.env.DARAJA_WEBHOOK_SECRET?.trim()) {
        return res.status(503).json({
          error: 'Unauthenticated C2B callbacks are disabled in production without DARAJA_WEBHOOK_SECRET.',
        });
      }

      const eventId = String(req.body?.eventId ?? '');
      if (eventId && isSqlConfigured() && !process.env.VITEST) {
        const claimed = await claimWebhookIdempotencyKey(`daraja_c2b:${eventId}`);
        if (!claimed) {
          return res.json({ ok: true, deduplicated: true, reason: 'Duplicate C2B event_id (persistent)' });
        }
      }
      const result = await processC2bPaybill(req.body);
      res.json(result);
    } catch (err) {
      if (err instanceof PhoneValidationError) {
        return res.status(400).json({ error: err.message });
      }
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/mpesa/reconcile', requireStaffRole(['owner', 'staff']), async (_req, res) => {
    try {
      const result = await reconcilePendingStkPayments(db);
      res.json(result);
    } catch (err) {
      logError('mpesa_reconcile_error', err);
      res.status(500).json({ error: 'Payment reconciliation failed.' });
    }
  });

  app.post('/api/mpesa/query', (req, res) => {
    const { checkoutRequestId } = req.body ?? {};
    if (!checkoutRequestId) return res.status(400).json({ error: 'checkoutRequestId is required' });
    res.json(queryStkStatus(checkoutRequestId));
  });

  app.get('/api/mpesa/status/:checkoutId', (req, res) => {
    res.json(queryStkStatus(req.params.checkoutId));
  });

  // --- Orders & Public Client Tracker ---
  app.get('/api/orders', requireStaffRole(['owner', 'staff']), (_req, res) => {
    res.json({ orders: db.listOrders() });
  });

  const getPublicShopInfo = () => {
    const shop = db.getShop();
    return {
      name: shop.name,
      mpesaShortcode: shop.mpesaShortcode,
      whatsappOfficialNumber: shop.whatsappOfficialNumber,
    };
  };

  const sanitizeOrderForClientTracker = (order: NonNullable<ReturnType<typeof db.getOrderByTrackingTokenOnly>>) => {
    const digits = String(order.customerPhone ?? '').replace(/\D/g, '');
    const last4 = digits.length >= 4 ? digits.slice(-4) : '';
    const {
      leadId: _leadId,
      dealerUserId: _dealerUserId,
      sourceChannel: _sourceChannel,
      externalFundiCost: _externalFundiCost,
      fundiPaidFrom: _fundiPaidFrom,
      qcReworkFlag: _qcReworkFlag,
      qcReworkNote: _qcReworkNote,
      ownerId: _ownerId,
      closedById: _closedById,
      creditApprovedBy: _creditApprovedBy,
      creditApprovedAt: _creditApprovedAt,
      specAmendments: _specAmendments,
      ...safeOrder
    } = order;
    // Strip any internal rework, fundi payout, or margin notes before sending to buyer tracker
    const safeMilestones = (order.milestonePhotos ?? [])
      .filter((mp) => !/\b(rework|fundi payout|cash drawer|margin|floor override|credit approved)\b/i.test(`${mp.label} ${mp.note}`))
      .map((mp) => ({
        stage: mp.stage,
        label: mp.label.replace(/\bexternal fundi\b/gi, 'tailoring partner'),
        url: mp.url,
        timestamp: mp.timestamp,
        note: mp.note.replace(/\bexternal fundi\b/gi, 'tailoring partner'),
      }));
    return {
      ...safeOrder,
      lifecycleStage: resolveOrderLifecycleStage(order),
      fulfillmentType: resolveFulfillmentType(order),
      milestonePhotos: safeMilestones,
      customerPhone: '',
      customerPhoneMasked: last4 ? `•••• ${last4}` : '',
    };
  };

  app.get('/api/orders/track/:token', async (req, res) => {
    const order = db.getOrderByTrackingTokenOnly(req.params.token);
    if (!order) return res.status(404).json({ error: 'Order tracking code not found.' });

    const bearer = extractBearerToken(req);
    const hasTrackerSession = verifyOrderTrackerToken(bearer, order.trackingToken);
    const staffUser = hasTrackerSession ? null : await tryVerifyStaffBearer(req, ['owner', 'rep', 'staff', 'fundi']);

    if (!hasTrackerSession && !staffUser) {
      return res.json({
        verified: false,
        requiresPhoneVerification: true,
        orderCode: order.orderCode,
        shop: getPublicShopInfo(),
      });
    }

    return res.json({
      verified: true,
      order: sanitizeOrderForClientTracker(order),
      shop: getPublicShopInfo(),
    });
  });

  app.post('/api/orders/track/:token/verify', (req, res) => {
    const order = db.getOrderByTrackingTokenOnly(req.params.token);
    if (!order) return res.status(404).json({ error: 'Order tracking code not found.' });

    const last4 = String(req.body?.last4 ?? '').trim();
    const rateLimitKey = `${getClientRateLimitKey(req)}:${order.trackingToken.toLowerCase()}`;
    const check = verifyOrderTrackerPhoneLast4(last4, order.customerPhone, rateLimitKey);
    if (!check.ok) {
      return res.status(check.status).json({ error: check.error });
    }

    const issued = issueOrderTrackerToken(order.trackingToken);
    return res.json({
      ok: true,
      verified: true,
      trackerToken: issued.token,
      expiresAt: issued.expiresAt,
      order: sanitizeOrderForClientTracker(order),
      shop: getPublicShopInfo(),
    });
  });

  app.post('/api/orders/milestone', requireStaffRole(['owner', 'rep', 'staff']), (req, res) => {
    try {
      const { orderId, stage, label, note, photoUrl } = req.body;
      const existing = db.getOrderById(orderId);
      if (existing && (stage === 'dispatched' || String(stage).toUpperCase() === 'DISPATCHED')) {
        const guard = getDispatchGuardStatus(existing);
        if (!guard.allowed) {
          return res.status(409).json({ error: guard.reason, code: 'DISPATCH_LOCKED' });
        }
      }
      const order = advanceOrderMilestone(orderId, stage, label, note, photoUrl);
      order.lifecycleStage = toLifecycleStage(order.status);
      res.json({ ok: true, order });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/orders/waybill', requireStaffRole(['owner', 'rep', 'staff']), (req, res) => {
    try {
      const { orderId, ...waybill } = req.body;
      const existing = db.getOrderById(orderId);
      if (existing) {
        const guard = getDispatchGuardStatus(existing);
        if (!guard.allowed) {
          return res.status(409).json({ error: guard.reason, code: 'DISPATCH_LOCKED' });
        }
      }
      const order = attachCargoWaybill(orderId, waybill);
      order.lifecycleStage = 'DISPATCHED';
      res.json({ ok: true, order });
    } catch (err) {
      if (err instanceof PhoneValidationError) {
        return res.status(400).json({ error: err.message });
      }
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // --- 7-Stage Lifecycle, External Fundi Spec Sheet, Credit Approval & Multi-Entry Payment Ledger ---
  app.get('/api/orders/:id/payments', requireStaffRole(['owner', 'rep', 'staff']), (req, res) => {
    const order = db.getOrderById(req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    const payments = db.listOrderPayments(order.id);
    res.json({
      ok: true,
      orderId: order.id,
      payments,
      summary: summarizeOrderPayments(payments, order),
      dispatchGuard: getDispatchGuardStatus(order),
    });
  });

  app.post('/api/orders/:id/payments', requireStaffRole(['owner', 'rep', 'staff']), async (req: AuthenticatedRequest, res) => {
    const order = db.getOrderById(req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    const parsed = orderPaymentCreateSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a valid payment entry.' });
    }
    const amountKes = Math.round(parsed.data.amountKes);
    const nowIso = new Date().toISOString();
    const reference = (parsed.data.reference ?? '').trim().toUpperCase() || `${parsed.data.method}-${Date.now().toString().slice(-6)}`;
    const purpose = parsed.data.purpose ?? (order.depositPaidKes > 0 ? 'balance' : 'deposit');

    const payment = db.addOrderPayment({
      id: `op-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      orderId: order.id,
      amountKes,
      method: parsed.data.method,
      purpose,
      reference,
      payerPhone: parsed.data.payerPhone?.trim() || order.customerPhone,
      recordedBy: req.staffUser?.fullName || req.staffUser?.email || 'Team Member',
      createdAt: nowIso,
    });

    const payments = db.listOrderPayments(order.id);
    const summary = summarizeOrderPayments(payments, {
      totalAgreedKes: order.totalAgreedKes,
      depositPaidKes: Math.min(order.totalAgreedKes, order.depositPaidKes + amountKes),
    });
    order.depositPaidKes = Math.min(order.totalAgreedKes, summary.effectivePaidKes);
    order.paymentMethod =
      parsed.data.method === 'CASH_DRAWER' ? 'cash' : parsed.data.method === 'RTGS' ? 'rtgs' : 'mpesa';
    if (!order.closedById && req.staffUser?.fullName) {
      order.closedById = req.staffUser.fullName;
    }
    if (order.depositPaidKes > 0 && resolveOrderLifecycleStage(order) === 'QUOTED') {
      order.lifecycleStage = 'DEPOSIT_PAID';
      order.status = toLegacyOrderStatus('DEPOSIT_PAID');
    }

    const tx = {
      id: `mp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      shopId: db.getShop().id,
      orderId: order.id,
      leadId: order.leadId,
      mpesaReceipt: reference,
      phone: payment.payerPhone || order.customerPhone,
      amountKes,
      purpose,
      status: 'completed' as const,
      createdAt: nowIso,
    };
    db.getRawState().mpesaTransactions.unshift(tx);

    res.locals.skipFullSqlPersist = true;
    await Promise.all([upsertSingleOrderSql(order), insertMpesaTxSql(tx), insertOrderPaymentSql(payment)]);
    res.status(201).json({
      ok: true,
      payment,
      order,
      payments,
      summary: summarizeOrderPayments(payments, order),
      dispatchGuard: getDispatchGuardStatus(order),
    });
  });

  app.patch('/api/orders/:id/lifecycle', requireStaffRole(['owner', 'rep', 'staff']), async (req: AuthenticatedRequest, res) => {
    const order = db.getOrderById(req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    const parsed = orderLifecyclePatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid lifecycle update.' });
    }
    const body = parsed.data;

    if (body.lifecycleStage === 'DISPATCHED') {
      const guard = getDispatchGuardStatus(order);
      if (!guard.allowed) {
        return res.status(409).json({ error: guard.reason, code: 'DISPATCH_LOCKED' });
      }
    }

    if (body.fulfillmentType) {
      order.fulfillmentType = body.fulfillmentType;
    }
    let stockSettlement = null;
    if (body.lifecycleStage) {
      order.lifecycleStage = body.lifecycleStage;
      order.status = toLegacyOrderStatus(body.lifecycleStage);
      if (['AT_FUNDI', 'QC_CHECK', 'READY_FOR_BALANCE', 'DISPATCHED', 'COMPLETED'].includes(body.lifecycleStage)) {
        stockSettlement = await settleOrderStockDeductionAtomic(
          order.id,
          req.staffUser?.fullName || req.staffUser?.email || 'Production Floor',
          db
        );
      }
    }
    if (typeof body.qcReworkFlag === 'boolean') {
      order.qcReworkFlag = body.qcReworkFlag;
    }
    if (typeof body.qcReworkNote === 'string') {
      order.qcReworkNote = body.qcReworkNote.slice(0, 400);
    }
    if (typeof body.externalFundiCost === 'number') {
      order.externalFundiCost = Math.round(body.externalFundiCost);
    }
    if (body.fundiPaidFrom) {
      order.fundiPaidFrom = body.fundiPaidFrom;
    }

    res.locals.skipFullSqlPersist = true;
    await upsertSingleOrderSql(order);
    res.json({ ok: true, order, stockSettlement, dispatchGuard: getDispatchGuardStatus(order) });
  });

  app.post('/api/orders/:id/approve-credit', requireStaffRole(['owner']), async (req: AuthenticatedRequest, res) => {
    const order = db.getOrderById(req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    const approved = req.body?.approved !== false;
    order.creditApprovedByOwner = approved;
    order.creditApprovedBy = approved ? (req.staffUser?.fullName || req.staffUser?.email || 'Owner') : undefined;
    order.creditApprovedAt = approved ? new Date().toISOString() : undefined;
    res.locals.skipFullSqlPersist = true;
    await upsertSingleOrderSql(order);
    res.json({ ok: true, order, dispatchGuard: getDispatchGuardStatus(order) });
  });

  app.post('/api/orders/:id/amend-spec', requireStaffRole(['owner', 'rep', 'staff']), async (req: AuthenticatedRequest, res) => {
    const order = db.getOrderById(req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    const parsed = specAmendmentSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid spec amendment.' });
    }
    const { summary, newTotalAgreedKes, previousFabricSku, newFabricSku, measuredSummary } = parsed.data;
    const callerIsOwner = isOwnerRole(req.staffUser?.role);
    if (typeof newTotalAgreedKes === 'number' && newTotalAgreedKes < order.totalAgreedKes && !callerIsOwner) {
      return res.status(403).json({
        error: 'Only the OWNER can approve an order amendment that lowers the agreed price.',
        code: 'OWNER_REQUIRED',
      });
    }
    const prevTotal = order.totalAgreedKes;
    if (typeof newTotalAgreedKes === 'number') {
      order.totalAgreedKes = Math.round(newTotalAgreedKes);
    }
    if (measuredSummary) {
      order.measuredSummary = measuredSummary;
    }
    const nextVersion = (order.specVersion ?? 1) + 1;
    order.specVersion = nextVersion;
    const amendment = {
      version: nextVersion,
      changedBy: req.staffUser?.fullName || req.staffUser?.email || 'Team Member',
      changedAt: new Date().toISOString(),
      summary,
      previousTotalKes: prevTotal,
      newTotalKes: order.totalAgreedKes,
      previousFabricSku,
      newFabricSku,
    };
    order.specAmendments = [amendment, ...(order.specAmendments ?? [])];
    res.locals.skipFullSqlPersist = true;
    await upsertSingleOrderSql(order);
    res.json({ ok: true, order, amendment });
  });

  app.post('/api/orders/:id/void', requireStaffRole(['owner']), async (req: AuthenticatedRequest, res) => {
    const order = db.getOrderById(req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    const reason = String(req.body?.reason ?? 'Voided by owner').trim().slice(0, 240);
    order.status = 'cancelled';
    const stockRelease = await releaseOrderStockReservationAtomic(
      order.id,
      req.staffUser?.fullName || req.staffUser?.email || 'Owner Void',
      reason,
      db
    );
    order.milestonePhotos.push({
      stage: 'cancelled',
      label: 'Order Voided',
      url: 'svg://order-update',
      timestamp: new Date().toISOString(),
      note:
        stockRelease.releasedMeters > 0
          ? `${reason} · Released ${stockRelease.releasedMeters}m back to free stock.`
          : reason,
    });
    res.locals.skipFullSqlPersist = true;
    await upsertSingleOrderSql(order);
    res.json({ ok: true, order, stockRelease });
  });

  app.get('/api/orders/:id/spec-sheet', requireStaffRole(['owner', 'rep', 'staff']), (req, res) => {
    const order = db.getOrderById(req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    const items = db.listOrderItems().filter((oi) => oi.orderId === order.id);
    const fabricsById = Object.fromEntries(db.listFabrics(true).map((f) => [f.id, f]));
    const specText = formatExternalFundiSpecSheet(order, items, fabricsById);
    res.json({ ok: true, orderCode: order.orderCode, specText });
  });

  app.post('/api/orders/:id/mark-paid', requireStaffRole(['owner']), async (req: AuthenticatedRequest, res) => {
    const order = db.getOrderById(req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    const parsed = markPaidSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a valid KES payment amount.' });
    }
    const amountKes = Math.round(parsed.data.amountKes);
    const method: 'mpesa' | 'cash' | 'rtgs' = parsed.data.method ?? 'mpesa';
    const receiptRef = (parsed.data.receiptRef ?? '').toUpperCase();
    const nowIso = new Date().toISOString();

    order.depositPaidKes = Math.min(order.totalAgreedKes, order.depositPaidKes + amountKes);
    order.paymentMethod = method;
    if (!order.closedById && req.staffUser?.fullName) {
      order.closedById = req.staffUser.fullName;
    }

    const rawState = db.getRawState();
    const tx = {
      id: `mp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      shopId: db.getShop().id,
      orderId: order.id,
      leadId: order.leadId,
      mpesaReceipt: receiptRef || `${method.toUpperCase()}-${Date.now().toString().slice(-6)}`,
      phone: order.customerPhone,
      amountKes,
      purpose: order.orderType === 'wholesale' ? ('b2b_invoice' as const) : ('deposit' as const),
      status: 'completed' as const,
      createdAt: nowIso,
    };
    rawState.mpesaTransactions.unshift(tx);

    const payment = db.addOrderPayment({
      id: `op-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      orderId: order.id,
      amountKes,
      method: method === 'cash' ? 'CASH_DRAWER' : method === 'rtgs' ? 'RTGS' : 'MPESA',
      purpose: tx.purpose,
      reference: tx.mpesaReceipt,
      payerPhone: order.customerPhone,
      recordedBy: req.staffUser?.fullName || 'Owner',
      createdAt: nowIso,
    });

    if (order.depositPaidKes > 0 && resolveOrderLifecycleStage(order) === 'QUOTED') {
      order.lifecycleStage = 'DEPOSIT_PAID';
      order.status = toLegacyOrderStatus('DEPOSIT_PAID');
    }

    order.milestonePhotos.push({
      stage: order.status,
      label: `Payment Recorded (${method.toUpperCase()})`,
      url: 'svg://mpesa-receipt',
      timestamp: tx.createdAt,
      note: `Recorded KES ${amountKes.toLocaleString()} via ${method.toUpperCase()}${receiptRef ? ` (Ref: ${receiptRef})` : ''}.`,
    });

    res.locals.skipFullSqlPersist = true;
    await Promise.all([upsertSingleOrderSql(order), insertMpesaTxSql(tx), insertOrderPaymentSql(payment)]);
    res.json({ ok: true, order, transaction: tx, payment });
  });

  app.post('/api/orders/manual-convert', requireStaffRole(['owner']), async (req, res) => {
    const parsed = manualConvertSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid conversion request.' });
    }
    const body = parsed.data;
    const depositPaidKes = Math.round(body.depositPaidKes);
    const totalAgreedKes =
      body.totalAgreedKes !== undefined && body.totalAgreedKes !== ''
        ? Math.round(body.totalAgreedKes)
        : undefined;
    const result = convertLeadToOrder(
      {
        leadId: body.leadId,
        leadCode: body.leadCode,
        depositPaidKes,
        totalAgreedKes,
        paymentMethod: body.paymentMethod,
        receiptRef: body.receiptRef,
      },
      db
    );
    if (!result.ok) {
      return res.status(404).json({ error: result.error });
    }
    res.locals.skipFullSqlPersist = true;
    const convertedLead = result.order.leadId ? db.getLeadById(result.order.leadId) : undefined;
    const stockReservation = convertedLead
      ? await reserveStockForConvertedOrder(result.order, convertedLead, 'Manual Conversion', db)
      : { reserved: [], shortages: [] };
    await Promise.all([
      upsertSingleOrderSql(result.order),
      convertedLead ? upsertSingleLeadSql(convertedLead) : Promise.resolve(),
      result.transaction ? insertMpesaTxSql(result.transaction) : Promise.resolve(),
    ]);
    res.status(201).json({ ...result, stockReservation });
  });

  app.patch('/api/orders/:id/details', requireStaffRole(['owner']), async (req, res) => {
    const order = db.getOrderById(req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    const parsed = orderDetailsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid order details.' });
    }
    const body = parsed.data;

    const prevStatus = order.status;
    if (body.status === 'dispatched') {
      const guard = getDispatchGuardStatus(order);
      if (!guard.allowed) {
        return res.status(409).json({ error: guard.reason, code: 'DISPATCH_LOCKED' });
      }
    }
    if (body.status) {
      order.status = body.status;
      order.lifecycleStage = toLifecycleStage(body.status);
      if (['cutting', 'tailoring', 'qc_ready', 'dispatched', 'installed'].includes(body.status)) {
        await settleOrderStockDeductionAtomic(order.id, 'Order Progress Update', db);
      } else if (body.status === 'cancelled') {
        await releaseOrderStockReservationAtomic(order.id, 'Order Cancel', 'Order cancelled via details update', db);
      }
    }
    if (typeof body.measuredSummary === 'string') {
      order.measuredSummary = body.measuredSummary.trim().slice(0, 600);
    }
    if (typeof body.deliveryNote === 'string') {
      order.deliveryNote = body.deliveryNote.trim().slice(0, 400);
    }

    let attachedPhotoUrl: string | undefined;
    if (typeof body.photoUrl === 'string' && body.photoUrl.trim()) {
      const check = validateSafeHttpsImageUrl(body.photoUrl.trim());
      if (!check.ok || !check.url) {
        return res.status(400).json({ error: check.error || 'Invalid HTTPS image URL.' });
      }
      attachedPhotoUrl = buildOptimizedCloudinaryUrl(check.url);
    }

    const nowIso = new Date().toISOString();
    const notes: string[] = [];
    if (typeof body.measuredSummary === 'string' && body.measuredSummary.trim()) {
      notes.push(`Measured: ${order.measuredSummary}`);
    }
    if (typeof body.deliveryNote === 'string' && body.deliveryNote.trim()) {
      notes.push(`Delivery note: ${order.deliveryNote}`);
    }
    if (order.status !== prevStatus || attachedPhotoUrl || notes.length > 0) {
      const stageLabels: Record<string, string> = {
        visit_booked: 'Visit Booked',
        measured: 'Measured',
        cutting: 'Cutting',
        tailoring: 'Tailoring',
        qc_ready: 'Ready for Installation',
        dispatched: 'Dispatched',
        installed: 'Installed',
        cancelled: 'Cancelled',
      };
      order.milestonePhotos.push({
        stage: order.status,
        label: attachedPhotoUrl
          ? `Progress Photo (${stageLabels[order.status] ?? order.status})`
          : stageLabels[order.status] ?? 'Order Updated',
        url: attachedPhotoUrl ?? 'svg://order-update',
        timestamp: nowIso,
        note: notes.join(' | ') || `Updated stage to ${stageLabels[order.status] ?? order.status}.`,
      });
    }

    res.locals.skipFullSqlPersist = true;
    await upsertSingleOrderSql(order);
    res.json({ ok: true, order });
  });

  // --- Protected Fundi Floor Workbench (Disabled by default) ---
  app.get('/api/fundi/:ticketId', (_req, res, next) => {
    if (!db.getShop().featureFlags?.enableFundiWorkbench) {
      return res.status(404).json({ error: 'Fundi module is not enabled.' });
    }
    next();
  }, requireStaffRole(['owner', 'staff', 'fundi']), (req, res) => {
    const ticket = db.getOrderItemByTicket(req.params.ticketId);
    if (!ticket) return res.status(404).json({ error: 'Fundi job ticket not found.' });
    const allTickets = db.listOrderItems().map((oi) => ({
      ticketCode: oi.ticketCode,
      windowLabel: oi.windowLabel,
      fundiDone: oi.fundiDone,
    }));
    res.json({ ticket, allTickets });
  });

  app.post('/api/fundi/:ticketId/complete', (_req, res, next) => {
    if (!db.getShop().featureFlags?.enableFundiWorkbench) {
      return res.status(404).json({ error: 'Fundi module is not enabled.' });
    }
    next();
  }, requireStaffRole(['owner', 'staff', 'fundi']), (req, res) => {
    const state = db.getRawState();
    const item = state.orderItems.find((oi) => oi.ticketCode.toUpperCase() === req.params.ticketId.toUpperCase());
    if (!item) return res.status(404).json({ error: 'Fundi ticket not found.' });
    const photoUrl: string =
      typeof req.body?.photoUrl === 'string' && req.body.photoUrl ? req.body.photoUrl : 'svg://tailoring-pleats';
    item.fundiDone = true;
    item.fundiPhotoUrl = photoUrl;

    const order = db.getOrderById(item.orderId);
    if (order) {
      const allDone = state.orderItems.filter((oi) => oi.orderId === order.id).every((oi) => oi.fundiDone);
      if (allDone && (order.status === 'cutting' || order.status === 'tailoring')) {
        order.status = 'qc_ready';
      }
      order.milestonePhotos.push({
        stage: order.status,
        label: `Fundi Cut & Pleat Complete (${item.ticketCode})`,
        url: photoUrl,
        timestamp: new Date().toISOString(),
        note: `${item.windowLabel} (${item.widthCm}×${item.heightCm}cm, ${item.pleatStyle}) signed off on tailoring floor.`,
      });
    }
    res.json({ ok: true, ticket: db.getOrderItemByTicket(req.params.ticketId) });
  });

  // --- B2B Wholesale Dealer Portal ---
  app.post('/api/wholesale/otp', async (req, res) => {
    try {
      const { phone, otpCode } = req.body ?? {};
      if (!otpCode) {
        const sandboxMode = isSandboxOtpAllowed();
        const issued = issueDealerOtp(String(phone ?? ''));
        const otpMessage = sandboxMode
          ? `Al-Noor Wholesale verification code: ${issued.code} (or sandbox 4820)`
          : `Al-Noor Wholesale verification code: ${issued.code}. Valid for 5 minutes.`;
        await sendSmsLive({ toPhone: issued.normalizedPhone, message: otpMessage });
        return res.json({
          ok: true,
          sandboxMode,
          expiresAt: issued.expiresAt,
          message: sandboxMode
            ? 'OTP dispatched via SMS. Sandbox code: 4820'
            : '6-digit verification code sent via SMS. Valid for 5 minutes.',
        });
      }
      const result = verifyDealerOtp(phone, otpCode);
      if (!result.ok) return res.status(result.status ?? 401).json(result);
      const { token: dealerToken, expiresAt: tokenExpiresAt } = issueDealerSessionToken(result.dealer.id);
      res.json({
        ok: true,
        dealerToken,
        tokenExpiresAt,
        dealer: result.dealer,
        fabrics: db.listFabrics(false),
        rolls: db.listRolls(),
        orders: db.listOrders().filter((o) => o.dealerUserId === result.dealer.id || o.orderType === 'wholesale'),
      });
    } catch (err) {
      if (err instanceof PhoneValidationError) {
        return res.status(400).json({ error: err.message });
      }
      res.status(400).json({ error: (err as Error).message });
    }
  });

  const dealerLoginAttempts = new Map<string, { count: number; firstAt: number }>();

  app.post('/api/wholesale/login', (req, res) => {
    try {
      const clientKey = getClientRateLimitKey(req);
      const now = Date.now();
      const attempt = dealerLoginAttempts.get(clientKey);
      if (attempt) {
        if (now - attempt.firstAt > 10 * 60_000) {
          dealerLoginAttempts.delete(clientKey);
        } else if (attempt.count >= 6) {
          return res.status(429).json({ ok: false, message: 'Too many failed login attempts. Try again in 10 minutes.' });
        }
      }

      const { phone, password } = req.body ?? {};
      const result = verifyDealerPassword(String(phone ?? ''), String(password ?? ''), db);
      if (!result.ok) {
        const cur = dealerLoginAttempts.get(clientKey);
        if (!cur || now - cur.firstAt > 10 * 60_000) {
          dealerLoginAttempts.set(clientKey, { count: 1, firstAt: now });
        } else {
          cur.count += 1;
        }
        return res.status(result.status).json(result);
      }

      dealerLoginAttempts.delete(clientKey);
      const { token: dealerToken, expiresAt: tokenExpiresAt } = issueDealerSessionToken(result.dealer.id);
      res.json({
        ok: true,
        dealerToken,
        tokenExpiresAt,
        dealer: result.dealer,
        fabrics: db.listFabrics(false),
        rolls: db.listRolls(),
        orders: db.listOrders().filter((o) => o.dealerUserId === result.dealer.id),
      });
    } catch (err) {
      if (err instanceof PhoneValidationError) {
        return res.status(400).json({ error: err.message });
      }
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/wholesale/rfq', async (req, res) => {
    try {
      const token = extractBearerToken(req);
      if (!token) {
        return res.status(401).json({ ok: false, error: 'Dealer authentication token required.' });
      }

      const requestedDealerId = typeof req.body?.dealerUserId === 'string' ? req.body.dealerUserId : undefined;
      let resolvedDealerId = requestedDealerId;

      const dealerSession = verifyDealerSessionToken(token);
      if (dealerSession.valid && dealerSession.dealerId) {
        if (requestedDealerId && requestedDealerId !== dealerSession.dealerId) {
          return res.status(403).json({ ok: false, error: 'Cannot submit an RFQ for another dealer account.' });
        }
        resolvedDealerId = dealerSession.dealerId;
      } else if (verifyExecutiveSessionToken(token)) {
        // Authorized owner session can submit on behalf of a dealer
        if (!resolvedDealerId) {
          return res.status(400).json({ ok: false, error: 'dealerUserId is required.' });
        }
      } else {
        // Fallback: allow verified owner/staff Firebase token
        let authorizedStaff = false;
        try {
          const decoded = await adminAuth.verifyIdToken(token);
          const profile = await getOrCreateStaffUser({
            uid: decoded.uid,
            email: decoded.email ?? '',
            fullName: decoded.name ?? decoded.email ?? 'Staff User',
          });
          authorizedStaff = Boolean(profile.isActive && (profile.role === 'owner' || profile.role === 'staff'));
        } catch {
          authorizedStaff = false;
        }
        if (!authorizedStaff) {
          return res.status(401).json({ ok: false, error: 'Invalid or expired dealer session token.' });
        }
        if (!resolvedDealerId) {
          return res.status(400).json({ ok: false, error: 'dealerUserId is required.' });
        }
      }

      const result = await submitWholesaleRfq({ ...req.body, dealerUserId: resolvedDealerId });
      if (!result.ok) return res.status(400).json(result);
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/wholesale/override', requireStaffRole(['owner']), (req, res) => {
    try {
      const { orderId, newTotalKes, note } = req.body;
      const order = overrideWholesaleOrderPrice(orderId, Number(newTotalKes), note);
      res.json({ ok: true, order });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // --- Protected WhatsApp Admin Simulator Routes (Owner Only) ---
  app.post('/api/whatsapp/ingest', requireStaffRole(['owner']), async (req, res) => {
    try {
      const { transcript, simulateFault, images } = req.body ?? {};
      if (!transcript || typeof transcript !== 'string') {
        return res.status(400).json({ error: 'transcript string is required' });
      }
      const trace = await ingestWhatsAppCatalogMessage(transcript, {
        repo: db,
        images: Array.isArray(images) ? images : undefined,
        simulateFault: simulateFault ?? 'none',
      });
      res.json(trace);
    } catch (err) {
      logError('whatsapp_ingest_error', err);
      res.status(500).json({ error: 'Could not parse WhatsApp draft.' });
    }
  });

  app.post('/api/whatsapp/admin-command', requireStaffRole(['owner']), async (req, res) => {
    try {
      const { senderPhone, text, interactiveReplyId, images, simulateFault, pendingDraftText } = req.body ?? {};
      const hasImages = Array.isArray(images) && images.length > 0;
      if ((typeof text !== 'string' || !text.trim()) && !hasImages && typeof interactiveReplyId !== 'string') {
        return res.status(400).json({ error: 'text string or images array is required' });
      }
      const reply = await handleWhatsAppAdminMessage(
        {
          senderPhone,
          text: typeof text === 'string' ? text : '',
          interactiveReplyId: typeof interactiveReplyId === 'string' ? interactiveReplyId : undefined,
          images: Array.isArray(images) ? images : undefined,
          simulateFault: simulateFault ?? 'none',
          pendingDraftText: typeof pendingDraftText === 'string' ? pendingDraftText : undefined,
        },
        db
      );
      res.json(reply);
    } catch (err) {
      if (err instanceof PhoneValidationError) {
        return res.status(400).json({ error: err.message });
      }
      logError('whatsapp_admin_cmd_error', err);
      res.status(500).json({ error: 'Command processing failed.' });
    }
  });

  const recentWebhookEvents: WebhookEventRecord[] = [];
  const trimWebhookEvents = (events: WebhookEventRecord[]): WebhookEventRecord[] => {
    const actionable: WebhookEventRecord[] = [];
    const routineStatuses: WebhookEventRecord[] = [];
    for (const ev of events) {
      const isRoutineStatus = ev.type === 'status' && ev.ok;
      if (isRoutineStatus) {
        if (routineStatuses.length < 15) routineStatuses.push(ev);
      } else {
        if (actionable.length < 45) actionable.push(ev);
      }
    }
    return [...actionable, ...routineStatuses].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 60);
  };
  const mergeWebhookEvents = (local: WebhookEventRecord[], persisted: WebhookEventRecord[]): WebhookEventRecord[] => {
    const byId = new Map<string, WebhookEventRecord>();
    for (const ev of [...persisted, ...local]) {
      const key = ev.id || `${ev.at}:${ev.type}:${ev.msgIdLast8 ?? ''}:${ev.reason ?? ''}`;
      byId.set(key, ev);
    }
    return trimWebhookEvents(Array.from(byId.values()));
  };
  const recordWebhookEvent = (ev: Omit<WebhookEventRecord, 'id'>) => {
    const full: WebhookEventRecord = {
      id: `wh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ...ev,
    };
    const next = trimWebhookEvents([full, ...recentWebhookEvents]);
    recentWebhookEvents.length = 0;
    recentWebhookEvents.push(...next);
    if (isSqlConfigured() && !process.env.VITEST) {
      void saveWebhookEventsSql(recentWebhookEvents);
    }
  };
  const isAuthorizedWhatsAppPhone = (rawPhone: string): { normalizedFrom: string; authorized: boolean } => {
    let normalizedFrom = rawPhone;
    try {
      normalizedFrom = normalizeEastAfricaPhone(rawPhone);
    } catch {
      normalizedFrom = rawPhone.replace(/[^\d]/g, '');
    }
    const senderUser = db.getUserByPhone(normalizedFrom);
    const shopAdminPhones = db.getShop().adminWhatsappPhones ?? [];
    const authorized =
      Boolean(senderUser && (senderUser.role === 'owner' || senderUser.role === 'salesman')) ||
      isEnvAllowlistedAdminPhone(normalizedFrom) ||
      shopAdminPhones.includes(normalizedFrom);
    return { normalizedFrom, authorized };
  };
  const buildMetaMediaFailureReply = (errorCode?: string | number, details?: string) => {
    const codeLabel = errorCode !== undefined ? `code ${errorCode}` : 'Meta media download error';
    const detailLine = details ? `\n_Meta detail: ${details.slice(0, 140)}_` : '';
    return [
      `⚠️ WhatsApp couldn't process that photo on Meta's side (${codeLabel}).${detailLine}`,
      `This often happens with *forwarded* images. Please *save the photo to your gallery and send it as a fresh photo* (not forwarded), or send it as a *Document*, with the curtain details in the caption.`,
      `_You can also upload the photo directly in Admin → Curtains._`,
    ].join('\n');
  };
  const isMediaDownloadError = (errInfo: { code?: unknown; title?: unknown; message?: unknown; error_data?: { details?: unknown } } | undefined) => {
    if (!errInfo) return false;
    const code = Number(errInfo.code);
    if (code === 131052 || code === 131053) return true;
    const hay = `${String(errInfo.title || '')} ${String(errInfo.message || '')} ${String(errInfo.error_data?.details || '')}`;
    return /media\s+download\s+error|unable\s+to\s+download|failed\s+to\s+download.*media/i.test(hay);
  };

  // --- Meta WhatsApp Cloud API Webhook (Hardened) ---
  app.get('/api/whatsapp/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    const configured = process.env.WHATSAPP_VERIFY_TOKEN?.trim();

    if (!configured && process.env.NODE_ENV === 'production') {
      recordWebhookEvent({ at: new Date().toISOString(), type: 'verify', ok: false, reason: 'WHATSAPP_VERIFY_TOKEN missing' });
      return res.status(503).json({ error: 'WHATSAPP_VERIFY_TOKEN is not configured in production.' });
    }
    const expectedToken = configured || 'alnoor-wa-verify-2026';

    if (mode === 'subscribe' && token === expectedToken) {
      recordWebhookEvent({ at: new Date().toISOString(), type: 'verify', ok: true, reason: 'Webhook verified' });
      return res.status(200).send(String(challenge ?? ''));
    }
    recordWebhookEvent({ at: new Date().toISOString(), type: 'verify', ok: false, reason: 'Verify token mismatch' });
    return res.status(403).json({ error: 'Invalid WhatsApp webhook verify token' });
  });

  app.post('/api/whatsapp/webhook', async (req: RawBodyRequest, res) => {
    const sigCheck = verifyMetaWebhookSignature(
      req.rawBody,
      req.headers['x-hub-signature-256'] as string | undefined
    );
    if (!sigCheck.ok) {
      recordWebhookEvent({
        at: new Date().toISOString(),
        type: 'rejected',
        ok: false,
        reason: sigCheck.reason || 'Unauthorized webhook signature',
      });
      return res.status(401).json({ error: sigCheck.reason || 'Unauthorized webhook signature' });
    }

    try {
      const entries = Array.isArray(req.body?.entry) ? req.body.entry : [];
      const results = [];
      const rawState = db.getRawState();
      let sawAnyItem = false;

      for (const entry of entries) {
        const changes = Array.isArray(entry?.changes) ? entry.changes : [];
        for (const change of changes) {
          const messages = Array.isArray(change?.value?.messages) ? change.value.messages : [];
          for (const msg of messages) {
            sawAnyItem = true;
            const msgId = String(msg?.id || '');
            const msgIdLast8 = msgId ? msgId.slice(-8) : undefined;
            const msgType = String(msg?.type || 'unknown');
            const from = String(msg?.from || '');
            const { normalizedFrom, authorized: senderAuthorized } = isAuthorizedWhatsAppPhone(from);
            const senderLast4 = normalizedFrom ? normalizedFrom.slice(-4) : undefined;

            if (msgId) {
              if (rawState.webhookIdempotency.has(`wa:${msgId}`)) {
                recordWebhookEvent({
                  at: new Date().toISOString(),
                  type: 'deduplicated',
                  ok: true,
                  msgType,
                  msgIdLast8,
                  senderLast4,
                  reason: 'Duplicate wamid replay skipped',
                });
                results.push({ msgId, deduplicated: true });
                continue;
              }
              if (isSqlConfigured() && !process.env.VITEST) {
                const claimed = await claimWebhookIdempotencyKey(`wa:${msgId}`);
                if (!claimed) {
                  recordWebhookEvent({
                    at: new Date().toISOString(),
                    type: 'deduplicated',
                    ok: true,
                    msgType,
                    msgIdLast8,
                    senderLast4,
                    reason: 'Duplicate wamid replay skipped (SQL)',
                  });
                  results.push({ msgId, deduplicated: true });
                  continue;
                }
              }
              rawState.webhookIdempotency.set(`wa:${msgId}`, new Date().toISOString());
            }

            // Handle inbound message-level errors reported by Meta (e.g. unsupported/forwarded media code 131052)
            const msgErrors = Array.isArray(msg?.errors) ? msg.errors : [];
            if (msgErrors.length > 0 && !msg?.image?.id && !msg?.image?.url && !msg?.text?.body) {
              const errInfo = msgErrors[0] as {
                code?: string | number;
                title?: string;
                message?: string;
                error_data?: { details?: string };
              };
              const errorCode = errInfo?.code;
              const errorTitle = String(errInfo?.title || errInfo?.message || 'Inbound message error');
              const errorDetails = errInfo?.error_data?.details ? String(errInfo.error_data.details) : undefined;
              logError('whatsapp_inbound_msg_error', new Error(errorTitle), {
                code: errorCode,
                details: errorDetails,
                msgType,
                fromLast4: senderLast4,
              });
              let outbound: { ok: boolean; provider?: string; externalMessageId?: string; error?: string } = {
                ok: true,
                provider: 'sandbox_outbox',
              };
              if (senderAuthorized && isMediaDownloadError(errInfo)) {
                const recoveryText = buildMetaMediaFailureReply(errorCode, errorDetails);
                db.pushOutboxMessage(from, recoveryText, 'whatsapp');
                if (isMetaWhatsAppConfigured()) {
                  outbound = await sendWhatsAppMessageLive({ toPhone: from, text: recoveryText });
                }
                results.push({ msgId, commandType: 'META_MEDIA_ERROR', authorized: true, errorCode, outbound });
              }
              recordWebhookEvent({
                at: new Date().toISOString(),
                type: 'error',
                ok: false,
                msgType,
                msgIdLast8,
                senderLast4,
                authorized: senderAuthorized,
                commandType: isMediaDownloadError(errInfo) ? 'META_MEDIA_ERROR' : 'INBOUND_ERROR',
                errorCode,
                errorDetails,
                reason: errorTitle,
                outboundOk: senderAuthorized && isMediaDownloadError(errInfo) ? outbound.ok : undefined,
                outboundError: outbound.error,
              });
              continue;
            }

            const docMime = String(msg?.document?.mime_type || '');
            const docIsImage = Boolean(msg?.document?.id && /^image\//i.test(docMime));
            const interactiveReply = msg?.interactive?.button_reply ?? msg?.interactive?.list_reply ?? null;
            const interactiveReplyId = interactiveReply?.id ? String(interactiveReply.id).trim().slice(0, 200) : undefined;
            const interactiveTitle = interactiveReply?.title ? String(interactiveReply.title).trim().slice(0, 200) : '';
            const textBody = String(
              msg?.text?.body || msg?.image?.caption || msg?.document?.caption || interactiveTitle || ''
            ).trim();
            const imageId = msg?.image?.id
              ? String(msg.image.id)
              : docIsImage
                ? String(msg.document.id)
                : '';
            const directImageUrl = msg?.image?.url ? String(msg.image.url) : '';
            const hasImage = Boolean(imageId || directImageUrl);

            if (!from || (!textBody && !interactiveReplyId && !hasImage)) {
              recordWebhookEvent({
                at: new Date().toISOString(),
                type: 'ignored',
                ok: false,
                msgType,
                msgIdLast8,
                senderLast4,
                authorized: senderAuthorized,
                reason: `Ignored empty or unsupported message type (${msgType})`,
              });
              continue;
            }

            const attachedImages: Array<{ name: string; dataUrl: string }> = [];
            let mediaDownloadError: string | undefined;
            let cloudinaryOk: boolean | undefined;
            let cloudinaryError: string | undefined;

            if (senderAuthorized && hasImage) {
              if (directImageUrl) {
                const urlCheck = validateSafeHttpsImageUrl(directImageUrl);
                if (urlCheck.ok && urlCheck.url) {
                  attachedImages.push({ name: `${imageId || 'wa-photo'}.jpg`, dataUrl: urlCheck.url });
                } else {
                  mediaDownloadError = urlCheck.error || 'Unsafe or invalid image URL.';
                  logError('whatsapp_media_url_blocked', new Error(mediaDownloadError), { msgId, to: senderLast4 });
                }
              } else if (imageId && isMetaWhatsAppConfigured()) {
                const downloaded = await downloadWhatsAppMediaAsDataUrl(imageId);
                if (downloaded.ok) {
                  let finalImageUrl = downloaded.dataUrl;
                  if (getCloudinaryStatus().configured) {
                    const uploaded = await uploadImageToCloudinary({
                      dataUrl: downloaded.dataUrl,
                      folder: 'whatsapp-inbound',
                      publicIdHint: `wa-${imageId}`,
                    });
                    if (uploaded.ok) {
                      cloudinaryOk = true;
                      finalImageUrl = uploaded.optimizedUrl;
                    } else {
                      cloudinaryOk = false;
                      cloudinaryError = uploaded.error;
                      logError('whatsapp_cloudinary_upload_failed', new Error(uploaded.error), { msgId });
                    }
                  }
                  attachedImages.push({ name: `${imageId}.jpg`, dataUrl: finalImageUrl });
                } else {
                  mediaDownloadError = downloaded.error;
                  logError('whatsapp_media_download_failed', new Error(downloaded.error), {
                    msgId,
                    imageId: imageId.slice(-8),
                    fromLast4: senderLast4,
                  });
                }
              } else if (imageId) {
                mediaDownloadError = 'WhatsApp credentials are not configured to download media.';
              }
            } else if (!senderAuthorized && hasImage && !textBody && !interactiveReplyId) {
              recordWebhookEvent({
                at: new Date().toISOString(),
                type: 'message',
                ok: false,
                msgType,
                hasImage: true,
                msgIdLast8,
                authorized: false,
                senderLast4,
                reason: 'Unauthorized captionless image ignored',
              });
              continue;
            }

            const hasInboundInput = Boolean(textBody || interactiveReplyId || attachedImages.length > 0);
            if (!hasInboundInput && senderAuthorized && hasImage) {
              const fallbackText = [
                `⚠️ I received your photo, but couldn't download it from WhatsApp${mediaDownloadError ? ` (${mediaDownloadError})` : ''}.`,
                `Please resend the photo *with the curtain details in the caption* (e.g. _"Seashell embossed, cream, 1950/m, 10 rolls"_), or reply with the details as text.`,
              ].join('\n');
              db.pushOutboxMessage(from, fallbackText, 'whatsapp');
              let outbound: { ok: boolean; provider?: string; externalMessageId?: string; error?: string } = {
                ok: true,
                provider: 'sandbox_outbox',
              };
              if (isMetaWhatsAppConfigured()) {
                outbound = await sendWhatsAppMessageLive({ toPhone: from, text: fallbackText });
              }
              recordWebhookEvent({
                at: new Date().toISOString(),
                type: 'message',
                ok: false,
                msgType,
                hasImage: true,
                msgIdLast8,
                senderLast4,
                commandType: 'MEDIA_DOWNLOAD_FAILED',
                authorized: true,
                mediaDownloadError,
                reason: mediaDownloadError || 'Media download failed',
                outboundOk: outbound.ok,
                outboundError: outbound.error,
              });
              results.push({ msgId, commandType: 'MEDIA_DOWNLOAD_FAILED', authorized: true, error: mediaDownloadError, outbound });
              continue;
            }

            const effectiveText = textBody || interactiveReplyId || '';
            if (hasInboundInput) {
              let reply: Awaited<ReturnType<typeof handleWhatsAppAdminMessage>>;
              try {
                reply = await handleWhatsAppAdminMessage(
                  {
                    senderPhone: from,
                    text: effectiveText,
                    interactiveReplyId,
                    images: attachedImages,
                  },
                  db
                );
              } catch (handlerErr) {
                logError('whatsapp_admin_handler_error', handlerErr, { msgId, fromLast4: senderLast4 });
                reply = {
                  authorized: true,
                  commandType: 'HELP',
                  intentStage: 'deterministic_regex_fallback',
                  intentConfidence: 0,
                  awaitingFollowUp: false,
                  replyText: '⚠️ Sorry, something went wrong while processing that message. Please resend your curtain details or type *cancel* to restart.',
                };
              }
              db.pushOutboxMessage(from, reply.replyText, 'whatsapp');
              if (reply.commandType === 'REPORT_SCHEDULE') {
                await persistFullStateToSql(db).catch((err) => logError('persist_wa_report_schedule_error', err));
              }
              let outbound: { ok: boolean; provider?: string; externalMessageId?: string; error?: string } = {
                ok: true,
                provider: 'sandbox_outbox',
              };
              if (isMetaWhatsAppConfigured()) {
                outbound = await sendWhatsAppMessageLive({
                  toPhone: from,
                  text: reply.replyText,
                  interactive: reply.interactive,
                });
                // Fallback to plain text if Meta rejects the interactive payload so the admin always receives a reply
                if (!outbound.ok && reply.interactive) {
                  outbound = await sendWhatsAppMessageLive({
                    toPhone: from,
                    text: reply.replyText,
                  });
                }
                if (!outbound.ok) {
                  logError('whatsapp_outbound_failed', new Error(outbound.error || 'Unknown Meta send error'), {
                    to: from.slice(-4),
                    msgId,
                  });
                }
              }
              results.push({
                msgId,
                commandType: reply.commandType,
                authorized: reply.authorized,
                outbound: {
                  ok: outbound.ok,
                  provider: outbound.provider,
                  externalMessageId: outbound.externalMessageId,
                  error: outbound.error,
                },
              });
              recordWebhookEvent({
                at: new Date().toISOString(),
                type: 'message',
                ok: outbound.ok && !mediaDownloadError,
                msgType,
                hasImage,
                msgIdLast8,
                senderLast4,
                commandType: reply.commandType,
                authorized: reply.authorized,
                mediaDownloadError,
                cloudinaryOk,
                cloudinaryError,
                outboundOk: outbound.ok,
                outboundError: outbound.error,
                reason: mediaDownloadError ? `Photo fallback: ${mediaDownloadError}` : undefined,
              });
            }
          }

          const statuses = Array.isArray(change?.value?.statuses) ? change.value.statuses : [];
          for (const st of statuses) {
            sawAnyItem = true;
            const statusName = String(st?.status || '');
            const statusId = String(st?.id || '');
            const recipientRaw = String(st?.recipient_id || '');
            const { normalizedFrom: recipientNorm, authorized: recipientAuthorized } = isAuthorizedWhatsAppPhone(recipientRaw);
            const errInfo = Array.isArray(st?.errors)
              ? (st.errors[0] as {
                  code?: string | number;
                  title?: string;
                  message?: string;
                  error_data?: { details?: string };
                })
              : undefined;
            const errorCode = errInfo?.code;
            const errorTitle = String(errInfo?.title || errInfo?.message || '');
            const errorDetails = errInfo?.error_data?.details ? String(errInfo.error_data.details) : undefined;
            let recoveryOutbound: { ok: boolean; provider?: string; externalMessageId?: string; error?: string } | undefined;

            if (statusName === 'failed') {
              logError(
                'whatsapp_delivery_status_failed',
                new Error(errorTitle || 'Meta delivery failed'),
                { code: errorCode, details: errorDetails, recipientLast4: recipientNorm.slice(-4) }
              );

              // Meta fires error 131052 as a failed status webhook when it fails to ingest a user's forwarded photo
              if (recipientAuthorized && isMediaDownloadError(errInfo)) {
                const recoveryKey = `wa_131052:${statusId || `${recipientNorm}:${errorCode}`}`;
                let alreadyReplied = rawState.webhookIdempotency.has(recoveryKey);
                if (!alreadyReplied && isSqlConfigured() && !process.env.VITEST) {
                  alreadyReplied = !(await claimWebhookIdempotencyKey(recoveryKey));
                }
                if (!alreadyReplied) {
                  rawState.webhookIdempotency.set(recoveryKey, new Date().toISOString());
                  const recoveryText = buildMetaMediaFailureReply(errorCode, errorDetails);
                  db.pushOutboxMessage(recipientRaw, recoveryText, 'whatsapp');
                  recoveryOutbound = isMetaWhatsAppConfigured()
                    ? await sendWhatsAppMessageLive({ toPhone: recipientRaw, text: recoveryText })
                    : { ok: true, provider: 'sandbox_outbox' };
                  results.push({
                    statusId,
                    commandType: 'META_MEDIA_ERROR_131052',
                    authorized: true,
                    outbound: recoveryOutbound,
                  });
                }
              }
            }

            recordWebhookEvent({
              at: new Date().toISOString(),
              type: 'status',
              ok: statusName !== 'failed',
              msgIdLast8: statusId ? statusId.slice(-8) : undefined,
              senderLast4: recipientNorm.slice(-4),
              authorized: statusName === 'failed' ? recipientAuthorized : undefined,
              errorCode,
              errorDetails,
              reason: statusName
                ? `Meta status: ${statusName}${errorTitle ? ` (${errorTitle})` : ''}`
                : undefined,
              outboundOk: recoveryOutbound?.ok,
              outboundError: recoveryOutbound?.error,
              commandType: recoveryOutbound ? 'META_MEDIA_ERROR_RECOVERY' : undefined,
            });
          }
        }
      }

      if (!sawAnyItem) {
        recordWebhookEvent({
          at: new Date().toISOString(),
          type: 'ignored',
          ok: true,
          reason: `Webhook received with no messages/statuses (${entries.length} entr${entries.length === 1 ? 'y' : 'ies'})`,
        });
      }

      res.status(200).json({ ok: true, processed: results });
    } catch (err) {
      logError('whatsapp_webhook_error', err);
      recordWebhookEvent({
        at: new Date().toISOString(),
        type: 'error',
        ok: false,
        reason: (err as Error)?.message || 'Webhook processing failed',
      });
      res.status(500).json({ error: 'Webhook processing failed.' });
    }
  });

  app.get('/api/admin/whatsapp/diagnostics', requireStaffRole(['owner']), async (req, res) => {
    const token = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
    let phoneStatus: Record<string, unknown> | null = null;
    let phoneError: string | null = null;
    let wabaId: string | null = null;
    let subscribedApps: unknown[] | null = null;
    let subscribedAppsError: string | null = null;

    const [persistedEvents, savedWabaId] = await Promise.all([
      loadWebhookEventsSql(),
      loadWhatsappWabaIdSql(),
    ]);
    wabaId = savedWabaId;

    const mergedEvents = mergeWebhookEvents(recentWebhookEvents, persistedEvents);
    recentWebhookEvents.length = 0;
    recentWebhookEvents.push(...mergedEvents);

    if (token && phoneNumberId) {
      try {
        const r = await fetch(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}?fields=id,display_phone_number,verified_name,quality_rating,status,webhook_configuration`,
          { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000) }
        );
        const data = (await r.json()) as Record<string, unknown> & { error?: { message?: string } };
        if (r.ok) phoneStatus = data;
        else phoneError = data.error?.message || `HTTP ${r.status}`;
      } catch (err) {
        phoneError = (err as Error).message;
      }
    }

    if (token && wabaId) {
      try {
        const sr = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(wabaId)}/subscribed_apps`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(8_000),
        });
        const sData = (await sr.json()) as { data?: unknown[]; error?: { message?: string } };
        if (sr.ok) subscribedApps = Array.isArray(sData.data) ? sData.data : [];
        else subscribedAppsError = sData.error?.message || `HTTP ${sr.status}`;
      } catch (err) {
        subscribedAppsError = (err as Error).message;
      }
    }

    const host = req.get('host') || 'localhost:3000';
    const proto = req.get('x-forwarded-proto')?.split(',')[0]?.trim() || req.protocol || 'https';
    const shopAdminCount = (db.getShop().adminWhatsappPhones ?? []).length;
    const envAdminCount = getAllowedAdminWhatsAppPhones().length;
    const ownerUserPhones = db.listUsers().filter((u) => (u.role === 'owner' || u.role === 'salesman') && u.phone).length;

    res.json({
      configured: isMetaWhatsAppConfigured(),
      hasVerifyToken: Boolean(process.env.WHATSAPP_VERIFY_TOKEN?.trim()),
      hasAppSecret: Boolean(process.env.META_APP_SECRET?.trim()),
      cloudinaryConfigured: getCloudinaryStatus().configured,
      postgresConfigured: isSqlConfigured(),
      adminPhoneCount: shopAdminCount + envAdminCount + ownerUserPhones,
      callbackUrlHint: `${proto}://${host}/api/whatsapp/webhook`,
      phoneNumberId: phoneNumberId || null,
      phoneStatus,
      phoneError,
      wabaId,
      subscribedApps,
      subscribedAppsError,
      recentEvents: mergedEvents,
    });
  });

  app.post('/api/admin/whatsapp/subscribe-waba', requireStaffRole(['owner']), async (req, res) => {
    const token = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
    if (!token) {
      return res.status(400).json({ error: 'WHATSAPP_ACCESS_TOKEN is not configured on this server.' });
    }
    const wabaId = String(req.body?.wabaId ?? '').trim().replace(/[^\d]/g, '');
    if (!wabaId || wabaId.length < 8) {
      return res.status(400).json({ error: 'Enter a valid numeric Messaging Account (WABA) ID.' });
    }

    try {
      const subPost = await fetch(`https://graph.facebook.com/v21.0/${wabaId}/subscribed_apps`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8_000),
      });
      const subPostJson = (await subPost.json()) as { success?: boolean; error?: { message?: string; code?: number } };
      if (!subPost.ok) {
        return res.status(400).json({
          ok: false,
          error: subPostJson.error?.message || `Meta returned HTTP ${subPost.status}`,
          code: subPostJson.error?.code,
        });
      }

      await saveWhatsappWabaIdSql(wabaId);

      const subGet = await fetch(`https://graph.facebook.com/v21.0/${wabaId}/subscribed_apps`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8_000),
      });
      const subGetJson = (await subGet.json()) as { data?: unknown[] };

      res.json({
        ok: true,
        wabaId,
        subscribedApps: subGetJson.data ?? [],
      });
    } catch (err) {
      res.status(502).json({ ok: false, error: (err as Error).message });
    }
  });

  // --- Protected Admin Summary, Paginated Lists, Insights, Overview, Settings, Staff Access ---
  const computeAdminSummaryPayload = () => {
    const shop = db.getShop();
    const leads = db.listLeads();
    const orders = db.listOrders();
    const allFabrics = db.listFabrics(true);
    const metrics = computeMerchantMetrics({
      txs: db.listMpesaTransactions(),
      leads,
      orders,
      fabrics: allFabrics,
      rolls: db.listRolls(),
    });

    return {
      shop: {
        id: shop.id,
        name: shop.name,
        mpesaShortcode: shop.mpesaShortcode,
        whatsappOfficialNumber: shop.whatsappOfficialNumber,
        adminWhatsappPhones: shop.adminWhatsappPhones ?? [],
        visitFeeKes: shop.visitFeeKes,
        featureFlags: shop.featureFlags,
      },
      kpis: {
        paidTodayEatKes: metrics.paidTodayEatKes,
        paidTodayKes: metrics.paidTodayEatKes,
        paidTodayTxCount: metrics.paidTodayTxCount,
        paidThisMonthEatKes: metrics.paidThisMonthEatKes,
        paidThisMonthTxCount: metrics.paidThisMonthTxCount,
        displayMonth: metrics.eat.displayMonth,
        totalCollectedKes: metrics.totalCollectedKes,
        outstandingBalancesKes: metrics.outstandingBalancesKes,
        ordersWithBalanceCount: metrics.ordersWithBalanceCount,
        readyToCollectKes: metrics.readyToCollectKes,
        readyToCollectCount: metrics.readyToCollectCount,
        openPipelineKes: metrics.openQuotesValueKes,
        openQuotesCount: metrics.openQuotesCount,
        unansweredCount: metrics.unansweredCount,
        lowStockCount: metrics.lowStockCount,
        // Legacy aliases preserved for existing integrations
        todayMpesaKes: metrics.totalCollectedKes,
        openQuotesKes: metrics.openQuotesValueKes,
        slaBreachesCount: metrics.unansweredCount,
      },
      counts: {
        quotesTotal: leads.length,
        quotesNeedsReply: metrics.unansweredCount,
        ordersTotal: orders.length,
        fabricsTotal: allFabrics.length,
        lowStockCount: metrics.lowStockCount,
      },
    };
  };

  app.get('/api/admin/summary', requireStaffRole(['owner']), (_req, res) => {
    res.json(computeAdminSummaryPayload());
  });

  app.get('/api/admin/orders', requireStaffRole(['owner']), (req, res) => {
    const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const limit = Math.max(1, Math.min(100, Number.parseInt(String(req.query.limit ?? '20'), 10) || 20));
    const status = String(req.query.status ?? 'all').trim().toLowerCase();
    const q = String(req.query.q ?? '').trim().toLowerCase();

    let list = db.listOrders();
    if (status && status !== 'all') {
      const upperTarget = status.toUpperCase();
      list = list.filter((o) => {
        if (o.status.toLowerCase() === status) return true;
        return resolveOrderLifecycleStage(o) === upperTarget;
      });
    }
    if (q) {
      list = list.filter(
        (o) =>
          o.orderCode.toLowerCase().includes(q) ||
          o.customerName.toLowerCase().includes(q) ||
          o.customerPhone.toLowerCase().includes(q) ||
          o.estateOrTown.toLowerCase().includes(q)
      );
    }
    const staffNamesById: Record<string, string> = {};
    for (const u of db.listUsers()) {
      staffNamesById[u.id] = u.fullName;
    }
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const offset = (page - 1) * limit;
    res.json({
      orders: list.slice(offset, offset + limit),
      page,
      limit,
      total,
      totalPages,
      staffNamesById,
    });
  });

  app.get('/api/admin/leads', requireStaffRole(['owner']), (req, res) => {
    const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const limit = Math.max(1, Math.min(100, Number.parseInt(String(req.query.limit ?? '20'), 10) || 20));
    const status = String(req.query.status ?? 'all').trim().toLowerCase();
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const period = normalizeLeadPeriod(req.query.period);
    const now = new Date();
    const slaThresholdMinutes = db.getDailySummaryConfig().slaThresholdMinutes || 15;

    const allLeads = db.listLeads();
    const allOrders = db.listOrders();
    const staffNamesById: Record<string, string> = {};
    for (const u of db.listUsers()) {
      staffNamesById[u.id] = u.fullName;
    }
    const linkedOrdersByLeadId: Record<string, { orderId: string; orderCode: string; status: string; trackingToken: string }> = {};
    for (const order of allOrders) {
      if (order.leadId) {
        linkedOrdersByLeadId[order.leadId] = {
          orderId: order.id,
          orderCode: order.orderCode,
          status: order.status,
          trackingToken: order.trackingToken,
        };
      }
    }

    const openLeads = allLeads.filter(isOpenQuoteLead);
    const counts = {
      open: openLeads.length,
      needs_followup: allLeads.filter(isLeadNeedingReply).length,
      called: allLeads.filter(isLeadCalledStatus).length,
      visit_booked: allLeads.filter(isLeadVisitBookedStatus).length,
      converted: allLeads.filter((l) => l.status === 'converted' && isLeadInPeriod(l, period, now)).length,
      lost: allLeads.filter((l) => l.status === 'lost' && isLeadInPeriod(l, period, now)).length,
      all: allLeads.length,
      overdueCount: allLeads.filter((l) => isLeadOverdue(l, slaThresholdMinutes, now)).length,
      openEstKes: openLeads.reduce((sum, l) => sum + getLeadMidpointKes(l), 0),
    };

    let list = [...allLeads];
    const searchOverrodeFilters = Boolean(q);

    if (searchOverrodeFilters) {
      // Search always looks across all statuses and all time so archived converted quotes are 1 second away
      list = list.filter(
        (l) =>
          l.leadCode.toLowerCase().includes(q) ||
          String(l.customerName ?? '').toLowerCase().includes(q) ||
          l.customerPhone.toLowerCase().includes(q) ||
          String(l.estate ?? '').toLowerCase().includes(q) ||
          String(l.sourceChannel ?? '').toLowerCase().includes(q) ||
          String(l.assignedTo ?? '').toLowerCase().includes(q) ||
          String(l.measuredSummary ?? '').toLowerCase().includes(q)
      );
    } else if (status && status !== 'all') {
      if (status === 'open') {
        list = list.filter(isOpenQuoteLead);
      } else if (status === 'needs_followup') {
        list = list.filter(isLeadNeedingReply);
      } else if (status === 'called' || status === 'contacted') {
        list = list.filter(isLeadCalledStatus);
      } else if (status === 'visit_booked' || status === 'booked') {
        list = list.filter(isLeadVisitBookedStatus);
      } else if (status === 'converted') {
        list = list.filter((l) => l.status === 'converted' && isLeadInPeriod(l, period, now));
      } else if (status === 'lost') {
        list = list.filter((l) => l.status === 'lost' && isLeadInPeriod(l, period, now));
      } else {
        list = list.filter((l) => l.status.toLowerCase() === status);
      }
    } else {
      // "all" keeps open quotes visible while scoping closed quotes (converted/lost) to the chosen period
      list = list.filter((l) => !isLeadClosedStatus(l) || isLeadInPeriod(l, period, now));
    }

    // Smart stage-aware sorting
    const getCreatedMs = (l: { createdAt: string }) => {
      const ms = new Date(l.createdAt).getTime();
      return Number.isFinite(ms) ? ms : 0;
    };
    if (!searchOverrodeFilters && (status === 'open' || status === 'needs_followup')) {
      list.sort((a, b) => {
        const aOverdue = isLeadOverdue(a, slaThresholdMinutes, now) ? 0 : 1;
        const bOverdue = isLeadOverdue(b, slaThresholdMinutes, now) ? 0 : 1;
        if (aOverdue !== bOverdue) return aOverdue - bOverdue;
        const aReply = isLeadNeedingReply(a) ? 0 : 1;
        const bReply = isLeadNeedingReply(b) ? 0 : 1;
        if (aReply !== bReply) return aReply - bReply;
        // Oldest waiting first (FIFO) so no customer slips through
        return getCreatedMs(a) - getCreatedMs(b);
      });
    } else if (!searchOverrodeFilters && (status === 'called' || status === 'contacted')) {
      list.sort((a, b) => getCreatedMs(a) - getCreatedMs(b));
    } else if (!searchOverrodeFilters && (status === 'visit_booked' || status === 'booked')) {
      list.sort((a, b) => getLeadMidpointKes(b) - getLeadMidpointKes(a) || getCreatedMs(a) - getCreatedMs(b));
    } else {
      list.sort((a, b) => getCreatedMs(b) - getCreatedMs(a));
    }

    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const offset = (page - 1) * limit;
    res.json({
      leads: list.slice(offset, offset + limit),
      page,
      limit,
      total,
      totalPages,
      counts,
      linkedOrdersByLeadId,
      staffNamesById,
      meta: {
        period,
        periodLabel: getLeadPeriodLabel(period, now),
        slaThresholdMinutes,
        searchOverrodeFilters,
      },
    });
  });

  app.patch('/api/admin/leads/:id/status', requireStaffRole(['owner']), async (req, res) => {
    const lead = db.getLeadById(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Quote lead not found.' });
    const parsed = leadStatusPatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid quote status.' });
    }
    lead.status = parsed.data.status;
    if (parsed.data.lostReason !== undefined) {
      lead.lostReason = parsed.data.lostReason ? parsed.data.lostReason : undefined;
    }
    if (parsed.data.nextActionAt !== undefined) {
      lead.nextActionAt = parsed.data.nextActionAt ? parsed.data.nextActionAt : undefined;
    }
    res.locals.skipFullSqlPersist = true;
    await upsertSingleLeadSql(lead);
    res.json({ ok: true, lead });
  });

  app.get('/api/admin/insights', requireStaffRole(['owner']), (_req, res) => {
    const allOrders = db.listOrders();
    const allLeads = db.listLeads();
    const allPayments = db.listOrderPayments();
    res.json({
      attribution: computeMarketingAttribution(),
      mpesaTransactions: db.listMpesaTransactions(),
      lowStockAlerts: db.listLowStockAlerts(),
      slaLogs: db.listSlaLogs(),
      pulseDigest: buildDailyOwnerPulseDigest(),
      orderPayments: allPayments,
      paymentLedgerSummary: computePaymentAndFundiSummary(allPayments, allOrders),
      repAttribution: computeRepAttribution(allLeads, allOrders),
    });
  });

  app.get('/api/admin/overview', requireStaffRole(['owner']), (_req, res) => {
    const summary = computeAdminSummaryPayload();
    res.json({
      shop: summary.shop,
      kpis: summary.kpis,
      counts: summary.counts,
      attribution: computeMarketingAttribution(),
      leads: db.listLeads(),
      orders: db.listOrders(),
      fabrics: db.listFabrics(true),
      rolls: db.listRolls(),
      users: db.listUsers().map(({ passwordHash: _ph, passwordSalt: _ps, ...safe }) => safe),
      slaLogs: db.listSlaLogs(),
      lowStockAlerts: db.listLowStockAlerts(),
      outbox: db.listOutbox(),
      pulseDigest: buildDailyOwnerPulseDigest(),
      mpesaTransactions: db.listMpesaTransactions(),
    });
  });

  app.patch('/api/shop/settings', requireStaffRole(['owner']), async (req, res) => {
    const parsed = shopSettingsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid shop settings.' });
    }
    const shop = db.getShop();
    const body = parsed.data;
    if (body.name) {
      shop.name = body.name;
    }
    if (body.mpesaShortcode) {
      shop.mpesaShortcode = body.mpesaShortcode;
    }
    if (body.whatsappOfficialNumber) {
      try {
        shop.whatsappOfficialNumber = normalizeEastAfricaPhone(body.whatsappOfficialNumber);
      } catch {
        return res.status(400).json({ error: 'Enter a valid East Africa WhatsApp number (e.g. 254722884100).' });
      }
    }
    if (body.visitFeeKes !== undefined) {
      shop.visitFeeKes = Math.round(body.visitFeeKes);
    }
    if (body.adminWhatsappPhones !== undefined) {
      const rawList = Array.isArray(body.adminWhatsappPhones)
        ? body.adminWhatsappPhones
        : body.adminWhatsappPhones
            .split(/[,\n]/)
            .map((s) => s.trim())
            .filter(Boolean);
      const normalizedPhones: string[] = [];
      for (const p of rawList) {
        try {
          normalizedPhones.push(normalizeEastAfricaPhone(String(p)));
        } catch {
          return res.status(400).json({ error: `Invalid admin WhatsApp SIM number: ${p}` });
        }
      }
      shop.adminWhatsappPhones = Array.from(new Set(normalizedPhones));
    }
    if (body.featureFlags) {
      const allowedFlagKeys: Array<keyof typeof shop.featureFlags> = [
        'enableStaffDesk',
        'enableStaffLeadLogging',
        'enableDarajaStk',
        'enableFundiWorkbench',
        'enableWholesaleCredit',
        'enableWhatsappAdminBot',
        'enableExecutiveVault',
      ];
      for (const key of allowedFlagKeys) {
        if (typeof body.featureFlags[key] === 'boolean') {
          shop.featureFlags[key] = body.featureFlags[key] as boolean;
        }
      }
    }
    res.locals.skipFullSqlPersist = true;
    await upsertShopSettingsSql(shop);
    res.json({
      ok: true,
      shop: {
        id: shop.id,
        name: shop.name,
        mpesaShortcode: shop.mpesaShortcode,
        whatsappOfficialNumber: shop.whatsappOfficialNumber,
        adminWhatsappPhones: shop.adminWhatsappPhones ?? [],
        visitFeeKes: shop.visitFeeKes,
        featureFlags: shop.featureFlags,
      },
    });
  });

  app.get('/api/admin/staff', requireStaffRole(['owner']), async (_req, res) => {
    try {
      const staff = await listAllStaffUsers();
      res.json({ staff });
    } catch (err) {
      logError('list_staff_error', err);
      res.status(500).json({ error: 'Could not load staff list.' });
    }
  });

  app.post('/api/admin/staff', requireStaffRole(['owner']), async (req, res) => {
    const parsed = addStaffSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a valid email address.' });
    }
    try {
      const email = parsed.data.email.toLowerCase();
      const fullName = parsed.data.fullName ?? '';
      const role: 'owner' | 'rep' | 'staff' | 'fundi' = parsed.data.role ?? 'rep';
      const user = await addOrApproveStaffEmail({ email, role, fullName });
      const staff = await listAllStaffUsers();
      res.locals.skipFullSqlPersist = true;
      res.status(201).json({ ok: true, user, staff });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/admin/staff/:id', requireStaffRole(['owner']), async (req: AuthenticatedRequest, res) => {
    try {
      const targetParam = String(req.params.id ?? '').trim();
      const allStaff = await listAllStaffUsers();
      const targetUser = allStaff.find(
        (u) => String(u.id) === targetParam || u.email.toLowerCase() === targetParam.toLowerCase()
      );
      if (!targetUser) return res.status(404).json({ error: 'Staff member not found.' });

      const envOwnerEmails = (process.env['OWNER_EMAILS'] ?? '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (envOwnerEmails.includes(targetUser.email.toLowerCase())) {
        return res.status(400).json({
          error: 'This email is protected by the OWNER_EMAILS environment variable and cannot be removed here.',
        });
      }

      const currentUser = req.staffUser;
      const isSelf =
        (currentUser?.id !== undefined && currentUser.id > 0 && currentUser.id === targetUser.id) ||
        (Boolean(currentUser?.email) &&
          currentUser!.email.toLowerCase() === targetUser.email.toLowerCase());
      if (isSelf) {
        return res.status(400).json({ error: 'You cannot remove your own owner access.' });
      }

      const activeOwners = allStaff.filter((u) => u.role === 'owner' && u.isActive);
      if (targetUser.role === 'owner' && targetUser.isActive && activeOwners.length <= 1) {
        return res.status(400).json({ error: 'Cannot remove the last active owner account.' });
      }

      const removed = await revokeStaffAccess(targetParam);
      if (!removed) return res.status(404).json({ error: 'Staff member not found.' });
      const staff = await listAllStaffUsers();
      res.locals.skipFullSqlPersist = true;
      res.json({ ok: true, staff });
    } catch (err) {
      logError('revoke_staff_error', err);
      res.status(500).json({ error: 'Could not remove staff access.' });
    }
  });

  app.get('/api/admin/telemetry', requireStaffRole(['owner']), async (_req, res) => {
    const logs = await listAiTelemetry(60);
    res.json({ logs });
  });

  app.get('/api/admin/backup-export', requireStaffRole(['owner']), (_req, res) => {
    const state = db.getRawState();
    const safeUsers = state.users.map(({ passwordHash: _ph, passwordSalt: _ps, ...safe }) => safe);
    res.setHeader('Content-Disposition', `attachment; filename="al-noor-backup-${new Date().toISOString().slice(0, 10)}.json"`);
    res.json({
      exportedAt: new Date().toISOString(),
      shops: state.shops,
      users: safeUsers,
      fabrics: state.fabrics,
      fabricRolls: state.fabricRolls,
      gallery: state.installationGallery,
      leads: state.leads,
      orders: state.orders,
      orderItems: state.orderItems,
      mpesaTransactions: state.mpesaTransactions,
      dailySummaryHistory: state.dailySummaryHistory,
    });
  });

  app.post('/api/admin/qa-diagnostics', requireStaffRole(['owner']), async (_req, res) => {
    const shop = db.getShop();
    const checks: Array<{ name: string; category: string; passed: boolean; detail: string; durationMs: number }> = [];

    const t1 = Date.now();
    const wideWin: WindowSpecInput = {
      id: 'qa-1',
      label: 'Balcony',
      fabricId: 'fab-trk-104',
      fabricSku: 'TRK-104',
      rollWidthCm: 280,
      retailPriceKes: 1850,
      widthCm: 300,
      heightCm: 240,
      fullness: 2.5,
      pleatStyle: 'ripple_wave',
      hardwareType: 'ceiling_track',
      includeSheer: true,
      includeBlackoutLining: false,
    };
    const narrowWin: WindowSpecInput = { ...wideWin, id: 'qa-2', rollWidthCm: 140, fullness: 2.0, includeSheer: false };
    const qRes = calculateRoomQuote([wideWin, narrowWin], shop.pricingRules);
    checks.push({
      name: 'Parametric Curtain Math (280cm Wide vs 140cm Drop)',
      category: 'Math Engine',
      passed: qRes.perWindow[0].mainMeters === 8.0 && qRes.perWindow[1].mainMeters === 14.0,
      detail: `280cm->${qRes.perWindow[0].mainMeters}m (${qRes.perWindow[0].calculationMode}) · 140cm->${qRes.perWindow[1].mainMeters}m (${qRes.perWindow[1].calculationMode})`,
      durationMs: Date.now() - t1,
    });

    const t2 = Date.now();
    const { AtelierRepository } = await import('./src/lib/db/repository.ts');
    const isoRepo = new AtelierRepository();
    isoRepo.addRoll({
      id: 'qa-roll',
      fabricId: 'qa-fab',
      rollCode: 'QA-R01',
      dyeLot: 'LOT-QA',
      initialMeters: 15,
      availableMeters: 15,
      reservedMeters: 0,
      status: 'in_stock',
      updatedAt: new Date().toISOString(),
    });
    const race = await Promise.all(
      Array.from({ length: 10 }, () => reserveFabricMetersAtomic({ fabricId: 'qa-fab', metersNeeded: 10 }, isoRepo))
    );
    const raceSuccess = race.filter((r) => r.ok).length;
    checks.push({
      name: 'Atomic Roll Lock Concurrency (10 parallel 10m requests on 15m roll)',
      category: 'Inventory Mutex',
      passed: raceSuccess === 1,
      detail: `${raceSuccess} succeeded, ${10 - raceSuccess} cleanly rejected (INSUFFICIENT_DYELOT_STOCK)`,
      durationMs: Date.now() - t2,
    });

    const t3 = Date.now();
    const stk = await initiateStkPushAsync(
      { phone: '0722109876', amountKes: 1000, purpose: 'visit_fee', leadId: 'lead-1' },
      isoRepo
    );
    const replays = await Promise.all(
      Array.from({ length: 5 }, () =>
        processDarajaCallback(
          { eventId: 'qa-replay-1', checkoutRequestId: stk.checkoutRequestId, resultCode: 0, mpesaReceipt: 'QA99999' },
          isoRepo
        )
      )
    );
    const nonDedup = replays.filter((r) => 'deduplicated' in r && !r.deduplicated).length;
    checks.push({
      name: 'Daraja STK Webhook Idempotency (5x Concurrent Replay)',
      category: 'M-Pesa Security',
      passed: nonDedup === 1,
      detail: `1 processed, ${5 - nonDedup} deduplicated safely`,
      durationMs: Date.now() - t3,
    });

    const t4 = Date.now();
    const aiTrace = await ingestWhatsAppCatalogMessage(
      'Hii ni Turkish velvet beige TRK-205, retail elfu moja mia nane, wholesale 950, rolls arobaini, blackout 100%',
      { repo: isoRepo, simulateFault: 'timeout', timeoutMs: 25 }
    );
    checks.push({
      name: 'WhatsApp AI 4s Timeout & Swahili Numeral Fallback',
      category: 'Bounded AI',
      passed:
        aiTrace.stageUsed === 'deterministic_regex_fallback' &&
        aiTrace.parsed.retailPriceKes === 1800 &&
        aiTrace.parsed.rollCount === 40,
      detail: `Fallback parsed TRK-205 · KES ${aiTrace.parsed.retailPriceKes} · ${aiTrace.parsed.rollCount} rolls · Draft protected`,
      durationMs: Date.now() - t4,
    });

    res.json({
      allPassed: checks.every((c) => c.passed),
      checks,
      ranAt: new Date().toISOString(),
    });
  });

  // --- Shared Daily Summary Config Patch Helper ---
  const applyDailySummaryConfigPatch = (
    body: Record<string, unknown>
  ): { ok: true; patch: Record<string, unknown> } | { ok: false; error: string } => {
    const patch: Record<string, unknown> = {};
    if (typeof body.autoSendEnabled === 'boolean') patch.autoSendEnabled = body.autoSendEnabled;
    if (typeof body.pausedIndefinitely === 'boolean') {
      patch.pausedIndefinitely = body.pausedIndefinitely;
      if (body.pausedIndefinitely) {
        patch.autoSendEnabled = false;
        patch.pausedUntilIso = null;
      }
    }
    if (body.pausedUntilIso === null) {
      patch.pausedUntilIso = null;
    } else if (typeof body.pausedUntilIso === 'string' && body.pausedUntilIso.trim()) {
      const dt = new Date(body.pausedUntilIso);
      if (!Number.isFinite(dt.getTime())) {
        return { ok: false, error: 'pausedUntilIso must be a valid ISO timestamp.' };
      }
      patch.pausedUntilIso = dt.toISOString();
      patch.pausedIndefinitely = false;
      patch.autoSendEnabled = true;
    }
    if (body.pauseDays !== undefined) {
      const days = Number(body.pauseDays);
      if (!Number.isFinite(days) || days < 1 || days > 365) {
        return { ok: false, error: 'pauseDays must be between 1 and 365.' };
      }
      patch.pausedUntilIso = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
      patch.pausedIndefinitely = false;
      patch.autoSendEnabled = true;
    }
    if (body.resume === true) {
      patch.autoSendEnabled = true;
      patch.pausedIndefinitely = false;
      patch.pausedUntilIso = null;
    }
    if (body.sendHourEat !== undefined) {
      const h = Number(body.sendHourEat);
      if (!Number.isInteger(h) || h < 0 || h > 23) {
        return { ok: false, error: 'sendHourEat must be an integer between 0 and 23.' };
      }
      patch.sendHourEat = h;
    }
    if (body.sendMinuteEat !== undefined) {
      const m = Number(body.sendMinuteEat);
      if (!Number.isInteger(m) || m < 0 || m > 59) {
        return { ok: false, error: 'sendMinuteEat must be an integer between 0 and 59.' };
      }
      patch.sendMinuteEat = m;
    }
    if (body.lowStockThresholdMeters !== undefined) {
      const t = Number(body.lowStockThresholdMeters);
      if (!Number.isFinite(t) || t < 1 || t > 100) {
        return { ok: false, error: 'lowStockThresholdMeters must be between 1 and 100.' };
      }
      patch.lowStockThresholdMeters = t;
    }
    if (body.slaThresholdMinutes !== undefined) {
      const s = Number(body.slaThresholdMinutes);
      if (!Number.isInteger(s) || s < 5 || s > 240) {
        return { ok: false, error: 'slaThresholdMinutes must be between 5 and 240.' };
      }
      patch.slaThresholdMinutes = s;
    }
    if (Array.isArray(body.recipientPhones)) {
      const cleaned = body.recipientPhones
        .map((p: unknown) => String(p ?? '').trim())
        .filter((p: string) => p.length >= 9 && p.length <= 20)
        .slice(0, 10);
      if (cleaned.length === 0) {
        return { ok: false, error: 'Provide at least one valid WhatsApp recipient number.' };
      }
      patch.recipientPhones = cleaned;
    }
    if (body.includedSections && typeof body.includedSections === 'object') {
      const allowedKeys = [
        'revenue',
        'pipeline',
        'staffSla',
        'marketing',
        'ordersLogistics',
        'inventory',
        'fundiFloor',
        'recommendations',
      ];
      const sectionPatch: Record<string, boolean> = {};
      const src = body.includedSections as Record<string, unknown>;
      for (const key of allowedKeys) {
        if (typeof src[key] === 'boolean') {
          sectionPatch[key] = src[key] as boolean;
        }
      }
      patch.includedSections = sectionPatch;
    }
    return { ok: true, patch };
  };

  // --- On-Demand Comprehensive Analytics & Daily Broadcast Controls (Admin / Owner) ---
  app.get('/api/admin/analytics-report', requireStaffRole(['owner', 'rep', 'staff']), (_req, res) => {
    const bundle = buildComprehensiveAnalyticsBundle(db);
    res.json({ bundle, history: db.listDailySummaryHistory().slice(0, 15) });
  });

  app.get('/api/admin/daily-summary/config', requireStaffRole(['owner']), (_req, res) => {
    res.json({
      config: db.getDailySummaryConfig(),
      history: db.listDailySummaryHistory().slice(0, 15),
    });
  });

  app.patch('/api/admin/daily-summary/config', requireStaffRole(['owner']), async (req, res) => {
    const validated = applyDailySummaryConfigPatch((req.body ?? {}) as Record<string, unknown>);
    if (!validated.ok) return res.status(400).json({ error: validated.error });
    const config = db.updateDailySummaryConfig(validated.patch);
    await persistFullStateToSql(db).catch((err) => logError('persist_daily_config_error', err));
    res.json({ ok: true, config, bundle: buildComprehensiveAnalyticsBundle(db) });
  });

  app.post('/api/admin/daily-summary/send-now', requireStaffRole(['owner']), async (req, res) => {
    const phones = Array.isArray(req.body?.recipientPhones)
      ? req.body.recipientPhones.map((p: unknown) => String(p ?? '').trim()).filter(Boolean)
      : undefined;
    const { record, deliveries } = await dispatchDailySummaryToWhatsAppAsync(
      { trigger: 'manual_portal', recipientPhones: phones, includeInteractiveControls: true },
      db
    );
    await persistFullStateToSql(db).catch((err) => logError('persist_daily_send_error', err));
    res.status(201).json({
      ok: true,
      record,
      deliveries,
      config: db.getDailySummaryConfig(),
      history: db.listDailySummaryHistory().slice(0, 15),
    });
  });

  // --- Cloud Scheduler Cron Endpoint (Protected by CRON_SECRET) ---
  app.post('/api/internal/daily-summary/run', requireCronSecret, async (req, res) => {
    try {
      const force = req.query.force === '1' || req.body?.force === true;
      const result = await checkAndRunScheduledDailySummaryAsync(db, new Date(), {
        force,
        onAfterDispatch: () => persistFullStateToSql(db).catch((err) => logError('persist_cron_summary_error', err)),
      });
      if (result.skippedReason) {
        return res.status(200).json({ ok: true, skipped: true, reason: result.skippedReason, config: db.getDailySummaryConfig() });
      }
      res.status(201).json({ ok: true, skipped: false, ...result, config: db.getDailySummaryConfig() });
    } catch (err) {
      logError('cron_daily_summary_error', err);
      res.status(500).json({ error: 'Scheduled summary dispatch failed.' });
    }
  });

  // --- Hidden Password-Protected Executive Daily Summary Portal (/executive) ---
  app.get('/api/executive/status', (_req, res) => {
    res.json(getAuthStatus(db));
  });

  app.post('/api/executive/setup', (req, res) => {
    const { password } = req.body ?? {};
    const claimed = claimInitialExecutivePassword(String(password ?? ''), db);
    if (!claimed.ok) {
      return res.status(claimed.status).json({ error: claimed.error });
    }
    const session = issueExecutiveSessionToken();
    res.status(201).json({ ok: true, ...session, mode: 'claimed_password' });
  });

  app.post('/api/executive/login', (req, res) => {
    const { password } = req.body ?? {};
    const check = verifyExecutivePasscode(String(password ?? ''), getClientRateLimitKey(req), db);
    if (!check.ok) {
      return res.status(check.status).json({ error: check.error });
    }
    const session = issueExecutiveSessionToken();
    res.json({ ok: true, ...session });
  });

  app.post('/api/executive/change-password', requireExecutiveAuth, (req, res) => {
    const { currentPassword, newPassword } = req.body ?? {};
    const result = changeExecutivePassword(
      String(currentPassword ?? ''),
      String(newPassword ?? ''),
      getClientRateLimitKey(req),
      db
    );
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    res.json({ ok: true });
  });

  app.get('/api/executive/summary', requireExecutiveAuth, (_req, res) => {
    const summary = buildExecutiveDailySummary(db);
    const history = db.listDailySummaryHistory();
    res.json({
      summary,
      history,
      authMode: getAuthStatus(db).mode,
    });
  });

  app.get('/api/executive/analytics-report', requireExecutiveAuth, (_req, res) => {
    const bundle = buildComprehensiveAnalyticsBundle(db);
    res.json({ bundle, history: db.listDailySummaryHistory().slice(0, 20) });
  });

  app.patch('/api/executive/config', requireExecutiveAuth, async (req, res) => {
    const validated = applyDailySummaryConfigPatch((req.body ?? {}) as Record<string, unknown>);
    if (!validated.ok) return res.status(400).json({ error: validated.error });
    db.updateDailySummaryConfig(validated.patch);
    await persistFullStateToSql(db).catch((err) => logError('persist_exec_config_error', err));
    res.json({
      ok: true,
      summary: buildExecutiveDailySummary(db),
      history: db.listDailySummaryHistory(),
    });
  });

  app.post('/api/executive/send-now', requireExecutiveAuth, async (req, res) => {
    const phones = Array.isArray(req.body?.recipientPhones)
      ? req.body.recipientPhones.map((p: unknown) => String(p ?? '').trim()).filter(Boolean)
      : undefined;
    const { record, deliveries } = await dispatchDailySummaryToWhatsAppAsync(
      { trigger: 'manual_portal', recipientPhones: phones },
      db
    );
    res.status(201).json({
      ok: true,
      record,
      deliveries,
      history: db.listDailySummaryHistory(),
      summary: buildExecutiveDailySummary(db),
    });
  });

  app.post('/api/executive/inquiry', requireExecutiveAuth, async (req, res) => {
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    if (!question || question.length > 1000) {
      return res.status(400).json({ error: 'Enter a question between 1 and 1000 characters.' });
    }
    try {
      const result = await runExecutiveInquiry(question, { repo: db });
      res.json(result);
    } catch (err) {
      logError('executive_inquiry_error', err);
      res.status(500).json({ error: 'Could not run live ledger inquiry.' });
    }
  });

  // --- Admin B2B Wholesale Dealer Management (Protected) ---
  app.get('/api/executive/dealers', requireExecutiveAuth, (_req, res) => {
    res.json(listWholesaleDealersSummary(db));
  });

  app.post('/api/executive/dealers', requireExecutiveAuth, (req, res) => {
    const body = req.body ?? {};
    const result = createWholesaleDealer(
      {
        fullName: body.fullName,
        companyOrTown: body.companyOrTown,
        phone: body.phone,
        creditLimitKes: body.creditLimitKes,
        accessMode: body.accessMode,
        password: body.password,
      },
      db
    );
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    res.status(201).json({ ok: true, dealer: result.dealer, ...listWholesaleDealersSummary(db) });
  });

  app.patch('/api/executive/dealers/:id', requireExecutiveAuth, (req, res) => {
    const body = req.body ?? {};
    const result = updateWholesaleDealer(
      req.params.id,
      {
        fullName: body.fullName,
        companyOrTown: body.companyOrTown,
        phone: body.phone,
        creditLimitKes: body.creditLimitKes,
        creditUsedKes: body.creditUsedKes,
        isActive: body.isActive,
        accessMode: body.accessMode,
      },
      db
    );
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    res.json({ ok: true, dealer: result.dealer, ...listWholesaleDealersSummary(db) });
  });

  app.post('/api/executive/dealers/:id/reset-password', requireExecutiveAuth, (req, res) => {
    const result = setWholesaleDealerPassword(req.params.id, String(req.body?.password ?? ''), db);
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    res.json({ ok: true, dealer: result.dealer, ...listWholesaleDealersSummary(db) });
  });

  // Safe JSON error handler for unexpected exceptions
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    logError('unhandled_express_error', err);
    res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}

async function startServer() {
  const app = createApp();
  const port = Number(process.env.PORT || 3000);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distCandidates = [
      __dirname,
      path.resolve(__dirname, 'dist'),
      path.resolve(process.cwd(), 'dist'),
    ];
    const distPath =
      distCandidates.find((candidate) => fs.existsSync(path.join(candidate, 'index.html'))) ||
      path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build not found');
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    startDailySummaryScheduler(db, {
      onAfterDispatch: () =>
        persistFullStateToSql(db).catch((err) => logError('persist_scheduler_summary_error', err)),
    });
    console.log(`Al-Noor Atelier server listening on http://localhost:${port}`);
  });
}

// Keep reference used for graceful manual flushes if imported externally
export { persistFullStateToSql };

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  startServer();
}
