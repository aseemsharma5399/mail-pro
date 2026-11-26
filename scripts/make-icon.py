"""Generates build/icon.png (1024px) and build/icon.ico for the installer.
Run: python scripts/make-icon.py"""
from PIL import Image, ImageDraw, ImageFilter

S = 1024
grad = Image.new("RGBA", (S, S))
top, bottom = (124, 108, 255), (192, 92, 245)
px = grad.load()
for y in range(S):
    for x in range(S):
        t = (x + y) / (2 * S)
        px[x, y] = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)) + (255,)

mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([40, 40, S - 40, S - 40], radius=230, fill=255)
icon = Image.new("RGBA", (S, S), (0, 0, 0, 0))
icon.paste(grad, (0, 0), mask)

# Envelope
d = ImageDraw.Draw(icon)
w = 34
x0, y0, x1, y1 = 232, 300, 792, 724
d.rounded_rectangle([x0, y0, x1, y1], radius=70, outline="white", width=w)
d.line([(x0 + 40, y0 + 50), (S // 2, 535), (x1 - 40, y0 + 50)], fill="white", width=w, joint="curve")
for cx, cy in [(x0 + 40, y0 + 50), (S // 2, 535), (x1 - 40, y0 + 50)]:
    d.ellipse([cx - w // 2, cy - w // 2, cx + w // 2, cy + w // 2], fill="white")
# Spark (the "studio" accent)
sx, sy, r = 780, 290, 92
d.polygon([(sx, sy - r), (sx + 26, sy - 26), (sx + r, sy), (sx + 26, sy + 26),
           (sx, sy + r), (sx - 26, sy + 26), (sx - r, sy), (sx - 26, sy - 26)], fill=(255, 214, 102))

icon.save("build/icon.png")
icon.save("build/icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print("ok")
