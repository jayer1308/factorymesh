-- Intervention 1 (GOAL-005): "box of 10" document-line unit on quotes and
-- sales orders. 1 box = 10 base units; the only packaging unit.
--
-- qty (quote_lines) / qty_ordered (order_lines) always hold the BASE
-- quantity, so reservation/shipping/saga math is unchanged. A line stated
-- in boxes additionally records the explicit conversion (uom,
-- conversion_factor, uom_qty, base_qty); base-unit lines keep all four
-- NULL. The columns are nullable with NO default and this migration runs
-- NO backfill UPDATE: documents created before GOAL-005 keep NULLs and
-- their stored rows / API representation are unchanged (R-2).
--
-- audit_log mirrors purchasing's table (same columns) plus details jsonb,
-- which carries the recorded conversion for
-- action = 'unit_conversion.recorded'.
--
-- Idempotent: scripts/migrate.ts re-applies every drizzle/*.sql file in
-- order on each run, so every statement here must be safe to re-run.

-- Line position: document lines keep the order they were entered in.
-- quote_lines.id is a random UUID, so ORDER BY id scrambled multi-line
-- quotes (and orders derived from them). Nullable, no backfill: lines
-- written before this column keep NULL and read back in id order exactly
-- as before (R-2); new lines record their entry position.
ALTER TABLE quote_lines ADD COLUMN IF NOT EXISTS position integer;
ALTER TABLE quote_lines ADD COLUMN IF NOT EXISTS uom text;
ALTER TABLE quote_lines ADD COLUMN IF NOT EXISTS conversion_factor integer;
ALTER TABLE quote_lines ADD COLUMN IF NOT EXISTS uom_qty integer;
ALTER TABLE quote_lines ADD COLUMN IF NOT EXISTS base_qty integer;

ALTER TABLE order_lines ADD COLUMN IF NOT EXISTS uom text;
ALTER TABLE order_lines ADD COLUMN IF NOT EXISTS conversion_factor integer;
ALTER TABLE order_lines ADD COLUMN IF NOT EXISTS uom_qty integer;
ALTER TABLE order_lines ADD COLUMN IF NOT EXISTS base_qty integer;

-- Conversion columns are all-or-none and, when present, describe exactly
-- the box-of-10 unit with base_qty = uom_qty * conversion_factor.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'quote_lines_box_conversion_check'
  ) THEN
    ALTER TABLE quote_lines ADD CONSTRAINT quote_lines_box_conversion_check CHECK (
      (uom IS NULL AND conversion_factor IS NULL AND uom_qty IS NULL AND base_qty IS NULL)
      OR (
        uom = 'box-of-10'
        AND conversion_factor = 10
        AND uom_qty > 0
        AND base_qty = uom_qty * conversion_factor
      )
    );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'order_lines_box_conversion_check'
  ) THEN
    ALTER TABLE order_lines ADD CONSTRAINT order_lines_box_conversion_check CHECK (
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
  details jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS details jsonb;
CREATE INDEX IF NOT EXISTS audit_log_tenant_idx ON audit_log (tenant_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS audit_log_resource_idx ON audit_log (tenant_id, resource_id);
