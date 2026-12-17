#!/usr/bin/env python3
"""Render a dsh-balance snapshot onto the Waveshare 2.13" e-Paper (212x104, 3-color).

Board: UC8151-family 212x104 three-color panel (epd2in13b_V3 driver). Two
bit-planes are produced: normal text goes on the black plane, warning values go
on the red plane using dsh-balance's own thresholds (wallet < 5 CNY, percent
<= 20%). The snapshot is the JSON served by dsh-balance's /api/balance route.

Preview without touching the panel:
    python3 render.py snapshot.json preview.png
"""
from __future__ import annotations

import json
import sys
from datetime import datetime
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

WIDTH, HEIGHT = 212, 104

FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
FONT_REG = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"

SYMBOLS = {"CNY": "¥", "USD": "$"}

TITLE_FONT_SIZE = 11
ROW_FONT_SIZE = 13
ROW_STEP = 17
ROW_TOP = 16
LABEL_X = 3
VALUE_X = 32
RULE_Y = 14

NORMAL, WARN, DANGER = 0, 1, 2
# Same thresholds as dsh-balance's client.js (MONEY_WARN/DANGER, PERCENT_WARN).
MONEY_WARN = 5.0
MONEY_DANGER = 1.0
PERCENT_WARN = 20.0
PREVIEW_RED = (190, 0, 0)


def _font(path: str, size: int):
    try:
        return ImageFont.truetype(path, size)
    except OSError:
        return ImageFont.load_default()


def _money(amount, currency) -> str:
    try:
        value = float(amount)
    except (TypeError, ValueError):
        return "—"
    symbol = SYMBOLS.get(str(currency), f"{currency} ")
    return f"{symbol}{value:.2f}"


def _pct(value) -> str:
    if not isinstance(value, (int, float)):
        return "—"
    decimals = 1 if value < 10 else 0
    return f"{value:.{decimals}f}%"


def _percent_severity(value) -> int:
    if not isinstance(value, (int, float)):
        return NORMAL
    if value <= 0:
        return DANGER
    if value <= PERCENT_WARN:
        return WARN
    return NORMAL


def _money_severity(amount) -> int:
    try:
        value = float(amount)
    except (TypeError, ValueError):
        return NORMAL
    if value < MONEY_DANGER:
        return DANGER
    if value < MONEY_WARN:
        return WARN
    return NORMAL


def rows_from_snapshot(snapshot: dict) -> list[tuple[str, str, int]]:
    """One (label, value, severity) row per provider, mirroring dsh-balance."""
    rows: list[tuple[str, str, int]] = []

    # DeepSeek: account balance in CNY (wallets array)
    ds = snapshot.get("deepseek") or {}
    ds_text, ds_level = "—", NORMAL
    if ds.get("status") == "ok" and ds.get("wallets"):
        wallet = ds["wallets"][0]
        ds_text = _money(wallet.get("total"), wallet.get("currency", "CNY"))
        ds_level = _money_severity(wallet.get("total"))
    elif ds.get("status") == "failed":
        ds_level = DANGER
    rows.append(("DS", ds_text, ds_level))

    # MiniMax: 5h + weekly Token Plan windows, or a pay-as-you-go balance
    mm = snapshot.get("minimax") or {}
    mm_text, mm_level = "—", NORMAL
    if mm.get("status") == "ok":
        if mm.get("kind") == "balance":
            mm_text = _money(mm.get("available"), mm.get("currency", "USD"))
        elif mm.get("models"):
            model = mm["models"][0]
            session = (model.get("session") or {}).get("remainingPercent")
            weekly = (model.get("weekly") or {}).get("remainingPercent")
            mm_text = f"5h {_pct(session)}  W {_pct(weekly)}"
            mm_level = max(_percent_severity(session), _percent_severity(weekly))
    elif mm.get("status") == "failed":
        mm_level = DANGER
    rows.append(("MM", mm_text, mm_level))

    # StepFun: subscription credits remaining
    sf = snapshot.get("stepfun") or {}
    if sf.get("status") == "ok":
        sf_text = _pct(sf.get("remainingPercent"))
        sf_level = _percent_severity(sf.get("remainingPercent"))
    else:
        sf_text = "—"
        sf_level = DANGER if sf.get("status") == "failed" else NORMAL
    rows.append(("SF", sf_text, sf_level))

    # Qwen: Token Plan windows (min of 5h/week/month); mark the Mintgreen account
    qw = snapshot.get("qwen") or {}
    if qw.get("status") == "ok":
        qw_text = _pct(qw.get("remainingPercent"))
        qw_level = _percent_severity(qw.get("remainingPercent"))
        if qw.get("account") == "mintgreen":
            qw_text += " MG"
    else:
        qw_text = "—"
        qw_level = DANGER if qw.get("status") == "failed" else NORMAL
    rows.append(("QW", qw_text, qw_level))

    # Gemini: month budget remaining (no provider balance endpoint exists)
    gm = snapshot.get("gemini") or {}
    if gm.get("status") == "ok":
        gm_text = _money(gm.get("remaining"), gm.get("currency", "CNY"))
        gm_level = _money_severity(gm.get("remaining"))
    else:
        gm_text = "—"
        gm_level = DANGER if gm.get("status") == "failed" else NORMAL
    rows.append(("GM", gm_text, gm_level))

    return rows


