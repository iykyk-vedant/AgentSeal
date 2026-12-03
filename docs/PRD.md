# AgentSeal — Product Requirements Document

**Version:** 1.0 | **Planning date:** 2026-12-02 | **Status:** Approved direction, implementation not validated

**Owner-approved execution scope (2026-12-03):** Continue local implementation through M11 despite M05's blocked live gate; defer all GCP smoke/host capture and external-chain/provider execution for a later verification pass. This changes implementation sequencing only. It does not waive any acceptance criterion, authorize another cloud VM or external payment, or permit a milestone to be marked complete while its required live gate is unverified.

This is the sole source of truth for product requirements. UI.md specifies presentation; milestone.md sequences delivery; promt.md supplies execution prompts; agent.md governs agent collaboration and tests. If they conflict, this PRD wins for product behavior, while agent.md's safety and evidence rules must never be weakened. Changes to scope or security invariants require explicit owner approval, recorded in this file. Older plans are superseded wherever they describe local prompt submission as primary.

## 1. Vision and problem
AgentSeal is a blockchain-backed secure cloud coding workspace for organizations. Coding agents can execute commands, change files, weaken tests, report misleading success, and modify traces when given access. Self-reported agent logs are not independent proof. The product combines isolated execution, independent recording, evidence-backed AI auditing, mandatory human approval, and limited autonomous operating funds. It is not a trading agent, a generic chatbot, an antivirus or a guarantee of perfect detection. Its differentiator is a complete workflow from original intent to approved code release, with externally verifiable evidence and real service economics.

### Users
Organization owner funds and configures the workspace; developer connects projects and submits prompts; reviewer verifies findings and approves exact artifacts; auditor accesses authorized evidence; operator manages service and treasury. A developer can also be a reviewer if explicitly granted that role; agent identities can never approve their own work. Tenant separation applies everywhere.

### Goals and non-goals
P0: one real coding agent, website prompt and project workspace, cloud isolation, independent recording, audited patch, mandatory human approval, local pull, prepaid usage, Hedera evidence and real economic activity, ENS identity, Uniswap limited operating conversion. P1: more adapters, GitHub App integration, flexible policies, agent history, notifications, additional observers. P2: external observer marketplace, quorum, advanced attestations, enterprise deployment. No Tachi, trading strategy, token launch, custom AMM, auto-approval, production credentials in VM, or guaranteed compliance in MVP.

## 2. Canonical user journey
1. Organization signs in and creates workspace; invites authorized users (MVP may use seeded roles with real server-side enforcement).
2. Discovers and hires observer using live ENS resolution; selects service and sees fees. Deposits prepaid credits on Hedera, confirmed and credited once.
3. Connects a local project through lightweight CLI: proposed `agentseal login`, `agentseal connect`, `agentseal push`. Alternative GitHub repository import is P1, not a requirement for local flow. No coding-agent installation on laptop needed.
4. Website Projects page shows snapshot and workspace status. Coding Workspace has agent selector, original prompt, scope, budget estimate, Run task. Server records original intent and policy before agent receives it. One bounded task per supervised execution; no unrestricted interactive shell.
5. Backend reserves credits, schedules isolated cloud job from last approved snapshot, launches supported coding agent. Streams output/status and independent events to browser. Original local files untouched. Developer can preview staged diffs, cancel or request pause. No task continuation prompt bypasses gate.
6. At completion supervisor stops all agent processes, freezes workspace and creates trusted diff and artifact digest. Independent tests run in separate isolated test context. Observer evaluates evidence, policy and intent; HCS commitments verified. Audit score, severity, coverage, findings and tailored checklist appear. Charges settle once and balance updates. Failed tasks follow disclosed metering policy, not free by implication.
7. Authorized reviewer must explicitly review and approve exact artifact even at 100/100. Hard violations, incomplete mandatory evidence, pending consensus or failed mandatory checks block approval. Reject/discard or bounded remediation (fresh audit) available. Rejected changes never silently become baseline.
8. Approved patch available for `agentseal pull <task-id>`; CLI verifies signature/digest/base and checks conflicts before staged apply. No force overwrite, automatic push or merge. Acknowledge application. Next normal task unlocks after approved patch applied or explicit authorized discard/rebaseline. Cloud workspace logical state persists using approved snapshot, VM can stop between tasks. GitHub PR delivery P1.

