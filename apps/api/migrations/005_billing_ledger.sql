CREATE TABLE IF NOT EXISTS agentseal.credit_deposits (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE RESTRICT,
  network text NOT NULL CHECK (length(network) BETWEEN 1 AND 40),
  asset text NOT NULL CHECK (length(asset) BETWEEN 1 AND 24),
  transaction_id text NOT NULL CHECK (length(transaction_id) BETWEEN 1 AND 200),
  recipient text NOT NULL CHECK (length(recipient) BETWEEN 1 AND 200),
  amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 100000000),
  verified_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(network, transaction_id)
);
CREATE INDEX IF NOT EXISTS credit_deposits_tenant_idx ON agentseal.credit_deposits(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS agentseal.credit_reservations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE RESTRICT,
  task_id uuid NOT NULL UNIQUE REFERENCES agentseal.tasks(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SETTLED','RELEASED')),
  outcome text CHECK (outcome IN ('COMPLETED','FAILED','CANCELLED')),
  max_active_minutes integer NOT NULL CHECK (max_active_minutes BETWEEN 1 AND 240),
  monitor_reserved_cents bigint NOT NULL CHECK (monitor_reserved_cents >= 0),
  audit_reserved_cents bigint NOT NULL CHECK (audit_reserved_cents >= 0),
  shutdown_reserved_cents bigint NOT NULL CHECK (shutdown_reserved_cents >= 0),
  reserved_cents bigint NOT NULL CHECK (reserved_cents > 0),
  actual_active_minutes integer CHECK (actual_active_minutes BETWEEN 0 AND 240),
  audit_performed boolean,
  execution_started boolean,
  charged_cents bigint CHECK (charged_cents >= 0),
  released_cents bigint CHECK (released_cents >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  CHECK (reserved_cents = monitor_reserved_cents + audit_reserved_cents + shutdown_reserved_cents),
  CHECK ((status = 'ACTIVE' AND outcome IS NULL AND closed_at IS NULL AND charged_cents IS NULL AND released_cents IS NULL)
      OR (status <> 'ACTIVE' AND outcome IS NOT NULL AND closed_at IS NOT NULL AND charged_cents IS NOT NULL AND released_cents IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS credit_reservations_tenant_idx ON agentseal.credit_reservations(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS credit_reservations_active_idx ON agentseal.credit_reservations(tenant_id, created_at) WHERE status = 'ACTIVE';

CREATE TABLE IF NOT EXISTS agentseal.credit_ledger_entries (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE RESTRICT,
  entry_type text NOT NULL CHECK (entry_type IN ('DEPOSIT','USAGE_CHARGE')),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  deposit_id uuid UNIQUE REFERENCES agentseal.credit_deposits(id) ON DELETE RESTRICT,
  reservation_id uuid UNIQUE REFERENCES agentseal.credit_reservations(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((entry_type = 'DEPOSIT' AND deposit_id IS NOT NULL AND reservation_id IS NULL)
      OR (entry_type = 'USAGE_CHARGE' AND reservation_id IS NOT NULL AND deposit_id IS NULL))
);
CREATE INDEX IF NOT EXISTS credit_ledger_tenant_idx ON agentseal.credit_ledger_entries(tenant_id, created_at DESC);

CREATE OR REPLACE FUNCTION agentseal.prevent_credit_record_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'credit deposits and ledger entries are append-only' USING ERRCODE = '23514';
END;
$$;
DROP TRIGGER IF EXISTS credit_deposits_immutable ON agentseal.credit_deposits;
CREATE TRIGGER credit_deposits_immutable BEFORE UPDATE OR DELETE ON agentseal.credit_deposits
FOR EACH ROW EXECUTE FUNCTION agentseal.prevent_credit_record_mutation();
DROP TRIGGER IF EXISTS credit_ledger_immutable ON agentseal.credit_ledger_entries;
CREATE TRIGGER credit_ledger_immutable BEFORE UPDATE OR DELETE ON agentseal.credit_ledger_entries
FOR EACH ROW EXECUTE FUNCTION agentseal.prevent_credit_record_mutation();

CREATE OR REPLACE FUNCTION agentseal.prevent_reservation_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'ACTIVE'
     OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.task_id IS DISTINCT FROM OLD.task_id
     OR NEW.max_active_minutes IS DISTINCT FROM OLD.max_active_minutes
     OR NEW.monitor_reserved_cents IS DISTINCT FROM OLD.monitor_reserved_cents
     OR NEW.audit_reserved_cents IS DISTINCT FROM OLD.audit_reserved_cents
     OR NEW.shutdown_reserved_cents IS DISTINCT FROM OLD.shutdown_reserved_cents
     OR NEW.reserved_cents IS DISTINCT FROM OLD.reserved_cents
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.status NOT IN ('SETTLED','RELEASED')
     OR NEW.outcome IS NULL OR NEW.actual_active_minutes IS NULL OR NEW.audit_performed IS NULL
     OR NEW.execution_started IS NULL OR NEW.charged_cents IS NULL OR NEW.released_cents IS NULL OR NEW.closed_at IS NULL THEN
    RAISE EXCEPTION 'credit reservation may only be finalized once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS credit_reservations_terminal_once ON agentseal.credit_reservations;
CREATE TRIGGER credit_reservations_terminal_once BEFORE UPDATE ON agentseal.credit_reservations
FOR EACH ROW EXECUTE FUNCTION agentseal.prevent_reservation_mutation();

ALTER TABLE agentseal.tasks ADD COLUMN IF NOT EXISTS runtime_limit_minutes integer NOT NULL DEFAULT 75 CHECK (runtime_limit_minutes BETWEEN 1 AND 240);

CREATE OR REPLACE FUNCTION agentseal.prevent_task_intent_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.request_sha256 IS DISTINCT FROM OLD.request_sha256
     OR NEW.prompt IS DISTINCT FROM OLD.prompt
     OR NEW.prompt_sha256 IS DISTINCT FROM OLD.prompt_sha256
     OR NEW.runtime_limit_minutes IS DISTINCT FROM OLD.runtime_limit_minutes THEN
    RAISE EXCEPTION 'task intent is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
