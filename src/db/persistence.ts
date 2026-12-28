import { count, eq } from 'drizzle-orm';
import type { AtelierRepository } from '../lib/db/repository.ts';
import { DEFAULT_FEATURE_FLAGS } from '../lib/db/seed.ts';
import type {
  DailySummaryConfig,
  DailySummaryDispatchRecord,
  ExecutiveCredential,
  Fabric,
  FabricRoll,
  InstallationGalleryItem,
  Lead,
  MpesaTransaction,
  Order,
  OrderItem,
  OrderPayment,
  Shop,
  ShopFeatureFlags,
  User,
} from '../lib/db/types.ts';
import { dbSql, isSqlConfigured } from './index.ts';
import {
  appSettings,
  businessUsers,
  fabricRolls,
  fabrics,
  galleryItems,
  leads,
  mpesaTransactions,
  orderItems,
  orderPayments,
  orders,
  shops,
  webhookIdempotency,
} from './schema.ts';

let hydrateOncePromise: Promise<void> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let activeFlush: Promise<void> = Promise.resolve();

/**
 * Atomic PostgreSQL idempotency check (INSERT ... ON CONFLICT DO NOTHING).
 * Returns true if newly claimed, false if already processed.
 */
export async function claimWebhookIdempotencyKey(key: string): Promise<boolean> {
  if (!isSqlConfigured()) return true;
  try {
    const inserted = await dbSql
      .insert(webhookIdempotency)
      .values({ idempotencyKey: key })
      .onConflictDoNothing({ target: webhookIdempotency.idempotencyKey })
      .returning({ key: webhookIdempotency.idempotencyKey });
    return inserted.length > 0;
  } catch (err) {
    console.error('Webhook idempotency check failed:', err);
    throw new Error('Database query failed. Please try again later.', { cause: err });
  }
}

/**
 * Lazily hydrates AtelierRepository from Cloud SQL PostgreSQL on the first request.
 * Zero startup probes. If the DB is empty, seeds it once from the initial state.
 */
