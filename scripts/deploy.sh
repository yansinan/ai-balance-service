#!/usr/bin/env bash
# Deploy epaper-balance + its dsh-balance dependency to pi0wh.
#
# Usage: ./scripts/deploy.sh [target-host]
#   target-host defaults to dr@192.168.1.79 (pi0wh on LAN)
#
# Steps:
#   1. rsync epaper-balance and dsh-balance checkouts
#   2. make sure the credential / cookie files exist (empty placeholders if not;
#      copy real ones separately, see README "凭据")
#   3. docker compose up -d  (node:20-alpine, no custom image)
#   4. install + enable the epaper systemd timer (host python, GPIO access)
set -euo pipefail

TARGET="${1:-dr@192.168.1.79}"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DSH_BALANCE_SRC="${DSH_BALANCE_SRC:-/home/dr/workspace/dsh-balance}"

echo "== sync epaper-balance -> ${TARGET}:/home/dr/epaper-balance"
rsync -az --delete \
  --exclude .git --exclude __pycache__ --exclude '*.png' \
  "${REPO_DIR}/" "${TARGET}:/home/dr/epaper-balance/"

echo "== sync dsh-balance -> ${TARGET}:/home/dr/dsh-balance"
rsync -az --delete \
  --exclude .git --exclude __pycache__ \
  "${DSH_BALANCE_SRC}/" "${TARGET}:/home/dr/dsh-balance/"

echo "== ensure credentials / cookie placeholders"
ssh "${TARGET}" '
  set -e
  mkdir -p ~/.config/balance-service ~/.dsh
  touch ~/.config/balance-service/credentials.env
  touch ~/.dsh/qwen-console-cookie ~/.dsh/qwen-console-cookie-mintgreen
  chmod 600 ~/.config/balance-service/credentials.env ~/.dsh/qwen-console-cookie ~/.dsh/qwen-console-cookie-mintgreen
'

echo "== start balance-service container"
ssh "${TARGET}" 'cd /home/dr/epaper-balance && docker compose up -d --pull missing'

echo "== install epaper systemd timer"
for unit in epaper-balance.service epaper-balance.timer; do
  scp -q "${REPO_DIR}/systemd/${unit}" "${TARGET}:/tmp/${unit}"
done
ssh "${TARGET}" 'sudo install -m 644 /tmp/epaper-balance.service /tmp/epaper-balance.timer /etc/systemd/system/ && rm -f /tmp/epaper-balance.service /tmp/epaper-balance.timer && sudo systemctl daemon-reload && sudo systemctl enable --now epaper-balance.timer'

echo "== done. Verify on target:"
echo "  docker ps --filter name=balance-service"
echo "  curl -s http://127.0.0.1:4120/healthz"
echo "  curl -s http://127.0.0.1:4120/api/balance/snapshot | python3 -m json.tool | head"
echo "  systemctl list-timers epaper-balance.timer"
echo "  journalctl -u epaper-balance.service -n 20 --no-pager"
