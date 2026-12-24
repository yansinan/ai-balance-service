#!/usr/bin/env bash
# Commit -> push -> sync pi0wh. Run after every change to this repo.
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_DIR"

if [ -n "$(git status --porcelain)" ]; then
  if [ -z "${1:-}" ]; then
    echo "usage: $0 <commit message>" >&2
    exit 2
  fi
  git add -A
  SKIP_PI0WH_SYNC=1 git commit -m "$1"
fi
git push origin HEAD
echo "== restart serverhome backup"
env -u LITELLM_BASE_URL docker compose -f compose.yaml -f docker-compose.serverhome.yml up -d --force-recreate
"$REPO_DIR/skills/ai-balance-service/scripts/sync-pi0wh.sh"
