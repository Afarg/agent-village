# Makes the blink/walk bundle for img/starter/<id>/pixel/ with ani_convert_app,
# then widens the blink to each eye's real size. Run with ani_convert_app's venv,
# from that folder:
#   .venv\Scripts\python.exe ..\docs\prompt\tools\animate_starter.py ..\img\starter <out root> [id ...]
# <out root>/<id>/ gets front.png, front_blink.png, front_walk1/2.png, anim-manifest.json
# (normally <out root> = ..\starter\characters).
#
# Eye centers: data/eye_overrides/<id>.json (ani_convert_app's own hand-set
# eye positions), so the app's blink lands on the eyes. Then close_eyes()
# redoes the blink over each whole eye (EYE_BOXES): make_blink_frame() paints a
# fixed 6x6 patch at output 128, which leaves the rim of these characters'
# larger (8-10 px) eyes showing. The app itself is left unchanged so the
# existing characters stay as they are.
import os, sys
sys.path.insert(0, os.getcwd())
from pathlib import Path
import numpy as np
from PIL import Image
from app import eye_overrides
from app.bundle import process_bundle
from app.blink import OUTLINE_COLOR

# Each eye's box on the 128px final image, (x0, x1, y0, y1) inclusive, read off
# a gridded zoom of pixel/front.png (left eye, right eye as seen on screen).
EYE_BOXES = {
    "animal-character-cat": ((40, 51, 40, 52), (66, 79, 40, 52)),
    "business-character-e": ((46, 56, 44, 51), (67, 78, 44, 51)),
    "business-character-f": ((49, 56, 43, 50), (66, 77, 43, 50)),
    "business-character-g": ((51, 57, 39, 43), (67, 73, 39, 43)),
    "business-character-h": ((50, 58, 42, 49), (69, 77, 41, 49)),
    "business-character-i": ((47, 56, 41, 46), (69, 75, 40, 46)),
    "business-character-j": ((45, 54, 47, 54), (65, 75, 47, 54)),
    "casual-character-a": ((49, 55, 45, 51), (67, 76, 45, 51)),
    "casual-character-b": ((48, 55, 47, 53), (69, 75, 46, 53)),
    "casual-character-c": ((49, 56, 40, 46), (69, 75, 40, 46)),
    "casual-character-d": ((49, 55, 42, 49), (66, 73, 42, 49)),
    "casual-character-e": ((44, 50, 44, 50), (60, 69, 44, 50)),
}


# Closed-eye line color where the eyelash's own color doesn't suit (the cat's
# darkest eye color is its green pupil): the outline color instead.
LINE_COLOR = {"animal-character-cat": "outline"}


def close_eyes(front, blink, boxes, line=None):
    """Fills each eye box with the skin color the app chose for its blink and
    draws one closed-eye line (a shallow downward curve) in the eyelash's
    color - the darkest pixel along the upper eyelash of both eyes (the box's
    top rows and the row above; the pupil can be a dark blue/green), one color
    for both eyes - so the eye reads as closed rather than missing."""
    f = np.array(front.convert("RGBA"))
    b = np.array(blink.convert("RGBA"))
    if line is None:
        best = None
        for x0, x1, y0, y1 in boxes:
            band = f[max(0, y0 - 1):y0 + 2, x0:x1 + 1]
            for px in band[band[:, :, 3] > 0]:
                if best is None or int(px[:3].astype(int).sum()) < int(best.astype(int).sum()):
                    best = px[:3].copy()
        line = best
    for x0, x1, y0, y1 in boxes:
        cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
        fill = b[cy, cx, :3].copy()  # the app painted its patch at the eye center
        for yy in range(y0, y1 + 1):
            for xx in range(x0, x1 + 1):
                if f[yy, xx, 3] > 0:
                    b[yy, xx, :3] = fill; b[yy, xx, 3] = 255
        line_y = y0 + round((y1 - y0) * 0.6)
        for xx in range(x0, x1 + 1):
            yy = line_y - 1 if xx in (x0, x1) else line_y  # ends up one row
            b[yy, xx, :3] = line; b[yy, xx, 3] = 255
    return Image.fromarray(b, "RGBA")


# Walk frames as a small hop instead of the app's leg shift, for round bodies
# with short legs: the leg shift slices the cat's belly at the waist line and
# cuts off part of its tail. Pixels moved up for walk1, walk2.
HOP = {"animal-character-cat": (3, 1)}


def hop_frame(front, up):
    a = np.array(front.convert("RGBA"))
    b = np.zeros_like(a)
    b[:a.shape[0] - up] = a[up:]
    return Image.fromarray(b, "RGBA")


# Walk frames for people (design 22 §6): only the feet and lower legs move,
# 4 px (output 128), one side per frame; no hand-raising. The app's walk
# (make_walk_frames) lifts the bottom 23% of the body by 8 px together with
# a hand, which for these big-headed characters tore off hands and held
# things (business-character-e's notebook) and notched skirts and coat hems.
WALK_FRACTION = 0.15  # at most the bottom 15% of the body moves
WALK_SHIFT = 4        # px at output 128
WALK_GAP = 2          # the legs count as apart where mid +-2 px has a see-through pixel


def leg_walk_frames(front):
    a = np.array(front.convert("RGBA"))
    op = a[:, :, 3] > 0
    ys, xs = np.nonzero(op)
    y0, y1, x0, x1 = int(ys.min()), int(ys.max()), int(xs.min()), int(xs.max())
    mid = int(round((x0 + x1) / 2))
    top = int(y1 - (y1 - y0) * WALK_FRACTION)
    # not above the place where the legs part (below a skirt or coat hem)
    y = y1
    while y > top and not op[y - 1, mid - WALK_GAP:mid + WALK_GAP + 1].all():
        y -= 1
    top = max(top, y)
    frames = []
    for side in ("right", "left"):  # walk1 = the right foot (on screen) up, as the app does
        b = a.copy()
        m = np.zeros(op.shape, bool)
        m[top:y1 + 1] = op[top:y1 + 1]
        if side == "right":
            m[:, :mid] = False
        else:
            m[:, mid:] = False
        my, mx = np.nonzero(m)
        px = a[my, mx].copy()
        b[my, mx] = 0
        ok = my - WALK_SHIFT >= 0
        b[my[ok] - WALK_SHIFT, mx[ok]] = px[ok]
        frames.append(Image.fromarray(b, "RGBA"))
    return frames


def main():
    root, out_root = sys.argv[1], sys.argv[2]
    ids = sys.argv[3:] or sorted(d for d in os.listdir(root) if os.path.isdir(os.path.join(root, d, "pixel")))
    for cid in ids:
        out = Path(out_root) / cid
        process_bundle(Path(root) / cid / "pixel", out)
        if cid not in HOP:
            for n, im in zip(("front_walk1.png", "front_walk2.png"), leg_walk_frames(Image.open(out / "front.png"))):
                im.save(out / n)
        if cid in HOP:
            for n, up in zip(("front_walk1.png", "front_walk2.png"), HOP[cid]):
                hop_frame(Image.open(out / "front.png"), up).save(out / n)
        if cid not in EYE_BOXES or not (out / "front_blink.png").exists():
            print(cid, "no eye boxes: left the app's blink as it is"); continue
        line = OUTLINE_COLOR[:3] if LINE_COLOR.get(cid) == "outline" else None
        close_eyes(Image.open(out / "front.png"), Image.open(out / "front_blink.png"), EYE_BOXES[cid], line).save(out / "front_blink.png")
        print(cid, "ok")


if __name__ == "__main__":
    main()
