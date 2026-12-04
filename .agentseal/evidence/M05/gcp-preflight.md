# M05 GCP preflight and resource state

Date: 2026-12-03 (Asia/Kolkata)

## Target and authorization

- GCP project: `basebugbunty` (BaseBugBunty).
- Requested limit: e2-standard-2 or cheaper, 2 vCPU, up to 8 GiB RAM, Ubuntu 24.04 LTS, 20 GiB standard persistent boot disk, no GPU, no more than 2 hours, total expenditure no more than $2.
- Billing is enabled. The Billing > Credits console was observed during this turn; it displayed an applicable active Google Cloud credit with approximately ₹697.46 remaining (73% of that credit), plus other active credits. The preflight did not rely on credits to raise the authorized $2 ceiling.
- `gcloud compute instances list`, `gcloud compute disks list`, `gcloud compute snapshots list`, and the `agentseal-m05` firewall-rule filter returned no matching M05 resource. There was no reusable M05 VM. The previous M00 VM and its test-created resources had already been deleted after M00 evidence preservation.

## Cost estimate

Rechecked the official public rate sources for the authorized configuration. The conservative two-hour estimate remains approximately **$0.3762**, including 1 GiB of outbound network allowance:

| Item | Estimate |
| --- | ---: |
| e2-standard-2, 2 hours at $0.06701142/hour | $0.1340 |
| 20 GiB standard persistent disk, prorated for 2 hours | $0.0022 |
| In-use external IPv4, 2 hours at $0.005/hour | $0.0100 |
| Conservative 1 GiB egress allowance | $0.2300 |
| **Total estimated infrastructure spend** | **$0.3762** |

The rates are list-price estimates, not a billing quote; actual posted charges can lag. OpenCode free-model inference had no account/service charge in the completed M00 run. No M05 VM was created, so M05 compute, disk, IP and network spend is **$0.00**. No M05 firewall rule, instance, disk, snapshot, or service account remains, and no M05 cleanup deletion was needed. No IAM grants or service-account changes were made.

Sources checked:

- [Compute Engine general-purpose VM pricing](https://cloud.google.com/products/compute/pricing/general-purpose)
- [Persistent Disk pricing](https://cloud.google.com/compute/disks-image-pricing)
- [Google Cloud network pricing](https://cloud.google.com/vpc/network-pricing)

## Live attempts, cumulative cost, and final inventory

Eight short-lived VMs were created and removed specifically for the authorized dashboard-to-VM smoke test. Their lifecycle records report 35 combined VM minutes and conservative estimated costs totaling **$1.8828**. The final run used 2 vCPU, 8 GiB RAM, Ubuntu 24.04 LTS, and a 20 GiB `pd-standard` disk; its recorded runtime was 5 minutes and its estimated cost was $0.2361. These are lifecycle estimates, not a final posted billing statement.

The final real dashboard submission reached VM bootstrap, OpenCode installation, authenticated IAP SSH host-key pinning and task staging. Bubblewrap then failed to create its user namespace (`bwrap: setting up uid map: Permission denied`), before OpenCode executed. The task did not complete; there is no real agent response, file diff, or independent verifier result. The $2 ceiling leaves $0.1172, which is below the approximately $0.24 conservative estimate for another VM attempt, so no additional VM will be provisioned under this authorization.

After evidence export and checksum verification, project inventory showed no AgentSeal M05 instance, disk, snapshot, or firewall rule. Run-created resources were deleted, no IAM grants or service-account changes were made, and no run-created storage resource remains to accrue charges. The user-provided budget has been observed as a hard limit; actual billing reconciliation may lag list-price estimates.
