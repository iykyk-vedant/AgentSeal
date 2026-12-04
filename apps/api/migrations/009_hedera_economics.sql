CREATE TABLE IF NOT EXISTS agentseal.operating_capital_entries (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE RESTRICT,
  reference_id text NOT NULL CHECK (length(reference_id) BETWEEN 1 AND 128),
  network text NOT NULL CHECK (network IN ('testnet', 'mainnet')),
  asset text NOT NULL CHECK (length(asset) BETWEEN 1 AND 40),
  amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 100000000),
  source_label text NOT NULL CHECK (length(source_label) BETWEEN 1 AND 120),
  notes text,
  verified boolean NOT NULL DEFAULT false,
  created_by uuid NOT NULL REFERENCES agentseal.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, reference_id)
);

CREATE TABLE IF NOT EXISTS agentseal.operating_expenses (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE RESTRICT,
  payment_id text NOT NULL CHECK (length(payment_id) BETWEEN 1 AND 128),
  network text NOT NULL CHECK (network IN ('testnet', 'mainnet')),
  asset text NOT NULL CHECK (length(asset) BETWEEN 1 AND 40),
  observer_account_id text NOT NULL CHECK (observer_account_id ~ '^(?:[0-9]+\.){2}[0-9]+$'),
  recipient_account_id text NOT NULL CHECK (recipient_account_id ~ '^(?:[0-9]+\.){2}[0-9]+$'),
  provider_id text NOT NULL CHECK (length(provider_id) BETWEEN 1 AND 120),
  purpose text NOT NULL CHECK (length(purpose) BETWEEN 1 AND 120),
  funding_source text NOT NULL CHECK (funding_source IN ('earned', 'working-capital')),
  amount_atomic text NOT NULL CHECK (amount_atomic ~ '^[0-9]+$'),
  amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 100000000),
  fee_cents bigint NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  network_fee_tinybars text NOT NULL DEFAULT '0' CHECK (network_fee_tinybars ~ '^[0-9]+$'),
  transaction_id text NOT NULL CHECK (length(transaction_id) BETWEEN 1 AND 200),
  consensus_timestamp text NOT NULL CHECK (length(consensus_timestamp) BETWEEN 1 AND 64),
  hashscan_url text NOT NULL CHECK (length(hashscan_url) BETWEEN 1 AND 512),
  status text NOT NULL CHECK (status IN ('CONFIRMED', 'FAILED')),
  delivery_status text NOT NULL CHECK (delivery_status IN ('DELIVERED', 'PENDING', 'FAILED', 'UNVERIFIED')),
  delivery_id text,
  delivery_summary text,
  created_by uuid NOT NULL REFERENCES agentseal.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, payment_id),
  UNIQUE (network, transaction_id)
);

ALTER TABLE agentseal.operating_capital_entries
  ADD COLUMN IF NOT EXISTS verified boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS agentseal.economic_commitments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE RESTRICT,
  commitment_type text NOT NULL CHECK (commitment_type IN ('CUSTOMER_DEPOSIT', 'USAGE_REVENUE', 'RESOURCE_PURCHASE', 'P_AND_L_SNAPSHOT')),
  reference_id text NOT NULL CHECK (length(reference_id) BETWEEN 1 AND 128),
  commitment_digest char(64) NOT NULL CHECK (commitment_digest ~ '^[a-f0-9]{64}$'),
  network text NOT NULL CHECK (network IN ('testnet', 'mainnet')),
  topic_id text NOT NULL CHECK (topic_id ~ '^0\.0\.[1-9]\d{0,9}$'),
  topic_sequence bigint NOT NULL CHECK (topic_sequence > 0),
  consensus_timestamp text NOT NULL CHECK (length(consensus_timestamp) BETWEEN 1 AND 64),
  transaction_id text NOT NULL CHECK (length(transaction_id) BETWEEN 1 AND 200),
  hashscan_url text NOT NULL CHECK (length(hashscan_url) BETWEEN 1 AND 512),
  verification_state text NOT NULL CHECK (verification_state IN ('VERIFIED', 'MISMATCH')),
  payload_json jsonb NOT NULL,
  created_by uuid NOT NULL REFERENCES agentseal.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, commitment_type, reference_id)
);

CREATE INDEX IF NOT EXISTS operating_expenses_tenant_created_idx
  ON agentseal.operating_expenses (tenant_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS economic_commitments_tenant_created_idx
  ON agentseal.economic_commitments (tenant_id, created_at DESC, id DESC);
