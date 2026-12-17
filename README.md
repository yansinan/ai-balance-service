# epaper-balance

在 Waveshare 2.13inch e-Paper HAT（实测为 UC8151 系列 212×104 三色板，跑 `epd2in13b_V3` 驱动；黑平面画正文，红平面画告警值）上显示各家模型账号余额/额度。

- 数据抓取**原样复用** [dsh-balance](https://github.com/yansinan/dsh-balance)：网关优先，回落本地 key、Qwen cookie / Mintgreen 备用账号 / `bl` CLI、MiniMax 平台探测、缓存与脱敏，全部来自它的 `index.js`，本仓库不重写任何 provider 逻辑。
- 本仓库只加 `balance-service/host-shim.mjs`：给 dsh-balance 的 cordis 插件补一个最小宿主上下文，把它的 `/api/balance` 路由挂到普通 `node:http` 上，跑在 pi0wh 的 `node:20-alpine` 容器里（arm/v6）。
- 服务常驻 pi0wh（`http://192.168.1.79:4120`），以后所有客户端都可以直接拉 `/api/balance/snapshot`。
- `epaper/display.py` 每 10 分钟拉快照 → PIL 画 212×104 1-bit 图 → 全刷 → 深睡。

## 架构

```
epaper/display.py (pi0wh host, python3 + GPIO, systemd timer 10min)
   GET http://127.0.0.1:4120/api/balance/snapshot
        │
balance-service 容器 (node:20-alpine, pi0wh :4120)
   host-shim.mjs ← import dsh-balance/index.js（原样）
        │  gateway 优先，失败回落本地凭据
LiteLLM gateway http://192.168.1.203/litellm/hermes
        ├─ /balance/deepseek
        ├─ /quota/minimax
        ├─ /quota/stepfun
        ├─ /quota/qwen
        └─ /spend/gemini  (当前 nginx 403，显示 —)
```

## 屏幕显示

```
LiteLLM Balance       14:38
──────────────────────────
DS ¥9.90
MM 5h 14%  W 82%
SF 1.2%
QW 95% MG
GM —
```

- DS = DeepSeek 账户余额（CNY）
- MM = MiniMax Token Plan 5 小时 / 周窗口剩余
- SF = StepFun 订阅 Credits 剩余
- QW = Qwen Token Plan 剩余（MG = Mintgreen 备用账号）
- GM = Gemini 月度预算剩余（网关未挂 `/spend/gemini` 时显示 —）

## 硬件与接线

Waveshare 2.13inch e-Paper HAT —— 这块板背面只印 `2.13inch e-Paper HAT`（无 V 号），实测是 **UC8151 系 212×104 三色老版**（FPC 型号 `WF10213C216`/WFT0213CZ16，`epd2in13b_V3` 驱动一次刷通，刷新时 BUSY 低约 26s）。
8PIN 直插 40PIN 排针（Pi Zero 需焊排针，或 8PIN 排线）：

| e-Paper | 树莓派 BCM GPIO | 40PIN 物理脚 |
|---|---|---|
| VCC | 3.3V | 1 |
| GND | GND | 6 |
| DIN | GPIO10 (MOSI) | 19 |
| CLK | GPIO11 (SCLK) | 23 |
| CS | GPIO8 (CE0) | 24 |
| DC | GPIO25 | 22 |
| RST | GPIO17 | 11 |
| BUSY | GPIO24 | 18 |

- SPI：`/boot/firmware/config.txt` 里 `dtparam=spi=on`（已启用），重启后存在 `/dev/spidev0.0`；`dtoverlay=nospi10` 只在 `[pi5]` 段，对 Pi Zero 无影响。
- 依赖：`python3-pil`、`python3-spidev`、`python3-gpiozero`、`fonts-dejavu-core`（apt），用户 `dr` 在 `spi`/`gpio` 组。
- 版本/驱动对应（`display.py` 的 `DRIVERS`，env `EPD_VERSION`）：
  - `B_V3`（默认）→ `epd2in13b_V3`：212×104 UC8151 三色（黑+红两平面），**BUSY 低有效**（`while busy==0` 等刷新结束），全刷 ~26s
  - `D` → `epd2in13d`：212×104 UC8151 黑白，BUSY 低有效
  - `V3`/`V4` → `epd2in13_V3/V4`：250×122 SSD1680，**BUSY 高有效**（`while busy==1`）
  - 踩过的坑：V4 驱动在板上表现为 init 卡死在复位后的 `ReadBusy`（因为 UC8151 空闲时 BUSY=1，被 SSD1680 驱动当成忙），`init_fast()` 能绕过但刷不出图——**BUSY 极性不匹配是版本判定信号**，不是接线问题。
- 驱动 `epaper/waveshare_epd/` vendored 自官方仓库 [waveshare/e-Paper](https://github.com/waveshare/e-Paper)（`RaspberryPi_JetsonNano/python/lib/waveshare_epd`，2026-12-17 经 jsdelivr 取 master：`epdconfig.py`、`epd2in13b_V3.py`、`epd2in13d.py`、`epd2in13_V3.py`、`epd2in13_V4.py`、`epd2in13.py`，MIT）。

## Docker（pi0wh / ARMv6）

Docker 官方包已不支持 ARMv6，所以用 Raspbian trixie 自带的 armhf 包：

```sh
sudo apt-get install -y docker.io docker-compose
sudo usermod -aG docker dr        # 重新登录后免 sudo
sudo systemctl enable --now docker
docker pull node:20-alpine        # 官方镜像带 linux/arm/v6
```

容器不自定义镜像：`node:20-alpine` 直接挂载 `balance-service/`（shim）和 `/home/dr/dsh-balance`（index.js）运行。

## 部署

```sh
./scripts/deploy.sh                 # rsync 到 dr@192.168.1.79 + docker compose up + 装 timer
```

凭据（本地回退；网关优先，可全空）：
- `~/.config/balance-service/credentials.env`（chmod 600），参考 `balance-service/credentials.env.example`
- Qwen cookie 文件 `~/.dsh/qwen-console-cookie`、`~/.dsh/qwen-console-cookie-mintgreen`
- `deploy.sh` 只创建空占位文件，真实值需手动放（从持有凭据的机器 scp）。

## 接口

- `GET http://192.168.1.79:4120/healthz` → `{"ok":true,"routes":["/api/balance"]}`
- `GET http://192.168.1.79:4120/api/balance/snapshot` → dsh-balance 快照 JSON
- `GET .../api/balance/snapshot?refresh=1` → 跳过 60s 缓存

## 文件

- `compose.yaml` — `node:20-alpine` 运行 balance-service
- `balance-service/host-shim.mjs` — dsh-balance 宿主 shim（只提供 ctx + HTTP 外壳）
- `epaper/display.py` — 取快照 + 刷屏（支持 `--preview out.png`、`--loop SECONDS`）
- `epaper/render.py` — 212×104 渲染（全 ASCII）
- `epaper/waveshare_epd/` — 官方驱动
- `systemd/epaper-balance.service` + `.timer` — 每 10 分钟刷一次
- `scripts/deploy.sh` — 部署脚本

## 注意

- 墨水屏建议 ≥180s 刷新间隔；默认 10 分钟一次全刷（清屏）+ `sleep()` 深睡。
- pi0wh 无中文字体，界面全 ASCII。
- 每次刷新前先 `Clear()` 清底再 `display()`（避免残影灰带），整轮约 60–70s；systemd oneshot `TimeoutStartSec=120` 兜底 BUSY 卡死。
- 屏幕在壳里是倒装的：`EPD_ROTATE=180`（默认）在刷屏前翻转两个平面；`EPD_ROTATE=0` 可关。
- 告警色用面板红平面：沿用 dsh-balance 阈值（DeepSeek/Gemini <5 元、百分比 ≤20% 显示红色；<1 元 / 0% 红色加粗）。
- dsh-balance 升到 v1.9.0：新增 `gateway/quota_all.py`（LiteLLM 里挂 `/quota/all` 一次返回各家原始响应，别名 `/quota`，nginx 60s 共享缓存）和无前缀额度端点；`/quota/all` 与 `/spend/gemini` 需重启 serverhome 的 LiteLLM 后才会出现。
- `/spend/gemini` 经 nginx 403（serverhome 侧需加 location 放行），修好后 GM 行自动出现金额。
- 4120 端口绑定在 LAN 上（0.0.0.0），仅家庭内网可见；余额数据不是密钥，但如不放心可改 compose 的 ports 绑定。
