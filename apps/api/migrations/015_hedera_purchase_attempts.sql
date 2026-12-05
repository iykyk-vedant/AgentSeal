CREATE TABLE IF NOT EXISTS agentseal.operating_expense_attempts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE RESTRICT,
  payment_id text NOT NULL CHECK (length(payment_id) BETWEEN 1 AND 128),
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  status text NOT NULL CHECK (status IN ('PENDING', 'COMPLETED', 'FAILED')),
  transaction_id text,
  failure_code text,
  created_by uuid NOT NULL REFERENCES agentseal.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, payment_id)
);

CREATE INDEX IF NOT EXISTS operating_expense_attempts_pending_idx
  ON agentseal.operating_expense_attempts(tenant_id, created_at)
  WHERE status = 'PENDING';

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentseal_runtime') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA agentseal TO agentseal_runtime';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON agentseal.operating_expense_attempts TO agentseal_runtime';
  END IF;
END $$;
