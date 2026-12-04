# AgentSeal development progress

Updated: 2026-12-04 (Asia/Kolkata)

Repository: `D:\Agent_market_Ethglobal`

Branch: `main` (local only; no remote configured)

## Milestones

| Milestone | Status | Evidence / blocker |
|---|---|---|
| M00 — Baseline, tooling and feasibility | COMPLETED | OpenCode CLI v2.4.3 completed and independently verified the synthetic coding task on the authorized disposable GCP VM. Evidence, hashes, cleanup and cost limits are in [M00 report](reports/M00.md). GitHub CI remains unverified. |
| M01 — Core backend, auth and state contracts | COMPLETED | Fastify/TypeScript API, PostgreSQL migrations, multi-role memberships, tenant-scoped auth, immutable prompts, audit/outbox, idempotency, and CAS state changes. Twelve tests pass against isolated local PostgreSQL; M00 regression probes, lint, typecheck and build pass. Neon PostgreSQL 18.7 migrations 001 and 002 applied and verified; no tenant data seeded there. See [M01 report](reports/M01.md). |
| M02 — Design system and organization shell | COMPLETED | Responsive accessible dashboard, tenant auth proxy, tenant-scoped Projects, M02-T01–T11 and fresh Windows clean-checkout install/tests/lint/typecheck/build verified. Migration checksum CRLF portability fix committed locally. GitHub CI remains unverified. See [M02 report](reports/M02.md). |
| M03 — Project connector and immutable snapshots | COMPLETED | M03-T01–T07, real CLI/API/local PostgreSQL round-trip, Projects UI, regression/lint/typecheck/build and evidence integrity verified locally. See [M03 report](reports/M03.md). |
| M04 — Usage credits and task admission | COMPLETED | Integer ledger, atomic/idempotent reservations and settlements, tenant-scoped wallet and task admission, and responsive wallet UI. RED/GREEN evidence plus 36 unit/integration, 14 UI and 4 authenticated proxy tests; lint, typecheck, production build and local CI failure probe pass. Deposit provider verifier remains intentionally unconfigured until M08; real deposits fail closed. See [M04 report](reports/M04.md). |
| M05 — Cloud runner and website workspace | BLOCKED | Run `650a5a97f0be` captured 221,889 audit bytes but Windows SSH returned `ausearch` exit `3221225477`; the runner failed closed before artifact/verifier completion. A test-first local fix now transfers the raw audit file and exit status via SCP; suite/lint/typecheck/build pass. Needs a fresh live run. See [M05 report](reports/M05.md). |
| M06 — Independent recorder, protected evidence and HCS | PARTIAL | Run `adf30831b8f5` captured 160 events (`lost=0`), retained encrypted evidence, and verified topic `0.0.11717278` sequence `4` against its stored Merkle root. Run `650a5a97f0be` failed before ingest/commitment due the Windows SSH output status; the new SCP path is locally tested but awaits live verification. See [M06 report](reports/M06.md). |
| M07 — Observer audit, approval and local pull | PARTIAL | Local fail-closed OpenAI-compatible observer adapter and API contract; missing/invalid model response blocks. Signed release/export, encrypted patch retrieval, CLI staged/apply/ack and conflict/symlink checks pass. Six-width UI+axe+keyboard checks pass. No provider call, frozen-diff model review, discard/remediation flow, hostile-code VM, or live dashboard→VM E2E; M05/M06 gates remain. See [M07 report](reports/M07.md). |
| M08 — Hedera payment and native profitability | PARTIAL | Configurable Mirror Node HTS receipt verifier, owner-only idempotent credit route, and Testnet receipt-only wallet form; local API/UI checks and six-width axe/screenshots pass. No live receipt/payment, dedicated native signer, HBAR resource purchase, economic HCS commitment, or actual cost reconciliation. See [M08 report](reports/M08.md). |
| M09 — ENS identity and observer discovery | PARTIAL | Read-only Sepolia lookup of `agentseal.eth` matches the configured address but only legacy endpoint/payment records exist; required draft ENSIP-26/28/31 keys are missing and ENSIP-25 lacks registry/id inputs. UI now shows exact key/value gaps; six-width axe/screenshots and local checks pass. No registration, hire/payment flow, or verified public endpoint. See [M09 report](reports/M09.md). |
| M10 — Restricted operating economy | PARTIAL | Local spend/quote validation and capital/revenue classification tests. No Uniswap quote, signer, swap, or provider payment. See [M10 report](reports/M10.md). |
| M11 — Final QA, deployment and demo | PARTIAL | Current tree: 136 tests (134 passed, 2 live-only skips), lint/secret scan, typecheck, build passed; 24 browser tests and 4 authenticated UI tests pass after correcting stale M04 Add funds assertions. M05–M10 live/integration blockers and public release gates remain. See [M11 report](reports/M11.md).

