import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { Pool } from 'pg';

const migrationsDirectory = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

export async function migrate(pool: Pool): Promise<void> {
    const filenames = ['001_m01.sql', '002_membership_roles.sql', '003_project_snapshots.sql', '004_immutable_snapshots.sql', '005_billing_ledger.sql', '006_cloud_runner.sql', '007_independent_evidence.sql', '008_audit_reports.sql', '009_hedera_economics.sql', '010_deposit_payer_audit.sql', '011_ens_observer_hires.sql', '012_uniswap_treasury.sql', '013_uniswap_treasury_idempotency.sql', '014_uniswap_treasury_backfill_grants.sql', '015_hedera_purchase_attempts.sql'];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('agentseal:migrations', 0))");
    await client.query('CREATE SCHEMA IF NOT EXISTS agentseal');
    await client.query(`CREATE TABLE IF NOT EXISTS agentseal.schema_migrations (
      version text PRIMARY KEY,
      checksum char(64) NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    for (const filename of filenames) {
      const source = await readFile(join(migrationsDirectory, filename), 'utf8');
      const sql = source.replace(/\r\n?/g, '\n');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const existing = await client.query('SELECT checksum FROM agentseal.schema_migrations WHERE version = $1', [filename]);
      if (existing.rows.length > 0) {
        if (existing.rows[0].checksum !== checksum) throw new Error(`Applied migration ${filename} has changed.`);
        continue;
      }
      await client.query(sql);
      await client.query('INSERT INTO agentseal.schema_migrations(version, checksum) VALUES ($1, $2)', [filename, checksum]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
