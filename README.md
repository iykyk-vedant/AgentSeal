# AgentSeal

<p align="center">
  <img src="apps/dashboard/public/agentseal-logo.png" width="132" alt="AgentSeal shield logo" />
</p>

<p align="center"><strong>A review-first workspace for AI-assisted code changes.</strong></p>

AgentSeal is a TypeScript monorepo for securely submitting coding tasks, collecting independent execution evidence, and reviewing changes before release. The dashboard and API are under active development.

> **Project status:** Prototype. The local application and automated checks are available, but required live cloud, evidence, payment, identity, and release gates are not all verified. Do not use this repository as a production security or financial service.

## What’s included

- **Dashboard and API** — Next.js interface and Fastify service with tenant-scoped access and PostgreSQL-backed task data.
- **Project connector** — CLI for creating and uploading bounded, immutable project snapshots.
- **Task and release controls** — Credit reservations, evidence and audit workflows, and signed patch delivery with safe local apply checks.
- **Integration packages** — Hedera receipt/HCS adapters, ENS record resolution, and restricted spend policy checks.

These components have different levels of verification. See [milestone progress](.agentseal/progress.md) and the [milestone reports](.agentseal/reports/) for tested behavior, live evidence, and open gates.

## Repository layout

| Path | Purpose |
| --- | --- |
| `apps/dashboard` | Next.js web application |
| `apps/api` | Fastify API and database migrations |
| `packages/cli` | Local project connector |
| `packages/billing` | Credit ledger and reservations |
| `packages/policy` | Audit, release, and spend policy checks |
| `packages/hedera`, `packages/ens` | Hedera and ENS integrations |
| `services/recorder` | Evidence recording and verification |
| `tests` | Unit, integration, browser, and opt-in live tests |
| `.agentseal` | Milestone reports and verification evidence |

## Requirements

- Node.js **22.18.x**
- pnpm **10.33.0**
- PostgreSQL **18** for integration tests

## Local development

Install the locked dependencies:

```powershell
pnpm install --frozen-lockfile
```

The integration suite uses dedicated loopback databases on port `55432`. Set `TEST_DATABASE_ADMIN_URL` to a local PostgreSQL maintenance database at `127.0.0.1:55432/postgres`, then prepare the isolated test databases and run the checks:

```powershell
pnpm db:test:prepare
pnpm test
pnpm test:ui
pnpm lint
pnpm typecheck
pnpm build
```

To run the API or dashboard locally, configure `apps/api/.env` from [`apps/api/.env.example`](apps/api/.env.example) and follow the [API setup notes](apps/api/README.md). Run each service in its own terminal:

```powershell
pnpm --filter @agentseal/api dev
pnpm --filter @agentseal/dashboard dev
```

Never point test helpers at Neon or production data. Keep `.env` files, database URLs, signing keys, and cloud credentials out of Git.

## Security model

- Agent and repository output are treated as untrusted input.
- Task approval is a human decision bound to the reviewed artifact and its evidence.
- Evidence gaps or failed mandatory checks must block release.
- Source code, prompts, credentials, and private evidence must stay off public chains.
- Local tests and mocks do not substitute for live cloud, recorder, chain, identity, or payment verification.

Read the [product requirements](docs/PRD.md) and [architecture](docs/architecture.md) before changing security-sensitive behavior.

## License and contribution

This repository is private and has no public contribution or license terms. Follow [`agent.md`](agent.md) and the repository guidance before making changes.
