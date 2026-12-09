-- Intervention 1 (GOAL-005): "box of 10" packaging unit on purchasing
-- document lines. 1 box = 10 base units; the canonical quantity columns
-- (pr_lines.qty, po_lines.qty_ordered, receipt_lines.qty_received)
-- always hold BASE quantities. A line stated in boxes additionally
-- records the explicit conversion (uom / conversion_factor / uom_qty /
-- base_qty); base-unit lines carry NULL in all four columns.
--
-- Nullable with NO default and NO backfill UPDATE: documents created
-- before this intervention are unchanged (R-2). Idempotent like
-- 0001_init.sql (scripts/migrate.ts reapplies every drizzle/*.sql in
-- filename order on each run).

-- Line position: document lines keep the order they were entered in.
-- Line ids are random UUIDs, so ORDER BY id scrambled multi-line
-- documents. Nullable, no backfill: lines written before this column
-- keep NULL and read back in id order exactly as before (R-2); new
-- lines record their entry position.
ALTER TABLE pr_lines ADD COLUMN IF NOT EXISTS position integer;
ALTER TABLE po_lines ADD COLUMN IF NOT EXISTS position integer;
ALTER TABLE receipt_lines ADD COLUMN IF NOT EXISTS position integer;

ALTER TABLE pr_lines
  ADD COLUMN IF NOT EXISTS uom text,
  ADD COLUMN IF NOT EXISTS conversion_factor integer,
  ADD COLUMN IF NOT EXISTS uom_qty integer,
  ADD COLUMN IF NOT EXISTS base_qty integer;

ALTER TABLE po_lines
  ADD COLUMN IF NOT EXISTS uom text,
  ADD COLUMN IF NOT EXISTS conversion_factor integer,
  ADD COLUMN IF NOT EXISTS uom_qty integer,
  ADD COLUMN IF NOT EXISTS base_qty integer;

ALTER TABLE receipt_lines
  ADD COLUMN IF NOT EXISTS uom text,
  ADD COLUMN IF NOT EXISTS conversion_factor integer,
  ADD COLUMN IF NOT EXISTS uom_qty integer,
  ADD COLUMN IF NOT EXISTS base_qty integer;

-- Structured details for audit rows that carry more than a reason
-- string (e.g. unit_conversion.recorded). NULL on every pre-existing
-- and non-conversion audit row.
ALTER TABLE audit_log
  ADD COLUMN IF NOT EXISTS details jsonb;

-- Conversion coherence: the four columns are all NULL (base line) or
-- all present with the single supported unit/factor and
-- base_qty = uom_qty * conversion_factor (box line). No general
-- conversion matrix exists, so any other unit/factor is refused.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pr_lines_box_of_10_check') THEN
    ALTER TABLE pr_lines ADD CONSTRAINT pr_lines_box_of_10_check CHECK (
      (uom IS NULL AND conversion_factor IS NULL AND uom_qty IS NULL AND base_qty IS NULL)
      OR (
        uom = 'box-of-10'
        AND conversion_factor = 10
        AND uom_qty > 0
        AND base_qty = uom_qty * conversion_factor
      )
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'po_lines_box_of_10_check') THEN
    ALTER TABLE po_lines ADD CONSTRAINT po_lines_box_of_10_check CHECK (
      (uom IS NULL AND conversion_factor IS NULL AND uom_qty IS NULL AND base_qty IS NULL)
      OR (
        uom = 'box-of-10'
        AND conversion_factor = 10
        AND uom_qty > 0
        AND base_qty = uom_qty * conversion_factor
      )
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'receipt_lines_box_of_10_check') THEN
    ALTER TABLE receipt_lines ADD CONSTRAINT receipt_lines_box_of_10_check CHECK (
      (uom IS NULL AND conversion_factor IS NULL AND uom_qty IS NULL AND base_qty IS NULL)
      OR (
        uom = 'box-of-10'
        AND conversion_factor = 10
        AND uom_qty > 0
        AND base_qty = uom_qty * conversion_factor
      )
    );
  END IF;
END $$;
