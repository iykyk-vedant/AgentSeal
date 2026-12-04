#!/usr/bin/env sh
set -eu

mkdir -p "${HOME:-/root}/.ssh"
chmod 700 "${HOME:-/root}/.ssh"

if [ -n "${AGENTSEAL_SNAPSHOT_DIR:-}" ]; then
  mkdir -p "${AGENTSEAL_SNAPSHOT_DIR}"
fi
if [ -n "${AGENTSEAL_RECORDER_EVIDENCE_DIR:-}" ]; then
  mkdir -p "${AGENTSEAL_RECORDER_EVIDENCE_DIR}"
fi

sa_key_file=""
if [ -n "${GOOGLE_APPLICATION_CREDENTIALS:-}" ] && [ -r "${GOOGLE_APPLICATION_CREDENTIALS}" ]; then
  sa_key_file="${GOOGLE_APPLICATION_CREDENTIALS}"
elif [ -r "/etc/secrets/gcp-sa.json" ]; then
  sa_key_file="/etc/secrets/gcp-sa.json"
elif [ -n "${GCP_SA_KEY_BASE64:-}" ]; then
  sa_key_file="/tmp/agentseal-gcp-sa.json"
  printf '%s' "${GCP_SA_KEY_BASE64}" | base64 -d > "${sa_key_file}"
  chmod 600 "${sa_key_file}"
elif [ -n "${GCP_SA_KEY_JSON:-}" ]; then
  sa_key_file="/tmp/agentseal-gcp-sa.json"
  printf '%s' "${GCP_SA_KEY_JSON}" > "${sa_key_file}"
  chmod 600 "${sa_key_file}"
fi

if [ -n "${sa_key_file}" ]; then
  gcloud auth activate-service-account --key-file="${sa_key_file}" --quiet
  gcloud config set project "${AGENTSEAL_GCP_PROJECT:-basebugbunty}" --quiet
  gcloud config set compute/zone "${AGENTSEAL_GCP_ZONE:-us-central1-a}" --quiet
elif [ "${AGENTSEAL_GCP_RUNNER_ENABLED:-false}" = "true" ]; then
  echo "AGENTSEAL_GCP_RUNNER_ENABLED=true requires GCP service-account credentials (GOOGLE_APPLICATION_CREDENTIALS, /etc/secrets/gcp-sa.json, GCP_SA_KEY_BASE64, or GCP_SA_KEY_JSON)." >&2
  exit 1
fi

exec node /app/apps/api/dist/server.js
