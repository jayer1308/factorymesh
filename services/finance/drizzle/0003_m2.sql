-- M2 payments table (GOAL-003): simulated-adapter payments for the
-- confirm -> reserve -> pay -> ship saga. The outbox table (0001)
-- gains published_at, which the M2 relay needs to mark published rows
-- (same shape as platform 0001).

CREATE TABLE IF NOT EXISTS payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL,
  amount numeric(19, 4) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'VND',
  status text NOT NULL DEFAULT 'paid'
    CHECK (status IN ('pending', 'paid', 'failed', 'refunded')),
  adapter text NOT NULL DEFAULT 'simulated',
  reference text NOT NULL,
  correlation_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, correlation_id)
);

-- Inbox: event dedup for finance.payment.requested (event_id = the
-- event's eventId); the consumer also marks processed events in the
-- Redis `processed-events` set.
CREATE TABLE IF NOT EXISTS inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id text NOT NULL UNIQUE,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE outbox ADD COLUMN IF NOT EXISTS published_at timestamptz;

CREATE INDEX IF NOT EXISTS payments_tenant_id_idx ON payments (tenant_id);
CREATE INDEX IF NOT EXISTS payments_order_id_idx ON payments (order_id);
CREATE INDEX IF NOT EXISTS inbox_event_id_idx ON inbox (event_id);
CREATE INDEX IF NOT EXISTS outbox_published_at_idx ON outbox (published_at);
