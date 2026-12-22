import 'dotenv/config';
import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { dbSql, isSqlConfigured } from './src/db/index.ts';
import {
  claimWebhookIdempotencyKey,
  ensureHydratedFromSql,
  getHeroImageUrlFromSql,
  persistFullStateToSql,
  scheduleSqlPersist,
  setHeroImageUrlInSql,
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
  dispatchDailySummaryToWhatsAppAsync,
  startDailySummaryScheduler,
} from './src/lib/daily-summary.ts';
import { db } from './src/lib/db/repository.ts';
import { adminAuth } from './src/lib/firebase-admin.ts';
import { reserveFabricMetersAtomic } from './src/lib/inventory.ts';
import { getDarajaConfig, queryDarajaStkLive } from './src/lib/integrations/daraja-client.ts';
import {
  downloadWhatsAppMediaAsDataUrl,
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
  initiateStkPushAsync,
  processC2bPaybill,
  processDarajaCallback,
  queryStkStatus,
  reconcilePendingStkPayments,
} from './src/lib/mpesa.ts';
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
          if (res.statusCode < 400) {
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

  app.post('/api/fabrics', requireStaffRole(['owner']), (req, res) => {
    const body = req.body ?? {};
    const name = String(body.name ?? '').trim();
    const rawSku = String(body.sku ?? '').trim().toUpperCase();
    const retailPriceKes = Math.round(Number(body.retailPriceKes));
    const wholesaleBase = Math.round(
      Number(body.wholesalePriceKes ?? (Number.isFinite(retailPriceKes) ? retailPriceKes * 0.65 : 0))
    );
    const rollWidthRaw = Number(body.rollWidthCm ?? 280);
    const rollWidthCm: 140 | 280 | 300 = rollWidthRaw === 140 ? 140 : rollWidthRaw === 300 ? 300 : 280;
    const rollLengthM = Math.max(5, Math.min(200, Number(body.rollLengthM ?? 30) || 30));
    const rollCount = Math.max(1, Math.min(50, Math.round(Number(body.rollCount ?? 5) || 5)));
    const categoryRaw = String(body.category ?? 'main_curtain');
    const category =
      categoryRaw === 'sheer' || categoryRaw === 'blackout_lining' || categoryRaw === 'blinds'
        ? categoryRaw
        : 'main_curtain';

    if (!name || !rawSku) {
      return res.status(400).json({ error: 'Curtain name and SKU are required.' });
    }
    if (!Number.isFinite(retailPriceKes) || retailPriceKes < 100) {
      return res.status(400).json({ error: 'Enter a valid retail price (minimum KES 100/m).' });
    }
    if (db.getFabricBySku(rawSku)) {
      return res.status(409).json({ error: `A fabric with SKU ${rawSku} already exists.` });
    }

    const safeWholesale = Math.max(100, Math.min(retailPriceKes, Number.isFinite(wholesaleBase) ? wholesaleBase : Math.round(retailPriceKes * 0.65)));
    const id = `fab-${rawSku.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`;
    const uploadedPhotoUrl = typeof body.photoUrl === 'string' && body.photoUrl.trim() ? body.photoUrl.trim() : undefined;
    let safePhotoUrl: string | undefined;
    if (uploadedPhotoUrl) {
      const check = validateSafeHttpsImageUrl(uploadedPhotoUrl);
      if (!check.ok || !check.url) return res.status(400).json({ error: check.error });
      safePhotoUrl = buildOptimizedCloudinaryUrl(check.url);
    }

    const swatchHex = typeof body.swatchHex === 'string' && /^#[0-9a-fA-F]{6}$/.test(body.swatchHex) ? body.swatchHex : '#6E6256';
    const fabric = {
      id,
      shopId: db.getShop().id,
      sku: rawSku,
      name,
      category: category as 'main_curtain' | 'sheer' | 'blackout_lining' | 'blinds',
      origin: String(body.origin ?? 'Turkey').trim() || 'Turkey',
      rollWidthCm,
      blackoutRating: Math.max(0, Math.min(100, Number(body.blackoutRating ?? 85) || 85)),
      retailPriceKes,
      wholesaleTiers: {
        tier1_1_4: safeWholesale,
        tier2_5_14: Math.max(100, Math.round(safeWholesale * 0.94)),
        tier3_15_plus: Math.max(100, Math.round(safeWholesale * 0.88)),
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
        styleTag: String(body.styleTag ?? 'Shop Addition').trim() || 'Shop Addition',
        torchTestNote: 'Added via Fabrics & Prices manager.',
        lightPassPercent: category === 'sheer' ? 75 : 10,
        uploadedPhotoUrl: safePhotoUrl,
      },
      estateTags: ['Kilimani', 'Eastleigh'],
      isPublished: body.isPublished !== false,
      isNewArrival: true,
      createdAt: new Date().toISOString(),
    };

    const result = db.addOrUpdateFabric(fabric, rollCount, rollLengthM);
    res.status(201).json({
      ok: true,
      fabric: db.listFabrics(true).find((f) => f.id === result.fabric.id) ?? result.fabric,
      rollsCreated: result.rollsCreated,
    });
  });

  app.patch('/api/fabrics/:id', requireStaffRole(['owner']), (req, res) => {
    const rawState = db.getRawState();
    const fab = rawState.fabrics.find((f) => f.id === req.params.id);
    if (!fab) return res.status(404).json({ error: 'Fabric not found' });
    const body = req.body ?? {};

    if (typeof body.name === 'string' && body.name.trim()) {
      fab.name = body.name.trim();
    }
    if (body.retailPriceKes !== undefined) {
      const rp = Math.round(Number(body.retailPriceKes));
      if (!Number.isFinite(rp) || rp < 100) {
        return res.status(400).json({ error: 'Retail price must be at least KES 100/m.' });
      }
      fab.retailPriceKes = rp;
    }
    if (body.wholesalePriceKes !== undefined) {
      const wp = Math.round(Number(body.wholesalePriceKes));
      if (!Number.isFinite(wp) || wp < 100) {
        return res.status(400).json({ error: 'Wholesale price must be at least KES 100/m.' });
      }
      fab.wholesaleTiers = {
        tier1_1_4: wp,
        tier2_5_14: Math.max(100, Math.round(wp * 0.94)),
        tier3_15_plus: Math.max(100, Math.round(wp * 0.88)),
      };
    } else if (body.wholesaleTiers && typeof body.wholesaleTiers === 'object') {
      const t1 = Math.round(Number(body.wholesaleTiers.tier1_1_4 ?? fab.wholesaleTiers.tier1_1_4));
      const t2 = Math.round(Number(body.wholesaleTiers.tier2_5_14 ?? fab.wholesaleTiers.tier2_5_14));
      const t3 = Math.round(Number(body.wholesaleTiers.tier3_15_plus ?? fab.wholesaleTiers.tier3_15_plus));
      if (t1 >= 100 && t2 >= 100 && t3 >= 100) {
        fab.wholesaleTiers = { tier1_1_4: t1, tier2_5_14: t2, tier3_15_plus: t3 };
      }
    }
    if (body.rollWidthCm !== undefined) {
      const rw = Number(body.rollWidthCm);
      if (rw === 140 || rw === 280 || rw === 300) {
        fab.rollWidthCm = rw;
      }
    }
    if (typeof body.isPublished === 'boolean') {
      fab.isPublished = body.isPublished;
    }
    if (body.rollLengthM !== undefined) {
      const len = Number(body.rollLengthM);
      if (!Number.isFinite(len) || len < 5 || len > 200) {
        return res.status(400).json({ error: 'Roll length must be between 5m and 200m.' });
      }
      fab.standardRollMeters = len;
      const fabRolls = rawState.fabricRolls.filter((r) => r.fabricId === fab.id);
      if (fabRolls.length === 0) {
        rawState.fabricRolls.push({
          id: `roll-${fab.sku}-1-${Date.now()}`,
          fabricId: fab.id,
          rollCode: `${fab.sku}-R01`,
          dyeLot: 'LOT-SHOP',
          initialMeters: len,
          availableMeters: len,
          reservedMeters: 0,
          status: 'in_stock',
          updatedAt: new Date().toISOString(),
        });
      } else {
        for (const r of fabRolls) {
          r.initialMeters = len;
          r.updatedAt = new Date().toISOString();
        }
      }
    }

    res.json({
      ok: true,
      fabric: db.listFabrics(true).find((f) => f.id === fab.id) ?? fab,
    });
  });

  app.patch('/api/fabrics/:id/stock-toggle', requireStaffRole(['owner']), (req, res) => {
    const rawState = db.getRawState();
    const fab = rawState.fabrics.find((f) => f.id === req.params.id);
    if (!fab) return res.status(404).json({ error: 'Fabric not found' });
    const fabRolls = rawState.fabricRolls.filter((r) => r.fabricId === fab.id);
    const currentlyLow = fabRolls.some((r) => r.status === 'low' || r.availableMeters - r.reservedMeters < 6);
    const nextStatus = req.body?.status === 'low' || req.body?.status === 'in_stock'
      ? req.body.status
      : currentlyLow
      ? 'in_stock'
      : 'low';

    fab.lowStockManual = nextStatus === 'low';
    for (const r of fabRolls) {
      r.status = nextStatus;
      if (nextStatus === 'in_stock' && r.availableMeters - r.reservedMeters < 6) {
        r.availableMeters = Math.max(r.initialMeters || 30, r.reservedMeters + 20);
      } else if (nextStatus === 'low' && r.availableMeters - r.reservedMeters >= 6) {
        r.availableMeters = r.reservedMeters + 4;
      }
      r.updatedAt = new Date().toISOString();
    }

    res.json({
      ok: true,
      status: nextStatus,
      fabric: db.listFabrics(true).find((f) => f.id === fab.id) ?? fab,
    });
  });

  app.patch('/api/fabrics/:id/photo', requireStaffRole(['owner']), (req, res) => {
    const rawState = db.getRawState();
    const fab = rawState.fabrics.find((f) => f.id === req.params.id);
    if (!fab) return res.status(404).json({ error: 'Fabric not found' });
    const rawUrl = String(req.body?.photoUrl ?? '').trim();
    if (!rawUrl) {
      fab.media.uploadedPhotoUrl = undefined;
      return res.json({ ok: true, fabric: fab });
    }
    const check = validateSafeHttpsImageUrl(rawUrl);
    if (!check.ok || !check.url) return res.status(400).json({ error: check.error });
    const optimized = buildOptimizedCloudinaryUrl(check.url);
    fab.media.uploadedPhotoUrl = optimized;
    res.json({ ok: true, fabric: fab, photoUrl: optimized });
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
    const { dataUrl, folder, targetType, targetId, externalUrl } = req.body ?? {};

    let finalProvider = 'cloudinary';
    let finalPublicId: string | null = null;
    let finalUrl = '';
    let finalOptimizedUrl = '';
    let finalMime = 'image/jpeg';
    let finalBytes = 0;

    if (typeof externalUrl === 'string' && externalUrl.trim()) {
      const check = validateSafeHttpsImageUrl(externalUrl);
      if (!check.ok || !check.url) {
        return res.status(400).json({ error: check.error });
      }
      finalProvider = 'external_url';
      finalUrl = check.url;
      finalOptimizedUrl = buildOptimizedCloudinaryUrl(check.url);
    } else if (typeof dataUrl === 'string' && dataUrl.trim()) {
      const uploaded = await uploadImageToCloudinary({
        dataUrl,
        folder: typeof folder === 'string' ? folder : String(targetType || 'general'),
        publicIdHint: typeof targetId === 'string' ? targetId : undefined,
      });
      if (!uploaded.ok) {
        return res.status(uploaded.status).json({ error: uploaded.error });
      }
      finalPublicId = uploaded.publicId;
      finalUrl = uploaded.url;
      finalOptimizedUrl = uploaded.optimizedUrl;
      finalMime = uploaded.mimeType;
      finalBytes = uploaded.sizeBytes;
    } else {
      return res.status(400).json({ error: 'Provide either a photo file (dataUrl) or an external https:// URL.' });
    }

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
    const rawState = db.getRawState();
    if (targetType === 'fabric' && typeof targetId === 'string') {
      const fab = rawState.fabrics.find((f) => f.id === targetId);
      if (fab) fab.media.uploadedPhotoUrl = finalOptimizedUrl;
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
      },
    });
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
  app.get('/api/leads', requireStaffRole(['owner', 'staff']), (_req, res) => {
    res.json({ leads: db.listLeads(), users: db.listUsers() });
  });

  app.patch('/api/leads/:id/claim', requireStaffRole(['owner', 'staff']), (req, res) => {
    const lead = db.getLeadById(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    lead.status = 'contacted';
    lead.claimedAt = lead.claimedAt ?? new Date().toISOString();
    res.json({ ok: true, lead });
  });

  app.patch('/api/leads/:id/reassign', requireStaffRole(['owner']), (req, res) => {
    const lead = db.getLeadById(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    const { userId } = req.body ?? {};
    const user = db.getUserById(userId);
    if (!user) return res.status(404).json({ error: 'Target staff not found' });
    lead.assignedTo = user.id;
    res.json({ ok: true, lead, assignedToName: user.fullName });
  });

  app.post('/api/leads/sla-sweep', requireStaffRole(['owner', 'staff']), (req, res) => {
    const forceBusinessHours = req.body?.forceBusinessHours ?? true;
    const sweep = runSlaSweep({ forceBusinessHours });
    res.json(sweep);
  });

  // --- Lightweight Staff Desk Endpoints (Gated by enableStaffDesk) ---
  app.get('/api/staff/leads', (_req, res, next) => {
    if (!db.getShop().featureFlags?.enableStaffDesk) {
      return res.status(404).json({ error: 'Staff Desk is not enabled.' });
    }
    next();
  }, requireStaffRole(['owner', 'staff']), (_req, res) => {
    res.json({
      leads: db.listLeads(),
      requireLeadLogging: Boolean(db.getShop().featureFlags?.enableStaffLeadLogging),
    });
  });

  app.patch('/api/staff/leads/:id/status', (_req, res, next) => {
    if (!db.getShop().featureFlags?.enableStaffDesk) {
      return res.status(404).json({ error: 'Staff Desk is not enabled.' });
    }
    next();
  }, requireStaffRole(['owner', 'staff']), (req, res) => {
    const lead = db.getLeadById(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Inquiry not found' });
    const status = String(req.body?.status ?? '');
    if (status !== 'needs_followup' && status !== 'called' && status !== 'booked') {
      return res.status(400).json({ error: 'Status must be needs_followup, called, or booked.' });
    }
    lead.status = status;
    if (status === 'called' || status === 'booked') {
      lead.claimedAt = lead.claimedAt ?? new Date().toISOString();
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
    const { leadId: _leadId, dealerUserId: _dealerUserId, sourceChannel: _sourceChannel, ...safeOrder } = order;
    return {
      ...safeOrder,
      customerPhone: '',
      customerPhoneMasked: last4 ? `•••• ${last4}` : '',
    };
  };

  app.get('/api/orders/track/:token', async (req, res) => {
    const order = db.getOrderByTrackingTokenOnly(req.params.token);
    if (!order) return res.status(404).json({ error: 'Order tracking code not found.' });

    const bearer = extractBearerToken(req);
    const hasTrackerSession = verifyOrderTrackerToken(bearer, order.trackingToken);
    const staffUser = hasTrackerSession ? null : await tryVerifyStaffBearer(req, ['owner', 'staff', 'fundi']);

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

  app.post('/api/orders/milestone', requireStaffRole(['owner', 'staff']), (req, res) => {
    try {
      const { orderId, stage, label, note, photoUrl } = req.body;
      const order = advanceOrderMilestone(orderId, stage, label, note, photoUrl);
      res.json({ ok: true, order });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/orders/waybill', requireStaffRole(['owner', 'staff']), (req, res) => {
    try {
      const { orderId, ...waybill } = req.body;
      const order = attachCargoWaybill(orderId, waybill);
      res.json({ ok: true, order });
    } catch (err) {
      if (err instanceof PhoneValidationError) {
        return res.status(400).json({ error: err.message });
      }
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/orders/:id/mark-paid', requireStaffRole(['owner']), (req, res) => {
    const order = db.getOrderById(req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    const amountKes = Math.round(Number(req.body?.amountKes));
    if (!Number.isFinite(amountKes) || amountKes <= 0) {
      return res.status(400).json({ error: 'Enter a valid KES payment amount.' });
    }
    const methodRaw = String(req.body?.method ?? 'mpesa');
    const method: 'mpesa' | 'cash' | 'rtgs' =
      methodRaw === 'cash' || methodRaw === 'rtgs' ? methodRaw : 'mpesa';
    const receiptRef = String(req.body?.receiptRef ?? '').trim().toUpperCase();

    order.depositPaidKes = Math.min(order.totalAgreedKes, order.depositPaidKes + amountKes);
    if (method === 'mpesa' || method === 'cash' || method === 'rtgs') {
      order.paymentMethod = method;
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
      createdAt: new Date().toISOString(),
    };
    rawState.mpesaTransactions.unshift(tx);

    order.milestonePhotos.push({
      stage: order.status,
      label: `Payment Recorded (${method.toUpperCase()})`,
      url: 'svg://mpesa-receipt',
      timestamp: tx.createdAt,
      note: `Recorded KES ${amountKes.toLocaleString()} via ${method.toUpperCase()}${receiptRef ? ` (Ref: ${receiptRef})` : ''}.`,
    });

    res.json({ ok: true, order, transaction: tx });
  });

  app.post('/api/orders/manual-convert', requireStaffRole(['owner']), (req, res) => {
    const body = req.body ?? {};
    const depositPaidKes = Math.round(Number(body.depositPaidKes ?? 0));
    if (!Number.isFinite(depositPaidKes) || depositPaidKes < 0) {
      return res.status(400).json({ error: 'Enter a valid deposit amount (0 or higher).' });
    }
    const totalAgreedKes =
      body.totalAgreedKes !== undefined && body.totalAgreedKes !== ''
        ? Math.round(Number(body.totalAgreedKes))
        : undefined;
    if (totalAgreedKes !== undefined && (!Number.isFinite(totalAgreedKes) || totalAgreedKes <= 0)) {
      return res.status(400).json({ error: 'Enter a valid total order amount.' });
    }
    const result = convertLeadToOrder(
      {
        leadId: typeof body.leadId === 'string' ? body.leadId : undefined,
        leadCode: typeof body.leadCode === 'string' ? body.leadCode : undefined,
        depositPaidKes,
        totalAgreedKes,
        paymentMethod: body.paymentMethod,
        receiptRef: typeof body.receiptRef === 'string' ? body.receiptRef : undefined,
      },
      db
    );
    if (!result.ok) {
      return res.status(404).json({ error: result.error });
    }
    res.status(201).json(result);
  });

  app.patch('/api/orders/:id/details', requireStaffRole(['owner']), (req, res) => {
    const order = db.getOrderById(req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    const body = req.body ?? {};
    const allowedStatuses = new Set([
      'visit_booked',
      'measured',
      'cutting',
      'tailoring',
      'qc_ready',
      'dispatched',
      'installed',
      'cancelled',
    ]);

    const prevStatus = order.status;
    if (typeof body.status === 'string' && allowedStatuses.has(body.status)) {
      order.status = body.status as typeof order.status;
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
        visit_booked: 'Booked',
        measured: 'Measured',
        cutting: 'Cutting',
        tailoring: 'Sewing',
        qc_ready: 'Ready for Installation',
        dispatched: 'Out for Delivery',
        installed: 'Delivered & Installed',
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

  // --- Protected WhatsApp Admin Simulator Routes ---
  app.post('/api/whatsapp/ingest', requireStaffRole(['owner', 'staff']), async (req, res) => {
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

  app.post('/api/whatsapp/admin-command', requireStaffRole(['owner', 'staff']), async (req, res) => {
    try {
      const { senderPhone, text, images, simulateFault, pendingDraftText } = req.body ?? {};
      if (!text || typeof text !== 'string') {
        return res.status(400).json({ error: 'text string is required' });
      }
      const reply = await handleWhatsAppAdminMessage(
        {
          senderPhone,
          text,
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

  // --- Meta WhatsApp Cloud API Webhook (Hardened) ---
  app.get('/api/whatsapp/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    const configured = process.env.WHATSAPP_VERIFY_TOKEN?.trim();

    if (!configured && process.env.NODE_ENV === 'production') {
      return res.status(503).json({ error: 'WHATSAPP_VERIFY_TOKEN is not configured in production.' });
    }
    const expectedToken = configured || 'alnoor-wa-verify-2026';

    if (mode === 'subscribe' && token === expectedToken) {
      return res.status(200).send(String(challenge ?? ''));
    }
    return res.status(403).json({ error: 'Invalid WhatsApp webhook verify token' });
  });

  app.post('/api/whatsapp/webhook', async (req: RawBodyRequest, res) => {
    const sigCheck = verifyMetaWebhookSignature(
      req.rawBody,
      req.headers['x-hub-signature-256'] as string | undefined
    );
    if (!sigCheck.ok) {
      return res.status(401).json({ error: sigCheck.reason || 'Unauthorized webhook signature' });
    }

    try {
      const entries = Array.isArray(req.body?.entry) ? req.body.entry : [];
      const results = [];
      const rawState = db.getRawState();

      for (const entry of entries) {
        const changes = Array.isArray(entry?.changes) ? entry.changes : [];
        for (const change of changes) {
          const messages = Array.isArray(change?.value?.messages) ? change.value.messages : [];
          for (const msg of messages) {
            const msgId = String(msg?.id || '');
            if (msgId) {
              if (rawState.webhookIdempotency.has(`wa:${msgId}`)) {
                results.push({ msgId, deduplicated: true });
                continue;
              }
              if (isSqlConfigured() && !process.env.VITEST) {
                const claimed = await claimWebhookIdempotencyKey(`wa:${msgId}`);
                if (!claimed) {
                  results.push({ msgId, deduplicated: true });
                  continue;
                }
              }
              rawState.webhookIdempotency.set(`wa:${msgId}`, new Date().toISOString());
            }

            const from = String(msg?.from || '');
            const textBody = String(msg?.text?.body || msg?.image?.caption || '').trim();
            const imageId = msg?.image?.id ? String(msg.image.id) : '';
            const directImageUrl = msg?.image?.url ? String(msg.image.url) : '';

            if (!from || (!textBody && !imageId && !directImageUrl)) {
              continue;
            }

            // Check sender authorization before downloading any external media bytes
            let normalizedFrom = from;
            try {
              normalizedFrom = normalizeEastAfricaPhone(from);
            } catch {
              normalizedFrom = from.replace(/[^\d]/g, '');
            }
            const senderUser = db.getUserByPhone(normalizedFrom);
            const shopAdminPhones = db.getShop().adminWhatsappPhones ?? [];
            const senderAuthorized =
              Boolean(senderUser && (senderUser.role === 'owner' || senderUser.role === 'salesman')) ||
              isEnvAllowlistedAdminPhone(normalizedFrom) ||
              shopAdminPhones.includes(normalizedFrom);

            const attachedImages: Array<{ name: string; dataUrl: string }> = [];
            if (senderAuthorized && (imageId || directImageUrl)) {
              if (directImageUrl) {
                const urlCheck = validateSafeHttpsImageUrl(directImageUrl);
                if (urlCheck.ok && urlCheck.url) {
                  attachedImages.push({ name: `${imageId || 'wa-photo'}.jpg`, dataUrl: urlCheck.url });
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
                      finalImageUrl = uploaded.optimizedUrl;
                    }
                  }
                  attachedImages.push({ name: `${imageId}.jpg`, dataUrl: finalImageUrl });
                }
              }
            }

            const effectiveText = textBody || (attachedImages.length > 0 ? 'New curtain stock photo' : '');
            if (effectiveText) {
              const reply = await handleWhatsAppAdminMessage(
                {
                  senderPhone: from,
                  text: effectiveText,
                  images: attachedImages,
                },
                db
              );
              db.pushOutboxMessage(from, reply.replyText, 'whatsapp');
              if (isMetaWhatsAppConfigured()) {
                await sendWhatsAppMessageLive({ toPhone: from, text: reply.replyText });
              }
              results.push({ msgId, commandType: reply.commandType, authorized: reply.authorized });
            }
          }
        }
      }

      res.status(200).json({ ok: true, processed: results });
    } catch (err) {
      logError('whatsapp_webhook_error', err);
      res.status(500).json({ error: 'Webhook processing failed.' });
    }
  });

  // --- Protected Admin Overview, Settings, Staff Access, QA, Telemetry & Backup Export ---
  app.get('/api/admin/overview', requireStaffRole(['owner']), (_req, res) => {
    const shop = db.getShop();
    const txs = db.listMpesaTransactions();
    const todayMpesaKes = txs.filter((t) => t.status === 'completed').reduce((s, t) => s + t.amountKes, 0);
    const leads = db.listLeads();
    const orders = db.listOrders();
    const openPipelineKes = leads
      .filter((l) => l.status !== 'lost' && l.status !== 'converted' && l.status !== 'booked')
      .reduce((s, l) => s + Math.round((l.estMinKes + l.estMaxKes) / 2), 0);
    const unpaidOrderBalances = orders
      .filter((o) => o.status !== 'cancelled')
      .reduce((s, o) => s + Math.max(0, o.totalAgreedKes - o.depositPaidKes), 0);
    const unansweredCount = leads.filter(
      (l) => l.status === 'new' || l.status === 'needs_followup'
    ).length;
    const lowStockCount = db
      .listRolls()
      .filter((r) => r.status === 'low' || r.availableMeters - r.reservedMeters < 6.0).length;

    res.json({
      shop: {
        id: shop.id,
        name: shop.name,
        mpesaShortcode: shop.mpesaShortcode,
        whatsappOfficialNumber: shop.whatsappOfficialNumber,
        visitFeeKes: shop.visitFeeKes,
        featureFlags: shop.featureFlags,
      },
      kpis: {
        paidTodayKes: todayMpesaKes,
        openQuotesKes: openPipelineKes + unpaidOrderBalances,
        unansweredCount,
        lowStockCount,
        todayMpesaKes,
        openPipelineKes,
        slaBreachesCount: unansweredCount,
      },
      attribution: computeMarketingAttribution(),
      leads,
      orders,
      fabrics: db.listFabrics(true),
      rolls: db.listRolls(),
      users: db.listUsers().map(({ passwordHash: _ph, passwordSalt: _ps, ...safe }) => safe),
      slaLogs: db.listSlaLogs(),
      lowStockAlerts: db.listLowStockAlerts(),
      outbox: db.listOutbox(),
      pulseDigest: buildDailyOwnerPulseDigest(),
      mpesaTransactions: txs,
    });
  });

  app.patch('/api/shop/settings', requireStaffRole(['owner']), (req, res) => {
    const shop = db.getShop();
    const body = req.body ?? {};
    if (typeof body.name === 'string' && body.name.trim()) {
      shop.name = body.name.trim().slice(0, 80);
    }
    if (typeof body.mpesaShortcode === 'string' && body.mpesaShortcode.trim()) {
      shop.mpesaShortcode = body.mpesaShortcode.trim().slice(0, 32);
    }
    if (typeof body.whatsappOfficialNumber === 'string' && body.whatsappOfficialNumber.trim()) {
      try {
        shop.whatsappOfficialNumber = normalizeEastAfricaPhone(body.whatsappOfficialNumber.trim());
      } catch {
        return res.status(400).json({ error: 'Enter a valid East Africa WhatsApp number (e.g. 254722884100).' });
      }
    }
    if (body.visitFeeKes !== undefined) {
      const fee = Math.round(Number(body.visitFeeKes));
      if (!Number.isFinite(fee) || fee < 0 || fee > 20000) {
        return res.status(400).json({ error: 'Home visit fee must be between KES 0 and KES 20,000.' });
      }
      shop.visitFeeKes = fee;
    }
    if (body.adminWhatsappPhones !== undefined) {
      const rawList = Array.isArray(body.adminWhatsappPhones)
        ? body.adminWhatsappPhones
        : String(body.adminWhatsappPhones)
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
    if (body.featureFlags && typeof body.featureFlags === 'object') {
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
          shop.featureFlags[key] = body.featureFlags[key];
        }
      }
    }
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
    try {
      const email = String(req.body?.email ?? '').trim().toLowerCase();
      const fullName = String(req.body?.fullName ?? '').trim();
      const roleRaw = String(req.body?.role ?? 'staff');
      const role: 'owner' | 'staff' | 'fundi' =
        roleRaw === 'owner' || roleRaw === 'fundi' ? roleRaw : 'staff';
      const user = await addOrApproveStaffEmail({ email, role, fullName });
      const staff = await listAllStaffUsers();
      res.status(201).json({ ok: true, user, staff });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/admin/staff/:id', requireStaffRole(['owner']), async (req, res) => {
    try {
      const removed = await revokeStaffAccess(req.params.id);
      if (!removed) return res.status(404).json({ error: 'Staff member not found.' });
      const staff = await listAllStaffUsers();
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

  // --- Cloud Scheduler Cron Endpoint (Protected by CRON_SECRET) ---
  app.post('/api/internal/daily-summary/run', requireCronSecret, async (_req, res) => {
    try {
      const result = await dispatchDailySummaryToWhatsAppAsync({ trigger: 'scheduled_eat' }, db);
      res.status(201).json({ ok: true, ...result });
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

  app.patch('/api/executive/config', requireExecutiveAuth, (req, res) => {
    const body = req.body ?? {};
    const patch: Record<string, unknown> = {};

    if (typeof body.autoSendEnabled === 'boolean') patch.autoSendEnabled = body.autoSendEnabled;
    if (body.sendHourEat !== undefined) {
      const h = Number(body.sendHourEat);
      if (!Number.isInteger(h) || h < 0 || h > 23) {
        return res.status(400).json({ error: 'sendHourEat must be an integer between 0 and 23.' });
      }
      patch.sendHourEat = h;
    }
    if (body.sendMinuteEat !== undefined) {
      const m = Number(body.sendMinuteEat);
      if (!Number.isInteger(m) || m < 0 || m > 59) {
        return res.status(400).json({ error: 'sendMinuteEat must be an integer between 0 and 59.' });
      }
      patch.sendMinuteEat = m;
    }
    if (body.lowStockThresholdMeters !== undefined) {
      const t = Number(body.lowStockThresholdMeters);
      if (!Number.isFinite(t) || t < 1 || t > 100) {
        return res.status(400).json({ error: 'lowStockThresholdMeters must be between 1 and 100.' });
      }
      patch.lowStockThresholdMeters = t;
    }
    if (body.slaThresholdMinutes !== undefined) {
      const s = Number(body.slaThresholdMinutes);
      if (!Number.isInteger(s) || s < 5 || s > 240) {
        return res.status(400).json({ error: 'slaThresholdMinutes must be between 5 and 240.' });
      }
      patch.slaThresholdMinutes = s;
    }
    if (Array.isArray(body.recipientPhones)) {
      const cleaned = body.recipientPhones
        .map((p: unknown) => String(p ?? '').trim())
        .filter((p: string) => p.length >= 9 && p.length <= 20)
        .slice(0, 10);
      if (cleaned.length === 0) {
        return res.status(400).json({ error: 'Provide at least one valid WhatsApp recipient number.' });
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
      for (const key of allowedKeys) {
        if (typeof body.includedSections[key] === 'boolean') {
          sectionPatch[key] = body.includedSections[key];
        }
      }
      patch.includedSections = sectionPatch;
    }

    db.updateDailySummaryConfig(patch);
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
    const distPath = path.resolve(__dirname, 'dist');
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
    startDailySummaryScheduler(db);
    console.log(`Al-Noor Atelier server listening on http://localhost:${port}`);
  });
}

// Keep reference used for graceful manual flushes if imported externally
export { persistFullStateToSql };

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  startServer();
}
