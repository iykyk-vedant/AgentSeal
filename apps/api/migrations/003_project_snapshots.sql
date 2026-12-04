CREATE TABLE IF NOT EXISTS agentseal.project_pairings (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  token_hash char(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_by uuid NOT NULL REFERENCES agentseal.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id, tenant_id) REFERENCES agentseal.projects(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS project_pairings_expiry_idx ON agentseal.project_pairings(expires_at) WHERE used_at IS NULL;

CREATE TABLE IF NOT EXISTS agentseal.project_sync_tokens (
  token_hash char(64) PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  created_by uuid NOT NULL REFERENCES agentseal.users(id),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id, tenant_id) REFERENCES agentseal.projects(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS project_sync_tokens_project_idx ON agentseal.project_sync_tokens(project_id, expires_at) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS agentseal.snapshots (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  digest char(64) NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  manifest jsonb NOT NULL,
  encrypted_path text NOT NULL UNIQUE,
  ciphertext_sha256 char(64) NOT NULL CHECK (ciphertext_sha256 ~ '^[a-f0-9]{64}$'),
  byte_count bigint NOT NULL CHECK (byte_count >= 0),
  created_by uuid NOT NULL REFERENCES agentseal.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id, tenant_id) REFERENCES agentseal.projects(id, tenant_id) ON DELETE CASCADE,
  UNIQUE (project_id, digest)
);
CREATE INDEX IF NOT EXISTS snapshots_project_idx ON agentseal.snapshots(project_id, created_at DESC);
