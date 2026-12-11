# Usage: python check.py <starter dir>  (run from img_to_pixcel_app with its venv)
import os, sys
import numpy as np
from PIL import Image
from scipy import ndimage
sys.path.insert(0, os.getcwd())
from app.background_removal import remove_background
from app.crop import crop_and_center
root = sys.argv[1]
for cid in sorted(os.listdir(root)):
    im = Image.open(os.path.join(root, cid, "front.png")).convert("RGB")
    arr = np.array(im).astype(int)
    bg = np.all(arr == (232, 232, 232), axis=2)
    lab, n = ndimage.label(~bg)
    sizes = sorted(ndimage.sum(~bg, lab, range(1, n + 1)), reverse=True)
    border_ok = bg[0].all() and bg[-1].all() and bg[:, 0].all() and bg[:, -1].all()
    try:
        crop_and_center(remove_background(im)); pose = "ok"
    except Exception as e:
        pose = f"ERROR {e}"
    print(f"{cid}: size={im.size} border-plain={border_ok} non-bg pieces={n} (largest {int(sizes[0])}, others {[int(s) for s in sizes[1:4]]}) converter={pose}")
