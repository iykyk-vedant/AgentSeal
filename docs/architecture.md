# AgentSeal implementation architecture

**Status:** approved implementation direction, not an implementation or validation claim. The PRD remains the product and security authority. This file records the technology baseline and module boundaries; unverified options stay labeled proposed.

## Architecture principles

- TypeScript-first pnpm monorepo with explicit package boundaries and few deployable applications.
- Website prompts are the primary task-submission path. The local CLI connects projects and transfers immutable snapshots; it does not install or run coding agents on developer laptops.
- PostgreSQL is authoritative for tenants, task state, audit records, and credits. Redis may support queues and ephemeral coordination, but is never authoritative for balances or approvals.
- Trusted API, scheduler, supervisor, recorder, observer, signer, and independent test runner stay outside the coding-agent sandbox. Agent output and repository content are untrusted.
- Verify each live integration for its exact network, service, permissions, cost, and availability before describing it as working.

## Technology baseline

| Area | Baseline | Status and boundary |
|---|---|---|
| Dashboard | Next.js, React, TypeScript, Tailwind CSS | Planned. Follow `docs/UI.md`; selection does not imply implementation. |
| UI components and icons | shadcn/ui where appropriate; Lucide React only | Planned. Preserve the UI accessibility and interaction contracts. |
| Charts and typography | Recharts for real data only; Inter with a licensed local asset and system fallback | Planned. No fabricated metrics or runtime font downloads. |
| API | Node.js, Fastify 5, TypeScript, Zod 4 | M01 implements authenticated REST for login/session, projects and tasks with bounded validation, safe error envelopes, tenant-scoped queries and no arbitrary shell endpoint. |
| Database and queues | PostgreSQL authoritative store; Neon-compatible TLS connection via `DATABASE_URL`; Redis deferred | M01 implements versioned SQL migration in the `agentseal` schema, server-side memberships/sessions, immutable task intent, transactional audit/outbox writes, idempotency and compare-and-set state changes. M03 adds hashed short-lived project pairing, project-scoped sync tokens and immutable snapshot metadata. Local acceptance tests use dedicated loopback PostgreSQL databases. |
| Local CLI | Node.js, TypeScript, HTTPS, filesystem walker | M03 implements `agentseal login`, `connect`, `push`, and `status`. It creates an explicit bounded manifest, excludes credential files, rejects escaping symlinks, and leaves local originals unchanged. M07 pull remains unfinished; policy path/conflict planning exists but no signed patch export or apply command is wired. |
| Cloud execution | GCP, Compute Engine, Ubuntu 24.04 LTS, Docker, Linux cgroups | Planned runner. Jobs require non-root execution, resource limits, restricted egress, no host mounts/socket/keys, and bounded process supervision. |
| Recording | Linux Audit (`auditd`) first; eBPF as a later expansion | Planned. Coverage, drops, and limitations are explicit. Recorder runs outside the agent container and fails closed when required capture is unavailable. |
| Evidence | SHA-256, Ed25519 signatures, chained sequence, Merkle batches, encrypted S3-compatible retention | Planned. M03 snapshots use a local AES-256-GCM encrypted file store for development and integration only; this is not a replicated production object store. Raw evidence stays off-chain and access-controlled. HCS commits opaque integrity metadata only. |
| Coding agent adapter | Provider-specific CLI adapter | MVP supports one genuinely working agent. OpenCode CLI v2.4.3 is the current smoke-test candidate; its M00 task ran successfully with an OpenCode free model and is documented in the M00 report. Claude Code, Gemini CLI, and FreePi remain unsupported until separately tested. |
| Observer and audit | Deterministic rules plus a structured LLM analysis adapter | Provider not selected. Observer receives least-necessary redacted evidence and cannot execute privileged tools, sign, or approve. |
| Hedera | Hiero JavaScript SDK, HCS, Mirror Node; HTS receipt verifier | Local verifier for configured testnet/mainnet HTS token receipts; no native customer transaction, external resource purchase, or restricted signer is verified. HCS submission is implemented but live-unverified. |
| ENS | ENSv2-ready Viem, Universal Resolver, address and text records | Local dynamic mainnet/Sepolia resolver plus API route. No AgentSeal name/records or live service endpoint is registered or verified. |
| Uniswap | Trading API, Viem, restricted EVM operating wallet | Only local pre-authorization policy checks exist. There is no quote, signer, swap, provider-payment, or receipt integration yet. Conversion remains distinct from payment for arbitrary cloud services; x402 support is not assumed. |
| Testing | pnpm; Node built-in test runner with `tsx` for M00/M01; Playwright and axe for browser/accessibility | M01 tests exercise the TypeScript API against real local PostgreSQL. Browser coverage starts with M02. Existing tests remain authoritative; no assertion was weakened to obtain a pass. |
| Quality and CI | ESLint, Prettier, and local CI commands | GitHub Actions is dormant while the owner’s no-GitHub instruction applies. Do not add a remote or push without new authorization. |

## Monorepo layout

```text
apps/
  dashboard/       Next.js web application
  api/             Fastify HTTP API
packages/
  cli/              local project synchronization CLI
  protocol/         versioned API, event, and release schemas
  policy/           deterministic policy rules
  billing/          integer ledger and reservation/settlement logic
  hedera/           Hedera receipts and HCS integration
  ens/              ENS identity and record resolution
  uniswap/          supported-chain quotes and restricted conversion
services/
  supervisor/       trusted scheduling, VM lifecycle, process control
  recorder/         independent host-side event capture and export
  observer/         read-only rules and model-based audit
  signer/           isolated policy-constrained signing
infra/              reproducible cloud and local development configuration
tests/              unit, integration, browser, security, and opt-in live tests
.agentseal/         progress, reports, and sanitized evidence
```

Create packages only when a milestone needs them. Keep contracts in `packages/protocol`; do not create deployable microservices solely to fill this directory tree. The layout is a plan, not evidence that a component exists.

## Trust boundaries and key constraints

1. The browser submits an immutable original prompt and bounded scope to the API. The API records intent and policy before queueing.
2. The trusted supervisor copies an approved snapshot into a disposable job workspace. The agent runs non-root with bounded CPU, memory, process count, disk, timeout, and scoped egress. It cannot access host sockets, signing keys, production credentials, recorder state, or other tenants.
3. The recorder observes independently and exports signed evidence outside the agent’s control. Event gaps, export failures, or required observer failures stop release and mark evidence incomplete.
4. The independent test runner uses trusted assertions in a separate context. Agent-modified tests alone cannot establish success.
5. The observer treats logs and source as untrusted data. Prompt injection cannot authorize shell access, policy changes, signing, or approval.
6. Human approval binds an authorized reviewer to the exact task, baseline, patch, report, policy version, and digest. A score never auto-approves.
7. The CLI verifies signature, digest, baseline, path safety, and conflicts before staging a patch. It never pushes, merges, or force-overwrites.
8. Blockchain writes contain opaque commitments only. Prompts, source, secrets, raw payment details, and private evidence stay off-chain.

## Deferred decisions

The observer LLM provider, storage vendor, production queue configuration, cross-chain settlement route, live resource provider, and deployment topology remain undecided. Resolve each in the milestone that needs it using current primary documentation and evidence. Proposed choices are not live-availability claims.
