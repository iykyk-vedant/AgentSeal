CREATE TABLE IF NOT EXISTS agentseal.observer_hires (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL REFERENCES agentseal.users(id) ON DELETE RESTRICT,
  normalized_name text NOT NULL CHECK (length(normalized_name) BETWEEN 3 AND 255),
  address text NOT NULL CHECK (address ~ '^0x[a-fA-F0-9]{40}$'),
  endpoint text NOT NULL CHECK (endpoint ~ '^https://'),
  payment_destination jsonb NOT NULL CHECK (jsonb_typeof(payment_destination) = 'object'),
  ensip25 jsonb NOT NULL CHECK (jsonb_typeof(ensip25) = 'object'),
  hired_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS observer_hires_tenant_hired_idx
  ON agentseal.observer_hires (tenant_id, hired_at DESC, id DESC);
