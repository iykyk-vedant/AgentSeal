# GCP preflight — 2026-12-03 (Asia/Kolkata)

## Requested target

- Project ID supplied by owner: `basebugbuty`.
- Active `gcloud` authentication count: 1; the configured default project is not the requested target. Account identity and unrelated project ID are intentionally omitted.
- `gcloud projects describe basebugbuty`: exit 1, permission denied.
- Exact-filter `gcloud projects list` query: exit 0, target project not visible to the active principal.
- Therefore Compute inventory, quotas, billing linkage, image availability, and existing disposable VM reuse could not be checked in the requested project. No Compute resource was created, modified, or deleted.

## Credits

- Promotional credit balance for the target billing account: **NOT VERIFIED**. `gcloud billing accounts list` reports account status but does not show remaining promotional credit. Google documents the Billing > Credits page as the surface that shows available/used/expired credit balances: https://docs.cloud.google.com/billing/docs/how-to/resolve-issues
- The signed-in browser check was stopped with Escape. It was not resumed. No credits are assumed available.

## Price estimate (us-central1, USD, list price)

| Item | Basis | Estimated 2-hour cost |
|---|---|---:|
| `e2-standard-2` (2 vCPU, 8 GiB) | $0.06701142/hour × 2 | $0.1340 |
| 20 GiB `pd-standard` boot disk | $0.04/GB-month × 20 × 2/730 hours | $0.0022 |
| In-use external IPv4 | $0.005/hour × 2 | $0.0100 |
| Outbound network allowance | 1 GiB × conservative $0.23/GiB | $0.2300 |
| **Budgeted infrastructure estimate** | 2-hour cap and 1 GiB outbound allowance | **$0.3762** |

Sources:

- Compute Engine general-purpose pricing: https://cloud.google.com/products/compute/pricing/general-purpose
- Persistent Disk Standard pricing: https://cloud.google.com/products/block-storage
- In-use external IPv4 pricing: https://cloud.google.com/vpc/pricing-announce-external-ips
- Network egress pricing: https://cloud.google.com/vpc/network-pricing

This is a public list-price estimate, not a live quote. It is under the $2 authorization only if the VM is stopped/deleted within two hours and outbound traffic stays within the 1 GiB allowance. Agent/model service charges are not included. Actual target-project prices, credits, quota, and inventory remain unverified; provisioning was correctly withheld.

## Actual cost and resource state

- VM created: No.
- VM runtime: 0.
- New VM/disk/IP/network spend: $0.00.
- Evidence checksum: to be included in the M00 SHA-256 manifest after final evidence is written.

## Recheck before requested VM start (2026-12-03)

- Active gcloud principal count: 1 (identity value withheld in this record).
- `gcloud projects describe basebugbuty` returned permission denied. The request was authenticated but the principal cannot access the project (or it does not exist from this identity's view).
- `gcloud compute instances list --project=basebugbuty` returned a warning that `projects/basebugbuty` was not found. The command exit code alone was 0, so this is not evidence that the project has zero instances; safe-reuse inventory remains unavailable.
- Billing metadata could not be queried: the `gcloud beta` component is absent and automatic installation was unavailable in the noninteractive environment. Applicable credits remain unverified.
- No VM, disk, IP, snapshot, or network resource was created. Actual GCP spend remains $0. Provisioning remains withheld until project access, existing-resource inventory, billing, and credit balance can be verified within the existing $2 cap.

## Corrected project and VM attempt (2026-12-03)

The owner corrected the project ID to `basebugbunty` (BaseBugBunty). `gcloud projects describe` returned ACTIVE; billing REST metadata reported billing enabled and a linked account. The VM inventory was empty before this test. The Billing Credits console page showed an applicable all-Google-Cloud credit with ₹700.67 (73%) remaining.

A disposable VM was created and later stopped at the owner's request to defer device sign-in. See `vm-lifecycle.md` for configuration, cost estimate, partial test outcome, auth deferral, and retained resources. The stopped VM disk accrues approximately $0.80/month until removed.
