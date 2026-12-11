# Usage: python prepare_source_cut.py <starter dir> <out preview dir> <model> [--write]
# Removes the background, keeps the character (largest blob + blobs touching it),
# drops the soft floor shadow, and puts it on a plain light-gray 1024 square
# at about 65% of the height. Originals go to <id>/original/front.png (--write).
# Also writes <id>/front_cutout.png (transparent background, same placement).
import os, sys, shutil
import numpy as np
from PIL import Image
from scipy import ndimage
from rembg import remove, new_session

root, out, model = sys.argv[1], sys.argv[2], sys.argv[3]
write = "--write" in sys.argv
os.makedirs(out, exist_ok=True)
sess = new_session(model)
BG = (232, 232, 232)
SIZE, FILL = 1024, 0.65
for cid in sorted(os.listdir(root)):
    d = os.path.join(root, cid)
    src = os.path.join(d, "original", "front.png")
    if not os.path.exists(src):
        src = os.path.join(d, "front.png")
    im = Image.open(src).convert("RGB")
    rgba = remove(im, session=sess).convert("RGBA")
    arr = np.array(rgba).astype(np.float64)
    a = arr[:, :, 3]
    safe = np.where(a > 0, a, 255)
    arr[:, :, :3] = np.clip(arr[:, :, :3] * (255.0 / safe[:, :, None]), 0, 255)  # un-premultiply (see app/background_removal.py)
    solid = a > 128
    lab, n = ndimage.label(solid)
    if n:
        sizes = ndimage.sum(solid, lab, range(1, n + 1))
        main = int(np.argmax(sizes)) + 1
        keep = (lab == main) | np.isin(lab, [i + 1 for i, s in enumerate(sizes) if s > 0.02 * sizes.max()])
        keep = ndimage.binary_dilation(keep, iterations=3)
        a = np.where(keep, a, 0)
    a = np.where(a < 40, 0, a)  # soft shadow / haze
    # a floor shadow attached to the feet: semi-transparent pixels in the
    # bottom rows of the figure
    ys0 = np.nonzero(a > 128)[0]
    if len(ys0):
        t0, b0 = ys0.min(), ys0.max()
        low = int(b0 - 0.06 * (b0 - t0))
        a[low:, :] = np.where(a[low:, :] < 200, 0, a[low:, :])
    # whatever is left that is not connected to the character (shadow and
    # grass fragments by the feet) goes
    lab2, n2 = ndimage.label(a > 0)
    if n2:
        s2 = ndimage.sum(a > 0, lab2, range(1, n2 + 1))
        big = [i + 1 for i, v in enumerate(s2) if v >= 0.02 * s2.max()]
        a = np.where(np.isin(lab2, big), a, 0)
    arr[:, :, 3] = a
    cut = Image.fromarray(arr.astype(np.uint8), "RGBA")
    ys, xs = np.nonzero(a > 128)
    l, t, r, b = xs.min(), ys.min(), xs.max() + 1, ys.max() + 1
    ratio = (r - l) / (b - t)
    cut = cut.crop((l, t, r, b))
    scale = SIZE * FILL / (b - t)
    cut = cut.resize((max(1, round((r - l) * scale)), round((b - t) * scale)), Image.LANCZOS)
    cutout = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))  # transparent, same placement
    cutout.alpha_composite(cut, ((SIZE - cut.width) // 2, (SIZE - cut.height) // 2))
    canvas = Image.new("RGBA", (SIZE, SIZE), BG + (255,))
    canvas.alpha_composite(cutout)
    res = canvas.convert("RGB")
    res.save(os.path.join(out, f"{cid}.png"))
    print(f"{cid}: w/h={ratio:.2f}{'  OVER 0.75' if ratio > 0.75 else ''}")
    if write:
        os.makedirs(os.path.join(d, "original"), exist_ok=True)
        if not os.path.exists(os.path.join(d, "original", "front.png")):
            shutil.move(os.path.join(d, "front.png"), os.path.join(d, "original", "front.png"))
        res.save(os.path.join(d, "front.png"))
        # the cut-out itself: the converter uses it instead of removing the
        # background again (pixelize_starter.py; white clothes on the gray
        # background were lost by u2netp)
        cutout.save(os.path.join(d, "front_cutout.png"))
