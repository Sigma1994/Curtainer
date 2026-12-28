CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. SHOPS (Multi-tenant ready)
CREATE TABLE shops (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  whatsapp_official_number TEXT NOT NULL,
  mpesa_shortcode TEXT NOT NULL,
  visit_fee_kes INT NOT NULL DEFAULT 1000 CHECK (visit_fee_kes >= 0),
  pricing_rules JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. USERS (Staff & B2B Trade Dealers)
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'rep', 'salesman', 'fundi', 'b2b_dealer')),
  full_name TEXT NOT NULL,
  company_or_town TEXT,
  phone TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  credit_limit_kes INT NOT NULL DEFAULT 0 CHECK (credit_limit_kes >= 0),
  credit_used_kes INT NOT NULL DEFAULT 0 CHECK (credit_used_kes >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, phone)
);

-- 3. FABRICS CATALOG
CREATE TABLE fabrics (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('main_curtain', 'sheer', 'blackout_lining', 'blinds')),
  origin TEXT NOT NULL DEFAULT 'Turkey',
  roll_width_cm INT NOT NULL DEFAULT 280 CHECK (roll_width_cm IN (140, 280, 300)),
  blackout_rating INT NOT NULL DEFAULT 85 CHECK (blackout_rating BETWEEN 0 AND 100),
  retail_price_kes INT NOT NULL CHECK (retail_price_kes > 0),
  wholesale_tiers JSONB NOT NULL,
  media JSONB NOT NULL,
  estate_tags TEXT[] NOT NULL DEFAULT '{}',
  is_published BOOLEAN NOT NULL DEFAULT true,
  is_new_arrival BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, sku)
);

-- 4. PHYSICAL FABRIC ROLLS (Row-locked inventory per dye lot)
CREATE TABLE fabric_rolls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fabric_id UUID NOT NULL REFERENCES fabrics(id) ON DELETE CASCADE,
  roll_code TEXT NOT NULL,
  dye_lot TEXT NOT NULL,
  initial_meters NUMERIC(7,2) NOT NULL CHECK (initial_meters > 0),
  available_meters NUMERIC(7,2) NOT NULL CHECK (available_meters >= 0),
  reserved_meters NUMERIC(7,2) NOT NULL DEFAULT 0 CHECK (reserved_meters >= 0),
  status TEXT NOT NULL DEFAULT 'in_stock' CHECK (status IN ('in_stock', 'low', 'depleted')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (reserved_meters <= available_meters),
  UNIQUE (fabric_id, roll_code)
);

-- 5. CENTRALIZED LEAD LEDGER (Anti-theft & SLA engine)
CREATE TABLE leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  lead_code TEXT NOT NULL,
  source_channel TEXT NOT NULL DEFAULT 'direct' CHECK (source_channel IN ('tiktok', 'google', 'instagram', 'whatsapp', 'direct')),
  customer_phone TEXT NOT NULL,
  customer_name TEXT,
  estate TEXT,
  estimator_snapshot JSONB NOT NULL,
  est_min_kes INT NOT NULL CHECK (est_min_kes >= 0),
  est_max_kes INT NOT NULL CHECK (est_max_kes >= est_min_kes),
  intent_score TEXT NOT NULL DEFAULT 'standard' CHECK (intent_score IN ('standard', 'high_ticket', 'b2b')),
  intent_reason TEXT,
  assigned_to UUID REFERENCES users(id),
  owner_id UUID REFERENCES users(id),
  closed_by_id UUID REFERENCES users(id),
  next_action_at TIMESTAMPTZ,
  lost_reason TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'visit_booked', 'converted', 'lost', 'needs_followup', 'called', 'booked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at TIMESTAMPTZ,
  sla_escalated_at TIMESTAMPTZ,
  UNIQUE (shop_id, lead_code)
);

