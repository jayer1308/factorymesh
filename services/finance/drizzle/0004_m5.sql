-- M5 money ledger (GOAL-009, brief R-4..R-7): deposits, partial
-- collections, outstanding debt and approved refunds reconcile in an
-- append-only ledger. The payment provider is the SIMULATED adapter
-- only: provider_charges mirrors the simulated provider's state so a
-- timeout-after-accept can reconcile before any replacement charge,
-- and webhook_events makes webhook delivery replay-proof. Amounts are
-- VND whole dong (bigint); ledger amounts are signed (+in, -refund).
-- Idempotent: safe to re-run (the migrate script applies every file).

CREATE TABLE IF NOT EXISTS provider_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL,
  collection_id uuid,
  reference text NOT NULL UNIQUE,
  amount bigint NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'VND',
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'paid', 'failed')),
  last_sequence bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS collections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'VND',
  kind text NOT NULL CHECK (kind IN ('deposit', 'collection')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'reconciliation_required', 'failed')),
  provider_reference text NOT NULL,
  provider_charge_id uuid,
  ledger_entry_id uuid,
  idempotency_key text NOT NULL,
  request_fingerprint text NOT NULL,
  order_total_snapshot numeric(19, 4),
  reconciled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

-- Append-only: rows are only ever inserted, never updated or deleted
-- by the service; corrections are new entries. The unique
-- (tenant_id, idempotency_key) makes each money movement post once
-- (NULL keys stay distinct in Postgres).
CREATE TABLE IF NOT EXISTS money_ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('deposit', 'collection', 'refund')),
  amount numeric(19, 4) NOT NULL CHECK (amount <> 0),
  currency text NOT NULL DEFAULT 'VND',
  reference text NOT NULL,
  collection_id uuid,
  refund_id uuid,
  payment_id uuid,
  order_total_snapshot numeric(19, 4),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS refund_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'VND',
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  idempotency_key text NOT NULL,
  request_fingerprint text NOT NULL,
  ledger_entry_id uuid,
  approved_by text,
  approved_at timestamptz,
  rejection_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

-- One row per accepted webhook event id (processed or ignored):
-- a redelivery of the same eventId is a duplicate, never a second
-- money movement. Refused webhooks (bad signature / mismatch) are
-- audited only, so a corrected redelivery can still process.
CREATE TABLE IF NOT EXISTS webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id text NOT NULL UNIQUE,
  tenant_id uuid NOT NULL,
  order_id uuid,
  collection_id uuid,
  provider_reference text,
  event_type text NOT NULL,
  sequence bigint,
  status text NOT NULL CHECK (status IN ('processed', 'ignored')),
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- tenant_id is text (not uuid) so a refused webhook carrying a
-- malformed tenant can still be audited.
CREATE TABLE IF NOT EXISTS finance_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text,
  actor_id text,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  detail jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS provider_charges_reference_idx
  ON provider_charges (reference);
CREATE INDEX IF NOT EXISTS collections_tenant_order_idx
  ON collections (tenant_id, order_id);
CREATE INDEX IF NOT EXISTS money_ledger_tenant_order_idx
  ON money_ledger_entries (tenant_id, order_id, created_at);
CREATE INDEX IF NOT EXISTS refund_requests_tenant_order_idx
  ON refund_requests (tenant_id, order_id);
CREATE INDEX IF NOT EXISTS webhook_events_event_id_idx
  ON webhook_events (event_id);
CREATE INDEX IF NOT EXISTS finance_audit_tenant_idx
  ON finance_audit_log (tenant_id, created_at);

-- Backfill: pre-M5 saga/REST payments join the ledger exactly once
-- (snapshot = the payment amount, the best order total known then),
-- so money-summary reflects them after the upgrade.
INSERT INTO money_ledger_entries
  (tenant_id, order_id, kind, amount, currency, reference, payment_id,
   order_total_snapshot, idempotency_key)
SELECT tenant_id, order_id, 'collection', amount, currency, reference, id,
       amount, 'payment:' || id::text
FROM payments
WHERE status = 'paid'
ON CONFLICT (tenant_id, idempotency_key) DO NOTHING;
