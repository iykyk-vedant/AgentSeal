# AgentSeal API — M01

The API is a Fastify 5 / TypeScript service. PostgreSQL is authoritative. AgentSeal owns the `agentseal` schema, separate from any provider-managed schemas. The service has no shell or coding-agent execution endpoint.

## Database

Set `DATABASE_URL` from a secret manager or a local environment file. Remote PostgreSQL URLs must include `sslmode=require` (or a stricter mode); the client verifies the server certificate and enables SCRAM channel binding when `channel_binding=require` is present. Never commit a real connection URL.

```powershell
$env:DATABASE_URL = 'postgresql://postgres@127.0.0.1:55432/agentseal_m01_test'
pnpm --filter @agentseal/api db:migrate
```

`DATABASE_HOSTADDR` is an optional IPv4/IPv6 override for restricted DNS environments. The URL hostname is still used as the TLS server name and certificate identity. Prefer ordinary DNS where it works; do not treat a pinned IP as a durable endpoint. Migrations are serialized with a PostgreSQL advisory lock and record SHA-256 checksums in `agentseal.schema_migrations`; editing an applied migration is rejected.

For an isolated local owner fixture, use only `agentseal_m01_test` on loopback. Provide `AGENTSEAL_DEV_EMAIL` and `AGENTSEAL_DEV_PASSWORD` through the environment, then run:

```powershell
pnpm --filter @agentseal/api db:fixture
```

The fixture refuses remote hosts and other database names. It prints no password. The fixture password is hashed with scrypt before storage.

## Hedera deposits

Receipt verification stays unavailable unless the Hedera network, HTS token, tenant receiving accounts, and approved external payer accounts are configured. `AGENTSEAL_HEDERA_EXTERNAL_PAYERS` is a JSON object keyed by tenant ID, with an array of customer account IDs for each tenant. The verifier rejects payer accounts outside that tenant's list and requires the HTS debit source to match the transaction payer. Account IDs are public identifiers, not keys.

## Authentication and authorization

- `POST /v1/auth/login` accepts `{ "email": "...", "password": "..." }` and returns one opaque 12-hour bearer session. Only its SHA-256 hash is stored.
- `GET /v1/auth/me` returns the authenticated user, selected tenant, and all explicitly granted membership roles.
- `POST /v1/auth/logout` revokes the current session by bearer token, including before a multi-tenant user selects an organization.
- Supply `Authorization: Bearer <session>` on protected requests. When the user has more than one tenant membership, also supply `x-tenant-id`.
- Membership is tenant-scoped and can contain multiple roles. Owner and developer roles can create projects and tasks. Reviewer or owner can approve a task that is in `REVIEW_REQUIRED`. Auditors have read access only.
- Cross-tenant reads and writes return the same safe 404 shape as missing resources. A client cannot choose or spoof the tenant when creating a resource.

Errors use `{ "error": { "code": "...", "message": "...", "requestId": "..." } }`. Error messages are stable and do not contain SQL, stack traces, prompt contents, or credentials.

## Routes

| Method and path | Behavior |
|---|---|
| `POST /v1/auth/login` | Validate credentials, create opaque server-side session |
| `GET /v1/auth/me` | Return current identity, selected tenant, granted roles |
| `POST /v1/auth/logout` | Revoke current bearer session |
| `POST /v1/projects` | Create a tenant-scoped project from `{ "name": "..." }` |
| `GET /v1/projects/:projectId` | Read a project inside the selected tenant |
| `POST /v1/projects/:projectId/tasks` | Create a bounded immutable task prompt; requires `Idempotency-Key` |
| `GET /v1/tasks/:taskId` | Read a task inside the selected tenant |
| `POST /v1/tasks/:taskId/approve` | Reviewer/owner approval from `REVIEW_REQUIRED` only |
| `GET /health` | Process health only; no customer data |

Task prompts must contain 1–10,000 non-whitespace characters. The original text and its digest cannot be updated after insertion. A repeated idempotency key with the same request returns the original task ID; reusing it with a different request returns 409. Task, audit event, and outbox event writes share a database transaction.

## Task state machine

```mermaid
stateDiagram-v2
    [*] --> QUEUED
    QUEUED --> RUNNING
    QUEUED --> CANCELLED
    RUNNING --> REVIEW_REQUIRED
    RUNNING --> FAILED
    RUNNING --> CANCELLED
    REVIEW_REQUIRED --> APPROVED: reviewer or owner
    REVIEW_REQUIRED --> REJECTED: later milestone
    REVIEW_REQUIRED --> CANCELLED
```

Every state update is a compare-and-set on the expected current state and increments a version. Audit and outbox events commit atomically with the winner. `RUNNING → APPROVED` is invalid; the API does not expose arbitrary state-setting or execution routes.

## Verification

Run from the workspace root:

```powershell
pnpm install --frozen-lockfile
pnpm test
pnpm verify:ci
pnpm lint
pnpm typecheck
pnpm build
```

M01 integration tests use the isolated loopback `agentseal_m01_test` PostgreSQL database. They are not run against Neon. A separate migration check applied and verified M01 migrations on the owner-provided Neon database, without inserting tenant or customer data.
