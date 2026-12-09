-- M4 manufacturing (GOAL-007): stock lots, lot allocations, settlements,
-- production outputs.
-- Design: stock.on_hand remains the aggregate USABLE, UNALLOCATED quantity
-- (allocation decrements it; a production return / production output
-- increments it). stock_lots splits that aggregate (plus QC-hold and
-- allocated quantities) by source lot: a receipt lot is born in
-- qty_qc_hold, moves to qty_on_hand on QC release, then to qty_allocated
-- when a work order allocates it; consume/scrap settle out of
-- qty_allocated, return settles back to qty_on_hand. Finished goods land
-- in a per-work-order lot (source_type 'work_order').
-- Idempotency: allocations are unique per (tenant, idempotency_key, lot),
-- settlements per (tenant, idempotency_key, allocation, kind), outputs
-- per (tenant, idempotency_key), lots per (tenant, lot_code).
-- Idempotent with the migrate runner (it re-runs every file in order, so
-- 0004 re-adds the M3 movement-kind set and this file re-extends it):
-- all statements use IF NOT EXISTS / IF EXISTS guards.

-- 1. Lots.
CREATE TABLE IF NOT EXISTS stock_lots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  item_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  lot_code text NOT NULL,
  source_type text NOT NULL,
  source_id uuid,
  qty_on_hand integer NOT NULL DEFAULT 0,
  qty_allocated integer NOT NULL DEFAULT 0,
  qty_qc_hold integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, lot_code),
  CHECK (source_type IN ('receipt', 'work_order')),
  CHECK (qty_on_hand >= 0),
  CHECK (qty_allocated >= 0),
  CHECK (qty_qc_hold >= 0)
);

CREATE INDEX IF NOT EXISTS stock_lots_tenant_item_wh_idx
  ON stock_lots (tenant_id, item_id, warehouse_id, created_at);
CREATE INDEX IF NOT EXISTS stock_lots_tenant_source_idx
  ON stock_lots (tenant_id, source_type, source_id);

-- 2. Allocations of lot quantities to a work order.
CREATE TABLE IF NOT EXISTS stock_lot_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  work_order_id uuid NOT NULL,
  lot_id uuid NOT NULL REFERENCES stock_lots (id),
  item_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  qty_allocated integer NOT NULL,
  qty_consumed integer NOT NULL DEFAULT 0,
  qty_returned integer NOT NULL DEFAULT 0,
  qty_scrapped integer NOT NULL DEFAULT 0,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key, lot_id),
  CHECK (qty_allocated > 0),
  CHECK (qty_consumed >= 0),
  CHECK (qty_returned >= 0),
  CHECK (qty_scrapped >= 0),
  CHECK (qty_consumed + qty_returned + qty_scrapped <= qty_allocated)
);

CREATE INDEX IF NOT EXISTS stock_lot_allocations_tenant_wo_idx
  ON stock_lot_allocations (tenant_id, work_order_id);
CREATE INDEX IF NOT EXISTS stock_lot_allocations_tenant_lot_idx
  ON stock_lot_allocations (tenant_id, lot_id);

-- 3. Settlement ledger: one row per applied consume/scrap/return.
CREATE TABLE IF NOT EXISTS stock_lot_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  allocation_id uuid NOT NULL REFERENCES stock_lot_allocations (id),
  kind text NOT NULL,
  qty integer NOT NULL,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key, allocation_id, kind),
  CHECK (kind IN ('consume', 'scrap', 'return')),
  CHECK (qty > 0)
);

CREATE INDEX IF NOT EXISTS stock_lot_settlements_tenant_alloc_idx
  ON stock_lot_settlements (tenant_id, allocation_id);

-- 4. Production outputs (finished goods into usable stock + FG lot).
CREATE TABLE IF NOT EXISTS production_outputs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  work_order_id uuid NOT NULL,
  item_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  lot_id uuid NOT NULL REFERENCES stock_lots (id),
  qty integer NOT NULL,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  CHECK (qty > 0)
);

CREATE INDEX IF NOT EXISTS production_outputs_tenant_wo_idx
  ON production_outputs (tenant_id, work_order_id);

-- 5. New movement kinds for the production lot lifecycle. Sign convention
-- (see inventory.service.ts): production_allocate -qty (usable stock
-- leaves into allocation), production_consume / production_scrap -qty
-- (allocated stock leaves for good), production_return +qty (allocated
-- stock returns to usable), production_output +qty (finished goods in).
-- GOAL-BUG-001: the kind set below is the FULL UNION of every kind
-- ever written, not just the kinds known when this file was added.
-- The migrate runner re-runs every file in order, so re-adding a
-- narrower set fails constraint validation on a lived-in DB that
-- already holds newer kinds. When adding a kind, add it to EVERY
-- file that re-adds this constraint (0004/0005/0006/0007/...).
ALTER TABLE stock_movements DROP CONSTRAINT IF EXISTS stock_movements_kind_check;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'stock_movements_kind_check'
  ) THEN
    ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_kind_check
      CHECK (kind IN ('receive', 'reserve', 'release', 'ship', 'adjust',
                      'expire', 'qc_hold', 'qc_release', 'qc_dispose',
                      'production_allocate', 'production_consume',
                      'production_return', 'production_scrap',
                      'production_output', 'shipment_restore',
                      'return_quarantine', 'return_release',
                      'return_scrap', 'return_repair',
                      'faulty_lot_quarantine'));
  END IF;
END $$;
