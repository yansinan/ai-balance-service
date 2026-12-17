#!/usr/bin/env python3
"""Render a dsh-balance snapshot onto the Waveshare 2.13" e-Paper (212x104, 1-bit).

This board is the UC8151-family 212x104 version (epd2in13b_V3 driver; three
color panels run with an all-white red plane). The snapshot is the JSON served
by dsh-balance's /api/balance route (see ../balance-service). All text is ASCII
on purpose: the pi0wh image ships only DejaVu fonts, no CJK font.

Usage for a preview without touching the panel:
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


def rows_from_snapshot(snapshot: dict) -> list[tuple[str, str]]:
    """One (label, value) row per provider, mirroring dsh-balance's readout."""
    # DeepSeek: account balance in CNY (wallets array)
    ds = snapshot.get("deepseek") or {}
    ds_text = "—"
    if ds.get("status") == "ok" and ds.get("wallets"):
        wallet = ds["wallets"][0]
        ds_text = _money(wallet.get("total"), wallet.get("currency", "CNY"))

    # MiniMax: 5h + weekly Token Plan windows, or a pay-as-you-go balance
    mm = snapshot.get("minimax") or {}
    mm_text = "—"
    if mm.get("status") == "ok":
        if mm.get("kind") == "balance":
            mm_text = _money(mm.get("available"), mm.get("currency", "USD"))
        elif mm.get("models"):
            model = mm["models"][0]
            session = _pct((model.get("session") or {}).get("remainingPercent"))
            weekly = _pct((model.get("weekly") or {}).get("remainingPercent"))
            mm_text = f"5h {session}  W {weekly}"

    # StepFun: subscription credits remaining
    sf = snapshot.get("stepfun") or {}
    sf_text = _pct(sf.get("remainingPercent")) if sf.get("status") == "ok" else "—"

    # Qwen: Token Plan windows (min of 5h/week/month); mark the Mintgreen account
    qw = snapshot.get("qwen") or {}
    qw_text = "—"
    if qw.get("status") == "ok":
        qw_text = _pct(qw.get("remainingPercent"))
        if qw.get("account") == "mintgreen":
            qw_text += " MG"

    # Gemini: month budget remaining (no provider balance endpoint exists)
    gm = snapshot.get("gemini") or {}
    gm_text = _money(gm.get("remaining"), gm.get("currency", "CNY")) if gm.get("status") == "ok" else "—"

    return [
        ("DS", ds_text),
        ("MM", mm_text),
        ("SF", sf_text),
        ("QW", qw_text),
        ("GM", gm_text),
    ]


def _fetched_clock(snapshot: dict) -> str:
    raw = snapshot.get("fetchedAt")
    if isinstance(raw, str):
        try:
            return datetime.fromisoformat(raw.replace("Z", "+00:00")).astimezone().strftime("%H:%M")
        except ValueError:
            pass
    return datetime.now().strftime("%H:%M")


def render(snapshot: dict) -> Image.Image:
    """Draw the 5-provider balance board as a 1-bit 212x104 image."""
    image = Image.new("1", (WIDTH, HEIGHT), 255)
    draw = ImageDraw.Draw(image)

    title_font = _font(FONT_BOLD, TITLE_FONT_SIZE)
    label_font = _font(FONT_BOLD, ROW_FONT_SIZE)
    value_font = _font(FONT_REG, ROW_FONT_SIZE)

    draw.text((LABEL_X, 1), "LiteLLM Balance", font=title_font, fill=0)
    draw.text((WIDTH - 3, 1), _fetched_clock(snapshot), font=title_font, fill=0, anchor="ra")
    draw.line([(2, RULE_Y), (WIDTH - 3, RULE_Y)], fill=0, width=1)

    for index, (label, value) in enumerate(rows_from_snapshot(snapshot)):
        y = ROW_TOP + index * ROW_STEP
        draw.text((LABEL_X, y), label, font=label_font, fill=0)
        draw.text((VALUE_X, y), value, font=value_font, fill=0)

    return image


def render_error(message: str) -> Image.Image:
    """A frame that says the balance-service could not be reached."""
    image = Image.new("1", (WIDTH, HEIGHT), 255)
    draw = ImageDraw.Draw(image)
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
    return image


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(__doc__)
        raise SystemExit(2)
    snapshot_path, out_path = Path(sys.argv[1]), Path(sys.argv[2])
    snapshot = json.loads(snapshot_path.read_text(encoding="utf-8"))
    render(snapshot).save(out_path)
    print(f"wrote {out_path}")