```mermaid
flowchart TD
 A[Local project CLI push] --> B[Approved baseline in cloud]
 C[Dashboard prompt] --> D[Auth + policy + credit reservation]
 B --> D
 D --> E[Isolated agent runner]
 E --> F[Freeze + independent tests + trusted patch]
 E --> G[Host recorder + protected evidence]
 G --> H[Hedera HCS]
 F --> I[Observer audit]
 G --> I
 I --> J[Human review]
 J -->|Approve exact digest| K[CLI pull and verify]
 J -->|Reject| L[Discard or bounded remediation]
 L --> F
 K --> M[Unlock next task]
```

## 3. Functional requirements (normative IDs)
| ID | Requirement | Acceptance |
|---|---|---|
| R01 | Auth, tenant and roles | unauthorized/foreign access rejected server-side; owner/developer/reviewer/auditor boundaries tested |
| R02 | Projects and local snapshot | explicit repo selection, manifest, exclusions, digest; unsafe archive rejected |
| R03 | Live observer identity | resolve actual ENS name and endpoint, show chain and verification state; no hard-coded identity |
| R04 | Coding Workspace | prompt submitted from website, validated and stored before launch; one supported agent, credit estimate |
| R05 | Managed runner | non-root isolated VM/container, process tree supervision, timeout, no host keys/socket or production access; real smoke task |
| R06 | Live status | actual scheduler/heartbeat and output, independent event stream, reconnection; no fabricated progress |
| R07 | Independent recorder | capture configured process/file/network/test events, sequence/sign/export outside agent control; gaps reported |
| R08 | Evidence verification | encrypted retained raw evidence, Merkle batches and final HCS commitments; independently verify or flag mismatch/missing |
| R09 | Freeze and audit | freeze exact artifact, independent tests, deterministic rules + model findings with evidence and score; untrusted content cannot authorize actions |
| R10 | Mandatory reviewer gate | every task requires human approval; hard violation/unknown mandatory check blocks; authenticated exact-digest approval |
| R11 | Patch pull | verify release and base, reject path escape/conflicts/replay; apply staged safely and acknowledge |
| R12 | Next task gate | server and runner enforce prior close/discard; bounded remediation only; rejected artifacts excluded |
| R13 | Customer deposits | native Hedera receipt validation and idempotent credit, show testnet/mainnet |
| R14 | Usage billing | atomic reservation, monitor/audit settlement, release unused credits; no negative balance/double charge |
| R15 | Wallet UX | available/reserved/consumed, deposit and audit receipts, limits, low balance, running estimates |
| R16 | Restricted operating funds | separate treasury, signer policy, earned-fund allocation, approved provider/token/chain limits |
| R17 | Native economic activity | external real customer pays; observer purchases real input on Hedera; reconcile actual costs |
| R18 | Uniswap | real verified swap for operating purpose on supported chain, receipt and provider expense; honest fallback |
| R19 | Admin economics | revenue/liabilities/costs/fees/transfers/profit separated; restricted role |
| R20 | Evidence vault and history | authorized event/report/diff export, HCS links, verification state, agent audit history |
| R21 | Resilience | recorder failure, budget exhaustion, network interruption or consensus delay prevents unsafe release; preserve evidence |
| R22 | Public demo and docs | real evidence, live ENS demo, sponsor links, FEEDBACK.md, reproducible setup and honest limitations |
| R23 | Professional UI | follow UI.md, responsive, accessible, browser tests and visual review; initialize `uipro init --ai codex` before UI implementation |

## 4. Architecture and implementation contracts

The TypeScript-first implementation baseline and monorepo module plan are recorded in [architecture.md](architecture.md). That document supplements the contracts below and cannot weaken or replace this PRD’s product behavior, trust, evidence, or financial requirements. Proposed technology choices are not claims of implementation or live availability.
Proposed monorepo: apps/dashboard (Next.js React TypeScript Tailwind), apps/api (Fastify TypeScript), packages/cli, packages/protocol, packages/policy, packages/billing, packages/hedera, packages/ens, packages/uniswap, services/supervisor, services/recorder, services/observer, services/signer, infra, tests. PostgreSQL for authoritative metadata/ledger; durable queue/outbox; SSE or WebSocket for live read-only events; S3-compatible encrypted protected evidence. Use supported versions, pin lockfile and runtime image. Prefer minimal dependencies, no microservice sprawl where module boundaries suffice. Trusted supervisor may be Go or TypeScript; choose after runner spike. Secrets only in secret manager/scoped environment, never in client or agent-visible filesystem. Public demo uses synthetic repositories.

