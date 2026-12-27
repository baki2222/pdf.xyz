"""Takes uneven light out of the copy of a page that Tesseract reads.

Tesseract parts ink from paper with one level of grey for the whole page. On a
page with a shadow, a dark corner or a stain, the paper in the shadow is darker
than that level, so its words are lost and nothing says so.

`even_light` finds the paper and how its light changes over the page, and
brightens each place to the level of the lightest paper. It gives None, and the
page is read exactly as it came, when:
  - the picture is pure black and white, or too small to have a shadow;
  - the light is even (under 14 per cent between the darkest and the lightest
    paper), or no paper can be told from the pictures on the page;
  - there is nothing to read once the light is even, so that one level of grey
    would cut through the paper's own grain: an empty page must not get words;
  - the words are lighter than what they stand on, as on a slide.

What is light and what is print: light changes little by little, so tiles
beside each other join when the change goes on to both sides, or is small. A
coloured box begins at once and is flat on both sides of its edge: it is
an area of its own, and its light is what is left when its colour, the same
all along its edge, is divided out. A photo has no such colour and is left out.
A large area much darker than the paper beside it, with dark words on it and no
light ones, is a shadow with a hard edge, and is brightened to its edge.

As an OCRmyPDF plugin (`--plugin <this file>`) it answers `filter_ocr_image`,
which gets the copy that is read and never the page a person downloads. It
sees the page after `--deskew` and `--clean`. OCRmyPDF's own look at which way
a page is turned (`--rotate-pages`) reads another copy that no plugin is
shown, so that is judged on the page with its shadow.

Run as a program it does the same for a JPG or PNG sent on its own, which goes
to Tesseract without OCRmyPDF:

    python3 -I even_light.py <picture> <evened.png> <dpi or 0> [<plain.png>]

It prints `evened` and writes the copy to read, or prints `as it came` and
writes nothing. `./picture.ts` calls it and lays the words over the picture.

ANY error gives the page back as it came: this step may help a page, never
fail a job. That it works at all is proved when the worker starts
(`light-capability.ts`, `ocrUnevenLight` in the heartbeat).

Python 3.9 or later and Pillow 9.4 to 12 (the worker image has 3.11 and 9.4);
nothing else, no numpy.
"""

import math
import sys
import warnings

from PIL import Image, ImageChops, ImageFilter

TILE_INCH = 0.1  # one tile of the map of the paper
SMALL_CHANGE = 0.04  # neighbours that differ by less are one paper
SLOPE = 0.10  # and up to this when the change goes on to both sides
NEED = 0.86  # darkest paper against lightest: above this the light is even
MOST_GAIN = 5.0  # no place is made brighter than this many times
PAPER = 0.35  # the share of the page that must be paper
INK = 0.88  # words are darker than this against their paper
GRAIN = 0.2  # more than this under a cut in the paper's own grey is its grain
CELLS = 5  # each tile is looked at in 5 by 5 cells
SHADOW = 0.62  # an area this dark against its surroundings may be a hard shadow
BAND = 16_000_000  # pixels worked on at once, so a poster needs little memory


def _say(info, why):
    if info is not None:
        info["why"] = why


def _on_white(image, mode):
    """A picture whole on white, a band at a time: a large one is not copied."""
    width, height = image.size
    whole = Image.new(mode, image.size)
    rows = max(1, BAND // width)
    for top in range(0, height, rows):
        band = image.crop((0, top, width, min(height, top + rows)))
        # A crop drops nothing Pillow needs to see what is clear.
        clear = band.convert("RGBA")
        white = Image.new("RGBA", clear.size, "white")
        whole.paste(Image.alpha_composite(white, clear).convert(mode), (0, top))
    return whole


def _gray(image):
    """The picture in 8 bit grey, or None for a kind this does not read."""
    mode = image.mode
    if mode == "L" and "transparency" not in image.info:
        return image
    if mode == "I" or mode.startswith("I;16"):
        deep = image.convert("I")
        if deep.getextrema()[1] > 255:
            deep = deep.point(lambda v: v * (1 / 257))
        return deep.convert("L")
    if mode in ("RGBA", "LA", "PA", "RGBa", "La") or "transparency" in image.info:
        # What shows through is paper: white, as Tesseract takes it.
        return _on_white(image, "L")
    if mode in ("RGB", "RGBX", "P", "CMYK", "YCbCr"):
        return image.convert("L")
    return None


def _tile_size(width, height, dpi):
    """A tenth of an inch, within what the picture's own size says is likely."""
    middle = math.sqrt(width * height)
    try:
        wanted = float(dpi) * TILE_INCH
    except (TypeError, ValueError):
        wanted = 0.0
    if not math.isfinite(wanted):
        wanted = 0.0
    # A phone's photo often says 72 dpi, or nothing true: 1/100 to 1/30 of the
    # page holds for a receipt, a letter and a poster.
    return max(6, round(min(max(wanted, middle / 100), middle / 30)))


def _paper_cells(gray, w, h):
    """The mean of each cell, and how bright the paper is there."""
    cells = gray.resize((w * CELLS, h * CELLS), Image.BOX)
    # Means first, so the grain of the paper goes; then nearly the brightest
    # of the cells around, so letters go.
    return cells, cells.filter(ImageFilter.RankFilter(5, 21))


def _paper_map(paper, w, h):
    """How bright the paper is in each tile. Marks under three tiles wide go."""
    tiles = paper.resize((w, h), Image.BOX)
    tiles = tiles.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MinFilter(3))
    return list(tiles.tobytes())


