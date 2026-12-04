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
