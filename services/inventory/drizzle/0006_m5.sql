-- M5 delivery (GOAL-009): shipment-restore + returns quarantine.
-- stock.quarantine is a separate nullable column (coalesced to 0 on
-- read/write): quarantined units are never in on_hand, so they never
-- count in available or reservations. Idempotent with the migrate
-- runner (it re-runs every file in order, so 0004/0005 re-add their
-- movement-kind sets and this file re-extends it): all statements use
-- IF NOT EXISTS / IF EXISTS guards.

ALTER TABLE stock ADD COLUMN IF NOT EXISTS quarantine integer;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'stock_quarantine_check'
  ) THEN
    ALTER TABLE stock ADD CONSTRAINT stock_quarantine_check
      CHECK (quarantine IS NULL OR quarantine >= 0);
  END IF;
END $$;

-- One row per applied shipment-restore (idempotency ledger): a replay
-- of (tenant, idempotency_key) returns the recorded result and moves
-- nothing twice.
CREATE TABLE IF NOT EXISTS shipment_restores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  reservation_id uuid NOT NULL REFERENCES reservations (id),
  qty integer NOT NULL CHECK (qty > 0),
  idempotency_key text NOT NULL,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

-- One row per quarantined serial receipt. Receive is idempotent on
-- (tenant, idempotency_key) and on the serial while it sits in
-- quarantine (partial unique index); release/dispose record their
-- idempotency keys so a replay returns the same result. A serial that
-- left quarantine (released/disposed) may be received again under a
-- new key as a new row.
CREATE TABLE IF NOT EXISTS quarantine_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  serial text NOT NULL,
  item_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  qty integer NOT NULL CHECK (qty > 0),
  status text NOT NULL DEFAULT 'quarantine'
    CHECK (status IN ('quarantine', 'released', 'disposed')),
  disposition text CHECK (disposition IN ('scrap', 'repair')),
  idempotency_key text NOT NULL,
  release_key text,
  dispose_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS quarantine_records_tenant_serial_active_idx
  ON quarantine_records (tenant_id, serial) WHERE status = 'quarantine';
CREATE INDEX IF NOT EXISTS quarantine_records_tenant_serial_idx
  ON quarantine_records (tenant_id, serial);

-- New movement kinds for M5. Sign convention (see inventory.service.ts):
-- shipment_restore +qty (consume reversed, back to usable+reserved),
-- return_quarantine +qty (into quarantine), return_release +qty
-- (quarantine -> usable), return_scrap / return_repair -qty
-- (quarantine -> out).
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
