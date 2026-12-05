INSERT INTO agentseal.treasury_operations(id, tenant_id, operation_type, operation_id, request_hash, status, result)
SELECT gen_random_uuid(), tenant_id, 'swap', payment_id,
       repeat('0', 64), 'completed', jsonb_build_object('migrated', true)
FROM agentseal.treasury_swaps
ON CONFLICT (tenant_id, operation_type, operation_id) DO NOTHING;

INSERT INTO agentseal.treasury_operations(id, tenant_id, operation_type, operation_id, request_hash, status, result)
SELECT gen_random_uuid(), tenant_id, 'provider-payment', payment_id,
       repeat('0', 64), 'completed', jsonb_build_object('migrated', true)
FROM agentseal.treasury_provider_payments
ON CONFLICT (tenant_id, operation_type, operation_id) DO NOTHING;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentseal_runtime') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA agentseal TO agentseal_runtime';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON agentseal.treasury_swaps, agentseal.treasury_provider_payments, agentseal.treasury_capital_entries, agentseal.treasury_bridges, agentseal.treasury_operations, agentseal.treasury_quotes TO agentseal_runtime';
  END IF;
END $$;
