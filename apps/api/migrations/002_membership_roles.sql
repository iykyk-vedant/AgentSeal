CREATE TABLE agentseal.membership_roles (
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'developer', 'reviewer', 'auditor')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, role),
  FOREIGN KEY (tenant_id, user_id) REFERENCES agentseal.memberships(tenant_id, user_id) ON DELETE CASCADE
);

INSERT INTO agentseal.membership_roles(tenant_id, user_id, role)
SELECT tenant_id, user_id, role FROM agentseal.memberships
ON CONFLICT (tenant_id, user_id, role) DO NOTHING;

ALTER TABLE agentseal.memberships DROP COLUMN role;
