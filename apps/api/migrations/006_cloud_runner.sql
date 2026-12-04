ALTER TABLE agentseal.tasks DROP CONSTRAINT IF EXISTS tasks_state_check;
ALTER TABLE agentseal.tasks ADD CONSTRAINT tasks_state_check
  CHECK (state IN ('QUEUED','RUNNING','FROZEN','REVIEW_REQUIRED','APPROVED','REJECTED','FAILED','CANCELLED'));

CREATE TABLE IF NOT EXISTS agentseal.task_runs (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  task_id uuid NOT NULL UNIQUE REFERENCES agentseal.tasks(id) ON DELETE RESTRICT,
  snapshot_id uuid NOT NULL REFERENCES agentseal.snapshots(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('QUEUED','STARTING','RUNNING','COMPLETED_UNAUDITED','FAILED','CANCELLED')),
  prompt text NOT NULL,
  prompt_sha256 char(64) NOT NULL CHECK (prompt_sha256 ~ '^[a-f0-9]{64}$'),
  runner_name text NOT NULL,
  runner_version text NOT NULL,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  FOREIGN KEY (project_id, tenant_id) REFERENCES agentseal.projects(id, tenant_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS task_runs_project_active_idx ON agentseal.task_runs(project_id)
  WHERE status IN ('QUEUED','STARTING','RUNNING');
CREATE INDEX IF NOT EXISTS task_runs_tenant_idx ON agentseal.task_runs(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS agentseal.task_run_events (
  run_id uuid NOT NULL REFERENCES agentseal.task_runs(id) ON DELETE RESTRICT,
  sequence bigint NOT NULL CHECK(sequence > 0),
  event_type text NOT NULL CHECK (event_type IN ('status','agent_output','verification','error')),
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, sequence)
);

CREATE OR REPLACE FUNCTION agentseal.prevent_task_run_event_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'task run events are append-only' USING ERRCODE='23514'; END; $$;
DROP TRIGGER IF EXISTS task_run_events_immutable ON agentseal.task_run_events;
CREATE TRIGGER task_run_events_immutable BEFORE UPDATE OR DELETE ON agentseal.task_run_events
FOR EACH ROW EXECUTE FUNCTION agentseal.prevent_task_run_event_mutation();
