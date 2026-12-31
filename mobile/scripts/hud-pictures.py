#!/usr/bin/env python3
"""Makes assets/hud/*.png from the web app's client/src/assets/hud/*.webp (needs Pillow). See src/draw/pictures.ts."""
from pathlib import Path

from PIL import Image

mobile = Path(__file__).resolve().parent.parent
out = mobile / "assets/hud"
out.mkdir(parents=True, exist_ok=True)
for file in sorted((mobile.parent / "client/src/assets/hud").glob("*.webp")):
    Image.open(file).convert("RGBA").save(out / f"{file.stem}.png", optimize=True)