def _areas(b, w, h):
    """Number each tile by its area: light changes slowly, print does not."""

    def joins(i, step, place, last):
        a, c = b[i], b[i + step]
        change = abs(c - a)
        most = max(a, c)
        if change <= 2 or change <= SMALL_CHANGE * most:
            return True
        if change > SLOPE * most:
            return False
        sides = []
        if place > 0:
            sides.append(a - b[i - step])
        if place + 1 < last:
            sides.append(b[i + 2 * step] - c)
        way = 1 if c > a else -1
        return bool(sides) and all(4 * way * s >= change for s in sides)

    right = [
        x < w - 1 and joins(y * w + x, 1, x, w - 1) for y in range(h) for x in range(w)
    ]
    down = [
        y < h - 1 and joins(y * w + x, w, y, h - 1) for y in range(h) for x in range(w)
    ]

    def near(i):
        x = i % w
        if x + 1 < w:
            yield i + 1, right[i]
        if x:
            yield i - 1, right[i - 1]
        if i + w < w * h:
            yield i + w, down[i]
        if i >= w:
            yield i - w, down[i - w]

    # Only tiles that belong with every tile beside them carry an area on. A
    # crooked edge has tiles of every shade between the page and the desk, and
    # an area would walk along it from one to the other.
    solid = [all(joined for _, joined in near(i)) for i in range(w * h)]
    area = [-1] * (w * h)
    parts = []
    for start in range(w * h):
        if area[start] >= 0 or not solid[start]:
            continue
        area[start] = len(parts)
        part = [start]
        for i in part:
            for j, _ in near(i):
                if area[j] < 0 and solid[j]:
                    area[j] = area[i]
                    part.append(j)
        parts.append(part)
    for i in range(w * h):
        if not solid[i]:
            for j, joined in near(i):
                if joined and solid[j]:
                    parts[area[j]].append(i)
                    break
    return parts


def _dark_words(part, cells, b, w):
    """Are the marks in this area darker than it, and none of them lighter?"""
    data, row = cells.tobytes(), w * CELLS
    dark = light = 0
    for i in part:
        x, y = i % w * CELLS, i // w * CELLS
        seen = b"".join(
            data[(y + k) * row + x : (y + k) * row + x + CELLS] for k in range(CELLS)
        )
        dark += min(seen) < 0.65 * b[i]
        light += max(seen) > 1.25 * b[i]
    return dark >= 6 and dark > 4 * light


