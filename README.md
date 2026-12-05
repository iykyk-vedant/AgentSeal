# AgentSeal

<p align="center">
  <img src="apps/dashboard/public/agentseal-logo.png" width="132" alt="AgentSeal shield logo" />
</p>

<p align="center"><strong>AI coding with a clear record and human control.</strong></p>

AgentSeal is a secure workspace for teams using AI coding agents. It brings task execution, independent activity records, change review, and approval together in one clear process.

## How it works

1. **Connect a project.** AgentSeal creates a protected project snapshot so the original files stay in the team’s control.
2. **Describe the task.** A team member submits the request and approved scope through the workspace.
3. **Run in isolation.** A coding agent works in a separate, limited cloud workspace while an independent recorder captures activity.
4. **Review the evidence.** AgentSeal compares the result with the original request, checks the proposed changes, and prepares an audit report.
5. **Approve the exact change.** A human reviewer approves or rejects the specific version. Approved changes can then be safely brought back to the project.

This gives teams a traceable path from the original request to the final reviewed change.

## ETHGlobal bounty technologies

| Technology | How AgentSeal uses it |
| --- | --- |
| **Hedera** | Anchors cryptographic fingerprints of evidence. Reviewers can check that evidence has not changed, while source code and prompts remain private. |
| **ENS** | Identifies observer services and makes their service details discoverable through on-chain name records. |
| **Uniswap** | Supports policy-controlled conversion of operating funds for approved service costs. |

## Designed for accountability

- The task request and its scope are recorded before work begins.
- Agent activity is recorded separately from the agent’s own description of its work.
- Proposed changes are reviewed against the request and supporting evidence.
- Approval always belongs to a person; an AI score cannot approve a change.
- Private project data stays off public blockchains.

## Who it helps

- **Development teams** can use coding agents while keeping project changes reviewable.
- **Reviewers and security teams** can inspect what changed and why before approval.
- **Organizations** can track task activity, evidence, decisions, and usage in one workspace.

## Public testnet references — checked 2026-12-05

- Hedera Testnet HTS transaction `0.0.11324646-1796478790-846424470` is reported by Mirror Node as successful: [transaction record](https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.11324646-1796478790-846424470).
- Hedera Testnet topic `0.0.11717278` includes sequence 6: [topic messages](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11717278/messages?limit=100). This confirms existence only; the payload-to-root comparison was not performed in this audit.
- Render API health: [runner status](https://agentseal-api.onrender.com/v1/runner/status). Vercel dashboard: [AgentSeal](https://agent-seal-six.vercel.app/).

These references do not claim an HBAR operating purchase, finance HCS record, Uniswap swap, or provider payout.
