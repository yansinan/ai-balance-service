# ai-balance-service

Provider balance / quota aggregation and normalization service behind LiteLLM.

This repository started as a fork of `epaper-balance` and is now the standalone
balance service. The e-Paper client lives in its own repository
[`yansinan/epaper-balance`](https://github.com/yansinan/epaper-balance)
(`feat/epaper-only` branch). Only the service code, compose file, README and
project skill remain here.

## Ownership

- **LiteLLM** is the only owner of provider inference API keys and the only egress
  for provider calls. It exposes the raw pass-through routes (`/balance/deepseek`,
  `/quota/minimax`, `/quota/stepfun`, `/quota/qwen`, `/spend/gemini`).
- **ai-balance-service** holds **no API keys**. It only requests the LiteLLM HTTPS
  gateway (`LITELLM_BASE_URL`), normalizes each provider's raw payload, and serves
  a single snapshot. The Qwen console Cookie and `bl` CLI are not API keys; they
  stay in `qwen-cli.docker` behind LiteLLM's `/quota/qwen` route.
- **nginx** is the public entry and cache/failover layer.
- **DSH plugin** only consumes `/quota` and renders it.

## Request flow

```
DSH plugin / any consumer
  → https://litellm.tail2e6efb.ts.net/quota
      external nginx
        ├─ LiteLLM /quota (registered pass-through)
        │     → http://serverhome.tail2e6efb.ts.net:8081/_ai-balance/quota
        │           internal nginx (not container-network dependent):
        │             cache 60s → pi0wh:4120 (primary) → serverhome ai-balance-service:4120 (backup)
        │
        └─ fallback if LiteLLM /quota is missing (404) or unavailable:
              → http://127.0.0.1:8081/_ai-balance/quota (same internal nginx)
```

Each ai-balance-service replica calls LiteLLM's raw routes through
`https://litellm.tail2e6efb.ts.net`, so the same service keeps working after
LiteLLM moves off serverhome (the pass-through target only uses the tailnet
hostname, never the Docker network name).

## API

- `GET /quota` (default) → `{ schema: "ai-balance/v1", generatedAt, providers: { deepseek, minimax, stepfun, qwen, free, gemini } }`
- `GET /quota?refresh=1` → bypass the shared nginx cache and the raw-route cache
  on the LiteLLM edge.
- `GET /api/balance/snapshot` → legacy flattened shape kept for old clients;
  the pi0wh e-Paper renderer still calls this endpoint, so it must stay.
- `GET /healthz` → `{ ok, service, version, schema, upstream, providers }`

Each provider object keeps the existing dsh-balance field names so the display
clients need minimal changes: `status`, `kind`, `topUpUrl`, `wallets` / `models`
/ `windows` / `credits` / `remainingPercent`, `reason` on failure. Every provider
fails independently; a total failure of the service returns 5xx so nginx can
fail over.

`free` is the aggregated PAYG free-tier quota behind the LiteLLM `Free` group (every account in `qwen-cli`'s `accounts.json` with `freeTier: true`: currently `mintgreen`, `qwen-payg`, `zcore`). `qwen-cli` queries `bl benefit free-tier --model-type text --all` for each CLI profile and returns per-account token-weighted Text-model averages in `free_accounts`; zero-balance models stay in the weighted average with their full token weight. Accounts with zero Text free-tier models (e.g. `zcore`, which only has Vision free quotas) are included as `status: ok, models: 0, remainingPercent: 100, note: no Text free-tier models`; the service shows them in `accounts` but excludes them from the weighted average. The service combines model-bearing accounts weighted by `totalTokens`, fails when any account fails, and reports a single `remainingPercent` with the per-account breakdown (`models`/`usableModels`/`totalTokens`/`note`) in `accounts`.

`qwen` consumes `qwen-cli`'s multi-account Token Plan snapshot (`accounts[]`):
it keeps the same single-row behaviour as before — the first configured account
with quota left, otherwise the last usable account — and exposes the selected
account in `account` (also reflected in `planName`, e.g. `Qwen Token Plan
(Mintgreen)`) plus every account in `accounts` for the display client. In the
current snapshot the selected account is `mintgreen` (the first with quota
left), not `zcore`. A specific account can be read directly from `qwen-cli`
with `GET /quota/token-plan?account=<name>` (or `GET /quota/free?account=<name>`).

A single transient network error or 502/503/504 response from the gateway is
retried once within the per-provider timeout. A snapshot where every provider
fails returns `503` (so nginx can try the standby replica) instead of a cached
`200`.

## Extending

Add a provider by dropping a module in `src/providers/` that exports:

```js
export default {
  id: 'provider-id',
  displayName: 'Provider',
  async read({ refresh }) {
    // callGateway(...) → normalize → return normalized provider object
  },
}
```

then register it in `src/providers/index.mjs`. The HTTP server, nginx and
display clients do not need provider-specific code changes.

## Environment

| Variable | Default | Purpose |
|---|---|---|
| `LITELLM_BASE_URL` | `https://litellm.tail2e6efb.ts.net` | single provider data source |
| `BALANCE_HOST` / `BALANCE_PORT` | `0.0.0.0` / `4120` | service listener |
| `BALANCE_UPSTREAM_TIMEOUT_MS` | `15000` | per-provider gateway timeout |
| `BALANCE_NODE_IMAGE` | `node:24-alpine` | serverhome x86_64 image; pi0wh (armv6) must keep an image with linux/arm/v6 (`node:20-alpine`) |
| `BALANCE_ACCESS_LOG` | `0` | `1` = log every non-`/healthz` request to stdout (timestamp method path query status from) for standby-backend usage counting |

No provider key, cookie or `bl` CLI is mounted into this container. Qwen Cookie
and `bl` stay in `qwen-cli.docker`, which LiteLLM calls.

### Counting usage of a standby backend

The nginx `ai_balance_pool` upstream on serverhome uses pi0wh as primary and the
serverhome container `ai-balance-service:4120` as `backup`, so the serverhome
instance only receives traffic when pi0wh fails. To count whether it ever gets
used, enable the access log there:

```sh
# on serverhome, .env next to compose.yaml
BALANCE_NODE_IMAGE=node:24-alpine
BALANCE_ACCESS_LOG=1
docker compose -f compose.yaml -f docker-compose.serverhome.yml up -d
```

`/healthz` probes are not logged, so an idle container keeps a single startup
line and no ongoing log growth. Check usage with:

```sh
docker logs ai-balance-service 2>&1 | grep -v '^ai-balance-service listening'
```

No output = no real request reached this backend since container start; any
line is `ISO-time METHOD path query status from=addr`. Docker's json-file
rotation is still `1m x 2`.

## Deploy

```sh
# serverhome backup (nginxNet, no host port)
docker compose -f compose.yaml -f docker-compose.serverhome.yml up -d

# pi0wh primary (armv6; node:20-alpine, publishes 0.0.0.0:4120)
docker compose -f compose.yaml -f docker-compose.pi0wh.yml up -d
```

Code is migrated from `ai-balance-service.docker` on serverhome to pi0wh with
the same compose files; keep both hosts on the same commit.

After every change on serverhome, run the publish flow saved in the skill:

```sh
/srv/dockers/ai-balance-service.docker/skills/ai-balance-service/scripts/publish.sh "docs: ..."
```

It commits, pushes to `origin`, rsyncs to pi0wh (keeping pi0wh `.env`),
restarts the pi0wh container and verifies `/healthz`. The post-commit hook
installed by `skills/ai-balance-service/scripts/install-hook.sh` also syncs
pi0wh after any manual commit.

The e-Paper renderer lives in
[`yansinan/epaper-balance`](https://github.com/yansinan/epaper-balance)
(`feat/epaper-only` branch), which consumes `/api/balance/snapshot` on pi0wh and
owns only the panel driver, renderer and systemd timer.

## Related repositories

- [`qwen-cli.docker`](https://github.com/yansinan/qwen-cli.docker) — Qwen/Bailian
  quota bridge + `bl` CLI gateway (serverhome, `nginxNet`, nginx `/qwen-cli/`).
  It serves the `accounts[]` / `free_accounts[]` snapshot consumed by this
  service through LiteLLM `/quota/qwen`. Change the schema in both repos
  together.
- [`nginx.docker`](https://github.com/yansinan/nginx.docker) — public 80/443
  `/quota` cache, internal 8081 `ai_balance_pool` (pi0wh primary,
  `ai-balance-service:4120` backup) and the `/qwen-cli/` route.
- [`dsh-balance`](https://github.com/yansinan/dsh-balance) — DSH Web UI plugin,
  consumes `/quota`; its x1tablet DSH profile links to
  `/home/dr/workspace/dsh-balance` (keep that directory).
- Source of truth for this repo: serverhome `/srv/dockers/ai-balance-service.docker`
  (submodule of `yansinan/dockers`); pi0wh runs the same compose files and must
  stay on the same commit. Project skill:
  [`skills/ai-balance-service/SKILL.md`](skills/ai-balance-service/SKILL.md).
