# /// script
# requires-python = ">=3.10"
# dependencies = ["fonttools==4.69.1", "brotli==1.2.1"]
# ///
"""
Cuts the home page's letters (ovis-site/assets/fonts/ovis-round-*.woff2):

    uv run scripts/site/fonts.py <GoogleSansFlex[...].ttf> <folder with ResourceHanRounded{KR,JP,CN}-Heavy.ttf>

Latin is Google Sans Flex with its corners fully round, for headings and text. Korean, Japanese and Chinese are
Resource Han Rounded, for headings only and with only the letters the headings use, so run this again when a
heading or its translation changes: scripts/ovis-site.test.ts names the letters that are missing.
"""
import json
import re
import sys
from multiprocessing import Pool
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

SITE = Path(__file__).parents[2] / "ovis-site"
OUT = SITE / "assets" / "fonts"
LATIN = [*range(0x20, 0x7F), *range(0xA0, 0x100), 0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2026, *range(0x2190, 0x2194), 0x2197, 0x20AC, 0x2122]


def headings():
    """The letters of every heading, by language. Headings are h1 to h3 and dt, as in assets/home.css."""
    page = (SITE / "index.html").read_text("utf-8")
    words = json.loads(re.search(r'id="i18n-data">(.*?)</script>', page, re.S)[1])
    keys = [re.sub(r"\s+", " ", text).strip() for _, text in re.findall(r"<(h[1-3]|dt)\b[^>]*>(.*?)</\1>", page, re.S)]
    return {lang: {ord(letter) for key in keys for letter in re.sub(r"<[^>]+>", "", words.get(key, {}).get(lang, ""))} for lang in ("ko", "ja", "zh")}


def cut(job):
    source, name, letters, axes = job
    options = subset.Options(flavor="woff2", notdef_outline=True, layout_features=["kern", "tnum", "mark", "ccmp", "locl", "palt"], name_IDs=[0, 1, 2, 3, 4, 5, 6, 13, 14], glyph_names=False)
    font, cutter = TTFont(source, recalcTimestamp=False), subset.Subsetter(options)
    held = set(font.getBestCmap()) & set(letters)
    cutter.populate(unicodes=held)
    cutter.subset(font)
    if axes:
        font = instantiateVariableFont(font, axes)
    # their licence (SIL OFL 1.1) lets a changed font go under another name, and their makers ask for it
    for entry in font["name"].names:
        if entry.nameID in (1, 3, 4, 6):
            entry.string = "OvisRound" if entry.nameID == 6 else "Ovis Round"
    out = OUT / f"ovis-round-{name}.woff2"
    subset.save_font(font, out, options)
    lost = "".join(chr(letter) for letter in sorted(set(letters) - held)) if name != "latin" else ""
    return f"{out.name}: {len(held)} letters, {out.stat().st_size / 1024:.1f} KB{f', not in the font: {lost}' if lost else ''}"


if __name__ == "__main__":
    latin, han = Path(sys.argv[1]), Path(sys.argv[2])
    used = headings()
    jobs = [(latin, "latin", LATIN, {"ROND": 100, "slnt": 0, "wdth": 100, "opsz": 36, "wght": (400, 900)})]
    for lang, region in (("ko", "KR"), ("ja", "JP"), ("zh", "CN")):
        jobs.append((next(han.rglob(f"ResourceHanRounded{region}-Heavy.ttf")), lang, sorted(letter for letter in used[lang] if letter > 0x2E7F), None))
    with Pool() as pool:
        print("\n".join(pool.map(cut, jobs)))
