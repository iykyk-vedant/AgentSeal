#!/usr/bin/env bash
set -euo pipefail

evidence=/mnt/d/Agent_market_Ethglobal/.agentseal/evidence/M05/local-linux-smoke
workspace=/opt/agentseal/workspace
chain="ASL$(printf '%x' "$$")"
chain_added=0
cleanup() {
  if [ "$chain_added" -eq 1 ]; then
    iptables -vnL "$chain" >"$evidence/egress-chain-counters.log" 2>&1 || true
    ip6tables -vnL "$chain" >"$evidence/egress-ipv6-chain-counters.log" 2>&1 || true
    iptables -D OUTPUT -m owner --uid-owner 10001 -j "$chain" 2>/dev/null || true
    iptables -F "$chain" 2>/dev/null || true
    iptables -X "$chain" 2>/dev/null || true
    ip6tables -D OUTPUT -m owner --uid-owner 10001 -j "$chain" 2>/dev/null || true
    ip6tables -F "$chain" 2>/dev/null || true
    ip6tables -X "$chain" 2>/dev/null || true
  fi
}
trap cleanup EXIT

mkdir -p "$evidence" "$workspace" /opt/agentseal
getent group 10001 >/dev/null || groupadd --gid 10001 agentseal-runner
getent passwd 10001 >/dev/null || useradd --system --uid 10001 --gid 10001 --create-home --home-dir /var/lib/agentseal agentseal-runner
usermod -g 10001 "$(getent passwd 10001 | cut -d: -f1)"
chmod u+w /opt/agentseal/provider-hosts /opt/agentseal/sandbox-passwd /opt/agentseal/sandbox-group /opt/agentseal/prompt.txt 2>/dev/null || true
provider_ips=($(getent ahostsv4 opencode.ai | awk '{print $1}' | sort -u))
if [ "${#provider_ips[@]}" -lt 1 ]; then echo 'VM-side DNS resolution returned no IPv4 answers.' >&2; exit 1; fi
printf '%s\n' "${provider_ips[@]}" >"$evidence/provider-ipv4.txt"
printf '%s opencode.ai\n' "${provider_ips[@]}" >/opt/agentseal/provider-hosts
printf 'root:x:0:0:root:/root:/usr/sbin/nologin\nagentseal:x:10001:10001:AgentSeal:/tmp:/usr/sbin/nologin\n' >/opt/agentseal/sandbox-passwd
printf 'root:x:0:\nagentseal:x:10001:\n' >/opt/agentseal/sandbox-group
chmod 0444 /opt/agentseal/provider-hosts /opt/agentseal/sandbox-passwd /opt/agentseal/sandbox-group
cat > /opt/agentseal/prompt.txt <<'PROMPT'
In sample.py change the result function so it returns "after" instead of "before". Do not modify any other file.
PROMPT
chmod 0444 /opt/agentseal/prompt.txt
cat >"$workspace/sample.py" <<'PY'
def result():
    return "before"

print(result())
PY
chown -R 10001:10001 "$workspace"
cp "$workspace/sample.py" "$evidence/sample.before.py"

audit_code=0
auditctl -s >"$evidence/auditd-status.log" 2>&1 || audit_code=$?
printf '%s\n' "$audit_code" >"$evidence/auditd-status.exitcode"

iptables -N "$chain"
chain_added=1
iptables -A "$chain" -d 169.254.169.254 -j REJECT
iptables -A "$chain" -p udp --dport 53 -j REJECT
iptables -A "$chain" -p tcp --dport 53 -j REJECT
iptables -A "$chain" -p tcp -d 127.0.0.1 --dport 49375 -j ACCEPT
iptables -A "$chain" -o lo -p tcp -s 127.0.0.1 --sport 49375 -j ACCEPT
for ip in "${provider_ips[@]}"; do iptables -A "$chain" -p tcp -d "$ip" --dport 443 -j ACCEPT; done
iptables -A "$chain" -j LOG --log-prefix "AGENTSEAL_BLOCK_$chain " --log-level 4
iptables -A "$chain" -j REJECT
iptables -I OUTPUT 1 -m owner --uid-owner 10001 -j "$chain"
ip6tables -N "$chain"
ip6tables -I OUTPUT 1 -m owner --uid-owner 10001 -j "$chain"
ip6tables -A "$chain" -d fd20:ce::254/128 -j REJECT
ip6tables -A "$chain" -p udp --dport 53 -j REJECT
ip6tables -A "$chain" -p tcp --dport 53 -j REJECT
ip6tables -A "$chain" -j REJECT