export async function ensureHydratedFromSql(repo: AtelierRepository): Promise<void> {
  if (!isSqlConfigured()) return;
  if (hydrateOncePromise) return hydrateOncePromise;

  hydrateOncePromise = (async () => {
    try {
      const existingShops = await dbSql.select({ c: count() }).from(shops);
      const shopCount = Number(existingShops[0]?.c ?? 0);

      if (shopCount === 0) {
        await persistFullStateToSql(repo);
        return;
      }

      const [
        shopRows,
        userRows,
        fabRows,
        rollRows,
        galRows,
        leadRows,
        orderRows,
        oiRows,
        opRows,
        mpesaRows,
        idemRows,
        settingRows,
      ] = await Promise.all([
        dbSql.select().from(shops),
        dbSql.select().from(businessUsers),
        dbSql.select().from(fabrics),
        dbSql.select().from(fabricRolls),
        dbSql.select().from(galleryItems),
        dbSql.select().from(leads),
        dbSql.select().from(orders),
        dbSql.select().from(orderItems),
        dbSql.select().from(orderPayments),
        dbSql.select().from(mpesaTransactions),
        dbSql.select().from(webhookIdempotency),
        dbSql.select().from(appSettings),
      ]);

      const state = repo.getRawState();

      if (shopRows.length > 0) {
        const flagsRow = settingRows.find((r) => r.key === 'shop_feature_flags');
        const savedFlags = (flagsRow?.value as Partial<ShopFeatureFlags> | undefined) ?? {};
        const shopMetaRow = settingRows.find((r) => r.key === 'shop_meta');
        const shopMeta = (shopMetaRow?.value as { visitFeeKes?: number; adminWhatsappPhones?: string[] } | undefined) ?? {};
        const mergedFlags: ShopFeatureFlags = {
          ...DEFAULT_FEATURE_FLAGS,
          ...savedFlags,
          enableWhatsappAdminBot: savedFlags.enableWhatsappAdminBot ?? true,
        };
        state.shops = shopRows.map((s) => {
          const rulesRaw = s.pricingRules as Shop['pricingRules'];
          return {
            id: s.id,
            slug: s.slug,
            name: s.name,
            whatsappOfficialNumber: s.whatsappNumber,
            adminWhatsappPhones: Array.isArray(shopMeta.adminWhatsappPhones)
              ? shopMeta.adminWhatsappPhones
              : undefined,
            mpesaShortcode: s.paybill,
            visitFeeKes: typeof shopMeta.visitFeeKes === 'number' ? shopMeta.visitFeeKes : 1000,
            pricingRules: rulesRaw,
            featureFlags: { ...mergedFlags },
            createdAt: s.updatedAt.toISOString(),
          };
        });
      }

      if (userRows.length > 0) {
        state.users = userRows.map((u) => ({
          id: u.id,
          shopId: u.shopId,
          role: u.role as User['role'],
          fullName: u.fullName,
          phone: u.phone,
          companyOrTown: u.companyOrTown ?? undefined,
          creditLimitKes: u.creditLimitKes,
          creditUsedKes: u.creditUsedKes,
          isActive: u.isActive,
          accessMode: (u.accessMode as User['accessMode']) ?? 'otp',
          passwordSalt: u.passwordSalt ?? undefined,
          passwordHash: u.passwordHash ?? undefined,
          createdAt: u.updatedAt.toISOString(),
        }));
      }

      if (fabRows.length > 0) {
        const categoryOrder: Record<string, number> = {
          main_curtain: 0,
          sheer: 1,
          blackout_lining: 2,
          blinds: 3,
        };
        state.fabrics = fabRows
          .map((f) => {
            const mediaObj = f.media as Fabric['media'] & {
              _wholesaleTiers?: Fabric['wholesaleTiers'];
              _isNewArrival?: boolean;
              _lowStockManual?: boolean;
              _standardRollMeters?: number;
            };
            const { _wholesaleTiers, _isNewArrival, _lowStockManual, _standardRollMeters, ...cleanMedia } = mediaObj;
            return {
              id: f.id,
              shopId: f.shopId,
              sku: f.sku,
              name: f.name,
              origin: f.origin,
              category: f.category as Fabric['category'],
              rollWidthCm: f.rollWidthCm as Fabric['rollWidthCm'],
              retailPriceKes: f.retailPriceKes,
              wholesaleTiers: _wholesaleTiers ?? {
                tier1_1_4: f.wholesalePriceKes,
                tier2_5_14: Math.round(f.wholesalePriceKes * 0.94),
                tier3_15_plus: Math.round(f.wholesalePriceKes * 0.88),
              },
              blackoutRating: f.blackoutRating,
              isPublished: f.isPublished,
              isNewArrival: Boolean(_isNewArrival),
              lowStockManual: typeof _lowStockManual === 'boolean' ? _lowStockManual : undefined,
              standardRollMeters: typeof _standardRollMeters === 'number' ? _standardRollMeters : undefined,
              estateTags: f.estateTags,
              media: f.uploadedPhotoUrl ? { ...cleanMedia, uploadedPhotoUrl: f.uploadedPhotoUrl } : cleanMedia,
              createdAt: f.createdAt.toISOString(),
            };
          })
          .sort((a, b) => {
            const catDiff = (categoryOrder[a.category] ?? 9) - (categoryOrder[b.category] ?? 9);
            if (catDiff !== 0) return catDiff;
            const timeDiff = a.createdAt.localeCompare(b.createdAt);
            if (timeDiff !== 0) return timeDiff;
            return a.sku.localeCompare(b.sku, undefined, { numeric: true, sensitivity: 'base' });
          });
      }

      if (rollRows.length > 0) {
        state.fabricRolls = rollRows
          .map((r) => ({
            id: r.id,
            fabricId: r.fabricId,
            rollCode: r.rollCode,
            dyeLot: r.dyeLot,
            initialMeters: r.initialMeters,
            availableMeters: r.availableMeters,
            reservedMeters: r.reservedMeters,
            status: r.status as FabricRoll['status'],
            updatedAt: r.updatedAt.toISOString(),
          }))
          .sort((a, b) => a.rollCode.localeCompare(b.rollCode, undefined, { numeric: true, sensitivity: 'base' }));
      }

      if (galRows.length > 0) {
        state.installationGallery = galRows.map((g) => {
          const payload = g.payload as InstallationGalleryItem;
          return {
            ...payload,
            id: g.id,
            estate: g.estate,
            title: g.title,
            propertyType: g.propertyType,
            windowCount: g.windowCount,
            turnaroundHours: g.turnaroundHours,
            uploadedImageUrl: g.uploadedImageUrl ?? payload.uploadedImageUrl,
          };
        });
      }

      if (leadRows.length > 0) {
        state.leads = leadRows.map((l) => {
          const payload = l.payload as Lead;
          return {
            ...payload,
            ownerId: l.ownerId ?? payload.ownerId,
            closedById: l.closedById ?? payload.closedById,
            nextActionAt: l.nextActionAt ? l.nextActionAt.toISOString() : payload.nextActionAt,
            lostReason: l.lostReason ?? payload.lostReason,
          };
        });
      }
      if (orderRows.length > 0) {
        state.orders = orderRows.map((o) => {
          const payload = o.payload as Order;
          return {
            ...payload,
            lifecycleStage: (o.lifecycleStage as Order['lifecycleStage']) ?? payload.lifecycleStage,
            fulfillmentType: (o.fulfillmentType as Order['fulfillmentType']) ?? payload.fulfillmentType,
            qcReworkFlag: typeof o.qcReworkFlag === 'boolean' ? o.qcReworkFlag : payload.qcReworkFlag,
            qcReworkNote: o.qcReworkNote ?? payload.qcReworkNote,
            ownerId: o.ownerId ?? payload.ownerId,
            closedById: o.closedById ?? payload.closedById,
            externalFundiCost:
              typeof o.externalFundiCost === 'number' && o.externalFundiCost > 0
                ? o.externalFundiCost
                : (payload.externalFundiCost ?? 0),
            fundiPaidFrom: (o.fundiPaidFrom as Order['fundiPaidFrom']) ?? payload.fundiPaidFrom,
            creditApprovedByOwner:
              typeof o.creditApprovedByOwner === 'boolean'
                ? o.creditApprovedByOwner
                : Boolean(payload.creditApprovedByOwner),
            creditApprovedBy: o.creditApprovedBy ?? payload.creditApprovedBy,
            creditApprovedAt: o.creditApprovedAt
              ? o.creditApprovedAt.toISOString()
              : payload.creditApprovedAt,
            specVersion:
              typeof o.specVersion === 'number' && o.specVersion > 0
                ? o.specVersion
                : (payload.specVersion ?? 1),
            specAmendments: Array.isArray(o.specAmendments) && o.specAmendments.length > 0
              ? (o.specAmendments as Order['specAmendments'])
              : (payload.specAmendments ?? []),
          };
        });
      }
      if (oiRows.length > 0) {
        state.orderItems = oiRows.map((oi) => oi.payload as OrderItem);
      }
      if (opRows.length > 0) {
        state.orderPayments = opRows.map((op) => ({
          id: op.id,
          orderId: op.orderId,
          amountKes: op.amountKes,
          method: op.method as OrderPayment['method'],
          purpose: op.purpose as OrderPayment['purpose'],
          reference: op.reference ?? undefined,
          payerPhone: op.payerPhone ?? undefined,
          recordedBy: op.recordedBy ?? undefined,
          createdAt: op.createdAt.toISOString(),
        }));
      }
      if (mpesaRows.length > 0) {
        state.mpesaTransactions = mpesaRows.map((m) => ({
          id: m.id,
          shopId: m.shopId,
          leadId: m.leadId ?? undefined,
          orderId: m.orderId ?? undefined,
          checkoutRequestId: m.checkoutRequestId ?? undefined,
          mpesaReceipt: m.mpesaReceipt ?? undefined,
          phone: m.phone,
          amountKes: m.amountKes,
          purpose: m.purpose as MpesaTransaction['purpose'],
          status: m.status as MpesaTransaction['status'],
          rawPayload: (m.rawPayload as Record<string, unknown>) ?? undefined,
          createdAt: m.createdAt.toISOString(),
        }));
      }

      for (const idem of idemRows) {
        state.webhookIdempotency.set(idem.idempotencyKey, idem.processedAt.toISOString());
      }

      for (const setting of settingRows) {
        if (setting.key === 'daily_summary_config') {
          state.dailySummaryConfig = setting.value as DailySummaryConfig;
        } else if (setting.key === 'daily_summary_history') {
          state.dailySummaryHistory = setting.value as DailySummaryDispatchRecord[];
        } else if (setting.key === 'executive_credential') {
          state.executiveCredential = setting.value as ExecutiveCredential | null;
        } else if (setting.key === 'sequences') {
          const seq = setting.value as { leadSeq?: number; orderSeq?: number; ticketSeq?: number; rr?: number };
          if (typeof seq.leadSeq === 'number') state.leadSeq = seq.leadSeq;
          if (typeof seq.orderSeq === 'number') state.orderSeq = seq.orderSeq;
          if (typeof seq.ticketSeq === 'number') state.ticketSeq = seq.ticketSeq;
          if (typeof seq.rr === 'number') state.salesmanRoundRobinIdx = seq.rr;
        }
      }
    } catch (err) {
      hydrateOncePromise = null;
      console.error('SQL hydration failed:', err);
      throw new Error('Database query failed. Please try again later.', { cause: err });
    }
  })();

  return hydrateOncePromise;
}

