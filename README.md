# AgentSeal

<p align="center">
  <img src="apps/dashboard/public/agentseal-logo.png" width="132" alt="AgentSeal shield logo" />
</p>

<p align="center"><strong>Safer AI coding, with evidence people can review.</strong></p>

AI coding agents can make useful changes quickly, but teams need to know what changed, what the agent did, and whether the result is safe to accept. AgentSeal is a workspace designed to make that process visible and reviewable.

## How AgentSeal works

1. A team connects a project and asks an AI coding agent to make a change.
2. AgentSeal runs the task in a separate workspace and records activity and evidence.
3. The team reviews the proposed changes and audit results.
4. A person must approve the exact changes before they can be brought back into the project.

AgentSeal is intended to make changes easier to inspect, not to promise that AI-generated code is always safe. A successful test or blockchain proof alone does not establish that a change is correct.

## How sponsor technologies fit

| Technology | Its role in AgentSeal | Current status |
| --- | --- | --- |
| **Hedera** | Anchors cryptographic evidence summaries so later reviewers can check that recorded evidence has not changed. Private code and prompts stay off-chain. | Evidence and HCS components exist. The complete live recording-to-proof workflow is still partial. |
| **ENS** | Provides a way to identify an observer service and publish its address and service details. | Name lookup works, but required public identity records are missing; the AgentSeal identity is not verified. |
| **Uniswap** | Intended to convert approved operating funds where needed for service costs. | Spending rules are implemented; live quotes, swaps, and payments are not. |

These are the specific roles of the technologies in the project; they do not imply bounty eligibility or completion. See the [milestone reports](.agentseal/reports/) for the evidence and remaining work.

## Current status

AgentSeal is a working prototype with a web dashboard, API, project connector, task and credit controls, evidence workflows, and local change-review tools. Some external integrations have only been tested locally or in limited live checks.

The full cloud task and evidence process still needs a successful live verification. External payment, verified ENS identity, Uniswap operation, and a public production-ready service are also outstanding. The [progress report](.agentseal/progress.md) and [milestone reports](.agentseal/reports/) provide the detailed status.

## Safety commitments

- A human reviews and approves each exact change.
- Incomplete evidence or failed required checks must stop approval.
- Source code, prompts, and credentials are not placed on public blockchains.
- AgentSeal is a prototype and is not presented as a production security or financial service.
