#!/usr/bin/env bash
# Install post-commit hook so every manual commit also syncs pi0wh immediately.
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
HOOK="$(git -C "$REPO_DIR" rev-parse --git-path hooks/post-commit)"
mkdir -p "$(dirname "$HOOK")"
cat > "$HOOK" <<'HOOK'
#!/usr/bin/env bash
[ -n "${SKIP_PI0WH_SYNC:-}" ] && exit 0
REPO_DIR="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
LOG="${HOME}/.hermes/cache/logs/ai-balance-sync.log"
mkdir -p "$(dirname "$LOG")"
(
  cd "$REPO_DIR"
  env -u LITELLM_BASE_URL docker compose -f compose.yaml -f docker-compose.serverhome.yml up -d --force-recreate
  "$REPO_DIR/skills/ai-balance-service/scripts/sync-pi0wh.sh"
) >>"$LOG" 2>&1 || echo "ai-balance-service: deploy/sync failed; see $LOG" >&2
exit 0
HOOK
chmod +x "$HOOK"
echo "installed $HOOK"
