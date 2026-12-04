# Local M05 Linux sandbox probe

- Environment: WSL Ubuntu 24.04; no GCP resources used.
- OpenCode installed version: 2.4.3; requested model: `opencode/deepseek-v4.1-flash-free`.
- Bubblewrap/systemd preflight: passed; minimal passwd/group and nsswitch lookup verified; namespace reports UID 0 mapped from host UID/GID 10001.
- Provider allowlist probe: `https://opencode.ai/inference/openai/v1/models` returned HTTP 200 with only the VM-equivalent resolved public IPv4 addresses allowed on TCP 443. Metadata and DNS are explicitly rejected; three unrelated loopback probes hit the IPv4 catch-all deny.
- Coding task: passed. OpenCode returned exit 0, emitted tool-call and final-response events, and modified only the requested sample file.
- Sample verification: `sample.diff` shows `result()` changed from `"before"` to `"after"`; independent Python execution printed `after` (exit 0).
- Observed egress: VM-side-equivalent DNS returned `104.18.10.66` and `104.18.11.66` for `opencode.ai`. During this run, HTTPS packets were allowed to `104.18.10.66:443`; the second A record had no traffic. UDP DNS attempts and loopback probes to ports 1234, 11434, and 8000 were rejected. The OpenCode client/server RPC was allowed only at `127.0.0.1:49375` in both directions.
- Audit capture: unavailable on this WSL kernel; `auditctl -s` returned an operation-not-permitted error.
- IPv6 policy: the VM host chain and cloud firewall plan deny `::/0` and GCP metadata IPv6 `fd20:ce::254/128`; WSL had no default IPv6 route and recorded zero IPv6 packets. GCP documents the [metadata IPv6 address](https://docs.cloud.google.com/compute/docs/metadata/overview) and [IPv6 firewall ranges](https://docs.cloud.google.com/firewall/docs/using-firewalls).
- Audit capture: unavailable on this WSL kernel; `auditctl -s` returned an operation-not-permitted error.
- Cleanup: IPv4 and IPv6 UID-scoped iptables chains were removed by the smoke script trap; port 49375 is no longer listening. No VM or cloud resources were created; GCP spend for this continuation was $0.
- OpenCode supervised service runtime: 8.846 seconds.

See the adjacent logs, exit-code files, before/after copies, diff, provider IP list and verified `SHA256SUMS`. This successful local task does not satisfy the M05 VM acceptance or M06 live gates because WSL cannot verify Linux Audit capture or HCS submission.
