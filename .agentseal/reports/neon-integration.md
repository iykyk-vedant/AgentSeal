# Local Neon integration

**Date:** 2026-12-03 (Asia/Kolkata)  
**Status:** Connected and schema verified locally. No remote Git push was made during the initial Neon integration verification; see later owner-reported repository history/deployment updates below and in M11.

## What was configured

- Created `apps/api/.env` with the `agentseal_runtime` connection details. The file is matched by `.gitignore` and is not tracked. It also contains a local `DATABASE_HOSTADDR` fallback; no credential is recorded in this report or evidence.
- Created a separate `agentseal_runtime` login. Verified it is not superuser, cannot create databases or roles, cannot bypass RLS, and cannot read or mutate migration metadata. It has only AgentSeal schema access needed by the API. The migration-owner URL is kept separately in ignored `apps/api/.env.migrations`.
- Verified the API's Node environment-file loader sees a PostgreSQL URL configured for `sslmode=require` and `channel_binding=require`.
- Applied the project's checksummed migrations using `pnpm db:migrate` from `apps/api`.

## Verification

- The API PostgreSQL driver connected to Neon successfully over TLS.
- The server reported PostgreSQL 18.7.
- All five migration rows were present and matched the current migration filenames: `001_m01.sql`, `002_membership_roles.sql`, `003_project_snapshots.sql`, `004_immutable_snapshots.sql`, and `005_billing_ledger.sql`.
- The initial-owner setup created one tenant and one user with one owner membership. No project, wallet deposit, or other customer data was seeded.
- The API runtime role performed a real login, `/v1/auth/me` owner-role verification, and logout against Neon. The session was confirmed revoked.
- `git check-ignore` confirmed `.env`, `.env.migrations`, and the encrypted owner password file are ignored by Git. No credentials appear in tracked files or evidence.

## DNS note

The machine's system DNS could not resolve the Neon pooler hostname. Google DNS-over-HTTPS returned its A records, and `DATABASE_HOSTADDR` was set in the ignored local env file as a workaround. The API TLS configuration continues to verify the original Neon hostname. This address override is environment-specific and may need updating if Neon changes endpoint addresses or normal DNS becomes available.

Evidence logs and SHA-256 checksums are in `evidence/NEON/`. Neon usage charges are not available from PostgreSQL and were not estimated here.

## Initial owner setup

The development fixture intentionally refuses remote hosts. A dedicated one-time Neon bootstrap preflight passed while Neon was empty. It then created the configured owner and workspace atomically using the runtime role and the app's scrypt password hashing. The operation refuses to run if any tenant or user already exists.

A cryptographically random password is encrypted with Windows DPAPI in ignored `apps/api/.env.owner-password`, bound to the current Windows user. The initial password was pasted into chat; it was rotated immediately, existing sessions were revoked, and the new password was verified with a successful login/logout. The current password is absent from chat, Git, and evidence. From the repository root, `evidence/NEON/copy-owner-password.ps1` copies it to the clipboard for local sign-in; clear the clipboard after pasting. Remove the encrypted file after saving the password in a password manager.

Future schema changes must use the migration-owner environment, for example from `apps/api`: `node --env-file=.env.migrations --import tsx src/migrate-cli.ts`. The runtime `.env` role intentionally lacks DDL and migration-metadata privileges.

## Owner-reported migration update — 2026-12-04

The owner reports that migrations `006_audit_chain.sql`, `007_evidence_commitments.sql`, and `008_audit_reports.sql` were applied, and that migration rows `001`–`008` were verified in `agentseal.schema_migrations`. The owner also reports that `agentseal_runtime` has read access to `task_runs`, `evidence_sessions`, `evidence_commitments`, and `audit_reports`. These updates were not independently queried in this session; no Neon connection or `.env*` content was accessed. The earlier verification in this report covers migrations `001`–`005` only.
