# AgentSeal development progress

Updated: 2026-12-05 (Asia/Kolkata)

Repository: `D:\Agent_market_Ethglobal`

The owner-retained safety ref `backup-pre-128-rebuild` points to `169e9d6` and is not part of `origin/main`. Current branch/remote synchronization is reported from the final Git verification for this update.

## Milestones

| Milestone | Status | Evidence / blocker |
|---|---|---|
| M00 — Baseline, tooling and feasibility | COMPLETED | OpenCode CLI v2.4.3 completed and independently verified the synthetic coding task on the authorized disposable GCP VM. Evidence, hashes, cleanup and cost limits are in [M00 report](reports/M00.md). GitHub CI remains unverified. |
| M01 — Core backend, auth and state contracts | COMPLETED | Fastify/TypeScript API, PostgreSQL migrations, multi-role memberships, tenant-scoped auth, immutable prompts, audit/outbox, idempotency, and CAS state changes. Twelve tests pass against isolated local PostgreSQL; M00 regression probes, lint, typecheck and build pass. Migrations 001–005 were previously verified; the owner now reports migrations 001–008 verified in Neon and runtime read access to the newer tables (not independently queried in this update). See [M01 report](reports/M01.md). |
| M02 — Design system and organization shell | COMPLETED | Responsive accessible dashboard, tenant auth proxy, tenant-scoped Projects, M02-T01–T11 and fresh Windows clean-checkout install/tests/lint/typecheck/build verified. Migration checksum CRLF portability fix committed locally. GitHub CI remains unverified. See [M02 report](reports/M02.md). |
| M03 — Project connector and immutable snapshots | COMPLETED | M03-T01–T07, real CLI/API/local PostgreSQL round-trip, Projects UI, regression/lint/typecheck/build and evidence integrity verified locally. See [M03 report](reports/M03.md). |
| M04 — Usage credits and task admission | COMPLETED | Integer ledger, atomic/idempotent reservations and settlements, tenant-scoped wallet and task admission, and responsive wallet UI. RED/GREEN evidence plus 36 unit/integration, 14 UI and 4 authenticated proxy tests; lint, typecheck, production build and local CI failure probe pass. Deposit provider verifier remains intentionally unconfigured until M08; real deposits fail closed. See [M04 report](reports/M04.md). |
| M05 — Cloud runner and website workspace | BLOCKED | Run `650a5a97f0be` captured 221,889 audit bytes but Windows SSH returned `ausearch` exit `3221225477`; the runner failed closed before artifact/verifier completion. A test-first local fix now transfers the raw audit file and exit status via SCP; suite/lint/typecheck/build pass. Needs a fresh live run. See [M05 report](reports/M05.md). |
| M06 — Independent recorder, protected evidence and HCS | PARTIAL | Evidence Vault now displays readable actions and process/outcome/fingerprint details from signature-verified retained events; paths, source, and arguments remain private. Local API/browser checks pass. Live M05/M06 gates remain; see [M06 report](reports/M06.md). |
| M07 — Observer audit, approval and local pull | PARTIAL | Local fail-closed observer adapter, signed release/export, encrypted patch retrieval, CLI staged/apply/ack, and conflict/symlink checks pass. Added a local hostile-fixture sandbox-boundary test; the hostile code was not executed inside a VM. No live dashboard→VM E2E; M05/M06 gates remain. See [M07 report](reports/M07.md). |
| M08 — Hedera payment and native profitability | PARTIAL | Added admin economics UI/API, migration, and Hiero signer/HCS/delivery/reconciliation contracts. Local payer, amount-bound, pending-capital, operator/tenant, purchase-fixture, and accounting tests pass; full suite is 151 passed, 0 failed, 2 live-only skipped. No external deposit, actual resource purchase/delivery, native transfer, or finance HCS transaction is verified. Live purchase remains disabled in the server and requires durable pre-broadcast idempotency plus real payer/provider details and an approved spend cap. See [M08 report](reports/M08.md). |
| M09 — ENS identity and observer discovery | PARTIAL | Tenant hire storage and ENSIP-28/ENSv2 checks remain. ENSIP-31 hire validation now resolves EVM receiver addresses by ENSIP-11 chain coin type and rejects a default-chain receiver for another chain; local API tests pass. Live ENS records, receiver, delegated denial, and hire/payment remain unverified; no transaction was sent. See [M09 report](reports/M09.md). |
| M10 — Restricted operating economy | PARTIAL | Migrations 013–014 persist quotes, swaps, provider payments, capital, earned allocations, bridges, and tenant-scoped pre-broadcast idempotency. Added an operator conversion-history page. Neon migrations 009–014 and runtime grants verified; local API/UI tests pass. Provider verifier is absent and live quote/swap/payout/bridge remain unverified; no transaction was sent. See [M10 report](reports/M10.md). |
| M11 — Final QA, deployment and demo | PARTIAL | Prior local release checks: 171 tests (169 passed, 0 failed, 2 live-only skipped), 30 browser tests, lint/secret scan, typecheck, and production build. On 2026-12-05 the new dashboard-shell regression passed across 10 authenticated routes; lint/secret scan, typecheck, and production build also passed. This was not a full UI or release rerun. Hosted CI verification, Vercel deployment, reviewer signoff, demo, and live M05–M10 gates remain pending. See [M11 report](reports/M11.md). |

