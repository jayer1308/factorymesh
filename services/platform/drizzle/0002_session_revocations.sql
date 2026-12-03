-- Session revocations: a durable record that a user's sessions in a
-- tenant were revoked (POST /tenants/:tenantId/sessions/:userId/revoke).
-- The BFF checks this table synchronously on each authenticated request,
-- so a revocation takes effect on the very next request (AC-3) instead
-- of waiting for the async outbox -> BullMQ -> consumer path. The outbox
-- event remains the durable propagation; this table is the synchronous
-- read model for it. Written in the same transaction as the audit entry
-- and the outbox row, so it can never be present without them.
CREATE TABLE IF NOT EXISTS session_revocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  keycloak_user_id TEXT NOT NULL,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reason TEXT,
  correlation_id TEXT
);
CREATE INDEX IF NOT EXISTS session_revocations_user_idx
  ON session_revocations (tenant_id, keycloak_user_id, revoked_at DESC);
