# AgentSeal local connector CLI

The M03 CLI connects a local folder to an AgentSeal project and uploads immutable snapshots. It does not run coding agents locally, mount a cloud workspace, or write snapshot contents back to the selected folder.

## Local development

1. Copy `apps/api/.env.example` to the ignored `apps/api/.env`, set `DATABASE_URL` (use a rotated Neon URI if you want Neon; never reuse the credential pasted into chat), and configure the snapshot key/directory. API `dev`, `start`, migration, and fixture commands load this file with Node's built-in env-file support.
2. Set `AGENTSEAL_SNAPSHOT_KEY` as a fresh base64-encoded 32-byte key and `AGENTSEAL_SNAPSHOT_DIR` as a private local directory in `apps/api/.env` (never commit that file or key). Remote API calls must use HTTPS; plain HTTP is accepted only for loopback development.
3. Start the API (`pnpm --filter @agentseal/api dev`) and dashboard (`pnpm --filter @agentseal/dashboard dev`). Create a project from the dashboard.
4. From the selected local project folder, run:

```text
pnpm agentseal login --api-url http://127.0.0.1:3000
pnpm agentseal connect --project <project-id> --path .
pnpm agentseal push
pnpm agentseal status
```

`login` prompts for credentials without storing the password and selects an existing organization membership. The short-lived pairing code is stored only as a SHA-256 hash by the API and can be claimed once. The resulting sync token is scoped to one project and expires after 30 days. The CLI writes its token configuration under the current user's application configuration directory (POSIX mode 0600; Windows per-user `%APPDATA%`).

`push` builds a sorted explicit manifest and uploads file contents in the same request. The current bounded snapshot allows up to 500 files, 1 MB per file, and 10 MB total. It excludes `.git`, `node_modules`, `.next`, build/test output, `.ssh`, `.env` files, common private-key/certificate formats, and the named private key files; excluded paths and reasons are listed in the manifest without file contents. Symbolic links that point outside the selected directory are rejected; in-scope links are excluded. The API independently validates paths, lengths, hashes, and the canonical manifest digest, encrypts the stored payload with AES-256-GCM, and makes snapshot records immutable.

The built-in file storage is suitable for local integration and development only. It is not a replicated production object store and will not survive deletion of its host directory or loss of the encryption key. Do not use production source until a durable protected storage backend is configured.

`agentseal pull` and GitHub import are not implemented in M03; safe approved patch pull is planned for M07 and GitHub import is P1.