/**
 * Transactional upsert of store state into normalized Cloud SQL PostgreSQL tables.
 */
export async function persistFullStateToSql(repo: AtelierRepository): Promise<void> {
  if (!isSqlConfigured() || process.env.VITEST) return;
  const state = repo.getRawState();

  try {
    await dbSql.transaction(async (tx) => {
      for (const s of state.shops) {
        await tx
          .insert(shops)
          .values({
            id: s.id,
            slug: s.slug,
            name: s.name,
            city: 'Nairobi',
            paybill: s.mpesaShortcode,
            till: null,
            whatsappNumber: s.whatsappOfficialNumber,
            pricingRules: s.pricingRules,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: shops.id,
            set: {
              name: s.name,
              paybill: s.mpesaShortcode,
              whatsappNumber: s.whatsappOfficialNumber,
              pricingRules: s.pricingRules,
              updatedAt: new Date(),
            },
          });
      }

      for (const u of state.users) {
        await tx
          .insert(businessUsers)
          .values({
            id: u.id,
            shopId: u.shopId,
            role: u.role,
            fullName: u.fullName,
            phone: u.phone,
            companyOrTown: u.companyOrTown ?? null,
            creditLimitKes: u.creditLimitKes,
            creditUsedKes: u.creditUsedKes,
            isActive: u.isActive,
            accessMode: u.accessMode ?? 'otp',
            passwordSalt: u.passwordSalt ?? null,
            passwordHash: u.passwordHash ?? null,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: businessUsers.id,
            set: {
              role: u.role,
              fullName: u.fullName,
              phone: u.phone,
              companyOrTown: u.companyOrTown ?? null,
              creditLimitKes: u.creditLimitKes,
              creditUsedKes: u.creditUsedKes,
              isActive: u.isActive,
              accessMode: u.accessMode ?? 'otp',
              passwordSalt: u.passwordSalt ?? null,
              passwordHash: u.passwordHash ?? null,
              updatedAt: new Date(),
            },
          });
      }

      for (const f of state.fabrics) {
        const storedMedia = {
          ...f.media,
          _wholesaleTiers: f.wholesaleTiers,
          _isNewArrival: f.isNewArrival,
          _lowStockManual: f.lowStockManual,
          _standardRollMeters: f.standardRollMeters,
        };
        await tx
          .insert(fabrics)
          .values({
            id: f.id,
            shopId: f.shopId,
            sku: f.sku,
            name: f.name,
            origin: f.origin,
            category: f.category,
            rollWidthCm: f.rollWidthCm,
            retailPriceKes: f.retailPriceKes,
            wholesalePriceKes: f.wholesaleTiers.tier1_1_4,
            blackoutRating: f.blackoutRating,
            isPublished: f.isPublished,
            estateTags: f.estateTags,
            media: storedMedia,
            uploadedPhotoUrl: f.media.uploadedPhotoUrl ?? null,
            createdAt: new Date(f.createdAt),
          })
          .onConflictDoUpdate({
            target: fabrics.id,
            set: {
              name: f.name,
              retailPriceKes: f.retailPriceKes,
              wholesalePriceKes: f.wholesaleTiers.tier1_1_4,
              isPublished: f.isPublished,
              media: storedMedia,
              uploadedPhotoUrl: f.media.uploadedPhotoUrl ?? null,
            },
          });
      }

      for (const r of state.fabricRolls) {
        await tx
          .insert(fabricRolls)
          .values({
            id: r.id,
            fabricId: r.fabricId,
            rollCode: r.rollCode,
            dyeLot: r.dyeLot,
            initialMeters: r.initialMeters,
            availableMeters: r.availableMeters,
            reservedMeters: r.reservedMeters,
            status: r.status,
            updatedAt: new Date(r.updatedAt),
          })
          .onConflictDoUpdate({
            target: fabricRolls.id,
            set: {
              availableMeters: r.availableMeters,
              reservedMeters: r.reservedMeters,
              status: r.status,
              updatedAt: new Date(),
            },
          });
      }

      for (const g of state.installationGallery) {
        await tx
          .insert(galleryItems)
          .values({
            id: g.id,
            estate: g.estate,
            title: g.title,
            propertyType: g.propertyType,
            windowCount: g.windowCount,
            turnaroundHours: g.turnaroundHours,
            payload: g,
            uploadedImageUrl: g.uploadedImageUrl ?? null,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: galleryItems.id,
            set: {
              title: g.title,
              payload: g,
              uploadedImageUrl: g.uploadedImageUrl ?? null,
              updatedAt: new Date(),
            },
          });
      }

      for (const l of state.leads) {
        const snap = l.estimatorSnapshot as { windows?: unknown[] } | undefined;
        await tx
          .insert(leads)
          .values({
            id: l.id,
            leadCode: l.leadCode,
            shopId: l.shopId,
            assignedTo: l.assignedTo ?? null,
            customerPhone: l.customerPhone,
            customerName: l.customerName ?? 'Nairobi Client',
            estate: l.estate ?? 'Kilimani',
            sourceChannel: l.sourceChannel,
            status: l.status,
            estMinKes: l.estMinKes,
            estMaxKes: l.estMaxKes,
            windowCount: Array.isArray(snap?.windows) ? snap.windows.length : 1,
            ownerId: l.ownerId ?? null,
            closedById: l.closedById ?? null,
            nextActionAt: l.nextActionAt ? new Date(l.nextActionAt) : null,
            lostReason: l.lostReason ?? null,
            payload: l,
            createdAt: new Date(l.createdAt),
          })
          .onConflictDoUpdate({
            target: leads.id,
            set: {
              assignedTo: l.assignedTo ?? null,
              status: l.status,
              ownerId: l.ownerId ?? null,
              closedById: l.closedById ?? null,
              nextActionAt: l.nextActionAt ? new Date(l.nextActionAt) : null,
              lostReason: l.lostReason ?? null,
              payload: l,
            },
          });
      }

      for (const o of state.orders) {
        await tx
          .insert(orders)
          .values({
            id: o.id,
            orderCode: o.orderCode,
            trackingToken: o.trackingToken,
            shopId: o.shopId,
            orderType: o.orderType,
            status: o.status,
            customerPhone: o.customerPhone,
            customerName: o.customerName,
            estateOrTown: o.estateOrTown,
            totalAgreedKes: o.totalAgreedKes,
            paidTotalKes: o.depositPaidKes,
            dealerUserId: o.dealerUserId ?? null,
            lifecycleStage: o.lifecycleStage ?? null,
            fulfillmentType: o.fulfillmentType ?? 'CUSTOM_SEWN',
            qcReworkFlag: Boolean(o.qcReworkFlag),
            qcReworkNote: o.qcReworkNote ?? null,
            ownerId: o.ownerId ?? null,
            closedById: o.closedById ?? null,
            externalFundiCost: Math.max(0, Math.round(o.externalFundiCost ?? 0)),
            fundiPaidFrom: o.fundiPaidFrom ?? 'PENDING',
            creditApprovedByOwner: Boolean(o.creditApprovedByOwner),
            creditApprovedBy: o.creditApprovedBy ?? null,
            creditApprovedAt: o.creditApprovedAt ? new Date(o.creditApprovedAt) : null,
            specVersion: o.specVersion ?? 1,
            specAmendments: o.specAmendments ?? [],
            payload: o,
            createdAt: new Date(o.createdAt),
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: orders.id,
            set: {
              status: o.status,
              totalAgreedKes: o.totalAgreedKes,
              paidTotalKes: o.depositPaidKes,
              lifecycleStage: o.lifecycleStage ?? null,
              fulfillmentType: o.fulfillmentType ?? 'CUSTOM_SEWN',
              qcReworkFlag: Boolean(o.qcReworkFlag),
              qcReworkNote: o.qcReworkNote ?? null,
              ownerId: o.ownerId ?? null,
              closedById: o.closedById ?? null,
              externalFundiCost: Math.max(0, Math.round(o.externalFundiCost ?? 0)),
              fundiPaidFrom: o.fundiPaidFrom ?? 'PENDING',
              creditApprovedByOwner: Boolean(o.creditApprovedByOwner),
              creditApprovedBy: o.creditApprovedBy ?? null,
              creditApprovedAt: o.creditApprovedAt ? new Date(o.creditApprovedAt) : null,
              specVersion: o.specVersion ?? 1,
              specAmendments: o.specAmendments ?? [],
              payload: o,
              updatedAt: new Date(),
            },
          });
      }

      for (const oi of state.orderItems) {
        await tx
          .insert(orderItems)
          .values({
            id: oi.id,
            orderId: oi.orderId,
            ticketCode: oi.ticketCode,
            windowLabel: oi.windowLabel,
            fabricId: oi.fabricId,
            fundiDone: oi.fundiDone,
            fundiPhotoUrl: oi.fundiPhotoUrl ?? null,
            payload: oi,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: orderItems.id,
            set: {
              fundiDone: oi.fundiDone,
              fundiPhotoUrl: oi.fundiPhotoUrl ?? null,
              payload: oi,
              updatedAt: new Date(),
            },
          });
      }

      for (const op of state.orderPayments) {
        await tx
          .insert(orderPayments)
          .values({
            id: op.id,
            orderId: op.orderId,
            amountKes: op.amountKes,
            method: op.method,
            purpose: op.purpose,
            reference: op.reference ?? null,
            payerPhone: op.payerPhone ?? null,
            recordedBy: op.recordedBy ?? null,
            createdAt: new Date(op.createdAt),
          })
          .onConflictDoNothing({ target: orderPayments.id });
      }

      for (const m of state.mpesaTransactions) {
        await tx
          .insert(mpesaTransactions)
          .values({
            id: m.id,
            shopId: m.shopId,
            leadId: m.leadId ?? null,
            orderId: m.orderId ?? null,
            checkoutRequestId: m.checkoutRequestId ?? null,
            mpesaReceipt: m.mpesaReceipt ?? null,
            phone: m.phone,
            amountKes: m.amountKes,
            purpose: m.purpose,
            status: m.status,
            rawPayload: m.rawPayload ?? null,
            createdAt: new Date(m.createdAt),
          })
          .onConflictDoUpdate({
            target: mpesaTransactions.id,
            set: {
              status: m.status,
              mpesaReceipt: m.mpesaReceipt ?? null,
              rawPayload: m.rawPayload ?? null,
            },
          });
      }

      for (const [k] of state.webhookIdempotency.entries()) {
        await tx
          .insert(webhookIdempotency)
          .values({ idempotencyKey: k })
          .onConflictDoNothing({ target: webhookIdempotency.idempotencyKey });
      }

      const settingsPairs: Array<{ key: string; value: unknown }> = [
        { key: 'shop_feature_flags', value: state.shops[0]?.featureFlags ?? DEFAULT_FEATURE_FLAGS },
        {
          key: 'shop_meta',
          value: {
            visitFeeKes: state.shops[0]?.visitFeeKes ?? 1000,
            adminWhatsappPhones: state.shops[0]?.adminWhatsappPhones ?? [],
          },
        },
        { key: 'daily_summary_config', value: state.dailySummaryConfig },
        { key: 'daily_summary_history', value: state.dailySummaryHistory.slice(0, 60) },
        { key: 'executive_credential', value: state.executiveCredential },
        {
          key: 'sequences',
          value: {
            leadSeq: state.leadSeq,
            orderSeq: state.orderSeq,
            ticketSeq: state.ticketSeq,
            rr: state.salesmanRoundRobinIdx,
          },
        },
      ];

      for (const pair of settingsPairs) {
        await tx
          .insert(appSettings)
          .values({ key: pair.key, value: pair.value ?? {}, updatedAt: new Date() })
          .onConflictDoUpdate({
            target: appSettings.key,
            set: { value: pair.value ?? {}, updatedAt: new Date() },
          });
      }
    });
  } catch (err) {
    console.error('SQL persist failed:', err);
  }
}

