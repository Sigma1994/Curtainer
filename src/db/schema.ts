import {
  boolean,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

// --- Authenticated Staff / Admin Identities (Firebase Auth UID mapping) ---
export const staffUsers = pgTable('staff_users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(), // Firebase Auth UID
  email: text('email').notNull(),
  fullName: text('full_name').notNull().default(''),
  role: text('role').notNull().default('pending'), // 'owner' | 'rep' | 'staff' | 'fundi' | 'pending'
  isActive: boolean('is_active').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// --- Normalized Core Business Tables ---
export const shops = pgTable('shops', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  city: text('city').notNull(),
  paybill: text('paybill').notNull(),
  till: text('till'),
  whatsappNumber: text('whatsapp_number').notNull(),
  pricingRules: jsonb('pricing_rules').notNull(),
  heroImageUrl: text('hero_image_url'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const businessUsers = pgTable('business_users', {
  id: text('id').primaryKey(),
  shopId: text('shop_id').notNull(),
  role: text('role').notNull(), // 'owner' | 'salesman' | 'fundi' | 'wholesale_dealer'
  fullName: text('full_name').notNull(),
  phone: text('phone').notNull(),
  companyOrTown: text('company_or_town'),
  creditLimitKes: integer('credit_limit_kes').notNull().default(0),
  creditUsedKes: integer('credit_used_kes').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  accessMode: text('access_mode').default('otp_only'),
  passwordSalt: text('password_salt'),
  passwordHash: text('password_hash'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const fabrics = pgTable('fabrics', {
  id: text('id').primaryKey(),
  shopId: text('shop_id').notNull(),
  sku: text('sku').notNull(),
  name: text('name').notNull(),
  origin: text('origin').notNull(),
  category: text('category').notNull(),
  rollWidthCm: integer('roll_width_cm').notNull(),
  retailPriceKes: integer('retail_price_kes').notNull(),
  wholesalePriceKes: integer('wholesale_price_kes').notNull(),
  blackoutRating: integer('blackout_rating').notNull(),
  isPublished: boolean('is_published').notNull().default(false),
  estateTags: jsonb('estate_tags').notNull().$type<string[]>(),
  media: jsonb('media').notNull(),
  confidenceScore: doublePrecision('confidence_score'),
  uploadedPhotoUrl: text('uploaded_photo_url'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const fabricRolls = pgTable('fabric_rolls', {
  id: text('id').primaryKey(),
  fabricId: text('fabric_id')
    .references(() => fabrics.id, { onDelete: 'cascade' })
    .notNull(),
  rollCode: text('roll_code').notNull(),
  dyeLot: text('dye_lot').notNull(),
  initialMeters: doublePrecision('initial_meters').notNull(),
  availableMeters: doublePrecision('available_meters').notNull(),
  reservedMeters: doublePrecision('reserved_meters').notNull(),
  status: text('status').notNull().default('in_stock'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const galleryItems = pgTable('gallery_items', {
  id: text('id').primaryKey(),
  estate: text('estate').notNull(),
  title: text('title').notNull(),
  propertyType: text('property_type').notNull(),
  windowCount: integer('window_count').notNull(),
  turnaroundHours: integer('turnaround_hours').notNull(),
  payload: jsonb('payload').notNull(),
  uploadedImageUrl: text('uploaded_image_url'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const leads = pgTable('leads', {
  id: text('id').primaryKey(),
  leadCode: text('lead_code').notNull().unique(),
  shopId: text('shop_id').notNull(),
  assignedTo: text('assigned_to'),
  customerPhone: text('customer_phone').notNull(),
  customerName: text('customer_name').notNull(),
  estate: text('estate').notNull(),
  sourceChannel: text('source_channel').notNull(),
  status: text('status').notNull(),
  estMinKes: integer('est_min_kes').notNull(),
  estMaxKes: integer('est_max_kes').notNull(),
  windowCount: integer('window_count').notNull(),
  ownerId: text('owner_id'),
  closedById: text('closed_by_id'),
  nextActionAt: timestamp('next_action_at'),
  lostReason: text('lost_reason'),
  payload: jsonb('payload').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const orders = pgTable('orders', {
  id: text('id').primaryKey(),
  orderCode: text('order_code').notNull().unique(),
  trackingToken: text('tracking_token').notNull().unique(),
  shopId: text('shop_id').notNull(),
  orderType: text('order_type').notNull(),
  status: text('status').notNull(),
  customerPhone: text('customer_phone').notNull(),
  customerName: text('customer_name').notNull(),
  estateOrTown: text('estate_or_town').notNull(),
  totalAgreedKes: integer('total_agreed_kes').notNull(),
  paidTotalKes: integer('paid_total_kes').notNull(),
  dealerUserId: text('dealer_user_id'),
  lifecycleStage: text('lifecycle_stage'),
  fulfillmentType: text('fulfillment_type').default('CUSTOM_SEWN'),
  qcReworkFlag: boolean('qc_rework_flag').notNull().default(false),
  qcReworkNote: text('qc_rework_note'),
  ownerId: text('owner_id'),
  closedById: text('closed_by_id'),
  externalFundiCost: integer('external_fundi_cost').notNull().default(0),
  fundiPaidFrom: text('fundi_paid_from').notNull().default('PENDING'),
  creditApprovedByOwner: boolean('credit_approved_by_owner').notNull().default(false),
  creditApprovedBy: text('credit_approved_by'),
  creditApprovedAt: timestamp('credit_approved_at'),
  specVersion: integer('spec_version').notNull().default(1),
  specAmendments: jsonb('spec_amendments').default([]),
  payload: jsonb('payload').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const orderPayments = pgTable('order_payments', {
  id: text('id').primaryKey(),
  orderId: text('order_id')
    .references(() => orders.id, { onDelete: 'cascade' })
    .notNull(),
  amountKes: integer('amount_kes').notNull(),
  method: text('method').notNull(), // 'MPESA' | 'CASH_DRAWER' | 'RTGS'
  purpose: text('purpose').notNull(), // 'visit_fee' | 'deposit' | 'balance' | 'b2b_invoice'
  reference: text('reference'),
  payerPhone: text('payer_phone'),
  recordedBy: text('recorded_by'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const orderItems = pgTable('order_items', {
  id: text('id').primaryKey(),
  orderId: text('order_id')
    .references(() => orders.id, { onDelete: 'cascade' })
    .notNull(),
  ticketCode: text('ticket_code').notNull().unique(),
  windowLabel: text('window_label').notNull(),
  fabricId: text('fabric_id').notNull(),
  fundiDone: boolean('fundi_done').notNull().default(false),
  fundiPhotoUrl: text('fundi_photo_url'),
  payload: jsonb('payload').notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const mpesaTransactions = pgTable('mpesa_transactions', {
  id: text('id').primaryKey(),
  shopId: text('shop_id').notNull(),
  leadId: text('lead_id'),
  orderId: text('order_id'),
  checkoutRequestId: text('checkout_request_id').unique(),
  mpesaReceipt: text('mpesa_receipt'),
  phone: text('phone').notNull(),
  amountKes: integer('amount_kes').notNull(),
  purpose: text('purpose').notNull(),
  status: text('status').notNull(),
  rawPayload: jsonb('raw_payload'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const webhookIdempotency = pgTable('webhook_idempotency', {
  idempotencyKey: text('idempotency_key').primaryKey(),
  processedAt: timestamp('processed_at').defaultNow().notNull(),
});

export const appSettings = pgTable('app_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const mediaAssets = pgTable('media_assets', {
  id: text('id').primaryKey(),
  provider: text('provider').notNull(), // 'cloudinary' | 'external_url'
  publicId: text('public_id'),
  url: text('url').notNull(),
  optimizedUrl: text('optimized_url').notNull(),
  folder: text('folder').notNull().default('al-noor'),
  targetType: text('target_type').notNull().default('general'), // 'fabric' | 'lookbook' | 'hero' | 'fundi' | 'general'
  targetId: text('target_id'),
  mimeType: text('mime_type').notNull().default('image/jpeg'),
  sizeBytes: integer('size_bytes').notNull().default(0),
  uploadedByUid: text('uploaded_by_uid'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const aiTelemetryLogs = pgTable('ai_telemetry_logs', {
  id: serial('id').primaryKey(),
  feature: text('feature').notNull(), // 'catalog_parser' | 'whatsapp_admin' | 'executive_inquiry'
  model: text('model').notNull(),
  latencyMs: integer('latency_ms').notNull(),
  fallbackUsed: boolean('fallback_used').notNull().default(false),
  ok: boolean('ok').notNull().default(true),
  errorSummary: text('error_summary'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});
