-- M7 recall and warranty (GOAL-011): faulty-lot block + quarantine.
-- A lot declared faulty is blocked from allocation / FIFO shipping /
-- QC release immediately; its remaining usable qty moves from
-- stock.on_hand into stock.quarantine (never usable) and
-- faulty_quarantined_qty tracks the exact total moved for the lot
-- (idempotent re-declare returns that total). qty_qc_hold stays put:
-- QC release of a faulty lot is refused, dispose stays allowed.
-- Idempotent with the migrate runner (it re-runs every file in order,
-- so 0004/0005/0006 re-add their movement-kind sets and this file
-- re-extends it): all statements use IF NOT EXISTS / IF EXISTS guards.

ALTER TABLE stock_lots ADD COLUMN IF NOT EXISTS faulty_at timestamptz;
ALTER TABLE stock_lots ADD COLUMN IF NOT EXISTS faulty_reason text;
ALTER TABLE stock_lots ADD COLUMN IF NOT EXISTS recall_id uuid;
ALTER TABLE stock_lots ADD COLUMN IF NOT EXISTS faulty_quarantined_qty integer NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'stock_lots_faulty_quarantined_qty_check'
  ) THEN
    ALTER TABLE stock_lots ADD CONSTRAINT stock_lots_faulty_quarantined_qty_check
      CHECK (faulty_quarantined_qty >= 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS stock_lots_tenant_faulty_idx
  ON stock_lots (tenant_id) WHERE faulty_at IS NOT NULL;

-- New movement kind for M7. Sign convention (see inventory.service.ts):
-- faulty_lot_quarantine +qty (usable lot stock into quarantine, same
-- sign as return_quarantine).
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
