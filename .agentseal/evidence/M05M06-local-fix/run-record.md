# M05/M06 local blocker remediation evidence — 2026-12-04

Code and test work was performed in the local Windows workspace. A read-only billing preflight was done after local validation; no VM or billable cloud resource was created, and spend for this continuation was $0.

## RED

- `node --import tsx --test --test-name-pattern='agent sandbox runs|M06 recorder flushes bounded batches' tests/m05/gcp-runner-policy.test.mjs tests/m06/m06-recorder.test.mjs` — exit 1. The assertions reported no `AppArmorProfile=bwrap`, and the recorder produced 1,003 events in its second batch rather than the expected 3.
- `node --import tsx --test --test-name-pattern='M06 runner partitions audit events' tests/m05/gcp-runner-policy.test.mjs` — exit 1. The imported batching helper was missing before implementation.

## GREEN and final gates

- `node --import tsx --test --test-name-pattern='agent sandbox runs|M06 runner partitions audit events|M06 recorder flushes bounded batches|M06-T09 trusted recorder batch ingestion' tests/m05/gcp-runner-policy.test.mjs tests/m06/m06-recorder.test.mjs tests/m06/m06-evidence-api.test.mjs` — exit 0; 4 passed, 0 failed.
- `pnpm test` — exit 0; 112 total, 110 passed, 0 failed, 2 live-only skipped.
- `pnpm lint` — exit 0; secret scan passed.
- `pnpm typecheck` — exit 0.
- `pnpm build` — exit 0; API and dashboard production build passed.

WSL Ubuntu 24.04 is present, but does not expose `kernel.apparmor_restrict_unprivileged_userns`; it cannot verify the GCP AppArmor kernel behavior. Linux Audit capture and recorder-produced Hedera commitments are also live-only gates and remain unverified. The existing temp checkout at `C:\Users\Vedant\AppData\Local\Temp\AgentSeal-m05m06-88b8d80` remains because automatic review rejected the earlier recursive cleanup; no deletion retry was made.

## Read-only GCP budget preflight

- Project: `basebugbunty`; Cloud Billing reports `billingEnabled: true`.
- Billing console: six available Google Developer Program credits, totaling **₹5,494.07** (five credits at ₹959.89 and one at ₹694.62); displayed scope covers all Google Cloud Platform and Google Maps APIs.
- One combined M05+M06 run at 75 minutes, 20 GiB `pd-standard`, and a 1 GiB egress cap: conservative list-price estimate **$0.321384 (~$0.33)**. Components: compute $0.083764275; ephemeral IPv4 $0.00625; disk $0.00137; 1 GiB egress allowance $0.23. This applies the full egress cap at the highest modeled rate rather than assuming the free tier. Rates checked against Google Cloud's [E2 price table](https://cloud.google.com/products/compute/pricing/general-purpose), [VPC price table](https://cloud.google.com/vpc/pricing), and [Persistent Disk price table](https://cloud.google.com/compute/disks-image-pricing).
- This is a pre-run estimate, not actual bill data. No VM or billable resource was created.

## 2026-12-04 authorized-run update

The user authorized one GCP test with a $0.50 hard cap. Billing was enabled, ₹5,494.07 in Google Developer Program credits was visible, and the current conservative 75-minute estimate was $0.321384. Existing AgentSeal disposable resources were absent. No VM was created (GCP spend $0). OpenCode's official model documentation says the `opencode` provider is unavailable while signed out. The chosen free model therefore needs supported OpenCode Console account authentication; the earlier Codex device codes do not satisfy this. No credentials or private keys were inspected, printed, transferred, or committed.

New local probe RED: `pnpm exec node --test tests/m05/gcp-runner-policy.test.mjs` exit 1, 19 passed / 2 failed. T02 failed because the protected-host verifier and host probe were absent; T03 failed because the timeout unit did not set host UID 10001. New unchanged GREEN: same command exit 0, 21 passed / 0 failed. T02 verifies host-only dummy path/socket invisibility from bwrap. T03 verifies the bounded systemd cgroup timeout prevents a child completion marker. VM cleanup now explicitly requests stop, confirms `TERMINATED`, then deletes the run-created VM/disk. This is policy-level validation, not live execution evidence.

Current complete local regression and quality runs: `pnpm test` 115 total, 113 pass, 0 fail, 2 live-only skips; `pnpm lint` (including secret scan), `pnpm typecheck`, and `pnpm build` all exit 0. No VM, auditd trace, encrypted raw evidence from a live capture, HCS transaction, Mirror Node receipt, HashScan reference, or actual GCP charge exists for this continuation. M05 stays blocked and M06 partial; M07 has not started.
## Clean checkout and authorized-run disposition — 2026-12-04

Detached checkout of `677dd81` passed `pnpm install --frozen-lockfile`, `pnpm test` (113 passed, 0 failed, 2 live-only skipped), `pnpm lint` including secret scan, `pnpm typecheck`, and `pnpm build`. Exact command outputs are preserved in `clean-checkout-*.log`.

The authorized GCP run was not launched: the configured OpenCode free model requires a supported OpenCode Console sign-in, and the OpenCode provider is currently signed out. No VM, disk, firewall rule, auditd trace, encrypted raw VM evidence, HCS submission, Mirror Node receipt, or HashScan reference was created. GCP spend was $0. The conservative estimate remains $0.321384, within the $0.50 cap; this is not a charge. Do not claim live M05/M06 verification or GitHub CI.
