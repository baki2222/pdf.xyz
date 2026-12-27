"""Checks of `src/lib/workers/ocr-light/even_light.py`, one line of JSON.

    python3 src/tests/ocr-light/check_even_light.py

Run by `even-light.test.ts` where Python has Pillow, and always inside the
worker image by `pnpm worker:ocr-light-proof`, with the Python and the Pillow
that jobs use. No OCR here: a page is dark strokes in groups like words, and a
group counts as read when ONE level of grey for the whole page, chosen as
Tesseract chooses it, keeps its strokes apart. Pillow only, as the module.
"""

import json
import os
import sys

from PIL import Image, ImageChops, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(HERE, "..", "..", "lib", "workers", "ocr-light"))
import even_light as light  # noqa: E402

SIZE = (1240, 1754)  # A4 at 150 dpi
DPI = 150


def page(size=SIZE, paper=245, ink=40, soft=0.6):
    """A page of strokes, and the place of each word."""
    image = Image.new("L", size, paper)
    draw = ImageDraw.Draw(image)
    words = []
    for y in range(120, size[1] - 120, 40):
        x = 110
        for n in range(1000):
            strokes = 5 + (y // 40 + n) % 5
            if x + strokes * 8 > size[0] - 110:
                break
            for k in range(strokes):
                draw.rectangle((x + k * 8, y, x + k * 8 + 2, y + 16), fill=ink)
            words.append((x, y + 8, strokes))
            x += strokes * 8 + 16
    return image.filter(ImageFilter.GaussianBlur(soft)), words


def slope(size, dark, bright, across=False):
    """The light from `dark` to `bright`, down or across the page."""
    ramp = Image.linear_gradient("L")
    if across:
        ramp = ramp.rotate(90)
    return ramp.resize(size, Image.BICUBIC).point(
        lambda v: round(dark + (bright - dark) * v / 255)
    )


def shade(image, shadow):
    return ImageChops.multiply(image, shadow)


def read(image, words):
    """The share of the words one level of grey keeps."""
    gray = image.convert("L")
    cut = light._cut(gray.histogram())
    at = gray.load()
    kept = 0
    for x, y, strokes in words:
        dark = all(at[x + k * 8 + 1, y] <= cut for k in range(strokes))
        gaps = all(at[x + k * 8 + 5, y] > cut for k in range(strokes - 1))
        kept += dark and gaps
    return kept / len(words)


def grain(size, sigma):
    return Image.effect_noise(size, sigma)


def with_grain(image, sigma=6):
    return ImageChops.add(image, grain(image.size, sigma), 1, -128)


def ran(image, dpi=DPI):
    info = {}
    return light.even_light(image, dpi, info), info.get("why")


def differ(a, b):
    return ImageChops.difference(a, b).getextrema()[1]


CHECKS = []


def check(function):
    CHECKS.append(function)
    return function


CLEAN, WORDS = page()
SHADOW = slope(SIZE, 80, 255)
DARK = shade(CLEAN, SHADOW)


@check
def a_page_in_a_shadow_is_read_whole_and_was_not_before():
    evened, why = ran(DARK)
    before, after = read(DARK, WORDS), read(evened, WORDS)
    return read(CLEAN, WORDS) == 1 and before < 0.75 and after == 1, (
        "%.2f to %.2f, %s" % (before, after, why)
    )


@check
def a_corner_and_a_stain_too():
    said = []
    ok = True
    corner = ImageChops.lighter(slope(SIZE, 70, 380), slope(SIZE, 70, 380, True))
    stain = Image.new("L", SIZE, 255)
    ImageDraw.Draw(stain).ellipse((200, 500, 1000, 1200), fill=95)
    for shadow in (corner, stain.filter(ImageFilter.GaussianBlur(90))):
        dark = shade(CLEAN, shadow)
        evened, why = ran(dark)
        if evened is None:
            return False, why
        before, after = read(dark, WORDS), read(evened, WORDS)
        ok = ok and before < 0.95 and after > 0.99
        said.append("%.2f to %.2f" % (before, after))
    return ok, ", ".join(said)


@check
def a_shadow_with_a_hard_edge_too():
    shadow = Image.new("L", SIZE, 255)
    ImageDraw.Draw(shadow).polygon([(0, 0), (700, 0), (430, SIZE[1]), (0, SIZE[1])], 85)
    dark = shade(CLEAN, shadow.filter(ImageFilter.GaussianBlur(2)))
    evened, why = ran(dark)
    if evened is None:
        return False, why
    before, after = read(dark, WORDS), read(evened, WORDS)
    return before < 0.75 and after > 0.95, "%.2f to %.2f" % (before, after)


@check
def even_light_is_left_alone():
    tones = {
        "white": CLEAN,
        "grey paper": page(paper=190)[0],
        "a mild slope": shade(CLEAN, slope(SIZE, 232, 255)),
        "grain": with_grain(page(paper=225)[0]),
    }
    bad = [name for name, image in tones.items() if ran(image)[1] != "even"]
    return not bad, ", ".join(bad) or "%d kinds" % len(tones)


@check
def print_in_colour_is_not_taken_for_a_shadow():
    boxes = CLEAN.copy()
    for n, tone in enumerate((226, 205, 180, 214)):
        area = (0, 200 + n * 330, SIZE[0], 200 + n * 330 + 250)
        boxes.paste(
            ImageChops.multiply(boxes.crop(area), Image.new("L", (SIZE[0], 250), tone)),
            area,
        )
    evened, why = ran(boxes)
    return evened is None and read(boxes, WORDS) == 1, why


@check
def an_empty_page_gets_nothing_to_read():
    blank = with_grain(shade(Image.new("L", SIZE, 235), SHADOW), 5)
    evened, why = ran(blank)
    return evened is None and why == "nothing to read", why


@check
def light_words_on_a_dark_slope_are_left_alone():
    slide = ImageChops.lighter(
        slope(SIZE, 70, 150), page(paper=0, ink=250, soft=0.6)[0]
    )
    evened, why = ran(slide)
    return evened is None, why


@check
def pure_black_and_white_is_not_looked_at():
    evened, why = ran(DARK.convert("1"))
    return evened is None and why == "black and white", why


@check
def every_kind_of_picture_gives_the_same():
    want = ran(DARK)[0]
    clear = DARK.convert("RGBA")
    ink = DARK.point(lambda v: 255 - v)
    through = Image.merge("LA", (Image.new("L", SIZE, 0), ink))
    deep = DARK.convert("I").point(lambda v: v * 257)
    kinds = {
        "RGB": DARK.convert("RGB"),
        "RGBA": clear,
        "LA over white": through,
        "CMYK": DARK.convert("CMYK"),
        "I": DARK.convert("I"),
        "16 bit": deep,
    }
    bad = []
    for name, image in kinds.items():
        got = ran(image)[0]
        if got is None or got.mode != "L" or differ(got, want) > 3:
            bad.append(name)
    palette = ran(DARK.convert("P"))[0]
    if palette is None or read(palette, WORDS) != 1:
        bad.append("P")
    if ran(DARK.convert("F"))[1] != "kind of picture":
        bad.append("F is not read")
    return not bad, ", ".join(bad) or "%d kinds" % (len(kinds) + 2)


@check
def no_step_to_take_for_a_line():
    # The empty margin of the page, where only the light changes.
    evened = ran(DARK)[0].crop((0, 0, 90, SIZE[1]))
    most = differ(
        evened.crop((0, 1, 90, SIZE[1])), evened.crop((0, 0, 90, SIZE[1] - 1))
    )
    low, high = evened.getextrema()
    return most <= 4 and high - low <= 20, "steps of %d, %d to %d" % (most, low, high)


@check
def in_bands_or_at_once_it_is_the_same():
    across = Image.new("L", SIZE, 255)
    ImageDraw.Draw(across).rectangle((0, 0, SIZE[0], 830), fill=90)
    most = 0
    was = light.BAND
    for dark in (DARK, shade(CLEAN, across.filter(ImageFilter.GaussianBlur(25)))):
        want = ran(dark)[0]
        try:
            light.BAND = 100_000
            got = ran(dark)[0]
        finally:
            light.BAND = was
        most = max(most, differ(got, want))
    return most <= 2, "%d" % most


@check
def a_wrong_or_missing_dpi_does_not_matter():
    bad = []
    for dpi in (None, 0, -3, 1, 72, 1200, 1e12, float("nan"), float("inf"), "x"):
        evened = ran(DARK, dpi)[0]
        if evened is None or read(evened, WORDS) != 1:
            bad.append(str(dpi))
    return not bad, ", ".join(bad) or "10 values"


@check
def small_long_and_large_pictures():
    bad = []
    for size in ((1, 1), (3, 900), (47, 5000), (5000, 47), (60, 60)):
        if ran(Image.new("L", size, 200))[0] is not None:
            bad.append("%dx%d" % size)
    for size, dpi in (((600, 6000), 200), ((4960, 7016), 600)):
        image, words = page(size)
        dark = shade(image, slope(size, 80, 255))
        evened, why = ran(dark, dpi)
        if evened is None or evened.size != size or read(evened, words) < 0.99:
            bad.append("%dx%d %s" % (size + (why,)))
    return not bad, ", ".join(bad) or "7 sizes"


@check
def the_hook_keeps_the_dpi_and_the_picture_it_got():
    dark = DARK.copy()
    dark.info["dpi"] = (150.0, 149.9)
    out = light.filter_ocr_image(None, dark)
    same = light.filter_ocr_image(None, CLEAN)
    return (
        out is not dark
        and out.info["dpi"] == (150.0, 149.9)
        and out.size == dark.size
        and same is CLEAN
    ), str(out.info)


@check
def any_error_gives_the_page_back():
    was = light.even_light

    def breaks(*_):
        raise MemoryError("no room")

    try:
        light.even_light = breaks
        broke = light.filter_ocr_image(None, DARK)
    finally:
        light.even_light = was
    dark = DARK.copy()
    dark.info["dpi"] = object()
    odd = light.filter_ocr_image(None, dark)
    nothing = light.filter_ocr_image(None, None)
    return broke is DARK and odd is dark and nothing is None, "3 errors"


def main():
    said = []
    for function in CHECKS:
        try:
            ok, detail = function()
        except Exception as error:
            ok, detail = False, "%s: %s" % (type(error).__name__, error)
        said.append(
            {
                "name": function.__name__.replace("_", " "),
                "ok": bool(ok),
                "detail": str(detail),
            }
        )
    print(json.dumps(said))


if __name__ == "__main__":
    main()