def _fetched_clock(snapshot: dict) -> str:
    raw = snapshot.get("fetchedAt")
    if isinstance(raw, str):
        try:
            return datetime.fromisoformat(raw.replace("Z", "+00:00")).astimezone().strftime("%H:%M")
        except ValueError:
            pass
    return datetime.now().strftime("%H:%M")


def render_planes(snapshot: dict) -> tuple[Image.Image, Image.Image]:
    """Draw the 5-provider board as 1-bit (black plane, red plane) 212x104 images."""
    black = Image.new("1", (WIDTH, HEIGHT), 255)
    red = Image.new("1", (WIDTH, HEIGHT), 255)
    black_draw = ImageDraw.Draw(black)
    red_draw = ImageDraw.Draw(red)

    title_font = _font(FONT_BOLD, TITLE_FONT_SIZE)
    label_font = _font(FONT_BOLD, ROW_FONT_SIZE)
    value_font = _font(FONT_REG, ROW_FONT_SIZE)

    black_draw.text((LABEL_X, 1), "LiteLLM Balance", font=title_font, fill=0)
    black_draw.text((WIDTH - 3, 1), _fetched_clock(snapshot), font=title_font, fill=0, anchor="ra")
    black_draw.line([(2, RULE_Y), (WIDTH - 3, RULE_Y)], fill=0, width=1)

    for index, (label, value, level) in enumerate(rows_from_snapshot(snapshot)):
        y = ROW_TOP + index * ROW_STEP
        black_draw.text((LABEL_X, y), label, font=label_font, fill=0)
        if level == NORMAL:
            black_draw.text((VALUE_X, y), value, font=value_font, fill=0)
        elif level == WARN:
            red_draw.text((VALUE_X, y), value, font=value_font, fill=0)
        else:
            red_draw.text((VALUE_X, y), value, font=label_font, fill=0)

    return black, red


def render_error_plane(message: str) -> Image.Image:
    """Black plane frame saying the balance-service could not be reached."""
    black = Image.new("1", (WIDTH, HEIGHT), 255)
    draw = ImageDraw.Draw(black)
    title_font = _font(FONT_BOLD, TITLE_FONT_SIZE)
    body_font = _font(FONT_REG, 12)

    draw.text((LABEL_X, 1), "LiteLLM Balance", font=title_font, fill=0)
    draw.text((WIDTH - 3, 1), datetime.now().strftime("%H:%M"), font=title_font, fill=0, anchor="ra")
    draw.line([(2, RULE_Y), (WIDTH - 3, RULE_Y)], fill=0, width=1)
    draw.text((LABEL_X, 24), "balance-service unreachable", font=title_font, fill=0)
    y = 44
    for line in message.splitlines()[:1]:
        words = line.split()
        current = ""
        for word in words:
            candidate = f"{current} {word}".strip()
            if draw.textlength(candidate, font=body_font) <= WIDTH - 2 * LABEL_X:
                current = candidate
            else:
                draw.text((LABEL_X, y), current, font=body_font, fill=0)
                y += 15
                current = word
        if current:
            draw.text((LABEL_X, y), current, font=body_font, fill=0)
            y += 15
    return black


def to_preview(black: Image.Image, red: Image.Image | None = None) -> Image.Image:
    """RGB composite for human inspection (red plane painted dark red)."""
    rgb = Image.new("RGB", (WIDTH, HEIGHT), (255, 255, 255))

    def mask_of(plane: Image.Image) -> Image.Image:
        return plane.convert("L").point(lambda value: 255 if value < 128 else 0)

    if red is not None:
        rgb.paste(PREVIEW_RED, (0, 0), mask_of(red))
    rgb.paste((0, 0, 0), (0, 0), mask_of(black))
    return rgb


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(__doc__)
        raise SystemExit(2)
    snapshot_path, out_path = Path(sys.argv[1]), Path(sys.argv[2])
    snapshot = json.loads(snapshot_path.read_text(encoding="utf-8"))
    black_plane, red_plane = render_planes(snapshot)
    to_preview(black_plane, red_plane).save(out_path)
    print(f"wrote {out_path}")
