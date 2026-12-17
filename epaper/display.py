#!/usr/bin/env python3
"""Fetch the provider balance snapshot and show it on the 2.13" e-Paper HAT.

Data source: dsh-balance host shim on this machine (balance-service/host-shim.mjs),
which in turn queries the LiteLLM gateway with local fallbacks.

Run once (designed for a systemd timer):
    python3 display.py --once
Preview the PNG without touching the panel:
    python3 display.py --preview preview.png

Environment:
    BALANCE_SERVICE_URL   default http://127.0.0.1:4120
    EPD_VERSION           B_V3 (default: 212x104 UC8151 3-color, 2.13" HAT (B) old/V3),
                          D (212x104 UC8151 B/W), V3/V4 (250x122 SSD1680)
"""
from __future__ import annotations

import argparse
import importlib
import json
import os
import sys
import time
import urllib.request
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from render import render, render_error  # noqa: E402

SERVICE_URL = os.environ.get("BALANCE_SERVICE_URL", "http://127.0.0.1:4120")
DEFAULT_VERSION = os.environ.get("EPD_VERSION", "B_V3")
FETCH_TIMEOUT = 60

# version -> (driver module, two-buffer display(black, red)?)
DRIVERS = {
    "B_V3": ("epd2in13b_V3", True),
    "D": ("epd2in13d", False),
    "V3": ("epd2in13_V3", False),
    "V4": ("epd2in13_V4", False),
}


def load_driver(version: str):
    module_name, two_buffer = DRIVERS[version.upper()]
    return importlib.import_module(f"waveshare_epd.{module_name}"), two_buffer


def fetch_snapshot(base_url: str, timeout: int = FETCH_TIMEOUT) -> dict:
    request = urllib.request.Request(
        f"{base_url.rstrip('/')}/api/balance/snapshot",
        headers={"accept": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.load(response)


def show(image, version: str) -> None:
    module, two_buffer = load_driver(version)
    epd = module.EPD()
    epd.init()
    if two_buffer:
        # Three-color panel: black plane carries the text, red plane stays white.
        white = Image.new("1", image.size, 255)
        epd.display(epd.getbuffer(image), epd.getbuffer(white))
    else:
        epd.Clear(0xFF)
        epd.display(epd.getbuffer(image))
    time.sleep(2)  # let the panel settle before deep sleep
    epd.sleep()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", choices=sorted(DRIVERS), default=DEFAULT_VERSION)
    parser.add_argument("--once", action="store_true", help="draw one frame and exit (default)")
    parser.add_argument("--preview", metavar="OUT.png", help="write the rendered PNG and exit")
    parser.add_argument("--loop", type=int, metavar="SECONDS", help="keep refreshing in this process")
    args = parser.parse_args()

    while True:
        started = time.time()
        try:
            snapshot = fetch_snapshot(SERVICE_URL)
            image = render(snapshot)
        except Exception as error:  # noqa: BLE001 - error frame beats a crash loop
            message = f"{type(error).__name__}: {error}"
            image = render_error(message)
            snapshot = None
            print(f"ERROR {message}", flush=True)

        if args.preview:
            image.save(args.preview)
            print(f"wrote {args.preview}", flush=True)
            return 0

        show(image, args.version)
        print(f"updated at {time.strftime('%Y-%m-%d %H:%M:%S')}", flush=True)

        if args.loop is None:
            return 0
        remaining = args.loop - (time.time() - started)
        if remaining > 0:
            time.sleep(remaining)


if __name__ == "__main__":
    raise SystemExit(main())