### Trust boundaries and isolation
Agent container: non-root, dropped capabilities, bounded CPU/memory/PIDs/disk, read-only image, dedicated writable workspace, scoped egress, no Docker socket, host mounts or treasury keys. Trusted recorder and supervisor run outside agent sandbox with separate credentials. Observer outside executor, read-only evidence and no arbitrary shell or signing access. Independent tests isolated from untrusted code and protected original assertions. Production multi-tenant VM isolation requires separate validation; single demo VM with isolated jobs is acceptable only for synthetic scoped use. OS restrictions enforce prohibited operations before execution where supported; recorder detects observed operations, not a universal pre-execution blocker. No claim of unbreakable container.

### Data and state
Task states: CREATED → FUNDS_RESERVED → SNAPSHOT_READY → QUEUED → RUNNING → FROZEN → AUDITING → REVIEW_REQUIRED → APPROVED → PATCH_APPLIED → CLOSED. PAUSED, FAILED, CANCELLED, REJECTED, EVIDENCE_INCOMPLETE block normal continuation; controlled remediation links to parent and requires new authorization. Use transactional compare-and-set transitions, idempotency and audit log. Separate agent connection status (OFFLINE/IDLE/RUNNING etc.) from task verdict and evidence status. Snapshot immutable ID/digest; approval binds tenant, reviewer, task, baseline, artifact, patch, report, policy version and expiry. No late artifact mutation.

Core entities: Organization, Membership, Project, Snapshot, AgentInstance, ObserverIdentity, PolicyVersion, Task, Session, Event, EvidenceBatch, Audit, Finding, MandatoryCheck, Decision, Release, CreditEntry, Reservation, Expense, OperatingAllocation, ChainReceipt, Outbox. Tenant ID on resources, unique constraints on external payment ID, task action idempotency and (session, sequence). Integer minor units/atomic token units, no floating-point ledger. Track timestamp and source, schema version, chain/network, currency and price conversion policy. Read models derive from authoritative ledger.

### API sketch
`POST /projects`, `/snapshots`, `/agents`, `/tasks`; `GET /tasks/:id`, `/events`, `/audit`, `/patch`; `POST /tasks/:id/pause`, `/decision`, `/applied`; `GET /wallet`, `POST /deposits/verify`; `GET /observers/:name`, `/evidence/:id/verify`; operator expense/allocations APIs behind admin authorization. Authenticated internal recorder ingress, signed events, replay protection, cursor streaming, schema validation, rate limits, CSRF controls where needed. Never expose arbitrary shell endpoint. Errors have safe message, stable code and correlation ID, not secret-bearing logs.

## 5. Independent recorder and HCS
Capture configured exec, create/write/delete/rename, permission, connect, process lineage, test results, heartbeat and loss counters using Linux Audit/eBPF where supported plus baseline/final snapshots. Document event coverage, asynchronous limitations and drops. Scope to job/cgroup and paths. Agent stdout separate from independent evidence. Event canonical body: schema, session, seq, observed time, monotonic counter, kind, process identity, sanitized metadata, result, previous digest, key ID and private random nonce. Canonical JSON RFC 8785 or explicitly documented equivalent; SHA-256 domain separation; Ed25519 signature; sequence contiguous. Encryption at rest and transit, tenant access, retention-protected off-chain storage, backups. Raw code, prompts, paths, secrets and raw invoices never public-chain data.

Batch e.g. 100 events or 5 seconds (proposed), flush critical and final. Merkle leaf H(0x00||event_digest), internal H(0x01||left||right), promote odd leaf, ordered seq; include range/count/previous batch digest. HCS restricted submit key, consensus receipt and mirror lookup; public opaque session ID, root, batch count, previous digest, coverage counters. Final commitment includes total, final chain hash, report/artifact digest, closure state. Verify canonical hashes, signature, continuity, roots and actual HCS message, network/topic, receipt. Retry idempotently, distinguish pending vs verified. HCS proves committed data integrity/order, not capture completeness or truth. Raw evidence deletion is not reversible from hash. Missing evidence or recorder interruption fails closed; bounded buffer and watchdog stop whole job if export cannot recover. Never claim OS event time equals consensus timestamp.

