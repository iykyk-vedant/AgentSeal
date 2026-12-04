# AgentSeal

AgentSeal is a TypeScript-first secure coding workspace prototype. It separates customer project snapshots from remote agent execution, records task runs, and gates approval on audit and evidence state. Local tests use synthetic fixtures; they do not establish that the cloud runner, host recorder, chain payments, ENS name, or swap flow is production-ready.

## Local development

Requirements: Node.js 22.18.x, pnpm 10.33.0, and PostgreSQL 18. The integration suite is restricted to a dedicated loopback database named `agentseal_m05_test` at port 55432 unless `TEST_DATABASE_URL` points to another dedicated loopback test database.

```powershell
pnpm install --frozen-lockfile
pnpm test
pnpm test:ui
pnpm lint
pnpm typecheck
pnpm build
```

Start the API from `apps/api` with a local ignored `.env`; see `.env.example`. The development fixture command provisions an owner only for a disposable local database. The API binds to `127.0.0.1` by default. Never point test helpers at Neon or production data.

After an approved audit, the local CLI supports `agentseal pull --task <task-id>`, `agentseal apply --task <task-id>`, and the acknowledgement retry `agentseal ack --task <task-id> --digest <release-digest>`. Release signing must be configured with a protected Ed25519 private key in `AGENTSEAL_RELEASE_SIGNING_KEY`; the CLI must be given the separately pinned public key through `AGENTSEAL_RELEASE_PUBLIC_KEY`. Without signing and encrypted snapshot storage configured, releases fail closed. Never commit either key.

The dashboard runs with `pnpm --filter @agentseal/dashboard dev`. The local CLI is built with `pnpm --filter @agentseal/cli build`; its supported project transfer commands are documented in `packages/cli/README.md`.

## Current modules

- `apps/api`: tenant-authenticated API, local PostgreSQL migrations, project snapshots, task runner contracts, billing and evidence/audit routes.
- `apps/dashboard`: Next.js light-theme workspace, projects, wallet, and evidence views.
- `packages/cli`: local project snapshot/push workflow.
- `packages/billing`: integer credit ledger and task reservations.
- `packages/policy`: audit/release verification, pull path planning, and restricted spend policies.
- `packages/hedera`: configurable Mirror Node receipt verification for a configured stable token.
- `packages/ens`: dynamic mainnet/Sepolia observer record resolution.
- `services/recorder`: signed evidence chain, encrypted local vault, Linux Audit parsing, HCS adapter.

## Verification status

See `.agentseal/progress.md` and `.agentseal/reports/` for exact results. Current local tests include mocks and fixture databases. The most recent full local run is recorded in the M07/M10 evidence folders as work advances. Two earlier opt-in gates remain skipped: the real M05 GCP coding-agent run and a real M06 HCS commitment. M07 signed release export and CLI pull are unfinished. M08 external customer/native purchase, M09 actual name/records, and M10 actual Uniswap/provider execution are not verified. No public demo, GitHub CI result, or sponsor qualification is claimed.

## Security boundaries

- Never place account passwords, API keys, signing keys, database owner strings, or cloud credentials in source, evidence, browser code, or Git.
- Production task execution stays disabled unless the configured trusted recorder is ready.
- A task approval requires a latest stored audit, complete recorder evidence, verified commitment, all mandatory checks passing, and exact report/artifact digests acknowledged by a human reviewer.
- Public chain payloads must contain opaque commitments only. Private code, paths, prompts, and credentials remain off-chain.
- Local tests cannot replace a real isolated GCP run, independent host capture, HCS receipt verification, external payment, ENS ownership proof, or real swap.

## Local-only repository policy

The project is kept local. No remote is required, no push was performed, and GitHub CI remains unverified. Any local baseline commit must be reviewed for secrets and user changes before creation.
