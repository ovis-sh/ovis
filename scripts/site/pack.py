# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy==2.4.1", "openexr==3.4.4", "pillow==12.1.1"]
# ///
"""
Packs what scripts/site/wool.py rendered into the home page's pictures (ovis-site/assets/world/):

    uv run scripts/site/pack.py <the <out> folder of wool.py>

A picture's channels are not colours: each is the light of one lamp. Tile 1 is left, front, right; under it tile 2
is sky, coverage, behind; the sheep's tile 3 is face, ear. world.json gets each lamp's gain (what brought its
brightest wool to 1) and how far down each ridge starts, at 128 places along it; its eyes and muzzle stay.
"""
import json
import sys
from pathlib import Path

import numpy as np
import OpenEXR
from PIL import Image

WORLD = Path(__file__).parents[2] / "ovis-site" / "assets" / "world"
REPEAT, DRAWN = 20.0, 21.2  # as in wool.py: W, and W + OVER
# width of the picture, quality, units it is high (a ridge)
PICTURES = {"sheep": (1024, 42, 0), "cloud": (512, 40, 0), "fence": (288, 48, 0), "pompom": (288, 42, 0), "far": (1240, 38, 3.0), "mid": (1440, 38, 3.6), "near": (1840, 38, 4.2), "front": (2048, 34, 4.6)}


def read(folder, name):
    channels = OpenEXR.File(str(next(folder.glob(f"{name}_*.exr")))).channels()
    pixels = np.asarray(next(iter(channels.values())).pixels, dtype=np.float32)
    return pixels[..., 0] if pixels.ndim == 3 else pixels


def blur(a, size, around):
    for axis in (0, 1):
        pad = [(0, 0), (0, 0)]
        pad[axis] = (size, size)
        total = np.cumsum(np.pad(a, pad, "wrap" if around and axis else "edge"), axis, dtype=np.float64)
        total = np.insert(total, 0, 0, axis)
        n = a.shape[axis]
        a = ((np.take(total, range(2 * size + 1, n + 2 * size + 1), axis) - np.take(total, range(n), axis)) / (2 * size + 1)).astype(np.float32)
    return a


def pack(name, folder):
    width, quality, high = PICTURES[name]
    layers = {each: read(folder, each) for each in ("L", "T", "R", "B", "A", "Alpha", *(("face", "ear") if name == "sheep" else ()))}
    if high:  # blend what was drawn past the repeat into its start
        full = layers["Alpha"].shape[1]
        keep = round(full * REPEAT / DRAWN)
        t = np.linspace(0, 1, full - keep, dtype=np.float32)[None]
        t = t * t * (3 - 2 * t)
        for each, a in layers.items():
            start = a[:, :keep].copy()
            start[:, :full - keep] = a[:, keep:] * (1 - t) + a[:, :full - keep] * t
            layers[each] = start
    alpha, gain = np.clip(layers["Alpha"], 0, 1), {}

    def fit(a):
        size = (width, round(a.shape[0] * width / a.shape[1]))
        return np.asarray(Image.fromarray(a.astype(np.float32)).resize(size, Image.LANCZOS if width < a.shape[1] else Image.BICUBIC))

    def light(each):
        v = layers[each] / .82 / np.maximum(alpha, .02)
        gain[each] = round(1 / float(np.percentile(v[alpha > .9], 99.6)), 3)
        v = np.clip(v * gain[each], 0, 1.6)
        filled, known = v * alpha, alpha.copy()  # light past the edge too, so that filtering never meets black
        for size in (2, 6, 18, 60):
            near, weight = blur(v * alpha, size, high > 0), blur(alpha, size, high > 0)
            new = (known < .5) & (weight > 1e-3)
            filled, known = np.where(new, near / np.maximum(weight, 1e-4), filled), np.where(new, 1, known)
        return np.clip(fit(np.where(alpha > .5, v, filled)), 0, 1) ** (1 / 2.2)

    cover = np.clip(fit(alpha), 0, 1)
    tiles = [np.dstack([light("L"), light("T"), light("R")]), np.dstack([light("A"), cover, light("B")])]
    if name == "sheep":
        tiles.append(np.dstack([np.clip(fit(np.clip(layers[part], 0, 1)), 0, 1) for part in ("face", "ear")] + [np.zeros_like(cover)]))
    picture = np.vstack(tiles)
    Image.fromarray((picture[: picture.shape[0] // 2 * 2] * 255 + .5).astype(np.uint8)).save(WORLD / f"{name}.avif", quality=quality, subsampling="4:4:4", speed=5)
    starts = np.argmax(cover > .5, 0) / cover.shape[1] * REPEAT
    return gain, high and {"high": high, "gain": gain, "edge": [round(float(v), 3) for v in np.interp(np.linspace(0, starts.size - 1, 129)[:128], np.arange(starts.size), starts)]}


if __name__ == "__main__":
    data = json.loads((WORLD / "world.json").read_text("utf-8"))
    for name in PICTURES:
        gain, ridge = pack(name, Path(sys.argv[1]) / name)
        if ridge:
            data["ridges"][name] = ridge
        else:
            data["gain"][name] = gain
        print(f"{name}.avif: {(WORLD / f'{name}.avif').stat().st_size / 1024:.0f} KB")
    (WORLD / "world.json").write_text(json.dumps(data, separators=(",", ":")), "utf-8")
