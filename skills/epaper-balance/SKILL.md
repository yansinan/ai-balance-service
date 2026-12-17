---
name: epaper-balance
description: Use when operating or changing the epaper-balance e-ink dashboard.
version: 1.0.0
author: Hermes Agent
license: MIT
metadata:
  hermes:
    tags: [epaper, eink, balance, litellm, pi-zero, systemd]
    related_skills: [waveshare-epaper-hat, litellm-gateway-ops]
---

# epaper-balance 项目技能

本仓库 `/home/dr/workspace-hermes/epaper-balance` 是一个**独立 git 仓库**（嵌套在 `workspace-hermes` 下，但自身有 `.git`，与 dsh-balance 仓库无文件混放；dsh-balance 只是外部依赖，部署时单独同步到 pi 的 `/home/dr/dsh-balance` 并只读挂载进容器）。远端 `origin = git@github.com:yansinan/epaper-balance.git`（main 分支）；commit/push 前须得到用户明确批准。本技能已通过 symlink `~/.hermes/skills/epaper-balance` → 仓库 `skills/epaper-balance/` 注册，直接改仓库里的 SKILL.md 即生效。

pi0wh 也在 tailnet 上（`100.66.66.79` / `pi0wh.tail2e6efb.ts.net`，Tailscale 1.106.6，按 pi0w 的官方 raspbian trixie 源安装）。

功能：pi0wh（Raspberry Pi Zero，192.168.1.79）上每 10 分钟读取 LiteLLM 各家账号余额，画到 Waveshare 2.13" 三色墨水屏（UC8151 212×104 老版 B HAT，`epd2in13b_V3` 驱动，黑+红双平面）。

## 架构（记住这个分工）

```
epaper-balance（此仓库，独立）
├─ balance-service/host-shim.mjs   最小 Node 宿主，挂 dsh-balance 的 /api/balance
├─ compose.yaml                    node:20-alpine 容器（arm/v6），端口 4120
├─ epaper/display.py               拉快照 → render → 刷屏（systemd timer 每 10min）
├─ epaper/render.py                PIL 渲染（默认竖屏 104×212，EPD_LAYOUT=landscape 可切横屏）
├─ epaper/waveshare_epd/           vendored 官方驱动
├─ systemd/epaper-balance.service  oneshot，带 SupplementaryGroups=gpio spi
├─ systemd/epaper-balance.timer    每 10 分钟
├─ scripts/deploy.sh               rsync 仓库 + dsh-balance 到 pi0wh，装 systemd
└─ skills/epaper-balance/          本技能
```

- 宿主 Python 独占 GPIO/SPI；容器只做 HTTP 取数。
- 数据源：pi0wh 上容器 `http://127.0.0.1:4120/api/balance/snapshot`（`?refresh=1` 跳缓存），上游为 LiteLLM 网关 `http://192.168.1.203/litellm/hermes`。
- 服务对局域网开放：`http://192.168.1.79:4120/healthz`。

## 常用操作

```sh
# 改完代码先做预览（不用刷屏）
rsync -a --delete epaper/ dr@192.168.1.79:/home/dr/epaper-balance/epaper/ --exclude waveshare_epd/__pycache__
ssh dr@192.168.1.79 'cd /home/dr/epaper-balance/epaper && python3 display.py --preview /tmp/p.png'
# 预览后把 png 取回本地放大看，或用 PIL 检查墨迹 bbox / 弱通道空白

# 立即刷一帧（走 systemd，确保 gpio 权限和 HOME/cwd 正确）
ssh dr@192.168.1.79 'sudo systemctl start epaper-balance.service; journalctl -u epaper-balance.service -n 5 --no-pager'

# 定时器
ssh dr@192.168.1.79 'systemctl status epaper-balance.timer; systemctl start epaper-balance.timer'
# 测试刷屏前务必 systemctl stop epaper-balance.timer，否则 10 分钟 tick 会覆盖测试图

# 完整部署（含 dsh-balance 同步、容器、systemd）
cd /home/dr/workspace-hermes/epaper-balance && ./scripts/deploy.sh
```

## 环境变量（display.py）

| 变量 | 默认 | 说明 |
|---|---|---|
| `EPD_VERSION` | `B_V3` | `B_V3`=UC8151 212×104 三色（BUSY 低有效）；`D`=同尺寸黑白；`V3/V4`=250×122 SSD1680 |
| `EPD_LAYOUT` | `portrait` | `portrait`=104×212 竖屏（设备立放）；`landscape`=212×104 横屏 |
| `EPD_ROTATE` | 竖屏 `0` / 横屏 `180` | 0/90/180/270，刷屏前对两平面做旋转 |
| `BALANCE_SERVICE_URL` | `http://127.0.0.1:4120` | 快照服务地址 |

