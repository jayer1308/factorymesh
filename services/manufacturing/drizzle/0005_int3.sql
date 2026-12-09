-- Intervention 3 (GOAL-008): BOM change audit + deterministic line order.
-- production_audit_log.details carries the structured before/after
-- material lines for bom.created / bom.version_created (and the extra
-- payload of other production audit entries); old rows stay NULL.
-- bom_lines.position is the 0-based input order of a version's lines;
-- legacy rows stay NULL (no backfill) and reads sort them last by id.
-- Idempotent: safe to re-run. Runs after 0002 (bom_lines) and 0004
-- (production_audit_log) on a fresh database.

ALTER TABLE production_audit_log ADD COLUMN IF NOT EXISTS details jsonb;

ALTER TABLE bom_lines ADD COLUMN IF NOT EXISTS position integer;
