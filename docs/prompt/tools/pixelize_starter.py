# Converts img/starter/<id>/front.png to pixel art with img_to_pixcel_app.
# Run with img_to_pixcel_app's venv, from that folder:
#   .venv\Scripts\python.exe ..\docs\prompt\tools\pixelize_starter.py ..\img\starter <check dir> [id ...]
# - Starts from <id>/front_cutout.png when there is one (see convert_cutout), else front.png
# - Representative setting (grid 128, colors 10, output 128; docs/project-status.md §11.5)
#   -> <starter>/<id>/pixel/ : front.png, front.pre.png, manifest.json (same as the app's export)
# - All 12 patterns of CLAUDE.md (grid 32/64/128 x colors 8/10 x output 64/128)
#   -> <check dir>/<id>/g<grid>_c<colors>_o<out>.png, and a summary line per character
import json, os, sys, time
sys.path.insert(0, os.getcwd())
from PIL import Image
from app import pipeline
from app.crop import crop_and_center
from app.downsample import downsample
from app.mouth import suppress_mouth
from app.quantize import quantize_colors, fix_color_conflation
from app.render import add_outline, upscale


def convert_cutout(cutout, grid_size, colors, output_size, outline=True):
    """pipeline.convert() for the front view, starting from our own cut-out
    (front_cutout.png) instead of removing the background again: u2netp drops
    white clothes on the plain gray background (the achromatic case noted in
    app/background_removal.py; seen on casual-character-d's white dress).
    Every later stage is the app's own, unchanged.
    The alpha is made all-or-nothing (>=128) first: isnet-anime leaves most of
    the body slightly see-through, and with that the color reduction picked
    wrong colors (the brown cat came out olive, black trousers green)."""
    import numpy as np
    a = np.array(cutout.convert("RGBA"))
    a[:, :, 3] = np.where(a[:, :, 3] >= 128, 255, 0)
    pre, crop_box = crop_and_center(Image.fromarray(a, "RGBA"))
    pre = suppress_mouth(pre)
    small = downsample(pre, grid_size=grid_size)
    quantized = fix_color_conflation(quantize_colors(small, colors=colors), small)
    outlined = add_outline(quantized) if outline else quantized
    return pipeline.ConversionResult(final=upscale(outlined, output_size=output_size), pre=pre,
                                     crop_info=pipeline.CropInfo(crop_box=crop_box, scale=pre.width / grid_size), quantized_reference=quantized)


def run(cid, src, **kw):
    cut = os.path.join(root, cid, "front_cutout.png")
    if os.path.exists(cut):
        return convert_cutout(Image.open(cut).convert("RGBA"), **kw)
    return pipeline.convert(src, **kw)

root, check = sys.argv[1], sys.argv[2]
ids = sys.argv[3:] or sorted(d for d in os.listdir(root) if os.path.isfile(os.path.join(root, d, "front.png")))
# Per-character exceptions to the representative colors (checked by eye):
# casual-character-d at colors 10 turns half the black hair brown (it shares a
# color with the straw hat); 12 keeps both.
COLORS = {"casual-character-d": 12}
for cid in ids:
    REP = dict(grid_size=128, colors=COLORS.get(cid, 10), output_size=128)
    src = Image.open(os.path.join(root, cid, "front.png")).convert("RGB")
    t0 = time.time()
    r = run(cid, src, **REP)
    out = os.path.join(root, cid, "pixel")
    os.makedirs(out, exist_ok=True)
    r.final.save(os.path.join(out, "front.png"))
    r.pre.save(os.path.join(out, "front.pre.png"))
    manifest = {"characterId": cid, "gridSize": REP["grid_size"], "outputSize": REP["output_size"], "colors": REP["colors"],
                "views": {"front": {"final": "front.png", "pre": "front.pre.png", "scale": r.crop_info.scale, "cropBox": list(r.crop_info.crop_box)}}}
    with open(os.path.join(out, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2, ensure_ascii=False)
    fails = []
    os.makedirs(os.path.join(check, cid), exist_ok=True)
    for g in (32, 64, 128):
        for c in (8, 10):
            for o in (64, 128):
                try:
                    rr = run(cid, src, grid_size=g, colors=c, output_size=o)
                    rr.final.save(os.path.join(check, cid, f"g{g}_c{c}_o{o}.png"))
                except Exception as e:  # noqa: BLE001
                    fails.append(f"g{g}_c{c}_o{o}: {e}")
    print(f"{cid}: representative ok ({time.time() - t0:.0f}s incl. 12 patterns), 12 patterns: {12 - len(fails)} ok" + (f", FAIL {fails}" if fails else ""), flush=True)