def _same(shares):
    """The one share all along an edge, or None when it is not one."""
    if len(shares) < 6:
        return None
    shares = sorted(shares)
    n = len(shares)
    return (
        shares[n // 2] if shares[n // 10] >= 0.8 * shares[n * 9 // 10] else None
    )


def _each(areas):
    """Each area once."""
    return list({id(area): area for area in areas}.values())


def _light(b, cells, w, h):
    """The light on each tile of paper (None elsewhere), and the hard shadows."""
    parts = _areas(b, w, h)
    light = [None] * (w * h)
    hard = []
    if not parts:
        return light, hard
    parts.sort(key=lambda part: -sum(b[i] for i in part))
    # What stands in its own light, with no colour of its own: tile to area.
    bare = {}

    def as_it_is(part):
        for i in part:
            light[i] = float(b[i])
            bare[i] = part

    as_it_is(parts[0])
    # A box in one colour: what it lacks against the paper beside it is the
    # same all along its edge.
    waiting = [p for p in parts[1:] if len(p) >= max(8, w * h // 400)]
    found = True
    while found:
        found = False
        for part in list(waiting):
            own = set(part)
            shares, reach, beside, bared = [], [], [], []
            for i in part:
                x, y = i % w, i // w
                for step, room in ((-1, x), (1, w - 1 - x), (-w, y), (w, h - 1 - y)):
                    if room and i + step in own:
                        continue
                    for far in range(1, min(8, room) + 1):
                        other = light[i + step * far]
                        if other is not None:
                            reach.append((b[i] / max(1.0, other), far))
                            if i + step * far in bare:
                                beside.append(bare[i + step * far])
                                bared.append(reach[-1])
                            if far <= 3:
                                shares.append(b[i] / max(1.0, other))
                            break
            # Where two shadows cross, the light beside this is of two kinds:
            # what stands in its own light is the better witness.
            if len(bared) >= max(6, len(reach) // 2):
                reach = bared
            else:
                beside = []
            shade = _same([share for share, _ in reach])

            def shadow(area):
                return len(area) >= w * h // 20 and _dark_words(area, cells, b, w)

            if shade is not None and 0.2 <= shade <= SHADOW and shadow(part):
                hard.append((part, max(far for _, far in reach)))
                colour = 1.0
            elif shade is not None and 1 / SHADOW <= shade <= 5 and beside:
                # The lit side, met from the shadow: past the shadow of an arm
                # (then all beside it is known for a shadow), or beside a
                # shadow over most of the page.
                fresh = [
                    area
                    for area in _each(beside)
                    if not any(area is known for known, _ in hard)
                ]
                if fresh and not all(shadow(area) for area in [part] + fresh):
                    continue
                hard += [(area, max(far for _, far in reach)) for area in fresh]
                colour = 1.0
            else:
                colour = _same(shares)
            if colour is None or not 0.45 <= colour <= 1.5:
                continue
            if colour == 1.0:
                as_it_is(part)
            else:
                for i in part:
                    light[i] = b[i] / colour
            waiting.remove(part)
            found = True
    return light, hard


def _sharpen(light, paper, hard, w, h):
    """The light in cells, following the edge of each hard shadow."""
    tiles = Image.frombytes("L", (w, h), bytes(min(255, round(v)) for v in light))
    fine = tiles.resize(paper.size, Image.BICUBIC)
    # `paper` is nearly the brightest of what is around, so the lit side stands
    # two cells too far into the shadow: the last filter takes those back too.
    closed = paper.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.MinFilter(9))
    for part, far in hard:
        inside = bytearray(w * h)
        for i in part:
            inside[i] = 255
        area = Image.frombytes("L", (w, h), bytes(inside))
        # The edge and the tiles beside it, taken from the picture itself.
        edge = ImageChops.subtract(
            area.filter(ImageFilter.MaxFilter(2 * far + 3)),
            area.filter(ImageFilter.MinFilter(5)),
        )
        fine.paste(closed, mask=edge.resize(paper.size, Image.NEAREST))
    return list(fine.tobytes())


def _spread(light, w, h, rest):
    """Give every other tile the light of the paper around it."""
    known = Image.frombytes("L", (w, h), bytes(0 if v is None else 255 for v in light))
    values = Image.frombytes(
        "L", (w, h), bytes(0 if v is None else min(255, round(v)) for v in light)
    )
    out = [v for v in light]
    todo = [i for i, v in enumerate(light) if v is None]
    radius = 1
    while todo and radius < 4 * max(w, h):
        blur = ImageFilter.BoxBlur(radius)
        weight = known.filter(blur).tobytes()
        total = values.filter(blur).tobytes()
        left = []
        for i in todo:
            if weight[i] >= 24:
                out[i] = total[i] * 255 / weight[i]
            else:
                left.append(i)
        todo = left
        radius *= 2
    for i in todo:
        out[i] = rest
    return out


def _cut(counts):
    """The level of grey that parts these counts in two (Otsu's), as Tesseract does."""
    pixels = sum(counts)
    total = sum(v * n for v, n in enumerate(counts))
    below = weight = 0
    best = at = 0
    for v, n in enumerate(counts):
        below += n
        weight += v * n
        if 0 < below < pixels:
            apart = (total * below - weight * pixels) ** 2 / (below * (pixels - below))
            if apart > best:
                best, at = apart, v
    return at


def _brighten(gray, light, w, h, level):
    """Multiply each place by what its light lacks.

    Pillow has no multiplication above 1, so it is done as x + x * part, twice
    or three times over when a place needs more than double. The parts are
    drawn smoothly between the tiles, so there is no step to take for a line.
    """
    gains = [min(MOST_GAIN, max(1.0, level / max(1.0, v))) for v in light]
    top = max(gains)
    times = 1 if top <= 2 else 2 if top <= 4 else 3
    parts = Image.frombytes(
        "L", (w, h), bytes(min(255, round((g ** (1 / times) - 1) * 255)) for g in gains)
    )
    width, height = gray.size
    out = Image.new("L", gray.size)
    rows = max(1, BAND // width)
    for top_row in range(0, height, rows):
        end = min(height, top_row + rows)
        band = gray.crop((0, top_row, width, end))
        part = parts.resize(
            band.size,
            Image.BICUBIC,
            box=(0, top_row * h / height, w, end * h / height),
        )
        for _ in range(times):
            band = ImageChops.add(band, ImageChops.multiply(band, part))
        out.paste(band, (0, top_row))
    return out


def even_light(image, dpi=300, info=None):
    """The page in even light, in 8 bit grey, or None to read it as it came."""
    if image.mode == "1":
        _say(info, "black and white")
        return None
    width, height = image.size
    if min(width, height) < 48:
        _say(info, "small")
        return None
    gray = _gray(image)
    if gray is None:
        _say(info, "kind of picture")
        return None
    tile = _tile_size(width, height, dpi)
    w, h = round(width / tile), round(height / tile)
    if min(w, h) < 6:
        _say(info, "small")
        return None
    cells, paper_cells = _paper_cells(gray, w, h)
    b = _paper_map(paper_cells, w, h)
    if sorted(b)[len(b) // 2] < 60:
        _say(info, "dark page")
        return None
    light, hard = _light(b, cells, w, h)
    paper = sorted(v for v in light if v is not None)
    if info is not None:
        info["paper"] = round(len(paper) / len(b), 3)
    if len(paper) < PAPER * len(b):
        _say(info, "little paper")
        return None
    low, high = paper[len(paper) // 20], paper[len(paper) * 19 // 20]
    if info is not None:
        info["lo"], info["hi"] = round(low), round(high)
    if low >= NEED * high:
        _say(info, "even")
        return None
    level = min(255.0, high)
    light = _spread(light, w, h, level)
    if hard:
        light = _sharpen(light, paper_cells, hard, w, h)
        w, h = paper_cells.size
    result = _brighten(gray, light, w, h, level)

    counts = result.histogram()
    cut = _cut(counts)
    if info is not None:
        info["cut"], info["hard"] = round(cut / level, 2), len(hard)
    if cut >= INK * level and sum(counts[: cut + 1]) > GRAIN * sum(counts):
        _say(info, "nothing to read")
        return None
    if sum(counts[min(255, int(1.2 * level)) + 1 :]) > sum(counts[: int(INK * level)]):
        _say(info, "light words")
        return None
    _say(info, "evened")
    return result


def even_picture(source, out, dpi=0, plain=None):
    """Write the copy of one JPG or PNG to read, if its light is uneven.

    `dpi` is what Tesseract would take from the picture, 0 for nothing: the
    copy says the same, so the page of its PDF has the same size. `plain` asks
    for the picture itself too, whole on white paper, for a PNG whose own bytes
    cannot stand in a PDF (see-through, or interlaced).
    """
    # Over 89 million pixels Pillow warns: such a picture is read as it came.
    warnings.simplefilter("error", Image.DecompressionBombWarning)
    kinds = ("JPEG", "PNG")
    with Image.open(source, formats=kinds) as image:
        if image.format == "JPEG":
            # Only its grey is decoded, at the size it has.
            image.draft("L", image.size)
        evened = even_light(image, dpi)
    if evened is None:
        return False
    evened.save(out, "PNG", compress_level=1, **({"dpi": (dpi, dpi)} if dpi else {}))
    if plain:
        del evened  # room for the picture itself
        with Image.open(source, formats=kinds) as image:
            if image.mode in ("1", "L", "LA") or image.mode.startswith("I"):
                whole = _gray(image) or image.convert("L")
            else:
                whole = _on_white(image, "RGB")
        whole.save(plain, "PNG")
    return True


def hookimpl(function):
    return function


if __name__ != "__main__":
    try:
        from ocrmypdf import hookimpl
    except Exception:  # not run by OCRmyPDF: a test, or another caller
        pass


@hookimpl
def filter_ocr_image(page, image):
    try:
        dpi = image.info.get("dpi")
        evened = even_light(image, dpi[0] if dpi else 300)
        if evened is None:
            return image
        # OCRmyPDF reads the size of the page from here.
        if dpi:
            evened.info["dpi"] = dpi
        return evened
    except Exception:
        return image


if __name__ == "__main__":
    given = sys.argv[1:]
    print(
        "evened"
        if even_picture(given[0], given[1], int(given[2]), *given[3:4])
        else "as it came"
    )