## Current scope and implementation

- The owner authorized building through the full milestone plan, locally, without GitHub. This work is progressing in milestone order.
- The coding-agent smoke test remains the completed M00 OpenCode free-model path; it is not part of M01.
- `apps/api` now supports Neon-compatible `DATABASE_URL` connections with verified TLS. A temporary `DATABASE_HOSTADDR` override is available for DNS-restricted environments while certificate verification continues to use the URL hostname.
- Neon already contained a provider-managed `neon_auth` schema. M01 added only AgentSeal's separate `agentseal` schema and migration checksums; its tenant table count was verified as zero. The database is retained for project use and was not deleted.
- The isolated local PostgreSQL 18 cluster at port 55432 backs M01 integration tests and the guarded local owner fixture. Its shutdown is recorded in the M01 report.
- No GCP VM or other GCP resources were created during M01. Neon billing data was not available through SQL, so actual Neon charges cannot be verified here.
- No GitHub remote or push is configured. GitHub Actions/CI remains explicitly unverified.
- M02 UI uses API-backed organization/project data, HttpOnly session and tenant cookies, and clearly labeled unavailable states for task/audit/credit services not implemented yet. Authenticated browser integration tests use the isolated local PostgreSQL database only; Neon was not contacted in M02.
- The dashboard and UI test stack are pinned in `apps/dashboard/package.json`. Screenshots, RED/GREEN output, and local auth integration evidence are under `.agentseal/evidence/M02/`.
- M03 adds the local `agentseal` CLI and encrypted immutable snapshots with project-scoped pairing/sync tokens. API integration and CLI E2E use only the disposable local PostgreSQL test database. The API supports the ignored `apps/api/.env` file via Node's native env-file option; no Neon URI was placed in the workspace. `.agentseal/evidence/M03/` captures red/green runs, final regressions, local database cleanup, and Projects screenshots.
- M03 used no GCP or Neon resources; cloud spend was $0. The completed M00 GCP coding-agent smoke result, cost, cleanup and evidence are recorded in `.agentseal/reports/M00.md` and `.agentseal/evidence/M00/`. No GitHub CI is claimed as verified.
- M04 adds an append-only integer-cent wallet ledger, atomic task admission reservations, idempotent closeout, daily limits, authenticated Wallet views, and verified UI screenshots. M04 acceptance tests use only the isolated local PostgreSQL database; no Neon or GCP resources were touched. Actual deposits remain fail-closed until M08 supplies a provider verifier. GitHub CI remains unverified.
- Post-M04 Neon setup: API `.env` uses the non-admin `agentseal_runtime` role and is ignored by Git; the owner URL is isolated in ignored `.env.migrations` for schema changes. Neon PostgreSQL 18.7 is connected, migrations 001–005 verified, and the API login/logout path was verified. One initial owner and workspace now exist. After the initial password was pasted into chat, it was rotated, sessions revoked, and a fresh login verified; the current password is DPAPI-encrypted in an ignored local file. Details and checksums are in [Neon integration report](reports/neon-integration.md).

## Local implementation continuation

- M07 now includes Ed25519-signed release records, encrypted patch artifacts, validated API export, staged local apply and exact pull acknowledgement. New CLI behavior and server key configuration are local only; no cloud/database provider was contacted during this continuation. Test evidence and current limitations are in `reports/M07.md` and `.agentseal/evidence/M07/`.

## Next action

M05 and M06 remain **BLOCKED/PARTIAL** pending the already-recorded clean live dashboard harness exit; the `6156706cf9f2` run passed real task, sandbox, timeout, capture, encrypted retention and HCS sequence 3 checks, but the harness exited 1 on generated `__pycache__` before its final assertions. The local bytecode-exclusion fix and later SCP audit-file-transfer/task-deadline fixes pass local tests; the last two changes are not live-verified. The current owner instruction explicitly prohibits further GCP VM use, so no cloud rerun is planned. Locally, M07–M11 continuation is authorized in order; retain these statuses until their actual gates pass. Latest local checks in this continuation: `pnpm test` 131 passed/0 failed/2 live-only skipped; lint/secret scan, typecheck, and build pass. Evidence: `.agentseal/evidence/M05/live-run/6156706cf9f2/`, `.agentseal/evidence/M05/live-run/650a5a97f0be/`, `.agentseal/evidence/M05/audit-file-transfer-20261204/`, and `.agentseal/evidence/M05/live-runtime-deadline-20261204/`.
