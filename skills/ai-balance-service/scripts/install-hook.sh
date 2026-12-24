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
if ! "$REPO_DIR/skills/ai-balance-service/scripts/sync-pi0wh.sh" >>"$LOG" 2>&1; then
  echo "ai-balance-service: pi0wh sync failed; see $LOG" >&2
fi
exit 0
HOOK
chmod +x "$HOOK"
echo "installed $HOOK"
