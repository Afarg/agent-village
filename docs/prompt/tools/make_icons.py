# Character icons, the same way as the existing ones in
# assets/custom/characters/icon/: a 64x64 crop of the bundle's front.png
# starting 2 px above the head and centered on the head, enlarged 2x with no
# smoothing (nearest neighbor) to 128x128, transparent background.
# Also written as <starter/characters>/<id>/icon.png (the dashboard's list icon).
#   python make_icons.py <starter/characters> <assets/custom/characters/icon> id [id ...]
import sys
import numpy as np
from PIL import Image

src, dst, ids = sys.argv[1], sys.argv[2], sys.argv[3:]
for cid in ids:
    im = Image.open(f"{src}/{cid}/front.png").convert("RGBA")
    a = np.array(im)[:, :, 3] > 0
    ys, xs = np.nonzero(a)
    top = int(ys.min())
    head = a[top:top + 40]  # the head: the top 40 rows of the character
    hx = np.nonzero(head)[1]
    cx = (int(hx.min()) + int(hx.max()) + 1) / 2
    x0 = max(0, min(im.width - 64, int(np.floor(cx - 32))))
    y0 = max(0, top - 2)
    canvas = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    canvas.alpha_composite(im.crop((x0, y0, x0 + 64, y0 + 64)))
    icon = canvas.resize((128, 128), Image.NEAREST)
    icon.save(f"{dst}/{cid}.png")
    icon.save(f"{src}/{cid}/icon.png")  # bundled too: the list icon (design 22 §5.4)
    print(cid, "crop at", (x0, y0))
