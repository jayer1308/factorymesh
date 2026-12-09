-- M7 (GOAL-011): recall cases + warranty by serial.
-- A recall case snapshots exactly the serials that consumed the faulty
-- lot (recall_serials, with order/shipment/customer placement at
-- declare time) and links the refunds requested against it
-- (recall_refunds). Warranty records are keyed by serial; claims carry
-- their repair/replace outcome and the parts consumed.
-- Idempotent: safe to re-run. Runs after 0004 (serials/work_orders,
-- production_audit_log, outbox, counters) on a fresh database.

CREATE TABLE IF NOT EXISTS recall_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  code text NOT NULL,
  lot_id uuid NOT NULL,
  lot_code text NOT NULL,
  item_id uuid,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  declared_by text NOT NULL,
  declared_at timestamptz NOT NULL DEFAULT now(),
  quarantined_lot_qty integer NOT NULL DEFAULT 0 CHECK (quarantined_lot_qty >= 0),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

-- Declare replay by caller key returns the same case.
CREATE UNIQUE INDEX IF NOT EXISTS recall_cases_idempotency_idx
  ON recall_cases (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- One OPEN case per lot: re-declaring a faulty lot is a replay, not a
-- second case (a closed case does not block a later re-declare).
CREATE UNIQUE INDEX IF NOT EXISTS recall_cases_one_open_per_lot_idx
  ON recall_cases (tenant_id, lot_id) WHERE status = 'open';

CREATE INDEX IF NOT EXISTS recall_cases_tenant_idx
  ON recall_cases (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS recall_serials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  recall_id uuid NOT NULL REFERENCES recall_cases (id) ON DELETE CASCADE,
  serial_id uuid NOT NULL,
  serial text NOT NULL,
  item_id uuid NOT NULL,
  work_order_id uuid NOT NULL,
  work_order_code text NOT NULL,
  order_id uuid,
  order_code text,
  customer_id uuid,
  customer_name text,
  shipment_id uuid,
  shipment_code text,
  shipment_status text,
  delivered_at timestamptz,
  status text NOT NULL DEFAULT 'affected'
    CHECK (status IN ('affected', 'returned_quarantine', 'disposed')),
  return_id uuid,
  return_code text,
  -- Snapshot order at declare time (rows inserted in one transaction
  -- share created_at, so ordering by created_at/id is nondeterministic).
  position integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (recall_id, serial)
);

CREATE INDEX IF NOT EXISTS recall_serials_recall_idx
  ON recall_serials (recall_id, position ASC NULLS LAST);
CREATE INDEX IF NOT EXISTS recall_serials_tenant_serial_idx
  ON recall_serials (tenant_id, serial);

CREATE TABLE IF NOT EXISTS recall_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  recall_id uuid NOT NULL REFERENCES recall_cases (id) ON DELETE CASCADE,
  order_id uuid NOT NULL,
  refund_id uuid NOT NULL,
  amount numeric NOT NULL CHECK (amount > 0),
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS recall_refunds_recall_idx ON recall_refunds (recall_id);

CREATE TABLE IF NOT EXISTS warranty_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  serial text NOT NULL,
  item_id uuid NOT NULL,
  order_id uuid,
  shipment_id uuid,
  customer_id uuid,
  delivered_at timestamptz NOT NULL,
  term_months integer NOT NULL CHECK (term_months > 0),
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'voided', 'replaced')),
  void_reason text,
  replaced_by_serial text,
  replaces_serial text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, serial)
);

CREATE INDEX IF NOT EXISTS warranty_records_tenant_idx
  ON warranty_records (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS warranty_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  warranty_id uuid NOT NULL REFERENCES warranty_records (id) ON DELETE CASCADE,
  serial text NOT NULL,
  issue text NOT NULL,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'repaired', 'replaced', 'rejected')),
  claimed_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  outcome text CHECK (outcome IN ('repair', 'replace')),
  resolution_note text,
  replacement_serial text,
  created_by text NOT NULL,
  resolved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS warranty_claims_warranty_idx
  ON warranty_claims (warranty_id, claimed_at ASC);
CREATE INDEX IF NOT EXISTS warranty_claims_tenant_serial_idx
  ON warranty_claims (tenant_id, serial);

CREATE TABLE IF NOT EXISTS warranty_claim_parts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  claim_id uuid NOT NULL REFERENCES warranty_claims (id) ON DELETE CASCADE,
  item_id uuid NOT NULL,
  item_code text,
  lot_id uuid,
  lot_code text,
  qty integer NOT NULL CHECK (qty > 0),
  recorded_by text NOT NULL,
  position integer,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS warranty_claim_parts_claim_idx
  ON warranty_claim_parts (claim_id, position ASC NULLS LAST);
