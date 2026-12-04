-- M2 sales & inventory (GOAL-003): stock, reservations, stock movements, inbox.
-- The outbox table (0001_init.sql) predates the platform outbox pattern:
-- add published_at here so the inventory relay can stamp published rows
-- exactly like services/platform does.

-- Stock on hand per tenant/item/warehouse. The CHECKs are the last line
-- of defence against over-reservation and negative stock: the reserve
-- path also guards with a conditional UPDATE (see inventory.service.ts),
-- but no code path can ever push a row below zero.
CREATE TABLE IF NOT EXISTS stock (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  item_id uuid NOT NULL,
  -- The org-unit UUID of the warehouse (platform org_units), NOT the
  -- warehouse code: the seed must resolve e.g. KHO-01 to its org-unit id.
  warehouse_id uuid NOT NULL,
  on_hand integer NOT NULL DEFAULT 0,
  reserved integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, item_id, warehouse_id),
  CHECK (on_hand >= 0),
  CHECK (reserved >= 0),
  CHECK (reserved <= on_hand)
);

CREATE INDEX IF NOT EXISTS stock_tenant_item_idx ON stock (tenant_id, item_id);

-- A reservation holds qty units of a stock row for a bounded time.
-- consumed_qty tracks partial consumption (consume moves reserved ->
-- shipped in steps); the reservation stays active until fully consumed,
-- released, or expired. status is one of active|expired|released|consumed.
CREATE TABLE IF NOT EXISTS reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  item_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  order_id uuid NOT NULL,
  order_line_id uuid NOT NULL,
  qty integer NOT NULL,
  consumed_qty integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active',
  expires_at timestamptz NOT NULL,
  correlation_id text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (qty > 0),
  CHECK (consumed_qty >= 0),
  CHECK (consumed_qty <= qty),
  CHECK (status IN ('active', 'expired', 'released', 'consumed'))
);

CREATE INDEX IF NOT EXISTS reservations_tenant_order_idx ON reservations (tenant_id, order_id);
CREATE INDEX IF NOT EXISTS reservations_expiry_idx ON reservations (expires_at)
  WHERE status = 'active';

-- Append-only ledger of every stock change. qty is signed: positive
-- when stock is taken or held (receive, reserve), negative when the hold
-- or the stock leaves (release, expire, ship); adjust may be either sign.
-- ref_type/ref_id name the cause (e.g. ref_type 'reservation', ref_id the
-- reservation uuid; ref_type 'order', ref_id the order uuid).
CREATE TABLE IF NOT EXISTS stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  item_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  kind text NOT NULL,
  qty integer NOT NULL,
  ref_type text NOT NULL,
  ref_id text NOT NULL,
  correlation_id text NOT NULL DEFAULT '',
  occurred_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind IN ('receive', 'reserve', 'release', 'ship', 'adjust', 'expire'))
);

CREATE INDEX IF NOT EXISTS stock_movements_tenant_occurred_idx
  ON stock_movements (tenant_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS stock_movements_item_idx ON stock_movements (tenant_id, item_id);

-- Inbox: record of consumed eventIds (the Redis processed-events SET is
-- the live dedup; this table is the durable audit trail).
CREATE TABLE IF NOT EXISTS inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id text NOT NULL UNIQUE,
  event_type text NOT NULL,
  aggregate_id text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

-- Outbox publish stamp (platform pattern; 0001 predates it).
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS published_at timestamptz;

CREATE INDEX IF NOT EXISTS outbox_unpublished_idx ON outbox (created_at)
  WHERE published_at IS NULL;
