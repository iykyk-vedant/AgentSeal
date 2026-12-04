ALTER TABLE agentseal.tasks ADD CONSTRAINT tasks_tenant_id_unique UNIQUE(tenant_id,id);
CREATE TABLE IF NOT EXISTS agentseal.audit_reports (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  task_id uuid NOT NULL REFERENCES agentseal.tasks(id) ON DELETE RESTRICT,
  patch_digest char(64) NOT NULL CHECK (patch_digest ~ '^[a-f0-9]{64}$'),
  report_digest char(64) NOT NULL CHECK (report_digest ~ '^[a-f0-9]{64}$'),
  policy_version text NOT NULL CHECK (length(policy_version) BETWEEN 1 AND 128),
  score smallint NOT NULL CHECK (score BETWEEN 0 AND 100),
  evidence_complete boolean NOT NULL,
  commitment_state text NOT NULL CHECK (commitment_state IN ('PENDING','VERIFIED','MISMATCH','MISSING')),
  mandatory_checks jsonb NOT NULL CHECK (jsonb_typeof(mandatory_checks)='array'),
  findings jsonb NOT NULL CHECK (jsonb_typeof(findings)='array'),
  report jsonb NOT NULL CHECK (jsonb_typeof(report)='object'),
  status text NOT NULL CHECK (status IN ('READY','BLOCKED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,task_id,report_digest),
  FOREIGN KEY (tenant_id,task_id) REFERENCES agentseal.tasks(tenant_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS audit_reports_task_latest_idx ON agentseal.audit_reports(tenant_id,task_id,created_at DESC,id DESC);
CREATE OR REPLACE FUNCTION agentseal.prevent_audit_report_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit reports are append-only' USING ERRCODE='23514'; END; $$;
DROP TRIGGER IF EXISTS audit_reports_immutable ON agentseal.audit_reports;
CREATE TRIGGER audit_reports_immutable BEFORE UPDATE OR DELETE ON agentseal.audit_reports
FOR EACH ROW EXECUTE FUNCTION agentseal.prevent_audit_report_mutation();
ALTER TABLE agentseal.tasks ADD COLUMN IF NOT EXISTS approved_report_digest char(64);
ALTER TABLE agentseal.tasks ADD COLUMN IF NOT EXISTS approved_patch_digest char(64);

