"""Gets photos ready for a batch: JPEG, 1400 pixels at most, with no hidden details such as location.

    python scripts/shrink-photos.py <output-folder> <photo> [<photo> ...]

The result matches what the app does in js/photo.js. Originals are only read. Needs Pillow.
"""
import sys
from pathlib import Path

from PIL import Image, ImageOps

MAX_SIDE = 1400


def shrink(source, folder):
    with Image.open(source) as opened:
        photo = ImageOps.exif_transpose(opened).convert("RGBA")
    photo.thumbnail((MAX_SIDE, MAX_SIDE))
    clean = Image.new("RGB", photo.size, "white")  # JPEG has no transparency
    clean.paste(photo, mask=photo.getchannel("A"))
    target = folder / f"{Path(source).stem}.jpg"
    if target.exists():
        raise SystemExit(f"{target} already exists, so it was left alone.")
    clean.save(target, "JPEG", quality=80)
    print(f"{target}  {target.stat().st_size // 1024} KB")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    output = Path(sys.argv[1])
    output.mkdir(parents=True, exist_ok=True)
    for name in sys.argv[2:]:
        shrink(name, output)
