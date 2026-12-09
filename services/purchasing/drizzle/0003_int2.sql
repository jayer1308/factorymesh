-- Intervention 2 (GOAL-006): over-receipt tolerance. A tenant may
-- configure a tolerance policy (percent of qty_ordered, optionally
-- capped by an absolute max_over_qty); receipts may then over-receive
-- a PO line up to the allowance, with a mandatory reason recorded on
-- the receipt line. No policy row = zero tolerance = exact M3 refusal.
--
-- receipt_lines gains the over-receipt record columns, nullable with
-- NO default and NO backfill UPDATE: documents created before this
-- intervention (and non-over-received lines after it) carry NULL in
-- all five and read back unchanged. Idempotent like 0002_int1.sql
-- (scripts/migrate.ts reapplies every drizzle/*.sql in filename order
-- on each run).

-- The M3 table constraint CHECK (qty_received + qty_cancelled <=
-- qty_ordered) (auto-named po_lines_check in 0001_init.sql) forbids
-- exactly what an approved tolerance allows, so it is dropped here.
-- The service enforces the cumulative tolerance cap instead (and the
-- exact M3 refusal when no policy exists). Idempotent: on re-runs
-- 0001 is a no-op (table exists) and this DROP is a no-op too.
ALTER TABLE po_lines DROP CONSTRAINT IF EXISTS po_lines_check;

CREATE TABLE IF NOT EXISTS over_receipt_policies (
  tenant_id uuid PRIMARY KEY,
  tolerance_percent numeric NOT NULL,
  max_over_qty integer,
  version integer NOT NULL,
  updated_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE receipt_lines
  ADD COLUMN IF NOT EXISTS qty_ordered integer,
  ADD COLUMN IF NOT EXISTS qty_over_received integer,
  ADD COLUMN IF NOT EXISTS over_receipt_reason text,
  ADD COLUMN IF NOT EXISTS tolerance_policy_version integer,
  ADD COLUMN IF NOT EXISTS tolerance_percent numeric;

-- Over-receipt coherence: the five columns are all NULL (ordinary
-- receipt line) or all present with a positive over-received quantity
-- (over-received line, snapshot of ordered qty / reason / policy).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'receipt_lines_over_receipt_check') THEN
    ALTER TABLE receipt_lines ADD CONSTRAINT receipt_lines_over_receipt_check CHECK (
      (qty_ordered IS NULL AND qty_over_received IS NULL AND over_receipt_reason IS NULL
        AND tolerance_policy_version IS NULL AND tolerance_percent IS NULL)
      OR (
        qty_ordered > 0
        AND qty_over_received > 0
        AND over_receipt_reason IS NOT NULL
        AND tolerance_policy_version > 0
        AND tolerance_percent >= 0
        AND tolerance_percent <= 100
      )
    );
  END IF;
END $$;
