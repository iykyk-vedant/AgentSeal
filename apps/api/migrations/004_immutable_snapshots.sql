CREATE OR REPLACE FUNCTION agentseal.prevent_snapshot_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'snapshots are immutable' USING ERRCODE = '23514';
END;
$$;
DROP TRIGGER IF EXISTS snapshots_immutable ON agentseal.snapshots;
CREATE TRIGGER snapshots_immutable BEFORE UPDATE OR DELETE ON agentseal.snapshots
FOR EACH ROW EXECUTE FUNCTION agentseal.prevent_snapshot_mutation();
