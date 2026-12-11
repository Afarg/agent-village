# Usage: python prepare_source_clean.py <starter dir> - paint out pieces outside the character
# (front.png, and front_cutout.png when there is one)
import os, sys
import numpy as np
from PIL import Image
from scipy import ndimage
root = sys.argv[1]
for cid in sorted(os.listdir(root)):
    p = os.path.join(root, cid, "front.png")
    arr = np.array(Image.open(p).convert("RGB"))
    diff = np.abs(arr.astype(int) - 232).max(axis=2)
    lab, n = ndimage.label(diff > 12); sizes = ndimage.sum(diff > 12, lab, range(1, n + 1)); main = int(np.argmax(sizes)) + 1
    filled = ndimage.binary_fill_holes(ndimage.binary_closing(lab == main, iterations=3))
    drop = np.zeros(diff.shape, bool)
    for i in range(n):
        if i + 1 != main and not filled[lab == i + 1].any(): drop |= lab == i + 1
    drop = ndimage.binary_dilation(drop, iterations=2) & ~ndimage.binary_dilation(lab == main, iterations=1) & (diff > 0)
    arr[drop] = (232, 232, 232)
    Image.fromarray(arr).save(p)
    cp = os.path.join(root, cid, "front_cutout.png")  # keep the cut-out the same
    if os.path.exists(cp):
        co = np.array(Image.open(cp).convert("RGBA"))
        co[drop, 3] = 0
        Image.fromarray(co, "RGBA").save(cp)
    print(cid, "painted", int(drop.sum()), "px")