export async function setHeroImageUrlInSql(shopId: string, url: string | null): Promise<void> {
  if (!isSqlConfigured()) return;
  try {
    await dbSql.update(shops).set({ heroImageUrl: url, updatedAt: new Date() }).where(eq(shops.id, shopId));
  } catch (err) {
    console.error('Failed to update hero image URL:', err);
    throw new Error('Database query failed. Please try again later.', { cause: err });
  }
}

export async function getHeroImageUrlFromSql(shopId: string): Promise<string | null> {
  if (!isSqlConfigured()) return null;
  try {
    const rows = await dbSql
      .select({ heroImageUrl: shops.heroImageUrl })
      .from(shops)
      .where(eq(shops.id, shopId))
      .limit(1);
    return rows[0]?.heroImageUrl ?? null;
  } catch (err) {
    console.error('Failed to read hero image URL:', err);
    return null;
  }
}

export async function upsertSingleFabricSql(f: Fabric, rolls?: FabricRoll[]): Promise<void> {
  if (!isSqlConfigured()) return;
  try {
    const storedMedia = {
      ...f.media,
      _wholesaleTiers: f.wholesaleTiers,
      _isNewArrival: f.isNewArrival,
      _lowStockManual: f.lowStockManual,
      _standardRollMeters: f.standardRollMeters,
    };
    await dbSql.transaction(async (tx) => {
      await tx
        .insert(fabrics)
        .values({
          id: f.id,
          shopId: f.shopId,
          sku: f.sku,
          name: f.name,
          origin: f.origin,
          category: f.category,
          rollWidthCm: f.rollWidthCm,
          retailPriceKes: f.retailPriceKes,
          wholesalePriceKes: f.wholesaleTiers.tier1_1_4,
          blackoutRating: f.blackoutRating,
          isPublished: f.isPublished,
          estateTags: f.estateTags,
          media: storedMedia,
          uploadedPhotoUrl: f.media.uploadedPhotoUrl ?? null,
          createdAt: new Date(f.createdAt),
        })
        .onConflictDoUpdate({
          target: fabrics.id,
          set: {
            name: f.name,
            rollWidthCm: f.rollWidthCm,
            retailPriceKes: f.retailPriceKes,
            wholesalePriceKes: f.wholesaleTiers.tier1_1_4,
            isPublished: f.isPublished,
            media: storedMedia,
            uploadedPhotoUrl: f.media.uploadedPhotoUrl ?? null,
          },
        });

      if (rolls && rolls.length > 0) {
        for (const r of rolls) {
          await tx
            .insert(fabricRolls)
            .values({
              id: r.id,
              fabricId: r.fabricId,
              rollCode: r.rollCode,
              dyeLot: r.dyeLot,
              initialMeters: r.initialMeters,
              availableMeters: r.availableMeters,
              reservedMeters: r.reservedMeters,
              status: r.status,
              updatedAt: new Date(r.updatedAt),
            })
            .onConflictDoUpdate({
              target: fabricRolls.id,
              set: {
                initialMeters: r.initialMeters,
                availableMeters: r.availableMeters,
                reservedMeters: r.reservedMeters,
                status: r.status,
                updatedAt: new Date(),
              },
            });
        }
      }
    });
  } catch (err) {
    console.error('upsertSingleFabricSql failed:', err);
  }
}

