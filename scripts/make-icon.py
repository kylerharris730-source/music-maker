"""Draws the app icon: an FM waveform on the app's dark tile. Writes
electron/icon.ico (all Windows sizes), electron/icon.png, and
electron/icon-mac.png, smaller in its square as Mac icons are."""
import math
import sys
from pathlib import Path
from PIL import Image, ImageDraw

out = Path(sys.argv[1] if len(sys.argv) > 1 else 'electron')
S = 1024
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle([40, 40, S - 40, S - 40], radius=210, fill=(26, 28, 34, 255), outline=(52, 56, 66, 255), width=14)

# A frequency-modulated sine, drawn by stamping dots (PIL's thick lines break up on curves).
r = 34
steps = 3000
for i in range(steps + 1):
    t = i / steps
    x = 190 + t * (S - 380)
    y = S / 2 - 220 * math.sin(2 * math.pi * 1.5 * t + 0.7 * math.sin(2 * math.pi * 1.5 * t))
    d.ellipse([x - r, y - r, x + r, y + r], fill=(255, 138, 61, 255))

out.mkdir(parents=True, exist_ok=True)
img.resize((256, 256), Image.LANCZOS).save(out / 'icon.png')
img.save(out / 'icon.ico', sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
mac = Image.new('RGBA', (S, S), (0, 0, 0, 0))
side = round(S * 824 / (S - 80))   # makes the tile Apple's 824 of 1024
mac.paste(img.resize((side, side), Image.LANCZOS), ((S - side) // 2, (S - side) // 2))
mac.save(out / 'icon-mac.png')
print('wrote', out / 'icon.ico')
