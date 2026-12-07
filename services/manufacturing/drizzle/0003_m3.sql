-- M3: incoming QC inspection (Manufacturing & Quality owns QC).
-- inspections: one per receipt per tenant (UNIQUE tenant_id, receipt_id);
-- inspection_lines: the per-receipt-line QC decision, filled in at decide
-- time (receipt lines live in the purchasing service; only their ids are
-- stored here). qc_audit_log mirrors the platform audit_log columns so a
-- QC decision is retrievable from an audit log with who/what/why
-- (ADR-002: audit is written by every service via its outbox — the
-- outbox table below holds manufacturing.qc.decided /
-- manufacturing.qc.dispositioned events for the platform store to ingest;
-- qc_audit_log is the locally retrievable copy until that consumer lands).
-- The purchasing service owns receipts/stock: the QC service never writes
-- another service's tables, it only notifies Purchasing over HTTP.

CREATE TABLE IF NOT EXISTS inspections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  receipt_id uuid NOT NULL,
  inspector_id text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'decided')),
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, receipt_id)
);

CREATE INDEX IF NOT EXISTS inspections_tenant_id_idx ON inspections (tenant_id);
CREATE INDEX IF NOT EXISTS inspections_receipt_id_idx ON inspections (receipt_id);

CREATE TABLE IF NOT EXISTS inspection_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inspection_id uuid NOT NULL REFERENCES inspections (id),
  receipt_line_id uuid NOT NULL,
  result text CHECK (result IN ('pass', 'fail')),
  reason text,
  disposition text CHECK (disposition IN ('return', 'scrap')),
  disposition_reason text,
  disposition_decided_by text,
  disposition_decided_at timestamptz,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (inspection_id, receipt_line_id),
  CHECK (disposition IS NULL OR result = 'fail'),
  CHECK (disposition_reason IS NULL OR disposition IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS inspection_lines_inspection_id_idx
  ON inspection_lines (inspection_id);

CREATE TABLE IF NOT EXISTS qc_audit_log (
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

CREATE INDEX IF NOT EXISTS qc_audit_log_tenant_idx
  ON qc_audit_log (tenant_id, occurred_at DESC);

-- Outbox: same columns as the other services' outbox (orders 0001),
-- plus published_at for the relay to stamp (orders/inventory 0003).
-- 0001 already created outbox without published_at, so add the column
-- here (the CREATE below is a no-op on an existing table).
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS published_at timestamptz;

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

CREATE INDEX IF NOT EXISTS outbox_unpublished_idx ON outbox (created_at)
  WHERE published_at IS NULL;
