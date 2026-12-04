-- M2 sales tables (GOAL-003): quotes, sales orders, revisions, demands,
-- saga state, inbox. The outbox table (0001) gains published_at, which the
-- M2 relay needs to mark published rows (same shape as platform 0001).

CREATE TABLE IF NOT EXISTS quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  partner_id uuid,
  code text NOT NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'confirmed', 'converted', 'cancelled')),
  currency text NOT NULL DEFAULT 'VND',
  total_amount numeric(19, 4) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS quote_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id uuid NOT NULL REFERENCES quotes (id) ON DELETE CASCADE,
  item_id uuid NOT NULL,
  item_code text,
  qty integer NOT NULL CHECK (qty > 0),
  unit_price numeric(19, 4) NOT NULL CHECK (unit_price >= 0),
  line_total numeric(19, 4) NOT NULL DEFAULT 0 CHECK (line_total >= 0)
);

CREATE TABLE IF NOT EXISTS sales_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  partner_id uuid,
  quote_id uuid REFERENCES quotes (id),
  code text NOT NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'confirmed', 'reserved', 'partially_shipped',
                      'shipped', 'closed', 'cancelled')),
  currency text NOT NULL DEFAULT 'VND',
  total_amount numeric(19, 4) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  current_revision integer NOT NULL DEFAULT 1 CHECK (current_revision >= 1),
  shortage boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS order_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES sales_orders (id) ON DELETE CASCADE,
  item_id uuid NOT NULL,
  item_code text,
  position integer NOT NULL DEFAULT 0,
  qty_ordered integer NOT NULL CHECK (qty_ordered >= 0),
  qty_reserved integer NOT NULL DEFAULT 0 CHECK (qty_reserved >= 0),
  qty_shipped integer NOT NULL DEFAULT 0 CHECK (qty_shipped >= 0),
  qty_returned integer NOT NULL DEFAULT 0 CHECK (qty_returned >= 0),
  qty_cancelled integer NOT NULL DEFAULT 0 CHECK (qty_cancelled >= 0),
  unit_price numeric(19, 4) NOT NULL CHECK (unit_price >= 0),
  line_total numeric(19, 4) NOT NULL DEFAULT 0 CHECK (line_total >= 0),
  reservation_id uuid,
  -- Per-line quantities always reconcile: shipped + returned + cancelled
  -- never exceeds ordered, and reserved never exceeds what is still open.
  CHECK (qty_shipped + qty_returned + qty_cancelled <= qty_ordered),
  CHECK (qty_reserved <= qty_ordered - qty_shipped - qty_cancelled)
);

-- One immutable snapshot of the order's lines per revision. Revision 1 is
-- written at order creation; PATCH writes a new row and bumps
-- sales_orders.current_revision. Old rows are never updated.
CREATE TABLE IF NOT EXISTS order_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES sales_orders (id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision >= 1),
  lines jsonb NOT NULL,
  total_amount numeric(19, 4) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, revision)
);

CREATE TABLE IF NOT EXISTS demands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL REFERENCES sales_orders (id) ON DELETE CASCADE,
  order_line_id uuid REFERENCES order_lines (id) ON DELETE SET NULL,
  item_id uuid NOT NULL,
  qty integer NOT NULL CHECK (qty > 0),
  kind text NOT NULL CHECK (kind IN ('purchase', 'production')),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'fulfilled', 'cancelled')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Durable saga state (orders owns the state machine). One row per confirm.
CREATE TABLE IF NOT EXISTS saga_instances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL REFERENCES sales_orders (id) ON DELETE CASCADE,
  correlation_id text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'completed', 'failed', 'shortage')),
  current_step text NOT NULL DEFAULT 'reserve'
    CHECK (current_step IN ('reserve', 'pay', 'done')),
  reservation_id uuid,
  payment_id uuid,
  failure_reason text,
  step_started_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Inbox: event dedup (event_id = the event's eventId) AND ship
-- idempotency (event_id = ship:<tenant>:<order>:<clientMutationId>,
-- payload = the original ship result, returned verbatim on retry).
CREATE TABLE IF NOT EXISTS inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id text NOT NULL UNIQUE,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE outbox ADD COLUMN IF NOT EXISTS published_at timestamptz;

CREATE INDEX IF NOT EXISTS quotes_tenant_id_idx ON quotes (tenant_id);
CREATE INDEX IF NOT EXISTS quote_lines_quote_id_idx ON quote_lines (quote_id);
CREATE INDEX IF NOT EXISTS sales_orders_tenant_id_idx ON sales_orders (tenant_id);
CREATE INDEX IF NOT EXISTS order_lines_order_id_idx ON order_lines (order_id);
CREATE INDEX IF NOT EXISTS order_revisions_order_id_idx ON order_revisions (order_id);
CREATE INDEX IF NOT EXISTS demands_tenant_id_idx ON demands (tenant_id);
CREATE INDEX IF NOT EXISTS demands_order_id_idx ON demands (order_id);
CREATE INDEX IF NOT EXISTS saga_instances_order_id_idx ON saga_instances (order_id);
CREATE INDEX IF NOT EXISTS saga_instances_status_step_idx
  ON saga_instances (status, step_started_at);
CREATE INDEX IF NOT EXISTS inbox_event_id_idx ON inbox (event_id);
CREATE INDEX IF NOT EXISTS outbox_published_at_idx ON outbox (published_at);
