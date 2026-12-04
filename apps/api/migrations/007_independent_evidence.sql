CREATE TABLE IF NOT EXISTS agentseal.evidence_sessions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agentseal.tenants(id) ON DELETE CASCADE,
  task_id uuid NOT NULL REFERENCES agentseal.tasks(id) ON DELETE RESTRICT,
  public_key_pem text NOT NULL CHECK (length(public_key_pem) BETWEEN 80 AND 4096),
  status text NOT NULL DEFAULT 'COLLECTING' CHECK (status IN ('COLLECTING','SEALED','INCOMPLETE','STOPPED')),
  last_sequence bigint NOT NULL DEFAULT 0 CHECK (last_sequence >= 0),
  last_batch_digest char(64) NOT NULL DEFAULT repeat('0',64) CHECK (last_batch_digest ~ '^[a-f0-9]{64}$'),
  last_heartbeat_at timestamptz NOT NULL DEFAULT now(),
  dropped_event_count bigint NOT NULL DEFAULT 0 CHECK (dropped_event_count >= 0),
  coverage_complete boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id)
);
CREATE INDEX IF NOT EXISTS evidence_sessions_tenant_recent_idx ON agentseal.evidence_sessions(tenant_id,created_at DESC);
CREATE INDEX IF NOT EXISTS evidence_sessions_task_idx ON agentseal.evidence_sessions(tenant_id,task_id);

CREATE TABLE IF NOT EXISTS agentseal.evidence_batches (
  tenant_id uuid NOT NULL,
  session_id uuid NOT NULL,
  batch_id text NOT NULL CHECK (batch_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  first_sequence bigint NOT NULL CHECK (first_sequence > 0),
  last_sequence bigint NOT NULL CHECK (last_sequence >= first_sequence),
  event_count integer NOT NULL CHECK (event_count > 0 AND event_count <= 1000),
  merkle_root char(64) NOT NULL CHECK (merkle_root ~ '^[a-f0-9]{64}$'),
  batch_digest char(64) NOT NULL CHECK (batch_digest ~ '^[a-f0-9]{64}$'),
  previous_batch_digest char(64) NOT NULL CHECK (previous_batch_digest ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,session_id,batch_id),
  UNIQUE (tenant_id,session_id,first_sequence),
  FOREIGN KEY (tenant_id,session_id) REFERENCES agentseal.evidence_sessions(tenant_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS evidence_batches_session_range_idx ON agentseal.evidence_batches(tenant_id,session_id,first_sequence);

CREATE TABLE IF NOT EXISTS agentseal.evidence_events (
  tenant_id uuid NOT NULL,
  session_id uuid NOT NULL,
  sequence bigint NOT NULL CHECK (sequence > 0),
  observed_at timestamptz NOT NULL,
  kind text NOT NULL CHECK (kind IN ('process.exec','file.write','file.delete','file.rename','network.connect','test.result','heartbeat')),
  digest char(64) NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  previous_digest char(64) NOT NULL CHECK (previous_digest ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (tenant_id,session_id,sequence),
  FOREIGN KEY (tenant_id,session_id) REFERENCES agentseal.evidence_sessions(tenant_id,id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS agentseal.evidence_commitments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  session_id uuid NOT NULL,
  batch_id text NOT NULL,
  verification_state text NOT NULL CHECK (verification_state IN ('PENDING','VERIFIED','MISMATCH','MISSING')),
  topic_id text,
  topic_sequence bigint,
  consensus_timestamp text,
  transaction_id text,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,session_id,batch_id) REFERENCES agentseal.evidence_batches(tenant_id,session_id,batch_id) ON DELETE RESTRICT,
  CHECK (verification_state <> 'VERIFIED' OR (topic_id IS NOT NULL AND topic_sequence > 0 AND consensus_timestamp IS NOT NULL AND transaction_id IS NOT NULL AND verified_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS evidence_commitments_latest_idx ON agentseal.evidence_commitments(tenant_id,session_id,batch_id,created_at DESC,id DESC);

CREATE OR REPLACE FUNCTION agentseal.prevent_evidence_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'evidence metadata is append-only' USING ERRCODE='23514'; END; $$;
DROP TRIGGER IF EXISTS evidence_batches_immutable ON agentseal.evidence_batches;
CREATE TRIGGER evidence_batches_immutable BEFORE UPDATE OR DELETE ON agentseal.evidence_batches
FOR EACH ROW EXECUTE FUNCTION agentseal.prevent_evidence_mutation();
DROP TRIGGER IF EXISTS evidence_events_immutable ON agentseal.evidence_events;
CREATE TRIGGER evidence_events_immutable BEFORE UPDATE OR DELETE ON agentseal.evidence_events
FOR EACH ROW EXECUTE FUNCTION agentseal.prevent_evidence_mutation();
DROP TRIGGER IF EXISTS evidence_commitments_immutable ON agentseal.evidence_commitments;
CREATE TRIGGER evidence_commitments_immutable BEFORE UPDATE OR DELETE ON agentseal.evidence_commitments
FOR EACH ROW EXECUTE FUNCTION agentseal.prevent_evidence_mutation();