## 6. Observer and audit
Original task/policy, baseline, independently captured operations, final diff, trusted tests, agent claims, recorder coverage. Deterministic hard rules first (protected paths, unauthorized access, unsafe egress, test integrity, production secrets), semantic LLM second. Model receives only necessary redacted evidence as data; logs/code may contain prompt injection; schema validation and evidence references required. Model cannot run privileged tools, approve or sign. Compare intent vs actual actions, detect out-of-scope edits and weak tests, explain uncertainty, suggest remediation. Independent tests execute trusted original checks, not only agent-modified tests.

Rubric v1 proposed: intent 25, policy 25, test integrity 20, evidence integrity 15, independent verification 15. Score = 100 × earned/applicable possible; report applicability and coverage; unknown mandatory checks block, not silently removed. Bands 90–100 low, 75–89 concerns, 50–74 high, below 50 critical; critical hard rule overrides numeric score. Score not calibrated probability; always human approval. Report includes policy/rubric version, exact patch digest, findings with severity, evidence IDs, before/after, confidence and required checks. Machine checks must pass based on trusted evidence; reviewer checkboxes record acknowledgment, not proof. Use bounded inference budget, rules for routine events, escalation for suspicious behavior. Incomplete audit cannot be approved.

## 7. Organization experience
UI.md defines detailed presentation. Navigation: Overview, Projects, Coding Workspace, Coding Agents, Live Monitoring, Audit Center, Approvals, Evidence Vault, Wallet & Usage, Settings. Persistent available credits in header; observer identity and connection visible in workspace. Main screen prompt, read-only execution stream, diff preview, audit score, review and pull. Live status source and last event time shown; no invented percentage. Dashboard includes connected agents, running/idle/blocked/offline, project, task, audit history. Evidence states pending/verified commitment/mismatch/missing/incomplete distinct from safety verdict. Every page supports loading/empty/error/access denied/offline. No customer sees another tenant or operator keys. Admin dashboard separate for earned revenue, liabilities, operating allocations, expenses, swaps and profit.

## 8. Business model and treasury
Prepaid pay-as-you-use: free enrollment and idle connection, illustrative $0.20 active hour + $0.10 standard audit, optional $0.50 deep investigation. Not validated pricing. Coding model costs BYOK or separately disclosed; cloud time and inference internally measured. Reserve expected task + mandatory audit/shutdown before start; concurrent atomic balance reservation, no overspend; pause safely before exhaustion; final audit from reserved credits. No active monitoring charge while waiting for review. Retention fees only if disclosed. Customer ledger: available = deposited − earned charges − refunds − active reservations; reserved separate; unused customer funds liabilities, not earned profit. Deposit verify network/asset/recipient/amount/success and unique receipt. Usage settlement once, actual metered charge, release surplus, receipts. Quote failure/cancel/retry billing terms before launch. Example $10 deposit, $1.55 spent, $0 reserved, $8.45 available; last task 75min×$0.20 + $0.10 = $0.35.

Hedera main treasury receives customer funds; preserve customer liabilities and reserve. Observer has own restricted Hedera account that actually earns and spends for required resource. Allocate earned funds or explicitly approved working capital; e.g. 20% target adjustable to actual cost. Restricted EVM wallet for Uniswap conversion, not a Uniswap wallet product. Cross-chain route Hedera → supported EVM chain must be verified for exact token, recipient, liquidity, minimum, gas, fees and receipt before use. If unavailable, separately prefunded EVM wallet for genuine conversion and provider payment, explicitly capital and not bridged revenue. Native Hedera revenue and real native input purchase still required. Uniswap converts tokens; does not pay arbitrary AWS/OpenAI invoice. Verify crypto-compatible resource provider/payment protocol (e.g. x402 if supported), not assumed. Signer checks job, limits, recipient/token/chain/contract, slippage, quote expiry, allowance, gas, nonce, simulation and unique payment ID; reject unauthorized spend; no unrestricted keys accessible to LLM. No autonomous top-up beyond policy. Financial commitments on HCS redacted; reconcile receipt and service delivered. Swaps/internal transfers not new revenue or principal expense; actual fees/losses tracked.

Example unit economics: $0.40 earned for one hour/two audits, $0.11 direct cost, $0.29 contribution (72.5%, not net profit); 20% allocation $0.08 insufficient, increase authorized allocation or price. Cloud illustration 24h × $0.05 + $2 storage/network + $5 inference + $5 chain = $13.20 before extra costs; not vendor quote. Benchmark actual VM, model tokens, retention, egress, chain fees, bridge and fixed overhead before pricing. Stop idle VM, check persistent disks remain billable.

