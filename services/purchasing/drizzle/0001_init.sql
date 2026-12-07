-- M3 purchasing tables (GOAL-004): purchase requisitions, purchase
-- orders, receipts + incoming QC, outbox, audit log.
--
-- Audit: the platform service owns the platform audit_log and exposes
-- no ingest endpoint for other services, so Purchasing keeps its own
-- audit_log with the SAME columns as platform's audit_log
-- (tenant_id, actor_user_id, actor_role, action, resource_type,
-- resource_id, reason, correlation_id, occurred_at). Every transition
-- writes one row in the same transaction as the state change; the
-- entries are retrievable via GET /api/v1/tenants/:tenantId/audit.
-- Outbox: same shape as the other services (event_type column carries
-- the type; published_at is stamped by the relay).

CREATE TABLE IF NOT EXISTS outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id text NOT NULL UNIQUE,
  aggregate_type text NOT NULL,
  aggregate_id text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);

CREATE TABLE IF NOT EXISTS audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  actor_user_id text NOT NULL,
  actor_role text NOT NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text,
  reason text,
  correlation_id text,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_tenant_idx ON audit_log (tenant_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS audit_log_resource_idx ON audit_log (tenant_id, resource_id);

CREATE TABLE IF NOT EXISTS purchase_requisitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  supplier_id uuid NOT NULL,
  code text NOT NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'approved', 'converted')),
  requested_by text NOT NULL,
  approved_by text,
  total_amount numeric(19, 4) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE INDEX IF NOT EXISTS purchase_requisitions_tenant_idx ON purchase_requisitions (tenant_id);

CREATE TABLE IF NOT EXISTS pr_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pr_id uuid NOT NULL REFERENCES purchase_requisitions (id) ON DELETE CASCADE,
  item_id uuid NOT NULL,
  item_code text,
  qty integer NOT NULL CHECK (qty > 0),
  unit_price numeric(19, 4) NOT NULL CHECK (unit_price >= 0),
  line_total numeric(19, 4) NOT NULL DEFAULT 0 CHECK (line_total >= 0)
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  pr_id uuid NOT NULL REFERENCES purchase_requisitions (id),
  supplier_id uuid NOT NULL,
  code text NOT NULL,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'partially_received', 'fully_received', 'cancelled')),
  total_amount numeric(19, 4) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE INDEX IF NOT EXISTS purchase_orders_tenant_idx ON purchase_orders (tenant_id);

CREATE TABLE IF NOT EXISTS po_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  po_id uuid NOT NULL REFERENCES purchase_orders (id) ON DELETE CASCADE,
  pr_line_id uuid REFERENCES pr_lines (id),
  item_id uuid NOT NULL,
  item_code text,
  qty_ordered integer NOT NULL CHECK (qty_ordered > 0),
  qty_received integer NOT NULL DEFAULT 0 CHECK (qty_received >= 0),
  qty_qc_passed integer NOT NULL DEFAULT 0 CHECK (qty_qc_passed >= 0),
  qty_qc_failed integer NOT NULL DEFAULT 0 CHECK (qty_qc_failed >= 0),
  qty_cancelled integer NOT NULL DEFAULT 0 CHECK (qty_cancelled >= 0),
  unit_price numeric(19, 4) NOT NULL CHECK (unit_price >= 0),
  line_total numeric(19, 4) NOT NULL DEFAULT 0 CHECK (line_total >= 0),
  -- Over-receipt is refused in v1 (R-4): received + cancelled never
  -- exceeds ordered, and QC outcomes never exceed what was received.
  CHECK (qty_received + qty_cancelled <= qty_ordered),
  CHECK (qty_qc_passed + qty_qc_failed <= qty_received)
);

CREATE TABLE IF NOT EXISTS receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  po_id uuid NOT NULL REFERENCES purchase_orders (id),
  code text NOT NULL,
  status text NOT NULL DEFAULT 'pending_qc'
    CHECK (status IN ('pending_qc', 'partially_inspected', 'inspected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE INDEX IF NOT EXISTS receipts_tenant_idx ON receipts (tenant_id);
CREATE INDEX IF NOT EXISTS receipts_po_idx ON receipts (po_id);

CREATE TABLE IF NOT EXISTS receipt_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id uuid NOT NULL REFERENCES receipts (id) ON DELETE CASCADE,
  po_line_id uuid NOT NULL REFERENCES po_lines (id),
  item_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  qty_received integer NOT NULL CHECK (qty_received > 0),
  qty_qc_passed integer NOT NULL DEFAULT 0 CHECK (qty_qc_passed >= 0),
  qty_qc_failed integer NOT NULL DEFAULT 0 CHECK (qty_qc_failed >= 0),
  qty_disposed integer NOT NULL DEFAULT 0 CHECK (qty_disposed >= 0),
  qc_result text NOT NULL DEFAULT 'pending'
    CHECK (qc_result IN ('pending', 'pass', 'fail')),
  disposition text CHECK (disposition IS NULL OR disposition IN ('return', 'scrap')),
  decided_by text,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (qty_qc_passed + qty_qc_failed <= qty_received),
  CHECK (qty_disposed <= qty_qc_failed)
);
