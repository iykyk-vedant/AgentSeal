CREATE TABLE IF NOT EXISTS agentseal.treasury_capital_entries (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE RESTRICT,
  capital_id text NOT NULL UNIQUE,
  source text NOT NULL CHECK (source IN ('earned', 'prefunded-capital')),
  network text NOT NULL,
  asset text NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  tx_hash char(66),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS agentseal.treasury_swaps (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE RESTRICT,
  payment_id text NOT NULL UNIQUE,
  routing text NOT NULL,
  quote_id text NOT NULL,
  chain_id integer NOT NULL,
  network text NOT NULL,
  token_in char(42) NOT NULL,
  token_out char(42) NOT NULL,
  amount_in text NOT NULL,
  output_delta text NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  fee_cents bigint NOT NULL DEFAULT 0,
  source text NOT NULL CHECK (source IN ('earned', 'prefunded-capital')),
  approval_tx_hash char(66),
  swap_tx_hash char(66) NOT NULL,
  block_number text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS agentseal.treasury_provider_payments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE RESTRICT,
  payment_id text NOT NULL UNIQUE,
  invoice_id text NOT NULL,
  provider_id text NOT NULL,
  chain_id integer NOT NULL,
  network text NOT NULL,
  token char(42) NOT NULL,
  recipient char(42) NOT NULL,
  amount_units text NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  fee_cents bigint NOT NULL DEFAULT 0,
  source text NOT NULL CHECK (source IN ('earned', 'prefunded-capital')),
  resource_description text NOT NULL,
  tx_hash char(66) NOT NULL,
  block_number text NOT NULL,
  delivery jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS agentseal.treasury_bridges (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE RESTRICT,
  bridge_id text NOT NULL UNIQUE,
  source_network text NOT NULL,
  destination_network text NOT NULL,
  asset text NOT NULL,
  destination_address char(42) NOT NULL,
  expected_amount_cents bigint NOT NULL CHECK (expected_amount_cents > 0),
  actual_amount_cents bigint NOT NULL DEFAULT 0,
  destination_credited_cents bigint NOT NULL DEFAULT 0,
  status text NOT NULL CHECK (status IN ('PENDING', 'CONFIRMED', 'FAILED')),
  tx_hash char(66),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS treasury_capital_entries_tenant_idx
  ON agentseal.treasury_capital_entries (tenant_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS treasury_swaps_tenant_idx
  ON agentseal.treasury_swaps (tenant_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS treasury_provider_payments_tenant_idx
  ON agentseal.treasury_provider_payments (tenant_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS treasury_bridges_tenant_idx
  ON agentseal.treasury_bridges (tenant_id, updated_at DESC, id DESC);

DO $$
DECLARE
  existing_constraint text;
BEGIN
  SELECT c.conname INTO existing_constraint
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'agentseal'
    AND t.relname = 'membership_roles'
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%role%';

  IF existing_constraint IS NOT NULL THEN
    EXECUTE format('ALTER TABLE agentseal.membership_roles DROP CONSTRAINT %I', existing_constraint);
  END IF;

  ALTER TABLE agentseal.membership_roles
    ADD CONSTRAINT membership_roles_role_check
    CHECK (role IN ('owner', 'developer', 'reviewer', 'auditor', 'admin', 'operator'));
END
$$;
