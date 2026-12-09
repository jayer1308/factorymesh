-- M7 recall + warranty (GOAL-011, brief R-5): a refund created for a
-- recall case carries the recall_id of the manufacturing recall that
-- prompted it, so recalled-unit refunds are traceable back to the case
-- while still moving money only through the M5 approved-refund flow
-- and append-only ledger. The recall case itself lives in the
-- manufacturing service, so this is a plain uuid with no FK.
-- Idempotent: safe to re-run (the migrate script applies every file).

ALTER TABLE refund_requests ADD COLUMN IF NOT EXISTS recall_id uuid;

CREATE INDEX IF NOT EXISTS refund_requests_recall_idx
  ON refund_requests (tenant_id, recall_id)
  WHERE recall_id IS NOT NULL;
