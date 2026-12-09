-- M4: production (machines, work orders, lot allocations, serials).
-- A work order pins the BOM version issued at creation and snapshots its
-- materials; later BOM edits never change it. Allocations mirror the
-- inventory service's lot allocations (inventory_allocation_id unique);
-- serials record the lots consumed into each produced unit.
-- Idempotent: safe to re-run.

CREATE TABLE IF NOT EXISTS machines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'failed', 'maintenance')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS counters (
  tenant_id uuid NOT NULL,
  name text NOT NULL,
  value integer NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, name)
);

CREATE TABLE IF NOT EXISTS work_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  code text NOT NULL,
  item_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  bom_id uuid NOT NULL,
  bom_version_id uuid NOT NULL,
  bom_version integer NOT NULL CHECK (bom_version > 0),
  qty_planned integer NOT NULL CHECK (qty_planned > 0),
  qty_produced integer NOT NULL DEFAULT 0 CHECK (qty_produced >= 0),
  qty_cancelled integer NOT NULL DEFAULT 0 CHECK (qty_cancelled >= 0),
  status text NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'scheduled', 'running', 'paused', 'completed', 'cancelled')),
  machine_id uuid,
  scheduled_start timestamptz,
  scheduled_end timestamptz,
  source_order_id uuid,
  source_order_line_id uuid,
  pause_reason text,
  cancel_reason text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  CHECK (qty_produced + qty_cancelled <= qty_planned)
);

CREATE INDEX IF NOT EXISTS work_orders_tenant_idx ON work_orders (tenant_id, created_at);
CREATE INDEX IF NOT EXISTS work_orders_machine_idx ON work_orders (machine_id, status);
CREATE INDEX IF NOT EXISTS work_orders_source_line_idx ON work_orders (source_order_line_id);

-- One running job per machine, enforced by the database too.
CREATE UNIQUE INDEX IF NOT EXISTS work_orders_one_running_per_machine
  ON work_orders (machine_id) WHERE status = 'running' AND machine_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS work_order_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  work_order_id uuid NOT NULL REFERENCES work_orders (id),
  component_item_id uuid NOT NULL,
  qty_per_unit numeric NOT NULL CHECK (qty_per_unit > 0),
  qty_required integer NOT NULL CHECK (qty_required >= 0),
  uom text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS work_order_materials_wo_idx ON work_order_materials (work_order_id);

CREATE TABLE IF NOT EXISTS work_order_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  work_order_id uuid NOT NULL REFERENCES work_orders (id),
  inventory_allocation_id uuid NOT NULL UNIQUE,
  item_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  lot_code text NOT NULL,
  warehouse_id uuid NOT NULL,
  qty_allocated integer NOT NULL CHECK (qty_allocated >= 0),
  qty_consumed integer NOT NULL DEFAULT 0 CHECK (qty_consumed >= 0),
  qty_returned integer NOT NULL DEFAULT 0 CHECK (qty_returned >= 0),
  qty_scrapped integer NOT NULL DEFAULT 0 CHECK (qty_scrapped >= 0),
  allocate_idempotency_key text,
  -- Allocation order within the work order (FIFO lot assignment to
  -- serials): rows inserted in one transaction share created_at, so
  -- ordering by created_at/id would be nondeterministic (int1 lesson).
  position integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (qty_consumed + qty_returned + qty_scrapped <= qty_allocated)
);

CREATE INDEX IF NOT EXISTS work_order_allocations_wo_idx ON work_order_allocations (work_order_id);

CREATE TABLE IF NOT EXISTS material_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  work_order_id uuid NOT NULL REFERENCES work_orders (id),
  allocation_id uuid NOT NULL REFERENCES work_order_allocations (id),
  kind text NOT NULL CHECK (kind IN ('consume', 'scrap', 'return')),
  qty integer NOT NULL CHECK (qty > 0),
  reason text,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (work_order_id, idempotency_key, allocation_id, kind)
);

CREATE TABLE IF NOT EXISTS produce_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  work_order_id uuid NOT NULL REFERENCES work_orders (id),
  qty integer NOT NULL CHECK (qty > 0),
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (work_order_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS serials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  serial text NOT NULL,
  work_order_id uuid NOT NULL REFERENCES work_orders (id),
  produce_event_id uuid REFERENCES produce_events (id),
  item_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  produced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, serial)
);

CREATE INDEX IF NOT EXISTS serials_wo_idx ON serials (work_order_id, produced_at);

CREATE TABLE IF NOT EXISTS serial_consumed_lots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  serial_id uuid NOT NULL REFERENCES serials (id),
  allocation_id uuid,
  item_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  lot_code text NOT NULL,
  qty numeric NOT NULL CHECK (qty > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS serial_consumed_lots_lot_idx ON serial_consumed_lots (lot_id);
CREATE INDEX IF NOT EXISTS serial_consumed_lots_serial_idx ON serial_consumed_lots (serial_id);

CREATE TABLE IF NOT EXISTS production_audit_log (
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

CREATE INDEX IF NOT EXISTS production_audit_log_tenant_idx
  ON production_audit_log (tenant_id, occurred_at DESC);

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

-- Existing deployments that ran an earlier 0004 draft without position.
ALTER TABLE work_order_allocations ADD COLUMN IF NOT EXISTS position integer;
