-- M7 recall and warranty (GOAL-011): serial recall blocks + recall
-- linkage on order returns. A serial with an active recall block can
-- never ship again (409 SERIAL_RECALLED); a return received against a
-- recall case carries recall_id so QC pass can never return the faulty
-- unit to usable stock (disposition scrap/repair only).
-- Idempotent: scripts/migrate.ts re-applies every drizzle/*.sql file in
-- order on each run, so every statement here must be safe to re-run.

CREATE TABLE IF NOT EXISTS recall_blocked_serials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  serial text NOT NULL,
  recall_id uuid NOT NULL,
  reason text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, serial)
);
CREATE INDEX IF NOT EXISTS recall_blocked_serials_tenant_recall_idx
  ON recall_blocked_serials (tenant_id, recall_id);

ALTER TABLE order_returns ADD COLUMN IF NOT EXISTS recall_id uuid;
CREATE INDEX IF NOT EXISTS order_returns_tenant_recall_idx
  ON order_returns (tenant_id, recall_id) WHERE recall_id IS NOT NULL;
