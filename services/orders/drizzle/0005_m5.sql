-- M5 delivery (GOAL-009): shipments, shipment lines/serials, order
-- returns, per-tenant code counters (GH-###### / RT-######).
-- Idempotent: scripts/migrate.ts re-applies every drizzle/*.sql file in
-- order on each run, so every statement here must be safe to re-run.

CREATE TABLE IF NOT EXISTS counters (
  tenant_id uuid NOT NULL,
  name text NOT NULL,
  value integer NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, name)
);

CREATE TABLE IF NOT EXISTS shipments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL REFERENCES sales_orders (id) ON DELETE CASCADE,
  code text NOT NULL,
  status text NOT NULL DEFAULT 'in_transit'
    CHECK (status IN ('in_transit', 'delivered', 'waiting', 'returned_to_stock')),
  carrier text,
  tracking_code text,
  idempotency_key text,
  request_payload jsonb,
  pod_receiver_name text,
  pod_delivered_at timestamptz,
  pod_evidence_ref text,
  failure_reason text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE UNIQUE INDEX IF NOT EXISTS shipments_tenant_idempotency_idx
  ON shipments (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS shipments_tenant_order_idx
  ON shipments (tenant_id, order_id, created_at);

CREATE TABLE IF NOT EXISTS shipment_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  shipment_id uuid NOT NULL REFERENCES shipments (id) ON DELETE CASCADE,
  order_line_id uuid NOT NULL REFERENCES order_lines (id),
  item_id uuid NOT NULL,
  position integer NOT NULL DEFAULT 0,
  qty integer NOT NULL CHECK (qty > 0),
  -- Reservation consumed for this line and the warehouse it drew from
  -- (from the Inventory consume response); return-to-stock restores
  -- through the reservation, returns receive into the warehouse.
  -- Nullable: seeded/legacy lines may not know either.
  reservation_id uuid,
  warehouse_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shipment_lines_shipment_idx
  ON shipment_lines (shipment_id, position);

CREATE TABLE IF NOT EXISTS shipment_serials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  shipment_id uuid NOT NULL REFERENCES shipments (id) ON DELETE CASCADE,
  shipment_line_id uuid NOT NULL REFERENCES shipment_lines (id) ON DELETE CASCADE,
  serial text NOT NULL,
  -- Active while the unit is out on this shipment. Cleared when the
  -- shipment returns to stock or the unit comes back and passes QC,
  -- so the serial may ship again; the partial unique index makes a
  -- double-ship of one serial impossible at the DB level too.
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS shipment_serials_tenant_serial_active_idx
  ON shipment_serials (tenant_id, serial) WHERE active;
CREATE INDEX IF NOT EXISTS shipment_serials_shipment_idx
  ON shipment_serials (shipment_id);
CREATE INDEX IF NOT EXISTS shipment_serials_tenant_serial_idx
  ON shipment_serials (tenant_id, serial);

CREATE TABLE IF NOT EXISTS order_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL REFERENCES sales_orders (id) ON DELETE CASCADE,
  shipment_id uuid NOT NULL REFERENCES shipments (id),
  shipment_line_id uuid REFERENCES shipment_lines (id),
  order_line_id uuid NOT NULL REFERENCES order_lines (id),
  item_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  serial text NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'quarantine'
    CHECK (status IN ('quarantine', 'qc_passed', 'qc_failed')),
  qc_outcome text CHECK (qc_outcome IN ('pass', 'fail')),
  disposition text CHECK (disposition IN ('scrap', 'repair')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Return code RT-###### (added after the table so re-runs of an older
-- shape converge); unique per tenant when present.
ALTER TABLE order_returns ADD COLUMN IF NOT EXISTS code text;
CREATE UNIQUE INDEX IF NOT EXISTS order_returns_tenant_code_idx
  ON order_returns (tenant_id, code) WHERE code IS NOT NULL;
CREATE INDEX IF NOT EXISTS order_returns_tenant_order_idx
  ON order_returns (tenant_id, order_id, created_at);
CREATE INDEX IF NOT EXISTS order_returns_tenant_serial_idx
  ON order_returns (tenant_id, serial);