-- 6. ORDERS & PRODUCTION PIPELINE
CREATE TABLE orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  order_code TEXT NOT NULL,
  tracking_token TEXT UNIQUE NOT NULL,
  order_type TEXT NOT NULL CHECK (order_type IN ('retail', 'wholesale')),
  lead_id UUID REFERENCES leads(id),
  dealer_user_id UUID REFERENCES users(id),
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  estate_or_town TEXT NOT NULL,
  total_agreed_kes INT NOT NULL CHECK (total_agreed_kes >= 0),
  visit_fee_credited_kes INT NOT NULL DEFAULT 0 CHECK (visit_fee_credited_kes >= 0),
  deposit_paid_kes INT NOT NULL DEFAULT 0 CHECK (deposit_paid_kes >= 0),
  payment_method TEXT NOT NULL DEFAULT 'mpesa' CHECK (payment_method IN ('mpesa', 'rtgs', 'credit_14d', 'cash')),
  status TEXT NOT NULL CHECK (status IN (
    'visit_booked', 'measured', 'cutting', 'tailoring', 'qc_ready', 'dispatched', 'installed', 'cancelled'
  )),
  lifecycle_stage TEXT CHECK (lifecycle_stage IN (
    'QUOTED', 'DEPOSIT_PAID', 'AT_FUNDI', 'QC_CHECK', 'READY_FOR_BALANCE', 'DISPATCHED', 'COMPLETED'
  )),
  fulfillment_type TEXT NOT NULL DEFAULT 'CUSTOM_SEWN' CHECK (fulfillment_type IN ('CUSTOM_SEWN', 'FABRIC_ONLY')),
  qc_rework_flag BOOLEAN NOT NULL DEFAULT false,
  qc_rework_note TEXT,
  owner_id UUID REFERENCES users(id),
  closed_by_id UUID REFERENCES users(id),
  external_fundi_cost INT NOT NULL DEFAULT 0 CHECK (external_fundi_cost >= 0),
  fundi_paid_from TEXT NOT NULL DEFAULT 'PENDING' CHECK (fundi_paid_from IN ('MPESA', 'CASH_DRAWER', 'PENDING')),
  credit_approved_by_owner BOOLEAN NOT NULL DEFAULT false,
  credit_approved_by TEXT,
  credit_approved_at TIMESTAMPTZ,
  spec_version INT NOT NULL DEFAULT 1,
  spec_amendments JSONB NOT NULL DEFAULT '[]',
  milestone_photos JSONB NOT NULL DEFAULT '[]',
  waybill_info JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, order_code)
);

-- 6b. MULTI-ENTRY ORDER PAYMENTS LEDGER
CREATE TABLE order_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount_kes INT NOT NULL CHECK (amount_kes > 0),
  method TEXT NOT NULL CHECK (method IN ('MPESA', 'CASH_DRAWER', 'RTGS')),
  purpose TEXT NOT NULL CHECK (purpose IN ('visit_fee', 'deposit', 'balance', 'b2b_invoice')),
  reference TEXT,
  payer_phone TEXT,
  recorded_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 7. ORDER LINE ITEMS (Fundi QR Cut-Sheets)
CREATE TABLE order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  fabric_id UUID NOT NULL REFERENCES fabrics(id),
  roll_id UUID REFERENCES fabric_rolls(id),
  window_label TEXT NOT NULL,
  width_cm INT NOT NULL CHECK (width_cm > 0),
  height_cm INT NOT NULL CHECK (height_cm > 0),
  fullness NUMERIC(3,1) NOT NULL CHECK (fullness IN (1.5, 2.0, 2.5, 3.0)),
  pleat_style TEXT NOT NULL CHECK (pleat_style IN ('eyelet', 'ripple_wave', 'french_pleat')),
  hardware_type TEXT NOT NULL CHECK (hardware_type IN ('double_rod', 'ceiling_track', 'motorized_rail')),
  include_sheer BOOLEAN NOT NULL DEFAULT true,
  include_lining BOOLEAN NOT NULL DEFAULT false,
  meters_allocated NUMERIC(7,2) NOT NULL CHECK (meters_allocated > 0),
  assigned_fundi UUID REFERENCES users(id),
  fundi_done BOOLEAN NOT NULL DEFAULT false,
  fundi_photo_url TEXT
);

-- 8. IDEMPOTENT M-PESA TRANSACTIONS
CREATE TABLE mpesa_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  order_id UUID REFERENCES orders(id),
  lead_id UUID REFERENCES leads(id),
  checkout_request_id TEXT UNIQUE,
  merchant_request_id TEXT,
  mpesa_receipt TEXT UNIQUE,
  phone TEXT NOT NULL,
  amount_kes INT NOT NULL CHECK (amount_kes > 0),
  purpose TEXT NOT NULL CHECK (purpose IN ('visit_fee', 'deposit', 'balance', 'b2b_invoice')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed')),
  raw_payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 9. WEBHOOK IDEMPOTENCY GUARD
CREATE TABLE webhook_idempotency (
  provider TEXT NOT NULL CHECK (provider IN ('whatsapp', 'daraja_stk', 'daraja_c2b')),
  event_id TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, event_id)
);

-- 10. ESTATE-PINNED INSTALLATION GALLERY WITH HOTSPOTS
CREATE TABLE installation_gallery (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  estate TEXT NOT NULL,
  property_type TEXT NOT NULL,
  image_url TEXT NOT NULL,
  hotspots JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- PERFORMANCE INDEXES
CREATE INDEX idx_leads_sla ON leads (shop_id, status, created_at);
CREATE INDEX idx_rolls_alloc ON fabric_rolls (fabric_id, status, available_meters);
CREATE INDEX idx_orders_track ON orders (tracking_token);
CREATE INDEX idx_mpesa_checkout ON mpesa_transactions (checkout_request_id);
CREATE INDEX idx_order_payments_order ON order_payments (order_id, created_at);