## Current scope and implementation

- The owner authorized building through the full milestone plan, locally, without GitHub. This work is progressing in milestone order.
- The coding-agent smoke test remains the completed M00 OpenCode free-model path; it is not part of M01.
- `apps/api` now supports Neon-compatible `DATABASE_URL` connections with verified TLS. A temporary `DATABASE_HOSTADDR` override is available for DNS-restricted environments while certificate verification continues to use the URL hostname.
- Neon already contained a provider-managed `neon_auth` schema. M01 added only AgentSeal's separate `agentseal` schema and migration checksums; its tenant table count was verified as zero. The database is retained for project use and was not deleted.
- The isolated local PostgreSQL 18 cluster at port 55432 backs M01 integration tests and the guarded local owner fixture. Its shutdown is recorded in the M01 report.
- No GCP VM or other GCP resources were created during M01. Neon billing data was not available through SQL, so actual Neon charges cannot be verified here.
- `origin` is configured to the AgentSeal GitHub repository. The owner reports the 128-commit rebuilt history and subsequent Render deployment commit were pushed; this update did not push. GitHub Actions/CI remains explicitly unverified.
- M02 UI uses API-backed organization/project data, HttpOnly session and tenant cookies, and clearly labeled unavailable states for task/audit/credit services not implemented yet. Authenticated browser integration tests use the isolated local PostgreSQL database only; Neon was not contacted in M02.
- The dashboard and UI test stack are pinned in `apps/dashboard/package.json`. Screenshots, RED/GREEN output, and local auth integration evidence are under `.agentseal/evidence/M02/`.
- M03 adds the local `agentseal` CLI and encrypted immutable snapshots with project-scoped pairing/sync tokens. API integration and CLI E2E use only the disposable local PostgreSQL test database. The API supports the ignored `apps/api/.env` file via Node's native env-file option; no Neon URI was placed in the workspace. `.agentseal/evidence/M03/` captures red/green runs, final regressions, local database cleanup, and Projects screenshots.
- M03 used no GCP or Neon resources; cloud spend was $0. The completed M00 GCP coding-agent smoke result, cost, cleanup and evidence are recorded in `.agentseal/reports/M00.md` and `.agentseal/evidence/M00/`. No GitHub CI is claimed as verified.
- M04 adds an append-only integer-cent wallet ledger, atomic task admission reservations, idempotent closeout, daily limits, authenticated Wallet views, and verified UI screenshots. M04 acceptance tests use only the isolated local PostgreSQL database; no Neon or GCP resources were touched. Actual deposits remain fail-closed until M08 supplies a provider verifier. GitHub CI remains unverified.
- Post-M04 Neon setup: API `.env` uses the non-admin `agentseal_runtime` role and is ignored by Git; the owner URL is isolated in ignored `.env.migrations` for schema changes. Neon PostgreSQL 18.7 is connected, and migrations 001–005 plus API login/logout were previously verified. The owner reports migrations 006–008 applied and runtime read access to `task_runs`, `evidence_sessions`, `evidence_commitments`, and `audit_reports`; this new migration/grant state was not independently queried here. Details and checksums are in [Neon integration report](reports/neon-integration.md).