## 面板物理缺陷与布局约束（不要“修好”它，绕开它）

这块旧 UC8151 面板（FPC `WFT0213CZ16`）有固定弱驱动通道（网格测试定位，2026-12-18）：

- **RAM X 23..29**：7 条源极列弱 → 横屏是一条 ~7px 横带；竖屏是 x=24..29 的竖带。
- **RAM X 79**：1 条源极列弱（横屏 y=24 线缺失；竖屏 x=79 竖线）。
- **RAM Y 88**：1 条栅极行弱（竖屏 y=88 横线）。

因此竖屏布局（`render.py` 常量）：
- `GUTTER_X=(24,30)`：x=24..29 必须保持空白（标签 x≤23，数值从 x=31 起，标题 `LiteLLM` 从 x=30 起）。
- `WEAK_ROW_Y=88`：落在 MM 与 SF 之间的空隙（`P_ROW_TOPS=[28,55,95,127,159]`）。
- 数值列宽 72px：16px 字 `93% MG` 占 67px 放得下；MM 两行用 13px。
- 改布局后必须程序化验证：`gutter 列墨迹 == 0`、`第 88 行墨迹 == 0`、ink bbox 在画布内。
- 用户观察到该弱带在刷屏的“全白相位”会消失、强弱随帧变化 → 这是弱驱动而非断线；可实验同帧双刷（`Clear` → `display` → `display`）或延长静置来控制，但必须拍照片确认最终帧干净后才写进 `display.py`。

排查手法（详见全局技能 `waveshare-epaper-hat` 和其 `references/panel-defect-localization.md`）：
- 全黑帧：白带还在=死列，淡灰线=弱列；
- 网格图（白底+1px 边框+每 8px 横竖线）→ 用 PIL 数值剖面找缺线/暗带，别只看照片；
- 逻辑坐标换 RAM：横屏 `getbuffer` 把 canvas `(x,y)` 映到 RAM `X=y, Y=211−x`；竖屏 1:1；`EPD_ROTATE=180` 让逻辑行 r 落到 RAM X=103−r。

## 已知运维注意点

- 三色全刷一整轮约 60–70s（`Clear()` ~26s + `display()` ~26s + 结算），先 `Clear()` 再 `display()` 防残影；`TimeoutStartSec=120` 兜底 BUSY 卡死。
- systemd unit 必须有 `SupplementaryGroups=gpio spi`、`WorkingDirectory=/home/dr`、`Environment=HOME=/home/dr`，否则 gpiozero sysfs 导出报 `Errno 22`（手动 ssh 跑正常不代表 systemd 正常，务必用 `systemctl start` 验证）。
- `pgrep -f display.py` 经 ssh 会匹配自身命令行 → 用 `pgrep -f '[d]isplay.py'`。
- 凭据只在 pi 本地 `~/.config/balance-service/credentials.env`（600）+ `~/.dsh/qwen-console-cookie*`，不进仓库。
- `/spend/gemini` 当前网关未放行 → GM 行显示 `—`。
- pi0wh 无 CJK 字体，界面全 ASCII。
- 告警阈值沿用 dsh-balance：金额 <5 元 / 百分比 ≤20% 走红平面；<1 元 / 0% 红色加粗。
- `compose.yaml` 改动（如日志限额 `json-file max-size=1m max-file=2`）需要单独 scp 到 pi 的 `/home/dr/epaper-balance/compose.yaml` 并 `docker compose up -d` 重建才生效（`rsync epaper/` 不会同步它）。
- pi0wh 上的 qwen-quota-bridge 旁路实例在 `/home/dr/qwen-bridge-gateway/`（`qwen-bridge.service` + compose，绑 `100.66.66.79:4101`），生产仍在 x1 的 `100.66.66.249:4101`；迁机/引流见 `litellm-gateway-ops` 的 `references/provider-quota-and-budget-routing.md`。

## 修改后的验收顺序

1. `python3 display.py --preview out.png` → 数值检查 bbox 与弱通道空白；
2. 停 timer → `systemctl start epaper-balance.service` → 看 journal 有 `updated at ...` 且 exit 0；
3. 请用户拍照片确认方向/清晰；必要时用 `EPD_ROTATE` 调整；
4. 恢复 timer；清理临时图片/脚本（scratch 和 pi 的 /home/dr 下）。
