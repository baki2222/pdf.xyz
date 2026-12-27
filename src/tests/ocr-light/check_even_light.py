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
import subprocess
import sys
import tempfile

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
    most = ImageChops.difference(a, b).getextrema()
    return max(top for _, top in most) if a.mode == "RGB" else most[1]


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
def light_on_both_sides_of_a_hard_shadow():
    # An arm or a lamp's pole: the paper past it is as light as the paper before
    # it, and must not be brightened as if it lay in the shadow.
    said, ok = [], True
    bar = [(620, 0), (860, 0), (980, SIZE[1]), (740, SIZE[1])]
    most = [(0, 0), (880, 0), (1000, SIZE[1]), (0, SIZE[1])]
    # A lit corner past a finger, too small to call a page of its own.
    finger = [(1240, 900), (1240, 1350), (890, SIZE[1]), (500, SIZE[1])]
    side = (1060, 100, 1200, SIZE[1] - 100)
    for name, corners, place in (
        ("a bar", bar, side),
        ("most of the page", most, side),
        ("a corner past a finger", finger, (1150, 1650, 1235, 1750)),
    ):
        shadow = Image.new("L", SIZE, 255)
        ImageDraw.Draw(shadow).polygon(corners, 120)
        dark = shade(CLEAN, shadow.filter(ImageFilter.GaussianBlur(2)))
        evened, why = ran(dark)
        if evened is None:
            ok = False
            said.append("%s: %s" % (name, why))
            continue
        lit = ImageChops.difference(evened, CLEAN)
        far = lit.crop(place).getextrema()[1]
        before, after = read(dark, WORDS), read(evened, WORDS)
        ok = ok and before < 0.95 and after > 0.97 and far < 5
        said.append("%s %.2f to %.2f, lit side off by %d" % (name, before, after, far))
    return ok, ", ".join(said)


@check
def the_lit_parts_between_two_hard_shadows_that_cross():
    one, other = Image.new("L", SIZE, 255), Image.new("L", SIZE, 255)
    ImageDraw.Draw(one).polygon([(370, 0), (620, 0), (870, SIZE[1]), (620, SIZE[1])], 130)
    ImageDraw.Draw(other).polygon([(0, 700), (1240, 960), (1240, 1230), (0, 960)], 130)
    dark = shade(CLEAN, shade(one, other).filter(ImageFilter.GaussianBlur(2)))
    evened, why = ran(dark)
    if evened is None:
        return False, why
    lit = ImageChops.difference(evened, CLEAN)
    far = [
        lit.crop(place).getextrema()[1]
        for place in (
            (100, 100, 340, 600),
            (100, 1130, 490, 1650),
            (760, 100, 1140, 700),
            (960, 1330, 1140, 1650),
        )
    ]
    before, after = read(dark, WORDS), read(evened, WORDS)
    return before < 0.75 and after == 1 and max(far) < 5, (
        "%.2f to %.2f, lit parts off by %s" % (before, after, far)
    )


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
    # See-through in every way a file can say it, and in bands as at once.
    held = DARK.convert("P")
    held.info["transparency"] = bytes([0] * 60 + [120] * 40 + [255] * 156)
    one = DARK.copy()
    one.info["transparency"] = 40
    half = DARK.convert("RGBA")
    half.putalpha(slope(SIZE, 90, 255, True))
    was = light.BAND
    for name, image in {"P": held, "L": one, "RGBA": half}.items():
        whole = image.convert("RGBA")
        whole = Image.alpha_composite(Image.new("RGBA", SIZE, "white"), whole)
        try:
            light.BAND = 100_000
            for mode in ("L", "RGB"):
                if differ(light._on_white(image, mode), whole.convert(mode)):
                    bad.append("%s on white, %s" % (name, mode))
        finally:
            light.BAND = was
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


