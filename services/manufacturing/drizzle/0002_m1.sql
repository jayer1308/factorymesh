CREATE TABLE IF NOT EXISTS boms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  item_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS boms_tenant_id_idx ON boms (tenant_id);

CREATE TABLE IF NOT EXISTS bom_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bom_id uuid NOT NULL REFERENCES boms (id),
  version integer NOT NULL CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bom_id, version)
);

CREATE INDEX IF NOT EXISTS bom_versions_bom_id_idx ON bom_versions (bom_id);

CREATE TABLE IF NOT EXISTS bom_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bom_version_id uuid NOT NULL REFERENCES bom_versions (id),
  component_item_id uuid NOT NULL,
  qty numeric NOT NULL CHECK (qty > 0),
  uom text NOT NULL
);

CREATE INDEX IF NOT EXISTS bom_lines_bom_version_id_idx ON bom_lines (bom_version_id);
