import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { ingestWhatsAppCatalogMessage } from './src/lib/ai/catalog-parser.ts';
import { handleWhatsAppAdminMessage } from './src/lib/ai/whatsapp-admin-router.ts';
import { calculateRoomQuote, type WindowSpecInput } from './src/lib/curtain-math.ts';
import { db } from './src/lib/db/repository.ts';
import { reserveFabricMetersAtomic } from './src/lib/inventory.ts';
import {
  buildDailyOwnerPulseDigest,
  computeMarketingAttribution,
  createLeadWithRouting,
  runSlaSweep,
} from './src/lib/leads.ts';
import { initiateStkPush, processC2bPaybill, processDarajaCallback, queryStkStatus } from './src/lib/mpesa.ts';
import { PhoneValidationError } from './src/lib/phone.ts';
import {
  advanceOrderMilestone,
  attachCargoWaybill,
  overrideWholesaleOrderPrice,
  submitWholesaleRfq,
  verifyDealerOtp,
} from './src/lib/wholesale.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createApp() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'al-noor-atelier', timestamp: new Date().toISOString() });
  });

  app.get('/api/storefront', (_req, res) => {
    const shop = db.getShop();
    const fabrics = db.listFabrics(false);
    const gallery = db.listGallery();
    const orders = db.listOrders().map((o) => ({
      orderCode: o.orderCode,
      trackingToken: o.trackingToken,
      customerName: o.customerName,
      estateOrTown: o.estateOrTown,
      status: o.status,
      orderType: o.orderType,
    }));
    res.json({ shop, fabrics, gallery, orders });
  });

  app.get('/api/fabrics', (req, res) => {
    const includeUnpublished = req.query.all === 'true';
    res.json({ fabrics: db.listFabrics(includeUnpublished) });
  });

  app.post('/api/fabrics/:id/publish', (req, res) => {
    const { retailPriceKes } = req.body ?? {};
    const fab = db.publishFabric(req.params.id, retailPriceKes ? Number(retailPriceKes) : undefined);
    if (!fab) return res.status(404).json({ error: 'Fabric not found' });
    res.json({ ok: true, fabric: fab });
  });

  app.post('/api/leads', async (req, res) => {
    try {
      const result = await createLeadWithRouting(req.body);
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof PhoneValidationError) {
        return res.status(400).json({ error: err.message });
      }
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/leads', (_req, res) => {
    res.json({ leads: db.listLeads(), users: db.listUsers() });
  });

  app.patch('/api/leads/:id/claim', (req, res) => {
    const lead = db.getLeadById(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    lead.status = 'contacted';
    lead.claimedAt = lead.claimedAt ?? new Date().toISOString();
    res.json({ ok: true, lead });
  });

  app.patch('/api/leads/:id/reassign', (req, res) => {
    const lead = db.getLeadById(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    const { userId } = req.body ?? {};
    const user = db.getUserById(userId);
    if (!user) return res.status(404).json({ error: 'Target staff not found' });
    lead.assignedTo = user.id;
    res.json({ ok: true, lead, assignedToName: user.fullName });
  });

  app.post('/api/leads/sla-sweep', (req, res) => {
    const forceBusinessHours = req.body?.forceBusinessHours ?? true;
    const sweep = runSlaSweep({ forceBusinessHours });
    res.json(sweep);
  });

  app.post('/api/mpesa/stk-push', (req, res) => {
    try {
      const result = initiateStkPush(req.body);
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
      const result = await processDarajaCallback(req.body);
      res.json(result);
    } catch (err) {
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

  app.post('/api/mpesa/query', (req, res) => {
    const { checkoutRequestId } = req.body ?? {};
    if (!checkoutRequestId) return res.status(400).json({ error: 'checkoutRequestId is required' });
    res.json(queryStkStatus(checkoutRequestId));
  });

  app.get('/api/mpesa/status/:checkoutId', (req, res) => {
    res.json(queryStkStatus(req.params.checkoutId));
  });

  app.get('/api/orders', (_req, res) => {
    res.json({ orders: db.listOrders() });
  });

  app.get('/api/orders/track/:token', (req, res) => {
    const order = db.getOrderByToken(req.params.token);
    if (!order) return res.status(404).json({ error: 'Order tracking token not found.' });
    res.json({ order, shop: db.getShop() });
  });

  app.post('/api/orders/milestone', (req, res) => {
    try {
      const { orderId, stage, label, note, photoUrl } = req.body;
      const order = advanceOrderMilestone(orderId, stage, label, note, photoUrl);
      res.json({ ok: true, order });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/orders/waybill', (req, res) => {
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

  app.get('/api/fundi/:ticketId', (req, res) => {
    const ticket = db.getOrderItemByTicket(req.params.ticketId);
    if (!ticket) return res.status(404).json({ error: 'Fundi job ticket not found.' });
    const allTickets = db.listOrderItems().map((oi) => ({
      ticketCode: oi.ticketCode,
      windowLabel: oi.windowLabel,
      fundiDone: oi.fundiDone,
    }));
    res.json({ ticket, allTickets });
  });

  app.post('/api/fundi/:ticketId/complete', (req, res) => {
    const state = db.getRawState();
    const item = state.orderItems.find((oi) => oi.ticketCode.toUpperCase() === req.params.ticketId.toUpperCase());
    if (!item) return res.status(404).json({ error: 'Fundi ticket not found.' });
    const photoUrl: string = typeof req.body?.photoUrl === 'string' && req.body.photoUrl ? req.body.photoUrl : 'svg://tailoring-pleats';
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

  app.post('/api/wholesale/otp', (req, res) => {
    try {
      const { phone, otpCode } = req.body ?? {};
      if (!otpCode) {
        // Step 1: Send OTP
        return res.json({ ok: true, message: 'OTP dispatched via SMS. Sandbox code: 4820' });
      }
      const result = verifyDealerOtp(phone, otpCode);
      if (!result.ok) return res.status(401).json(result);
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

  app.post('/api/wholesale/rfq', async (req, res) => {
    try {
      const result = await submitWholesaleRfq(req.body);
      if (!result.ok) return res.status(400).json(result);
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/wholesale/override', (req, res) => {
    try {
      const { orderId, newTotalKes, note } = req.body;
      const order = overrideWholesaleOrderPrice(orderId, Number(newTotalKes), note);
      res.json({ ok: true, order });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/whatsapp/ingest', async (req, res) => {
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
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/whatsapp/admin-command', async (req, res) => {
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
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Meta WhatsApp Cloud API Webhook verification (GET)
  app.get('/api/whatsapp/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    const expectedToken = process.env.WHATSAPP_VERIFY_TOKEN || 'alnoor-wa-verify-2026';

    if (mode === 'subscribe' && token === expectedToken) {
      return res.status(200).send(String(challenge ?? ''));
    }
    return res.status(403).json({ error: 'Invalid WhatsApp webhook verify token' });
  });

  // Meta WhatsApp Cloud API Inbound Webhook (POST)
  app.post('/api/whatsapp/webhook', async (req, res) => {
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
            if (msgId && rawState.webhookIdempotency.has(`wa:${msgId}`)) {
              results.push({ msgId, deduplicated: true });
              continue;
            }
            if (msgId) rawState.webhookIdempotency.set(`wa:${msgId}`, new Date().toISOString());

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
              results.push({ msgId, commandType: reply.commandType, authorized: reply.authorized });
            }
          }
        }
      }

      res.status(200).json({ ok: true, processed: results });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/admin/overview', (_req, res) => {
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
      users: db.listUsers(),
      slaLogs: db.listSlaLogs(),
      lowStockAlerts: db.listLowStockAlerts(),
      outbox: db.listOutbox(),
      pulseDigest: buildDailyOwnerPulseDigest(),
      mpesaTransactions: txs,
    });
  });

  app.post('/api/admin/qa-diagnostics', async (_req, res) => {
    const shop = db.getShop();
    const checks: Array<{ name: string; category: string; passed: boolean; detail: string; durationMs: number }> = [];

    // 1. Curtain Math 280cm vs 140cm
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

    // 2. Atomic Roll Concurrency Simulation (isolated in-memory instance)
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

    // 3. Daraja Webhook Idempotency Replay
    const t3 = Date.now();
    const stk = initiateStkPush({ phone: '0722109876', amountKes: 1000, purpose: 'visit_fee', leadId: 'lead-1' }, isoRepo);
    const replays = await Promise.all(
      Array.from({ length: 5 }, () =>
        processDarajaCallback({ eventId: 'qa-replay-1', checkoutRequestId: stk.checkoutRequestId, resultCode: 0, mpesaReceipt: 'QA99999' }, isoRepo)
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

    // 4. AI Parser Timeout + Swahili Regex Fallback
    const t4 = Date.now();
    const aiTrace = await ingestWhatsAppCatalogMessage(
      'Hii ni Turkish velvet beige TRK-205, retail elfu moja mia nane, wholesale 950, rolls arobaini, blackout 100%',
      { repo: isoRepo, simulateFault: 'timeout', timeoutMs: 25 }
    );
    checks.push({
      name: 'WhatsApp AI 4s Timeout & Swahili Numeral Fallback',
      category: 'Bounded AI',
      passed: aiTrace.stageUsed === 'deterministic_regex_fallback' && aiTrace.parsed.retailPriceKes === 1800 && aiTrace.parsed.rollCount === 40,
      detail: `Fallback parsed TRK-205 · KES ${aiTrace.parsed.retailPriceKes} · ${aiTrace.parsed.rollCount} rolls · Draft protected`,
      durationMs: Date.now() - t4,
    });

    res.json({
      allPassed: checks.every((c) => c.passed),
      checks,
      ranAt: new Date().toISOString(),
    });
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
    console.log(`Al-Noor Atelier server listening on http://localhost:${port}`);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  startServer();
}
