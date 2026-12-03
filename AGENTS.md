# Codex project entry point

Before making project changes, read these files completely and follow their authority order:

1. [`docs/PRD.md`](docs/PRD.md) — product requirements and security invariants.
2. [`docs/architecture.md`](docs/architecture.md) — proposed implementation stack and trust boundaries; subordinate to PRD contracts.
3. [`docs/UI.md`](docs/UI.md) — UI behavior and visual specification; required before frontend work.
4. [`docs/milestone.md`](docs/milestone.md) — milestone order and completion gates.
5. [`agent.md`](agent.md) — development, test-first, security, evidence, and review procedure.
6. [`docs/promt.md`](docs/promt.md) — read the prompt for the current milestone only.

The PRD governs product behavior. Preserve existing work, work on one authorized milestone at a time, and record actual results in `.agentseal/`. Do not claim a milestone is complete while any required test or live gate is unverified.
