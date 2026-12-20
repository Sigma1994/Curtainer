import 'dotenv/config';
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
  changeExecutivePassword,
  claimInitialExecutivePassword,
  getAuthStatus,
  getClientRateLimitKey,
  issueExecutiveSessionToken,
  requireExecutiveAuth,
  verifyExecutivePasscode,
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
import { reserveFabricMetersAtomic } from './src/lib/inventory.ts';
import { isMetaWhatsAppConfigured, sendSmsLive, sendWhatsAppMessageLive } from './src/lib/integrations/whatsapp-client.ts';
import {
  buildDailyOwnerPulseDigest,
  computeMarketingAttribution,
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
import { PhoneValidationError } from './src/lib/phone.ts';
import { listAiTelemetry } from './src/lib/telemetry.ts';
import {
  advanceOrderMilestone,
  attachCargoWaybill,
  createWholesaleDealer,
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
    const orders = db.listOrders().map((o) => ({
      orderCode: o.orderCode,
      trackingToken: o.trackingToken,
      customerName: o.customerName,
      estateOrTown: o.estateOrTown,
      status: o.status,
      orderType: o.orderType,
    }));
    res.json({ shop, fabrics, gallery, heroImageUrl, orders });
  });

  app.get('/api/fabrics', (req, res) => {
    const includeUnpublished = req.query.all === 'true';
    res.json({ fabrics: db.listFabrics(includeUnpublished) });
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

  app.patch('/api/fabrics/:id/photo', requireStaffRole(['owner', 'staff']), (req, res) => {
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

  app.patch('/api/gallery/:id/photo', requireStaffRole(['owner', 'staff']), (req, res) => {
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

  app.patch('/api/storefront/hero-image', requireStaffRole(['owner', 'staff']), async (req, res) => {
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

  app.post('/api/mpesa/callback', async (req, res) => {
    try {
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

  app.get('/api/orders/track/:token', (req, res) => {
    const order = db.getOrderByToken(req.params.token);
    if (!order) return res.status(404).json({ error: 'Order tracking token not found.' });
    res.json({ order, shop: db.getShop() });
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

  // --- Protected Fundi Floor Workbench ---
  app.get('/api/fundi/:ticketId', requireStaffRole(['owner', 'staff', 'fundi']), (req, res) => {
    const ticket = db.getOrderItemByTicket(req.params.ticketId);
    if (!ticket) return res.status(404).json({ error: 'Fundi job ticket not found.' });
    const allTickets = db.listOrderItems().map((oi) => ({
      ticketCode: oi.ticketCode,
      windowLabel: oi.windowLabel,
      fundiDone: oi.fundiDone,
    }));
    res.json({ ticket, allTickets });
  });

  app.post('/api/fundi/:ticketId/complete', requireStaffRole(['owner', 'staff', 'fundi']), (req, res) => {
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
        const otpMessage = 'Al-Noor Wholesale verification code: 4820 (sandbox preview)';
        await sendSmsLive({ toPhone: String(phone ?? ''), message: otpMessage });
        return res.json({ ok: true, message: 'OTP dispatched via SMS. Sandbox code: 4820' });
      }
      const result = verifyDealerOtp(phone, otpCode);
      if (!result.ok) return res.status(result.status ?? 401).json(result);
      res.json({
        ok: true,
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
      res.json({
        ok: true,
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
      const result = await submitWholesaleRfq(req.body);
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
            const textBody = msg?.text?.body || msg?.image?.caption || '';
            const attachedImages = msg?.image?.id
              ? [{ name: `${msg.image.id}.jpg`, dataUrl: msg.image.url }]
              : [];

            if (from && textBody) {
              const reply = await handleWhatsAppAdminMessage(
                {
                  senderPhone: from,
                  text: String(textBody),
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

  // --- Protected Admin Overview, QA, Telemetry & Backup Export ---
  app.get('/api/admin/overview', requireStaffRole(['owner', 'staff']), (_req, res) => {
    const txs = db.listMpesaTransactions();
    const todayMpesaKes = txs.filter((t) => t.status === 'completed').reduce((s, t) => s + t.amountKes, 0);
    const leads = db.listLeads();
    const openPipelineKes = leads
      .filter((l) => l.status !== 'lost' && l.status !== 'converted')
      .reduce((s, l) => s + Math.round((l.estMinKes + l.estMaxKes) / 2), 0);
    const slaBreachesCount = leads.filter(
      (l) => l.slaEscalatedAt || (l.status === 'new' && Date.now() - new Date(l.createdAt).getTime() > 15 * 60_000)
    ).length;

    res.json({
      kpis: {
        todayMpesaKes,
        openPipelineKes,
        slaBreachesCount,
        lowStockCount: db.listRolls().filter((r) => r.availableMeters - r.reservedMeters < 6.0).length,
      },
      attribution: computeMarketingAttribution(),
      leads,
      orders: db.listOrders(),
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