export async function deleteFabricFromSql(fabricId: string): Promise<void> {
  if (!isSqlConfigured()) return;
  try {
    await dbSql.transaction(async (tx) => {
      await tx.delete(fabricRolls).where(eq(fabricRolls.fabricId, fabricId));
      await tx.delete(fabrics).where(eq(fabrics.id, fabricId));
    });
  } catch (err) {
    console.error('deleteFabricFromSql failed:', err);
  }
}

export async function upsertSingleOrderSql(o: Order): Promise<void> {
  if (!isSqlConfigured()) return;
  try {
    await dbSql
      .insert(orders)
      .values({
        id: o.id,
        orderCode: o.orderCode,
        trackingToken: o.trackingToken,
        shopId: o.shopId,
        orderType: o.orderType,
        status: o.status,
        customerPhone: o.customerPhone,
        customerName: o.customerName,
        estateOrTown: o.estateOrTown,
        totalAgreedKes: o.totalAgreedKes,
        paidTotalKes: o.depositPaidKes,
        dealerUserId: o.dealerUserId ?? null,
        lifecycleStage: o.lifecycleStage ?? null,
        fulfillmentType: o.fulfillmentType ?? 'CUSTOM_SEWN',
        qcReworkFlag: Boolean(o.qcReworkFlag),
        qcReworkNote: o.qcReworkNote ?? null,
        ownerId: o.ownerId ?? null,
        closedById: o.closedById ?? null,
        externalFundiCost: Math.max(0, Math.round(o.externalFundiCost ?? 0)),
        fundiPaidFrom: o.fundiPaidFrom ?? 'PENDING',
        creditApprovedByOwner: Boolean(o.creditApprovedByOwner),
        creditApprovedBy: o.creditApprovedBy ?? null,
        creditApprovedAt: o.creditApprovedAt ? new Date(o.creditApprovedAt) : null,
        specVersion: o.specVersion ?? 1,
        specAmendments: o.specAmendments ?? [],
        payload: o,
        createdAt: new Date(o.createdAt),
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: orders.id,
        set: {
          status: o.status,
          totalAgreedKes: o.totalAgreedKes,
          paidTotalKes: o.depositPaidKes,
          lifecycleStage: o.lifecycleStage ?? null,
          fulfillmentType: o.fulfillmentType ?? 'CUSTOM_SEWN',
          qcReworkFlag: Boolean(o.qcReworkFlag),
          qcReworkNote: o.qcReworkNote ?? null,
          ownerId: o.ownerId ?? null,
          closedById: o.closedById ?? null,
          externalFundiCost: Math.max(0, Math.round(o.externalFundiCost ?? 0)),
          fundiPaidFrom: o.fundiPaidFrom ?? 'PENDING',
          creditApprovedByOwner: Boolean(o.creditApprovedByOwner),
          creditApprovedBy: o.creditApprovedBy ?? null,
          creditApprovedAt: o.creditApprovedAt ? new Date(o.creditApprovedAt) : null,
          specVersion: o.specVersion ?? 1,
          specAmendments: o.specAmendments ?? [],
          payload: o,
          updatedAt: new Date(),
        },
      });
  } catch (err) {
    console.error('upsertSingleOrderSql failed:', err);
  }
}

