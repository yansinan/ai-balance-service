#!/usr/bin/env bash
# Sync ai-balance-service from serverhome (source of truth) to pi0wh primary.
# Preserves pi0wh's .env (armv6 needs node:20-alpine), restarts the container,
# and verifies /healthz plus zero rsync drift.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
TARGET_HOST="${PI0WH_HOST:-pi0wh}"
TARGET_DIR="/home/dr/ai-balance-service"
RSYNC_EXCLUDE=(--exclude='.git' --exclude='.env' --exclude='__pycache__' --exclude='*.bak*')
SSH_OPTS=(-F "$HOME/.ssh/config" -o BatchMode=yes -o ConnectTimeout=10)

echo "== sync ${REPO_DIR}/ -> ${TARGET_HOST}:${TARGET_DIR}/"
rsync -az --delete "${RSYNC_EXCLUDE[@]}" "${REPO_DIR}/" "${TARGET_HOST}:${TARGET_DIR}/"

echo "== restart ai-balance-service on ${TARGET_HOST}"
ssh "${SSH_OPTS[@]}" "$TARGET_HOST" "cd ${TARGET_DIR} && env -u LITELLM_BASE_URL docker compose -f compose.yaml -f docker-compose.pi0wh.yml up -d --force-recreate"

echo "== health check"
for i in 1 2 3 4 5; do
  if out=$(ssh "${SSH_OPTS[@]}" "$TARGET_HOST" 'curl -fsS --max-time 5 http://127.0.0.1:4120/healthz' 2>/dev/null); then
    echo "$out"
    break
  fi
  [ "$i" = 5 ] && { echo "pi0wh health check failed" >&2; exit 1; }
  sleep 2
done

drift=$(rsync -azn --delete --itemize-changes "${RSYNC_EXCLUDE[@]}" "${REPO_DIR}/" "${TARGET_HOST}:${TARGET_DIR}/")
if [ -n "$drift" ]; then
  echo "pi0wh still differs:" >&2
  echo "$drift" >&2
  exit 1
fi
echo "== pi0wh synced"
