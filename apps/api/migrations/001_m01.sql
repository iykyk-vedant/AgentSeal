CREATE SCHEMA IF NOT EXISTS agentseal;

CREATE TABLE IF NOT EXISTS agentseal.tenants (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS agentseal.users (
  id uuid PRIMARY KEY,
  email text NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique ON agentseal.users (lower(email));

CREATE TABLE IF NOT EXISTS agentseal.memberships (
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES agentseal.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'developer', 'reviewer', 'auditor')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);

CREATE TABLE IF NOT EXISTS agentseal.sessions (
  token_hash char(64) PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  user_id uuid NOT NULL REFERENCES agentseal.users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON agentseal.sessions(expires_at);

CREATE TABLE IF NOT EXISTS agentseal.projects (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  created_by uuid NOT NULL REFERENCES agentseal.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id)
);
CREATE INDEX IF NOT EXISTS projects_tenant_idx ON agentseal.projects(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS agentseal.tasks (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  created_by uuid NOT NULL REFERENCES agentseal.users(id),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
  request_sha256 char(64) NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  prompt text NOT NULL CHECK (length(prompt) BETWEEN 1 AND 10000),
  prompt_sha256 char(64) NOT NULL CHECK (prompt_sha256 ~ '^[a-f0-9]{64}$'),
  state text NOT NULL DEFAULT 'QUEUED' CHECK (state IN ('QUEUED', 'RUNNING', 'REVIEW_REQUIRED', 'APPROVED', 'REJECTED', 'FAILED', 'CANCELLED')),
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id, tenant_id) REFERENCES agentseal.projects(id, tenant_id) ON DELETE CASCADE,
  UNIQUE (tenant_id, created_by, idempotency_key)
);
CREATE INDEX IF NOT EXISTS tasks_tenant_idx ON agentseal.tasks(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tasks_project_idx ON agentseal.tasks(project_id, created_at DESC);

CREATE OR REPLACE FUNCTION agentseal.prevent_task_intent_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.request_sha256 IS DISTINCT FROM OLD.request_sha256
     OR NEW.prompt IS DISTINCT FROM OLD.prompt
     OR NEW.prompt_sha256 IS DISTINCT FROM OLD.prompt_sha256 THEN
    RAISE EXCEPTION 'task intent is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tasks_intent_immutable ON agentseal.tasks;
CREATE TRIGGER tasks_intent_immutable BEFORE UPDATE ON agentseal.tasks
FOR EACH ROW EXECUTE FUNCTION agentseal.prevent_task_intent_mutation();

CREATE TABLE IF NOT EXISTS agentseal.audit_events (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES agentseal.users(id),
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_events_tenant_idx ON agentseal.audit_events(tenant_id, created_at DESC);

CREATE OR REPLACE FUNCTION agentseal.prevent_audit_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit events are append-only' USING ERRCODE = '23514';
END;
$$;
DROP TRIGGER IF EXISTS audit_events_immutable ON agentseal.audit_events;
CREATE TRIGGER audit_events_immutable BEFORE UPDATE OR DELETE ON agentseal.audit_events
FOR EACH ROW EXECUTE FUNCTION agentseal.prevent_audit_mutation();

CREATE TABLE IF NOT EXISTS agentseal.outbox_events (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE CASCADE,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX IF NOT EXISTS outbox_pending_idx ON agentseal.outbox_events(created_at) WHERE published_at IS NULL;