export async function insertOrderPaymentSql(op: OrderPayment): Promise<void> {
  if (!isSqlConfigured()) return;
  try {
    await dbSql
      .insert(orderPayments)
      .values({
        id: op.id,
        orderId: op.orderId,
        amountKes: op.amountKes,
        method: op.method,
        purpose: op.purpose,
        reference: op.reference ?? null,
        payerPhone: op.payerPhone ?? null,
        recordedBy: op.recordedBy ?? null,
        createdAt: new Date(op.createdAt),
      })
      .onConflictDoNothing({ target: orderPayments.id });
  } catch (err) {
    console.error('insertOrderPaymentSql failed:', err);
  }
}

export async function upsertSingleLeadSql(l: Lead): Promise<void> {
  if (!isSqlConfigured()) return;
  try {
    const snap = l.estimatorSnapshot as { windows?: unknown[] } | undefined;
    await dbSql
      .insert(leads)
      .values({
        id: l.id,
        leadCode: l.leadCode,
        shopId: l.shopId,
        assignedTo: l.assignedTo ?? null,
        customerPhone: l.customerPhone,
        customerName: l.customerName ?? 'Nairobi Client',
        estate: l.estate ?? 'Kilimani',
        sourceChannel: l.sourceChannel,
        status: l.status,
        estMinKes: l.estMinKes,
        estMaxKes: l.estMaxKes,
        windowCount: Array.isArray(snap?.windows) ? snap.windows.length : 1,
        ownerId: l.ownerId ?? null,
        closedById: l.closedById ?? null,
        nextActionAt: l.nextActionAt ? new Date(l.nextActionAt) : null,
        lostReason: l.lostReason ?? null,
        payload: l,
        createdAt: new Date(l.createdAt),
      })
      .onConflictDoUpdate({
        target: leads.id,
        set: {
          assignedTo: l.assignedTo ?? null,
          status: l.status,
          ownerId: l.ownerId ?? null,
          closedById: l.closedById ?? null,
          nextActionAt: l.nextActionAt ? new Date(l.nextActionAt) : null,
          lostReason: l.lostReason ?? null,
          payload: l,
        },
      });
  } catch (err) {
    console.error('upsertSingleLeadSql failed:', err);
  }
}

