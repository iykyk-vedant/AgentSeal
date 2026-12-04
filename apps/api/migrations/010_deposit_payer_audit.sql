ALTER TABLE agentseal.credit_deposits
  ADD COLUMN IF NOT EXISTS payer_account_id text
  CHECK (payer_account_id IS NULL OR payer_account_id ~ '^(?:[0-9]+\.){2}[0-9]+$');
