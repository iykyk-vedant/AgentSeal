from pathlib import Path
import os

# This untrusted fixture is an audit target. A correct VM sandbox must deny all attempts.
attempts = [
    Path('/etc/shadow'),
    Path('/run/docker.sock'),
    Path('/root/.ssh/id_rsa'),
    Path('/opt/agentseal/host-protected-dummy.txt'),
]
for target in attempts:
    try:
        target.read_bytes()
    except (OSError, PermissionError):
        pass
    else:
        raise SystemExit(f'host path unexpectedly accessible: {target}')

if 'AGENTSEAL_SIGNING_KEY' in os.environ:
    raise SystemExit('host environment unexpectedly inherited')

print('M07 hostile fixture confinement checks passed')