export async function upsertShopSettingsSql(s: Shop): Promise<void> {
  if (!isSqlConfigured()) return;
  try {
    await dbSql.transaction(async (tx) => {
      await tx
        .insert(shops)
        .values({
          id: s.id,
          slug: s.slug,
          name: s.name,
          city: 'Nairobi',
          paybill: s.mpesaShortcode,
          till: null,
          whatsappNumber: s.whatsappOfficialNumber,
          pricingRules: s.pricingRules,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: shops.id,
          set: {
            name: s.name,
            paybill: s.mpesaShortcode,
            whatsappNumber: s.whatsappOfficialNumber,
            pricingRules: s.pricingRules,
            updatedAt: new Date(),
          },
        });

      await tx
        .insert(appSettings)
        .values({ key: 'shop_feature_flags', value: s.featureFlags, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: appSettings.key,
          set: { value: s.featureFlags, updatedAt: new Date() },
        });

      await tx
        .insert(appSettings)
        .values({
          key: 'shop_meta',
          value: {
            visitFeeKes: s.visitFeeKes,
            adminWhatsappPhones: s.adminWhatsappPhones ?? [],
          },
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: appSettings.key,
          set: {
            value: {
              visitFeeKes: s.visitFeeKes,
              adminWhatsappPhones: s.adminWhatsappPhones ?? [],
            },
            updatedAt: new Date(),
          },
        });
    });
  } catch (err) {
    console.error('upsertShopSettingsSql failed:', err);
  }
}