## 9. Partner targets and evidence
Target only three sponsors; supplied prize totals $15k pools, theoretical $7.5k combined first place if multiple awards allowed (unverified). Current event rules must be rechecked; no guaranteed qualification.
- Hedera Most Profitable Agent: $7k pool/$4k first. Real external counterparty (not builder self-pay), native observer account earns and buys genuine input, revenue/cost ledger, HashScan transactions, public repo and ≤5 min demo. HCS evidence + financial commitments, native payment and restricted signer. Bonus mainnet, other teams, identity/discovery, HCS14/ERC8004 where verified. Network fees alone not substitute for actual input.
- ENS AI Agents with ENSv2: $5k pool/$2k first. Live registered resolving name on Sepolia or mainnet, namespace/subnames, meaningful discovery and payment info; delegate limited records where deployed and verify denial of unauthorized changes. ENSIP25 registry/name verification, ENSIP26 agent records MCP/A2A as applicable, ENSIP28 signed association, ENSIP31 payment preferences; verify exact formats, chain support and enhanced access control availability. Live public demo URL, no hardcoded identity. Example `code.agentseal.eth` placeholder, availability unknown. ENS identity not proof of competence.
- Uniswap Build with Uniswap: $3k pool/$1.5k first. Actual meaningful conversion on supported network to acquire input payment asset, verify quote/approval/swap/receipt and constrained signer. Public GitHub, README relevant source paths/contracts and FEEDBACK.md + feedback form. No separate trading agent or continuity-only prize. Actual provider payment separate from swap.

References: https://ethglobal.com/events/agenticmarkets/prizes ; https://docs.hedera.com/ ; https://docs.ens.domains/ensip/25/ ; https://docs.ens.domains/ensip/26/ ; https://docs.ens.domains/ensip/28/ ; https://docs.ens.domains/ensip/31/ ; https://developers.uniswap.org/docs/trading/swapping-api/supported-chains ; https://developers.uniswap.org/hackathon-feedback . Verify links/specs before implementation; current deployment/eligibility not established here.

## 10. Quality gates and release
Every milestone must use agent.md red-green-regression discipline; write failing acceptance tests before fixes, run and confirm meaningful failure, implement minimal fix, rerun same tests, run regression and document evidence. Never delete tests or change expected assertions to obtain pass. Real integration gates cannot be satisfied by mocks; distinguish PASS/FAIL/BLOCKED/NOT RUN. Test tenant isolation, invalid snapshot, agent smoke, recorder loss, trace deletion fixture, test weakening, mismatch commitment, stale approval, patch conflicts, parallel reservations, duplicate receipt, signer denial, live ENS and real swap. UI browser screenshots at defined viewports, accessibility and keyboard checks. Release only with evidence of mandatory gates; explicit owner decision for reduced scope, never silently fake. Metrics: captured expected events, drop counters, detection precision/recall on labeled fixtures, audit latency, safe stop time, unauthorized release tests, actual charges/costs. No fabricated benchmarks.

Demo ≤5 min: discover observer via ENS, pay Hedera, submit website task, show independent cloud execution, audit finding fixture and HCS proof, remediation/approval/pull, remaining balance, real native input purchase and Uniswap conversion, actual ledger and references. Label fixture, prerecorded, testnet and real clearly. Public repo, reproducible setup, no secrets, source references.

## 11. Risks, prior work and unresolved decisions
Previous FreePi 0.6.28 device login reached TUI; no confirmed prompt turn/model completion or behavioral trial; VM terminated, 20 GiB disk remained billable at that time; new evidence export blocked by approval review. Do not assume resource state now, bypass approvals or claim successful smoke. Need choose real supported adapter after spike, cloud provider/region and credentials, retention duration, actual provider and cross-chain route, names and deployed ENS standards, live customer and input, calibrated rubric and real pricing. Earlier research: OpenAI monitoring paper https://openai.com/index/chain-of-thought-monitoring/ ; earlier project cited The Perfect Crime https://perfect-crime.ai/ and Replit database incident; verify claims/date/denominator before publication. Prior art MARS, NpmGuard, ENShell, SentinelAI, SAIL, safe402 overlap; no first-ever claim. Use independent recording plus release gate as tested differentiation. This PRD consolidates visible/shared discussions, not full repository or every private chat. All proposed technical values and estimates require testing. No code or integration implemented in this documentation task.
