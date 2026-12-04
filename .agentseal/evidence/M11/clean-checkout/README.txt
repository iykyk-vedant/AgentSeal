Clean local checkout validation
Commit: bfe7ef5 (local only; no remotes configured)
Dependency install: frozen lockfile, offline; exit 0.
Build/test/lint/typecheck ran in this clean checkout. Test used the existing dedicated loopback test databases and the repository's strict name guards; no cloud or Neon service was contacted.