## Local implementation continuation

- M07 now includes Ed25519-signed release records, encrypted patch artifacts, validated API export, staged local apply and exact pull acknowledgement. New CLI behavior and server key configuration are local only; no cloud/database provider was contacted during this continuation. Test evidence and current limitations are in `reports/M07.md` and `.agentseal/evidence/M07/`.

## Next action

M05 and M06 remain **BLOCKED/PARTIAL** pending the already-recorded clean live dashboard harness exit; the `6156706cf9f2` run passed real task, sandbox, timeout, capture, encrypted retention and HCS sequence 3 checks, but the harness exited 1 on generated `__pycache__` before its final assertions. The local bytecode-exclusion fix and later SCP audit-file-transfer/task-deadline fixes pass local tests; the last two changes are not live-verified. The current owner instruction explicitly prohibits further GCP VM use, so no cloud rerun is planned. Locally, M07–M11 continuation is authorized in order; retain these statuses until their actual gates pass. Latest local checks in this continuation: `pnpm test` 131 passed/0 failed/2 live-only skipped; lint/secret scan, typecheck, and build pass. Evidence: `.agentseal/evidence/M05/live-run/6156706cf9f2/`, `.agentseal/evidence/M05/live-run/650a5a97f0be/`, `.agentseal/evidence/M05/audit-file-transfer-20261204/`, and `.agentseal/evidence/M05/live-runtime-deadline-20261204/`.

## 2026-12-05 local verification continuation

This continuation updates the M07, M09, M10, and M11 rows above. Latest full results: `pnpm test` **169 passed, 0 failed, 2 live-only skipped**; `pnpm test:ui` **30 passed**; `pnpm lint` (including secret scan), `pnpm typecheck`, and `pnpm build` passed. Neon migration ledger includes 009–014; runtime table privileges and Node TLS/certificate authorization were verified without printing credentials. No GCP VM or chain transaction was run. M07, M09, M10, and M11 remain partial because required real VM, ENS, sponsor transaction/delivery, deployment, hosted CI, demo, and reviewer gates are not all met. See the linked reports for boundaries and details.

## M08–M11 closeout audit — 2026-12-05 (supersedes earlier current-gate summaries above)

| Milestone | Status | Latest verified result and remaining gate |
| --- | --- | --- |
| M05 | BLOCKED | No GCP VM started, as instructed. Prior live task harness is not a clean exit-0 gate; cannot sign off. |
| M06 | PARTIAL | Hedera topic sequence 6 exists, but this pass did not decode/compare its payload to the stored batch root. |
| M07 | PARTIAL | Local implementation/regressions pass; live dashboard-to-VM and hostile-code containment remain unverified. |
| M08 | PARTIAL | Runtime signer/HCS wiring, durable SQL reservation, and fail-closed provider delivery verification implemented and locally tested. No live native HBAR purchase or finance HCS; migration 015 not applied to Neon. |
| M09 | PARTIAL | Public lookup reports ENSIP-26/28/31 present, but overall `verified=false` due to missing ENSIP-25 registry inputs. Hire endpoint returned 401; no hire/payment/write. |
| M10 | PARTIAL | Provider verifier and existing durable history/swap code pass local tests. No authorized live quote/swap or provider payout was executed. |
| M11 | PARTIAL | Local lint/secret scan, typecheck, build, unit/integration and UI suites pass; Render/Vercel health return 200. Hosted CI and reviewer gates remain unverified. |

Latest current-tree local verification: `pnpm lint` (secret scan passed), `pnpm typecheck`, `pnpm build`, `pnpm test` (179 total: 177 passed, 0 failed, 2 live-only skipped), `pnpm test:ui` (31 passed). Live public reads confirmed the supplied Hedera HTS transaction is successful and topic sequence 6 exists; neither proves an operating HBAR purchase or financial HCS. The user-provided ENS transaction receipt could not be confirmed with the public RPCs queried. No GCP VM or paid chain transaction was run. Direct Neon use/migration is withheld until the previously disclosed database credential exposure is remediated and access is safe. See M05–M11 reports for evidence and boundaries.
