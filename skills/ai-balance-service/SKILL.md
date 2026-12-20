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
- provider adapter：`src/providers/*.mjs`，在 `src/providers/index.mjs` 注册。`headroom.mjs` 是唯一非余额 provider（`kind:"metric"`）：经 LiteLLM 网关 `https://litellm.tail2e6efb.ts.net/headroom/stats` 读 `tokens.savings_percent`（总转发输入口径，容器启动起累计）→ `savingsPercent`，同时带 `newInputSavingsPercent`（`tokens.new_input_savings_percent`，新输入压缩率；**墨水屏 HR 行显示的就是这个**）、`tokensBefore`、`tokensSaved`。`LITELLM_BASE_URL` 必须是根域名（不能带 `/hermes`，否则 `/hermes/headroom/stats` 404）。
- 解析函数从 `dsh-balance` 复用，集中在 `src/normalize.mjs`。
- 输出：`/quota` → `{schema:"ai-balance/v1", generatedAt, providers:{...}}`（含 `headroom` 指标项）；`/api/balance/snapshot` 为旧版扁平兼容格式；`/healthz`。纯 EPaper 仓库（`epaper-balance`）消费 `/api/balance/snapshot` 并渲染 6 行（DS/MM/SF/QW/GM/HR）。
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

## 备用后端（x1）使用计数

内部 nginx 的 `ai_balance_pool` 把 x1tablet 配为 `backup`，只有 pi0wh 主后端失败（`max_fails=2 fail_timeout=30s`）才会被用到。要判断 x1 是否可以安全停掉，最简单的是给它开访问日志（`src/server.mjs` 的 `BALANCE_ACCESS_LOG=1`）：

```sh
# x1tablet：.env（repo 已 gitignore）里有
BALANCE_NODE_IMAGE=node:24-alpine
BALANCE_ACCESS_LOG=1
LITELLM_BASE_URL=https://litellm.tail2e6efb.ts.net
# 重建（-u 见下方注意）
env -u LITELLM_BASE_URL docker compose rm -sf && env -u LITELLM_BASE_URL docker compose create && docker start ai-balance-service

# 查看是否有真实请求到过 x1（空闲时只有 1 行 listening）
docker logs ai-balance-service 2>&1 | grep -v '^ai-balance-service listening'
```

- 任何一行形如 `2026-12-18T12:31:54.912Z GET /quota 200 from=172.22.0.1` 就是一次真实调用（带时间、方法、路径、状态、来源）。
- `/healthz` 不记日志，所以空闲时日志不会增长（容器日志仍是 `1m x 2` 轮转）；`BALANCE_ACCESS_LOG` 默认 `0`，不影响 pi0wh 的常规实例。
- **重建坑**：Hermes 终端环境里可能已导出 `LITELLM_BASE_URL=http://litellm:4000`；docker compose 的 shell 环境优先级高于 `.env`/默认值，会把它带进容器（x1 容器内解析不了该主机名，`/quota` 会变全失败但 HTTP 仍 200）。重建前务必 `env -u LITELLM_BASE_URL`，或显式 `LITELLM_BASE_URL=https://litellm.tail2e6efb.ts.net docker compose ...`，并用 `docker inspect ai-balance-service --format '{{range .Config.Env}}{{println .}}{{end}}'` 核对。

## 已知注意

- `pi0wh` 上原 `balance-service` 容器已停止但未删除，作为回滚点；新容器名为 `ai-balance-service`。
- 旧 `/quota/all` raw 聚合接口已从架构中移除（`quota_all.py` 不再挂载）。
- 手动刷新依赖 `?refresh=1` 穿透内部 nginx 缓存与 provider 原始路由缓存。
- Gemini 预算依赖 LiteLLM 的 `/spend/gemini`；LiteLLM 未加载该路由时返回 `status:"unavailable", reason:"litellm:http-404"`，不要伪造 0。