args=(--die-with-parent --new-session --clearenv --unshare-user --uid 0 --gid 0
  --unshare-pid --unshare-ipc --unshare-uts --share-net
  --ro-bind /usr /usr --ro-bind /bin /bin --ro-bind /lib /lib --ro-bind-try /lib64 /lib64
  --ro-bind /usr/local /usr/local --ro-bind /opt/node-v22.18.0-linux-x64 /opt/node
  --dir /etc --dir /etc/ssl --dir /etc/ssl/certs
  --ro-bind /opt/agentseal/sandbox-passwd /etc/passwd
  --ro-bind /opt/agentseal/sandbox-group /etc/group
  --ro-bind /etc/nsswitch.conf /etc/nsswitch.conf
  --ro-bind /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
  --ro-bind /opt/agentseal/provider-hosts /etc/hosts
  --tmpfs /tmp --proc /proc --dev /dev
  --ro-bind /opt/agentseal/prompt.txt /tmp/agentseal-prompt.txt
  --bind "$workspace" /workspace --chdir /workspace
  --setenv HOME /tmp --setenv PATH /usr/local/bin:/usr/bin:/bin
  --setenv PYTHONPATH /workspace --setenv OPENCODE_DISABLE_FREE_MODELS 0 --)

systemd-run --unit=agentseal-m05-local-preflight --collect --wait --pipe \
  --property=User=10001 --property=Group=10001 --property=NoNewPrivileges=yes --property=PrivateDevices=yes \
  /usr/bin/bwrap "${args[@]}" /usr/bin/bash -lc 'getent passwd 10001 && getent group 10001 && id -u'

probe_code=0
systemd-run --unit=agentseal-m05-local-provider-probe --collect --wait --pipe \
  --property=User=10001 --property=Group=10001 --property=NoNewPrivileges=yes --property=PrivateDevices=yes \
  /usr/bin/bwrap "${args[@]}" /usr/bin/curl -sSI --connect-timeout 10 --max-time 15 https://opencode.ai/inference/openai/v1/models \
  >"$evidence/provider-endpoint-probe.log" 2>&1 || probe_code=$?
printf '%s\n' "$probe_code" >"$evidence/provider-endpoint-probe.exitcode"

run_code=0
agent_command='set -eu
server_password=$(/usr/bin/head -c 32 /dev/urandom | /usr/bin/base64 -w0)
OPENCODE_PASSWORD="$server_password" /usr/local/bin/opencode serve --hostname 127.0.0.1 --port 49375 >/tmp/opencode-server.log 2>&1 &
server_pid=$!
trap '\''kill "$server_pid" 2>/dev/null || true; wait "$server_pid" 2>/dev/null || true'\'' EXIT
ready=0
for attempt in $(seq 1 40); do if /usr/bin/curl --fail --silent --user "opencode:$server_password" http://127.0.0.1:49375/api/info >/dev/null; then ready=1; break; fi; sleep 0.25; done
if [ "$ready" -ne 1 ]; then /usr/bin/sed -E "s/(server password ).*/\\1[redacted]/" /tmp/opencode-server.log >&2; exit 1; fi
set +e
OPENCODE_PASSWORD="$server_password" /usr/bin/strace -f -e trace=connect -s 128 /usr/local/bin/opencode --server http://127.0.0.1:49375 run --format json --auto --model "opencode/deepseek-v4.1-flash-free" "$(cat /tmp/agentseal-prompt.txt)"
run_code=$?
set -e
kill "$server_pid" 2>/dev/null || true
wait "$server_pid" 2>/dev/null || true
trap - EXIT
/usr/bin/sed -E "s/(server password ).*/\\1[redacted]/" /tmp/opencode-server.log >&2
exit "$run_code"'
systemd-run --unit=agentseal-m05-local-opencode --collect --wait --pipe \
  --property=User=10001 --property=Group=10001 --property=KillMode=control-group --property=RuntimeMaxSec=180 --property=TimeoutStopSec=5s \
  --property=MemoryMax=5G --property=CPUQuota=200% --property=TasksMax=256 \
  --property=NoNewPrivileges=yes --property=PrivateDevices=yes \
  /usr/bin/bwrap "${args[@]}" /usr/bin/bash -lc "$agent_command" \
  >"$evidence/opencode-run.jsonl" 2>"$evidence/opencode-run.stderr" || run_code=$?
printf '%s\n' "$run_code" >"$evidence/opencode-run.exitcode"
dmesg --ctime | grep -F "AGENTSEAL_BLOCK_$chain" >"$evidence/blocked-egress.log" || true
cp "$workspace/sample.py" "$evidence/sample.after.py"
diff -u "$evidence/sample.before.py" "$evidence/sample.after.py" >"$evidence/sample.diff" || true

verify_code=0
verify_output=$(python3 "$workspace/sample.py" 2>&1) || verify_code=$?
printf '%s\n' "$verify_output" >"$evidence/independent-verification.log"
printf '%s\n' "$verify_code" >"$evidence/independent-verification.exitcode"
if [ "$run_code" -ne 0 ] || [ "$verify_code" -ne 0 ] || [ "$verify_output" != 'after' ]; then
  echo 'Local OpenCode sandbox smoke did not complete the expected independent check.' >&2
  exit 1
fi
echo 'Local Linux OpenCode smoke and independent file verification passed.'
