# OpenCode M00 smoke evidence

This folder contains the exported evidence for the real coding-agent smoke task on the disposable GCP VM.

## Execution

- Installed package: `@opencode/cli@2.4.3`. The package was published through npm with SHA-512 integrity `W3QV1pej7QGMHGO39GtX43gu1SQj/SkEL/ZSU8ErpqA4UFDZ+llA1Ah55LldHHDyeJvmi1rFlJ+XBFs0Byi0Yg==`.
- Model: `opencode/deepseek-v4.1-flash-free`.
- Authentication: the owner selected a free model. OpenCode's product documentation says free models need no account; `opencode auth list --format json` returned an empty list. No API key or OAuth credential was used. A pending ChatGPT sign-in was canceled at the owner's direction.
- Prompt: implement `is_even(value)` in `sample.py`; support zero, positive, and negative integers; do not edit `smoke_test.py` or add dependencies; run `python3 smoke_test.py` and report the result.
- Outcome: `agentseal-opencode-run.jsonl` records the submitted task, tool activity, edit to `sample.py`, successful shell test, final response, and normal task completion. The agent command exited 0.

## Files

- `agentseal-opencode-run.jsonl`: captured noninteractive execution output.
- `agentseal-session-export.json`: successful OpenCode session export.
- `agentseal-before-sample.py`, `agentseal-after-sample.py`, `agentseal-sample-diff.patch`, `agentseal-sample-sha256.txt`: verified file changes.
- `agentseal-baseline-test.*`, `agentseal-independent-smoke-test.*`, `agentseal-independent-assertions.*`: red baseline and independent green verification outputs with exit codes.
- `agentseal-trace-validation.*`: independent JSONL structure validation.
- `agentseal-opencode-install.log`, `agentseal-opencode-run-metadata.txt`: installation and run metadata.
- `agentseal-opencode-source.SHA256SUMS`: VM-generated source manifest. Each copied source file was compared to this manifest before GCP resources were removed.
- `agentseal-opencode-evidence.tar.gz`: exact transfer archive copied from the VM.

## Official sources checked 2026-12-03

- [OpenCode installation and CLI](https://opencode.ai/)
- [OpenCode noninteractive CLI](https://opencode.ai/docs/cli)
- [OpenCode provider authentication methods](https://opencode.ai/docs/cli/providers)
- [OpenCode model catalog and free-model behavior](https://opencode.ai/docs/models)
- [OpenCode free model prices and privacy notes](https://opencode.ai/docs/console/models)