@check
def a_picture_sent_on_its_own():
    # As `picture.ts` runs it: a program of its own, on files.
    said = []
    bad = []
    with tempfile.TemporaryDirectory() as folder:

        def at(name):
            return os.path.join(folder, name)

        def run(source, dpi=0, plain=False):
            for name in ("out.png", "plain.png"):
                if os.path.exists(at(name)):
                    os.remove(at(name))
            given = [source, at("out.png"), str(dpi)] + [at("plain.png")] * plain
            done = subprocess.run(
                [sys.executable, "-I", light.__file__] + given,
                capture_output=True,
                text=True,
                timeout=60,
            )
            return done.returncode, done.stdout.strip()

        photo = DARK.convert("RGB")
        clear = photo.convert("RGBA")
        clear.putalpha(Image.new("L", SIZE, 254))
        gray = Image.new("L", SIZE, 0)
        gray.paste(DARK, (0, 0))
        kinds = {
            "a.jpg": (photo, {"quality": 92}),
            "gray.jpg": (DARK, {"quality": 92}),
            "a.png": (photo, {"dpi": (200, 200)}),
            "palette.png": (photo.convert("P", palette=Image.ADAPTIVE), {}),
            "clear.png": (clear, {}),
            "clear gray.png": (gray, {"transparency": 0}),
        }
        for name, (image, how) in kinds.items():
            image.save(at(name), **how)
            code, answer = run(at(name), 200, name.startswith("clear"))
            if (code, answer) != (0, "evened"):
                bad.append("%s: %s %s" % (name, code, answer))
                continue
            with Image.open(at("out.png")) as out:
                dpi = out.info["dpi"][0]
                if out.mode != "L" or read(out, WORDS) < 0.99 or round(dpi) != 200:
                    bad.append("%s: %s %.2f" % (name, out.mode, read(out, WORDS)))
            if name.startswith("clear"):
                with Image.open(at("plain.png")) as plain:
                    if plain.mode not in ("L", "RGB") or differ(
                        plain.convert("L"), DARK
                    ) > (4 if name == "clear.png" else 0):
                        bad.append("%s: the plain picture is another" % name)
            elif os.path.exists(at("plain.png")):
                bad.append("%s: a plain picture nobody asked for" % name)
        CLEAN.save(at("even.png"))
        if run(at("even.png")) != (0, "as it came") or os.path.exists(at("out.png")):
            bad.append("an even picture")
        run(at("a.png"))
        with Image.open(at("out.png")) as out:
            if "dpi" in out.info:
                bad.append("a dpi nobody gave")
        for name, data in (("no.png", b"not a picture"), ("cut.jpg", None)):
            if data is None:
                with open(at("a.jpg"), "rb") as file:
                    data = file.read()[:9000]
            with open(at(name), "wb") as file:
                file.write(data)
            code, answer = run(at(name))
            if code == 0 or answer:
                bad.append("%s: %s %s" % (name, code, answer))
        said.append("%d kinds" % len(kinds))
    return not bad, "; ".join(bad) or ", ".join(said)


@check
def the_copy_says_the_dpi_it_was_given():
    # Tesseract sizes the page from it: read back as Leptonica does.
    bad = []
    small = shade(CLEAN, SHADOW).resize((310, 438))
    with tempfile.TemporaryDirectory() as folder:
        source, out = os.path.join(folder, "a.png"), os.path.join(folder, "b.png")
        small.save(source)
        for dpi in (70, 72, 96, 150, 299, 300, 345, 601, 1201, 2400):
            if not light.even_picture(source, out, dpi):
                return False, "not evened"
            with open(out, "rb") as file:
                data = file.read()
            place = data.index(b"pHYs") + 4
            meters = int.from_bytes(data[place + 4 : place + 8], "big")
            if int(meters / 39.37 + 0.5) != dpi:
                bad.append("%d reads %.2f" % (dpi, meters / 39.37))
    return not bad, ", ".join(bad) or "10 values"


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
