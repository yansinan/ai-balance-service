---
name: ai-balance-service
description: Operate or extend the standalone AI balance/quota aggregation service behind LiteLLM.
version: 0.4.0
author: yansinan
license: MIT
metadata:
  hermes:
    tags: [balance, quota, litellm, nginx, tailscale, ai-balance-service]
    related_skills: [litellm-gateway-ops]
---

# ai-balance-service 项目技能

独立仓库：[`yansinan/ai-balance-service.docker`](https://github.com/yansinan/ai-balance-service.docker)（由 `epaper-balance` fork，位于 serverhome `/srv/dockers/ai-balance-service.docker` 子模块）。它向 LiteLLM HTTPS 网关取各 provider 原始额度，做归一化后输出统一 `/quota`，供 DSH 插件、墨水屏和其他应用消费。

## 职责边界（不要破坏）

- **API key 只在 LiteLLM**。balance 服务不持有任何 provider key、不直连 provider API。
- **Qwen Cookie / `bl` 留在 qwen-cli**：由 serverhome 的 `qwen-cli.docker` 持有（LiteLLM `/quota/qwen` 的后端，nginx 内部路由 `/qwen-cli/`）；balance 服务只调用 LiteLLM 的 `/quota/qwen`，解析 `accounts[] + free_accounts[]` 多账号快照。
- **插件只做薄展示**：DSH Host 的 `/api/balance/snapshot` 只是同源代理，没有 provider 解析/回退/凭据逻辑。
- **nginx 管入口和冗余**。

## 请求链路

```
客户端 → https://litellm.tail2e6efb.ts.net/quota
  → 外部 nginx：优先 LiteLLM /quota（pass-through）
       → http://serverhome.tail2e6efb.ts.net:8081/_ai-balance/quota
            → 内部 nginx 缓存 60s → pi0wh:4120（主）→ serverhome `ai-balance-service:4120`（备，nginxNet）
  → 若 LiteLLM /quota 尚未加载(404)或不可用：外部 nginx 直接回退到 127.0.0.1:8081/_ai-balance/quota
```

- 内部 nginx `listen 8081`（宿主已发布 `8081:8081`，可用 LAN/Tailscale 访问；不要写 `nginx:8081` 作为 LiteLLM target，因为 LiteLLM 计划迁出 serverhome）。
- 外部 nginx 片段：`/srv/dockers/nginx.docker/conf.d/sites/quota-root.conf`（`/quota` 优先 LiteLLM，`error_page 404 502 503 504 = @ai_balance_fallback`）。
- 内部池：`conf.d/14-ai-balance-internal.conf`（upstream `ai_balance_pool`，cache key `ai-balance:v1`，`X-Balance-Cache`/`X-Balance-Upstream`）。

## 服务实现

- 入口：`src/server.mjs`；配置：`src/config.mjs`；请求 LiteLLM：`src/upstream.mjs`。
- provider adapter：`src/providers/*.mjs`，在 `src/providers/index.mjs` 注册。
- 解析函数从 `dsh-balance` 复用，集中在 `src/normalize.mjs`。
- 输出：`/quota` → `{schema:"ai-balance/v1", generatedAt, providers:{...}}`；`/api/balance/snapshot` 为旧版扁平兼容格式（pi0wh 的 epaper `display.py` 仍在调用它，必须保留）；`/healthz`。
- 容器：基础 `compose.yaml` + 主机覆盖文件：serverhome 用 `-f docker-compose.serverhome.yml`（`nginxNet`，不发布端口，容器名 `ai-balance-service`）；pi0wh 用 `-f docker-compose.pi0wh.yml`（发布 `0.0.0.0:4120`）。镜像：serverhome `node:24-alpine`；pi0wh 是 armv6，需保留支持 linux/arm/v6 的镜像（`node:20-alpine`）。只挂载 `src/` 与 `package.json`，不挂凭据。
- Qwen 多账号：`parseQwenSnapshot()` 取 `accounts[]` 中第一个有余额的账号，否则最后一个可用账号；当前选中账号在 `account`（`planName` 带 `(Mintgreen)` 等后缀），每个账号在 `accounts` 里保留，单账号可用 qwen-cli `GET /quota/token-plan?account=<name>` / `GET /quota/free?account=<name>` 查看。
- Free 多账号：`free_accounts[]` 现在为 3 个账号（`mintgreen`、`qwen-payg`、`zcore`）。`zcore` 无 Text 免费模型（只有 Vision 免费额度），qwen-cli 返回 `status=ok, models=0, remainingPercent=100, note=no Text free-tier models`；balance 保留该账号在 `accounts`（显示为 3/3），但不把它计入加权平均。

## 常用验证

```sh
curl -s https://litellm.tail2e6efb.ts.net/quota
curl -s https://litellm.tail2e6efb.ts.net/quota?refresh=1 -D - -o /dev/null
curl -s http://100.66.66.203:8081/_ai-balance/quota -D - -o /dev/null
curl -s http://100.66.66.79:4120/healthz
curl -s http://serverhome.tail2e6efb.ts.net:8081/qwen-cli/healthz
```

期望：`/quota` 返回 200；缓存头 `MISS/EXPIRED/HIT/BYPASS`；停掉 pi0wh 容器时 `X-Balance-Upstream` 出现 `100.66.66.79:4120, ai-balance-service:4120`（或解析后的容器地址）并返回 serverhome 备实例的响应。

## LiteLLM 侧

LiteLLM DB `LiteLLM_Config.general_settings.pass_through_endpoints`（通过 `POST /config/update` 更新）注册：

```yaml
- path: "/quota"
  target: "http://serverhome.tail2e6efb.ts.net:8081/_ai-balance/quota"
  methods: ["GET"]
  timeout: 30
  auth: false
```

通过 LiteLLM Admin API `POST /config/update`（master key）更新 DB 后，由 30s 周期的 DB 配置 reload 自动生效，无需重启 LiteLLM（serverhome 实例在 endpoint 内立刻 `add_deployment`，Helix 实例 ≤30s 跟上）；之前由外部 nginx 的 fallback 保证可用。不要使用容器网络名（`nginx:8081`）作为 target。

## 备用后端（serverhome）使用计数

内部 nginx 的 `ai_balance_pool` 把 serverhome 的 `ai-balance-service:4120` 配为 `backup`，只有 pi0wh 主后端失败（`max_fails=2 fail_timeout=30s`）才会被用到。要判断调用量，开访问日志（`src/server.mjs` 的 `BALANCE_ACCESS_LOG=1`）：

```sh
# serverhome：.env（repo 已 gitignore）里有
BALANCE_NODE_IMAGE=node:24-alpine
BALANCE_ACCESS_LOG=1
LITELLM_BASE_URL=https://litellm.tail2e6efb.ts.net
docker compose -f compose.yaml -f docker-compose.serverhome.yml up -d

docker logs ai-balance-service 2>&1 | grep -v '^ai-balance-service listening'
```

- 任何一行形如 `2026-12-18T12:31:54.912Z GET /quota 200 from=172.22.0.1` 就是一次真实调用（带时间、方法、路径、状态、来源）。
- `/healthz` 不记日志，所以空闲时日志不会增长（容器日志仍是 `1m x 2` 轮转）；`BALANCE_ACCESS_LOG` 默认 `0`。
- **重建坑**：Hermes 终端环境里可能已导出 `LITELLM_BASE_URL=http://litellm:4000`；docker compose 的 shell 环境优先级高于 `.env`/默认值，会把它带进容器（`/quota` 会变全失败但 HTTP 仍 200）。重建前务必 `env -u LITELLM_BASE_URL`，或显式 `LITELLM_BASE_URL=https://litellm.tail2e6efb.ts.net docker compose ...`，并用 `docker inspect ai-balance-service --format '{{range .Config.Env}}{{println .}}{{end}}'` 核对。

## 发布流程（提交 → 推送 → 同步 pi0wh，每次变更后执行）

源码真相只在 serverhome `/srv/dockers/ai-balance-service.docker`；pi0wh 没有 .git，靠 rsync 保持同 commit。每次改动后运行：

```sh
# 一次完成 commit、push、同步 pi0wh（需填写 commit message）
/srv/dockers/ai-balance-service.docker/skills/ai-balance-service/scripts/publish.sh "feat: ..."

# 只同步 pi0wh（保留 pi0wh 的 .env，重启并校验 /healthz 与零漂移）
/srv/dockers/ai-balance-service.docker/skills/ai-balance-service/scripts/sync-pi0wh.sh
```

- `sync-pi0wh.sh`：`rsync -az --delete`（排除 `.git`、`.env`、`__pycache__`、`*.bak*`）→ `pi0wh:/home/dr/ai-balance-service`；在 pi0wh 用 `env -u LITELLM_BASE_URL docker compose -f compose.yaml -f docker-compose.pi0wh.yml up -d --force-recreate` 重启，校验 `127.0.0.1:4120/healthz`，并再次 dry-run 确认无漂移。
- **pi0wh 的 `.env` 必须保留 `BALANCE_NODE_IMAGE=node:20-alpine`**（armv6），serverhome 是 `node:24-alpine`，所以 `.env` 不参与同步。
- **自动化**：serverhome 已安装 post-commit hook（`scripts/install-hook.sh` 可重装），每次手动 `git commit` 后自动重启 serverhome 备实例并运行 `sync-pi0wh.sh`，日志 `/home/dr/.hermes/cache/logs/ai-balance-sync.log`；`publish.sh` 内部用 `SKIP_PI0WH_SYNC=1` 避免重复同步。
- **前提**：serverhome `~/.ssh/config` 有 `Host pi0wh` 且免密登录；pi0wh `~/.ssh/authorized_keys` 已加入 serverhome 的公钥（2026-12-24）。

## 相关仓库

- `qwen-cli.docker`：serverhome `/srv/dockers/qwen-cli.docker`，提供 `/quota/qwen` 的 `accounts[] + free_accounts[]` 快照（多账号、Cookie + CLI 竞速、`bl` API）；快照 schema 变更需两个仓库同步。
- `dsh-balance`：插件消费 `https://litellm.tail2e6efb.ts.net/quota`；x1tablet 的 DSH profile link 指向 `/home/dr/workspace/dsh-balance`，别删该目录。
- `nginx.docker`：8081 `ai_balance_pool` 与 `/qwen-cli/` 路由。
- 源码真相在 serverhome `/srv/dockers/ai-balance-service.docker`（dockers 子模块）；pi0wh 用同一套 compose 文件部署，保持同 commit。

## 已知注意

- `pi0wh` 与 serverhome 都运行容器名 `ai-balance-service`；pi0wh 是主（host 4120），serverhome 是备（nginxNet 内 `ai-balance-service:4120`，无 host 端口）。两台保持同一 commit 同步更新。
- 旧 `/quota/all` raw 聚合接口已从架构中移除（`quota_all.py` 不再挂载）。
- 手动刷新依赖 `?refresh=1` 穿透内部 nginx 缓存与 provider 原始路由缓存。
- Gemini 预算依赖 LiteLLM 的 `/spend/gemini`；LiteLLM 未加载该路由时返回 `status:"unavailable", reason:"litellm:http-404"`，不要伪造 0。
