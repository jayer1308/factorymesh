-- M6: IoT telemetry & maintenance (brief-m6 R-1..R-5).
-- Devices publish to MQTT topic
-- factorymesh/{tenantId}/devices/{deviceId}/telemetry; ingestion stores
-- readings (dedup on tenant+device+seq), current device_state (highest
-- (seq, measured_at), never regressed by late/backfilled messages),
-- quarantines invalid messages with a reason, and turns threshold
-- breaches into one open maintenance ticket per incident.
-- Idempotent: safe to re-run (IF NOT EXISTS everywhere).

-- Registered devices. (tenant_id, device_id) unique; the same device_id
-- may be registered by another tenant, ingestion resolves by claimed
-- tenant first (a device known only under another tenant is a
-- tenant_mismatch, an unknown one is unknown_device).
CREATE TABLE IF NOT EXISTS devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  device_id text NOT NULL,
  machine_code text NOT NULL,
  name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, device_id)
);

CREATE INDEX IF NOT EXISTS devices_tenant_idx ON devices (tenant_id, device_id);
CREATE INDEX IF NOT EXISTS devices_device_id_idx ON devices (device_id);

-- Stored readings (history). UNIQUE (tenant_id, device_id, seq) is the
-- dedup key: duplicate deliveries insert nothing and bump the
-- 'duplicates' counter instead. measured_at is the device clock,
-- received_at the ingestion clock (backfill keeps both).
CREATE TABLE IF NOT EXISTS readings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  device_id text NOT NULL,
  machine_code text NOT NULL,
  seq integer NOT NULL CHECK (seq >= 0),
  measured_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('running', 'stopped')),
  temperature double precision NOT NULL,
  counter integer NOT NULL CHECK (counter >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, device_id, seq)
);

CREATE INDEX IF NOT EXISTS readings_tenant_device_measured_idx
  ON readings (tenant_id, device_id, measured_at ASC, seq ASC);

-- Current state per device: only ever moves to a strictly greater
-- (seq, measured_at) reading.
CREATE TABLE IF NOT EXISTS device_state (
  tenant_id uuid NOT NULL,
  device_id text NOT NULL,
  machine_code text NOT NULL,
  seq integer NOT NULL CHECK (seq >= 0),
  measured_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('running', 'stopped')),
  temperature double precision NOT NULL,
  counter integer NOT NULL CHECK (counter >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, device_id)
);

-- Invalid messages, never readings. tenant_id/device_id are the CLAIMED
-- values from the topic (text, nullable: the claimed tenant may not be
-- a UUID, or the topic may be unparseable). payload is truncated to
-- 4000 characters at ingestion.
CREATE TABLE IF NOT EXISTS quarantine (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text,
  device_id text,
  topic text NOT NULL,
  reason text NOT NULL CHECK (reason IN (
    'invalid_topic', 'malformed_payload', 'tenant_mismatch',
    'unknown_device', 'machine_mismatch'
  )),
  payload text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS quarantine_tenant_received_idx
  ON quarantine (tenant_id, received_at DESC);

-- Versioned alert thresholds. Evaluation picks, per rule code, the
-- version with the greatest effective_from <= reading measured_at.
CREATE TABLE IF NOT EXISTS threshold_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  code text NOT NULL,
  name text,
  metric text NOT NULL DEFAULT 'temperature' CHECK (metric IN ('temperature')),
  operator text NOT NULL DEFAULT '>' CHECK (operator IN ('>')),
  threshold double precision NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  effective_from timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code, version)
);

CREATE INDEX IF NOT EXISTS threshold_rules_tenant_code_idx
  ON threshold_rules (tenant_id, code, version ASC);

-- Maintenance tickets: one OPEN ticket per (tenant, device, rule code)
-- incident (partial unique index); a burst updates breach_count, the
-- breach window and max_value on that ticket. Code BT-###### comes
-- from the counters table (name 'ticket'), skipping existing codes.
CREATE TABLE IF NOT EXISTS tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  code text NOT NULL,
  device_id text NOT NULL,
  machine_code text NOT NULL,
  rule_code text NOT NULL,
  rule_version integer NOT NULL CHECK (rule_version > 0),
  metric text NOT NULL DEFAULT 'temperature' CHECK (metric IN ('temperature')),
  operator text NOT NULL DEFAULT '>' CHECK (operator IN ('>')),
  threshold double precision NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'closed')),
  first_breach_at timestamptz NOT NULL,
  last_breach_at timestamptz NOT NULL,
  breach_count integer NOT NULL DEFAULT 1 CHECK (breach_count > 0),
  max_value double precision NOT NULL,
  resolved_at timestamptz,
  resolved_by text,
  resolution_note text,
  closed_at timestamptz,
  closed_by text,
  close_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE UNIQUE INDEX IF NOT EXISTS tickets_one_open_idx
  ON tickets (tenant_id, device_id, rule_code)
  WHERE status = 'open';

CREATE INDEX IF NOT EXISTS tickets_tenant_created_idx
  ON tickets (tenant_id, created_at DESC);

-- Per-tenant counters: 'ticket' allocates BT-###### codes (the demo
-- seed advances it past seeded tickets), 'duplicates' counts deduped
-- deliveries for GET /telemetry/stats.
CREATE TABLE IF NOT EXISTS counters (
  tenant_id uuid NOT NULL,
  name text NOT NULL,
  value integer NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, name)
);

-- Audit log (manufacturing production_audit_log shape incl. details).
CREATE TABLE IF NOT EXISTS telemetry_audit_log (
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

CREATE INDEX IF NOT EXISTS telemetry_audit_log_tenant_idx
  ON telemetry_audit_log (tenant_id, occurred_at DESC);

-- Outbox (0001 created it without published_at; add the column the
-- other services' relays stamp — telemetry runs no relay in M6, the
-- telemetry.* events have no consumer yet).
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS published_at timestamptz;

CREATE TABLE IF NOT EXISTS outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id text NOT NULL UNIQUE,
  aggregate_type text NOT NULL,
  aggregate_id text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);

CREATE INDEX IF NOT EXISTS outbox_unpublished_idx ON outbox (created_at)
  WHERE published_at IS NULL;
