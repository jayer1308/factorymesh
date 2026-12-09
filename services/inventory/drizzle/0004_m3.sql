-- M3 purchasing & incoming QC (GOAL-004): QC-hold stock.
-- Design: stock.on_hand counts USABLE units only. Units received from
-- Purchasing land in stock.qc_hold (a separate column on the same row),
-- never in on_hand, so the reserve paths' conditional UPDATE on
-- (on_hand - reserved) can never draw from QC-hold. qc_hold_receipts is
-- the per-receipt-line ledger: it traces every hold back to its receipt
-- (receipt_line_id, unique per tenant = idempotency key for replays)
-- and tracks how much of the line has been released / returned /
-- scrapped, so a quantity can never be released or disposed twice.
-- Idempotent with the migrate runner (it re-runs every file): all
-- statements use IF NOT EXISTS / IF EXISTS guards.

-- 1. Hold column on the stock row.
ALTER TABLE stock ADD COLUMN IF NOT EXISTS qc_hold integer NOT NULL DEFAULT 0;
-- The unnamed CHECK from 0003 is stock_qc_hold_check by Postgres naming;
-- add it only if missing (no pg_constraint query here would stay
-- idempotent across re-runs, so guard with a DO block).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'stock_qc_hold_check'
  ) THEN
    ALTER TABLE stock ADD CONSTRAINT stock_qc_hold_check CHECK (qc_hold >= 0);
  END IF;
END $$;

-- 2. Per-receipt-line QC-hold ledger.
CREATE TABLE IF NOT EXISTS qc_hold_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  receipt_line_id uuid NOT NULL,
  item_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  qty_received integer NOT NULL,
  qty_released integer NOT NULL DEFAULT 0,
  qty_returned integer NOT NULL DEFAULT 0,
  qty_scrapped integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'held',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, receipt_line_id),
  CHECK (qty_received > 0),
  CHECK (qty_released >= 0),
  CHECK (qty_returned >= 0),
  CHECK (qty_scrapped >= 0),
  CHECK (qty_released + qty_returned + qty_scrapped <= qty_received),
  CHECK (status IN ('held', 'partial', 'closed'))
);

CREATE INDEX IF NOT EXISTS qc_hold_receipts_tenant_item_idx
  ON qc_hold_receipts (tenant_id, item_id);
CREATE INDEX IF NOT EXISTS qc_hold_receipts_tenant_status_idx
  ON qc_hold_receipts (tenant_id, status);

-- 3. New movement kinds for the hold lifecycle. The kind CHECK from
-- 0003 is auto-named stock_movements_kind_check; replace it with the
-- extended set (qc_hold / qc_release / qc_dispose).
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
