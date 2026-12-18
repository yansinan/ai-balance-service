---
name: ai-balance-service
description: Operate or extend the standalone AI balance/quota aggregation service behind LiteLLM.
version: 0.1.0
author: yansinan
license: MIT
metadata:
  hermes:
    tags: [balance, quota, litellm, nginx, tailscale, ai-balance-service]
    related_skills: [litellm-gateway-ops]
---

# ai-balance-service 项目技能

独立仓库：[`yansinan/ai-balance-service`](https://github.com/yansinan/ai-balance-service)（由 `epaper-balance` fork）。它向 LiteLLM HTTPS 网关取各 provider 原始额度，做归一化后输出统一 `/quota`，供 DSH 插件、墨水屏和其他应用消费。

## 职责边界（不要破坏）

- **API key 只在 LiteLLM**。balance 服务不持有任何 provider key、不直连 provider API。
- **Qwen Cookie 留在 Balance 侧**：由 Qwen bridge 持有（LiteLLM `/quota/qwen` 的后端）；balance 服务只调用 LiteLLM 的 `/quota/qwen`。
- **插件只做薄展示**：DSH Host 的 `/api/balance/snapshot` 只是同源代理，没有 provider 解析/回退/凭据逻辑。
- **nginx 管入口和冗余**。

## 请求链路

```
客户端 → https://litellm.tail2e6efb.ts.net/quota
  → 外部 nginx：优先 LiteLLM /quota（pass-through）
       → http://serverhome.tail2e6efb.ts.net:8081/_ai-balance/quota
            → 内部 nginx 缓存 60s → pi0wh:4120（主）→ x1tablet:4120（备）
  → 若 LiteLLM /quota 尚未加载(404)或不可用：外部 nginx 直接回退到 127.0.0.1:8081/_ai-balance/quota
```

- 内部 nginx `listen 8081`（宿主已发布 `8081:8081`，可用 LAN/Tailscale 访问；不要写 `nginx:8081` 作为 LiteLLM target，因为 LiteLLM 计划迁出 serverhome）。
- 外部 nginx 片段：`~/workspace/dockers/nginx.docker/conf.d/sites/quota-root.conf`（`/quota` 优先 LiteLLM，`error_page 404 502 503 504 = @ai_balance_fallback`）。
- 内部池：`conf.d/14-ai-balance-internal.conf`（upstream `ai_balance_pool`，cache key `ai-balance:v1`，`X-Balance-Cache`/`X-Balance-Upstream`）。

## 服务实现

- 入口：`src/server.mjs`；配置：`src/config.mjs`；请求 LiteLLM：`src/upstream.mjs`。
- provider adapter：`src/providers/*.mjs`，在 `src/providers/index.mjs` 注册。
- 解析函数从 `dsh-balance` 复用，集中在 `src/normalize.mjs`。
- 输出：`/quota` → `{schema:"ai-balance/v1", generatedAt, providers:{...}}`；`/api/balance/snapshot` 为旧版扁平兼容格式；`/healthz`。纯 EPaper 仓库（`epaper-balance` 的 `feat/epaper-only`）已改用 `/quota` 并展开 `providers`。
- 容器：`compose.yaml`，`node:20-alpine`（pi0wh）/ `node:24-alpine`（x1tablet）；只挂载 `src/` 与 `package.json`，不挂凭据。

## 常用验证

```sh
curl -s https://litellm.tail2e6efb.ts.net/quota
curl -s https://litellm.tail2e6efb.ts.net/quota?refresh=1 -D - -o /dev/null
curl -s http://100.66.66.203:8081/_ai-balance/quota -D - -o /dev/null
curl -s http://100.66.66.79:4120/healthz
curl -s http://100.66.66.249:4120/healthz
```

期望：`/quota` 返回 200；缓存头 `MISS/EXPIRED/HIT/BYPASS`；停掉 pi0wh 容器时 `X-Balance-Upstream` 出现 `100.66.66.79:4120, 100.66.66.249:4120` 并返回 x1 的响应。

## LiteLLM 侧

`~/workspace/liteLLM.docker/config.yaml` 的 `general_settings.pass_through_endpoints` 注册：

```yaml
- path: "/quota"
  target: "http://serverhome.tail2e6efb.ts.net:8081/_ai-balance/quota"
  methods: ["GET"]
  timeout: 30
  auth: false
```

该路由要等 LiteLLM 重建（`docker compose up -d`）后才生效；之前由外部 nginx 的 fallback 保证可用。不要使用容器网络名（`nginx:8081`）。

## 已知注意

- `pi0wh` 上原 `balance-service` 容器已停止但未删除，作为回滚点；新容器名为 `ai-balance-service`。
- 旧 `/quota/all` raw 聚合接口已从架构中移除（`quota_all.py` 不再挂载）。
- 手动刷新依赖 `?refresh=1` 穿透内部 nginx 缓存与 provider 原始路由缓存。
- Gemini 预算依赖 LiteLLM 的 `/spend/gemini`；LiteLLM 未加载该路由时返回 `status:"unavailable", reason:"litellm:http-404"`，不要伪造 0。
