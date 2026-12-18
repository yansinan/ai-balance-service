# ai-balance-service

Provider balance / quota aggregation and normalization service behind LiteLLM.

This repository started as `epaper-balance` (the Waveshare e-Paper dashboard on
pi0wh) and was forked to become the standalone balance service. The e-Paper
renderer remains in `epaper/` as one consumer, but the main deliverable is now
the Node service in `src/`.

## Ownership

- **LiteLLM** is the only owner of provider inference API keys and the only egress
  for provider calls. It exposes the raw pass-through routes (`/balance/deepseek`,
  `/quota/minimax`, `/quota/stepfun`, `/quota/qwen`, `/spend/gemini`).
- **ai-balance-service** holds **no API keys**. It only requests the LiteLLM HTTPS
  gateway (`LITELLM_BASE_URL`), normalizes each provider's raw payload, and serves
  a single snapshot. The Qwen console Cookie is not an API key; it remains in the
  Qwen bridge on the balance side, behind LiteLLM's `/quota/qwen` route.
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
        │             cache 60s → pi0wh:4120 (primary) → x1tablet:4120 (backup)
        │
        └─ fallback if LiteLLM /quota is missing (404) or unavailable:
              → http://127.0.0.1:8081/_ai-balance/quota (same internal nginx)
```

Each ai-balance-service replica calls LiteLLM's raw routes through
`https://litellm.tail2e6efb.ts.net`, so the same service keeps working after
LiteLLM moves off serverhome (the pass-through target only uses the tailnet
hostname, never the Docker network name).

## API

- `GET /quota` (default) → `{ schema: "ai-balance/v1", generatedAt, providers: { deepseek, minimax, stepfun, qwen, gemini } }`
- `GET /quota?refresh=1` → bypass the shared nginx cache and the raw-route cache
  on the LiteLLM edge.
- `GET /api/balance/snapshot` → legacy flattened shape kept for old clients;
  the cleaned e-Paper repository now calls `/quota` and flattens `providers`.
- `GET /healthz` → `{ ok, service, version, schema, upstream, providers }`

Each provider object keeps the existing dsh-balance field names so the display
clients need minimal changes: `status`, `kind`, `topUpUrl`, `wallets` / `models`
/ `windows` / `credits` / `remainingPercent`, `reason` on failure. Every provider
fails independently; a total failure of the service returns 5xx so nginx can
fail over.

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
| `BALANCE_NODE_IMAGE` | `node:20-alpine` | pi0wh armv6 image; use `node:24-alpine` on x1tablet |

No provider key, cookie or `bl` CLI is mounted into this container. Qwen Cookie
stays in the balance-side Qwen bridge that LiteLLM calls.

## Deploy

```sh
# x1tablet (node:24-alpine already present)
BALANCE_NODE_IMAGE=node:24-alpine docker compose up -d

# pi0wh (armv6; node:20-alpine)
docker compose up -d
```

On pi0wh the legacy `balance-service` container was replaced by
`ai-balance-service`; its old container was stopped (not deleted) for rollback.
`/var/lib/...` state is not used.

The repository still carries the old e-Paper renderer (`epaper/`), its systemd
timer and the original host shim (`balance-service/host-shim.mjs`, legacy
reference) from the fork. The cleaned e-Paper repository is now maintained at
[`yansinan/epaper-balance`](https://github.com/yansinan/epaper-balance)
(`feat/epaper-only` branch), where it calls `/quota` and keeps only the panel
driver/renderer/timer.

## e-Paper (legacy consumer, unchanged hardware notes)

Waveshare 2.13" UC8151 212×104 three-colour HAT on pi0wh; `epaper/display.py`
runs from the systemd timer every 10 minutes and reads the local compatibility
snapshot. See git history / previous `epaper-balance` README for the detailed
panel wiring and weak-channel layout notes; those layout constraints still apply
if the renderer is changed.
