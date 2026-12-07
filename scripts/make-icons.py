"""Regenerate extension icons from the approved logo. Requires Pillow."""
from pathlib import Path

from PIL import Image

root = Path(__file__).resolve().parents[1]
with Image.open(root / "assets/kodehub-logo.png") as logo:
    for size in (16, 32, 48, 128):
        icon = logo.resize((size, size), Image.Resampling.LANCZOS)
        icon.save(root / f"public/icons/kodehub-copper-{size}.png")