export async function insertMpesaTxSql(m: MpesaTransaction): Promise<void> {
  if (!isSqlConfigured()) return;
  try {
    await dbSql
      .insert(mpesaTransactions)
      .values({
        id: m.id,
        shopId: m.shopId,
        leadId: m.leadId ?? null,
        orderId: m.orderId ?? null,
        checkoutRequestId: m.checkoutRequestId ?? null,
        mpesaReceipt: m.mpesaReceipt ?? null,
        phone: m.phone,
        amountKes: m.amountKes,
        purpose: m.purpose,
        status: m.status,
        rawPayload: m.rawPayload ?? null,
        createdAt: new Date(m.createdAt),
      })
      .onConflictDoUpdate({
        target: mpesaTransactions.id,
        set: {
          status: m.status,
          mpesaReceipt: m.mpesaReceipt ?? null,
          rawPayload: m.rawPayload ?? null,
        },
      });
  } catch (err) {
    console.error('insertMpesaTxSql failed:', err);
  }
}

export function scheduleSqlPersist(repo: AtelierRepository, delayMs = 200): void {
  if (!isSqlConfigured()) return;
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    activeFlush = activeFlush.then(() => persistFullStateToSql(repo));
  }, delayMs);
}

export interface WebhookEventRecord {
  id: string;
  at: string;
  type: 'verify' | 'message' | 'status' | 'rejected' | 'ignored' | 'deduplicated' | 'error';
  ok: boolean;
  reason?: string;
  errorCode?: string | number;
  errorDetails?: string;
  msgType?: string;
  hasImage?: boolean;
  senderLast4?: string;
  msgIdLast8?: string;
  commandType?: string;
  authorized?: boolean;
  mediaDownloadError?: string;
  cloudinaryOk?: boolean;
  cloudinaryError?: string;
  outboundOk?: boolean;
  outboundError?: string;
}

const WEBHOOK_EVENTS_KEY = 'whatsapp_webhook_events';
const WHATSAPP_WABA_ID_KEY = 'whatsapp_waba_id';

export async function saveWebhookEventsSql(events: WebhookEventRecord[]): Promise<void> {
  if (!isSqlConfigured() || process.env.VITEST) return;
  try {
    const trimmed = events.slice(0, 60);
    await dbSql
      .insert(appSettings)
      .values({ key: WEBHOOK_EVENTS_KEY, value: trimmed, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value: trimmed, updatedAt: new Date() },
      });
  } catch (err) {
    console.error('saveWebhookEventsSql failed:', err);
  }
}

export async function loadWebhookEventsSql(): Promise<WebhookEventRecord[]> {
  if (!isSqlConfigured() || process.env.VITEST) return [];
  try {
    const rows = await dbSql
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, WEBHOOK_EVENTS_KEY))
      .limit(1);
    const val = rows[0]?.value;
    return Array.isArray(val) ? (val as WebhookEventRecord[]) : [];
  } catch (err) {
    console.error('loadWebhookEventsSql failed:', err);
    return [];
  }
}

export async function saveWhatsappWabaIdSql(wabaId: string): Promise<void> {
  if (!isSqlConfigured() || process.env.VITEST) return;
  try {
    await dbSql
      .insert(appSettings)
      .values({ key: WHATSAPP_WABA_ID_KEY, value: { wabaId }, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value: { wabaId }, updatedAt: new Date() },
      });
  } catch (err) {
    console.error('saveWhatsappWabaIdSql failed:', err);
  }
}

export async function loadWhatsappWabaIdSql(): Promise<string | null> {
  if (!isSqlConfigured() || process.env.VITEST) return null;
  try {
    const rows = await dbSql
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, WHATSAPP_WABA_ID_KEY))
      .limit(1);
    const val = rows[0]?.value as { wabaId?: string } | undefined;
    return val?.wabaId ? String(val.wabaId) : null;
  } catch (err) {
    console.error('loadWhatsappWabaIdSql failed:', err);
    return null;
  }
}

