CREATE TABLE IF NOT EXISTS agentseal.treasury_operations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE RESTRICT,
  operation_type text NOT NULL CHECK (operation_type IN ('swap', 'provider-payment')),
  operation_id text NOT NULL,
  request_hash char(64) NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'completed', 'failed')),
  result jsonb,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, operation_type, operation_id)
);

CREATE TABLE IF NOT EXISTS agentseal.treasury_quotes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE RESTRICT,
  quote_id text NOT NULL,
  chain_id integer NOT NULL,
  token_in char(42) NOT NULL,
  token_out char(42) NOT NULL,
  amount_in text NOT NULL,
  quote jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

DO $$ BEGIN
  ALTER TABLE agentseal.treasury_swaps DROP CONSTRAINT treasury_swaps_payment_id_key;
EXCEPTION WHEN undefined_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE agentseal.treasury_provider_payments DROP CONSTRAINT treasury_provider_payments_payment_id_key;
EXCEPTION WHEN undefined_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE agentseal.treasury_capital_entries DROP CONSTRAINT treasury_capital_entries_capital_id_key;
EXCEPTION WHEN undefined_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE agentseal.treasury_bridges DROP CONSTRAINT treasury_bridges_bridge_id_key;
EXCEPTION WHEN undefined_object THEN NULL; END $$;

CREATE UNIQUE INDEX IF NOT EXISTS treasury_swaps_tenant_payment_uidx
  ON agentseal.treasury_swaps(tenant_id, payment_id);
CREATE UNIQUE INDEX IF NOT EXISTS treasury_provider_payments_tenant_payment_uidx
  ON agentseal.treasury_provider_payments(tenant_id, payment_id);
CREATE UNIQUE INDEX IF NOT EXISTS treasury_capital_entries_tenant_capital_uidx
  ON agentseal.treasury_capital_entries(tenant_id, capital_id);
CREATE UNIQUE INDEX IF NOT EXISTS treasury_bridges_tenant_bridge_uidx
  ON agentseal.treasury_bridges(tenant_id, bridge_id);

CREATE INDEX IF NOT EXISTS treasury_operations_tenant_created_idx
  ON agentseal.treasury_operations(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS treasury_quotes_tenant_created_idx
  ON agentseal.treasury_quotes(tenant_id, created_at DESC);
