/**
 * From what a page scan found (`./page-scan`) to the deck the writer packs
 * (`./pptx-package`): the slide size, where each page sits on its slide, and
 * how a PDF line of text becomes a PowerPoint text box that draws its letters
 * where the PDF did.
 *
 * ── SLIDE SIZE ──────────────────────────────────────────────────────────────
 *
 * A .pptx has ONE slide size. It is the size most pages share, as displayed
 * (their /Rotate applied; a tie goes to the earliest page, see
 * {@link deckSlidePage}; until 2026-11-29 it was always page 1's), clamped into `ST_SlideSizeCoordinate` (1 in – 56 in) by a
 * uniform scale, so a receipt strip or an A0 poster still opens. Every page is
 * then fitted inside the slide, centred, aspect kept — the same mapping the
 * fidelity instrument compares through (`./fidelity`, `fitCentred`).
 *
 * ── TEXT THAT LANDS WHERE IT WAS ────────────────────────────────────────────
 *
 * A text box with no insets puts its first baseline one font ASCENT below its
 * top, and that ascent is PowerPoint's (the font's Windows ascent), not the
 * PDF's. So each box's top is the PDF baseline minus that ascent, per
 * typeface ({@link TYPEFACE_METRICS}); the box does not wrap, and sizes to its
 * text. (A paragraph is one box that wraps, since 2026-12-23: which lines
 * make one, and why it wraps where the PDF did, is `./deck-paragraphs`.) Fonts
 * are mapped to a typeface PowerPoint for Windows has by
 * `./typeface` (`typefaceFor`; moved there 2026-11-15 so PDF to Word shares
 * the one mapping): a family Office or Windows ships keeps its name
 * (`OFFICE_FAMILIES`); a free metric clone of one (Liberation, Carlito,
 * Caladea — the faces a PDF made by LibreOffice on Linux is set in) becomes
 * the family it clones; any other becomes Arial, Times New Roman or Courier
 * New by the PDF font's own serif / sans / monospace class.
 *
 * Until 2026-10-11 the clones, and DejaVu and Noto, kept their own names: a
 * Linux PDF's deck asked PowerPoint for Windows for fonts it does not ship,
 * while the page said every font it keeps is one "PowerPoint is likely to
 * have". (The worker's LibreOffice, which turns decks back into PDFs, maps
 * the Office names to the same clones, so nothing is lost there.)
 */
import { withParagraphs, type Paragraph } from "./deck-paragraphs";
import { fitCentred } from "./fidelity";
import {
  SYMBOL_FAMILY,
  type FontClass,
  type PdfPageScan,
  type ScannedPicture,
  type ScannedRun,
  type ScannedShape,
  type ScannedTextLine,
} from "./page-scan";
import {
  EMU_PER_POINT,
  SLIDE_SIZE_MAX_EMU,
  SLIDE_SIZE_MIN_EMU,
  type PptxDeck,
  type PptxRun,
  type PptxShape,
  type Xfrm,
} from "./pptx-package";
import { sameWidths, typefaceFor } from "./typeface";

/**
 * PowerPoint's first-baseline offset and single line height, in ems, for the
 * typefaces this module writes. MEASURED 2026-10-10, not looked up: boxes at
 * known tops (no insets, 10, 24 and 48 pt) through PowerPoint 16.0 build 20430
 * → PDF, each baseline read back with PyMuPDF; the offsets held to ±0.01 em
 * across sizes (Calibri 0.935, Arial 0.945, Times New Roman 0.943, Courier
 * New 0.896). The font tables' own ascents are NOT these: Calibri's Windows
 * ascent is 0.952. LibreOffice was not available to measure; it lays out the
 * worker's metric clones (Carlito, Liberation), which share the metrics.
 */
export const TYPEFACE_METRICS: Readonly<
  Record<string, { ascent: number; line: number }>
> = {
  Calibri: { ascent: 0.935, line: 1.22 },
  Arial: { ascent: 0.945, line: 1.15 },
  "Times New Roman": { ascent: 0.943, line: 1.15 },
  "Courier New": { ascent: 0.896, line: 1.13 },
};
const DEFAULT_METRICS = { ascent: 0.9, line: 1.2 };

/**
 * Where PowerPoint puts the first baseline of a box whose lines are an exact
 * distance apart (`a:spcPts`), as a share of that distance. MEASURED
 * 2026-12-23 with PowerPoint 16.0 (deck → PDF, baselines read back) at 10 and
 * 24 pt and distances of 0.9 to 2 ems: 0.75 to 0.78 for Calibri, Arial, Times
 * New Roman and Georgia alike, so it does not depend on the typeface.
 */
const EXACT_SPACING_BASELINE = 0.755;

const PITCH_FAMILY: Readonly<Record<FontClass, number>> = {
  serif: 18,
  sans: 34,
  mono: 49,
};

function metricsFor(typeface: string) {
  return TYPEFACE_METRICS[typeface] ?? DEFAULT_METRICS;
}

/** The deck's slide size for a page of `width` × `height` points ({@link deckSlidePage}). */
export function slideSizeFor(
  width: number,
  height: number,
): { width: number; height: number } {
  const w = width * EMU_PER_POINT;
  const h = height * EMU_PER_POINT;
  let s = 1;
  if (Math.max(w, h) > SLIDE_SIZE_MAX_EMU)
    s = SLIDE_SIZE_MAX_EMU / Math.max(w, h);
  if (Math.min(w, h) * s < SLIDE_SIZE_MIN_EMU)
    s = SLIDE_SIZE_MIN_EMU / Math.min(w, h);
  const clamp = (v: number) =>
    Math.round(Math.min(SLIDE_SIZE_MAX_EMU, Math.max(SLIDE_SIZE_MIN_EMU, v)));
  return { width: clamp(w * s), height: clamp(h * s) };
}

const ROT_UNITS = 60_000;

function rotOf(degrees: number): number {
  const r = Math.round(degrees * ROT_UNITS) % (360 * ROT_UNITS);
  return r < 0 ? r + 360 * ROT_UNITS : r;
}

/** Hundredths of a point, within `ST_TextFontSize` (1–4000 pt). */
function szOf(points: number): number {
  return Math.min(400_000, Math.max(100, Math.round(points * 100)));
}

function textBoxXfrm(
  line: ScannedTextLine,
  ascent: number,
  height: number,
  place: (x: number, y: number, w: number, h: number) => Xfrm,
): Xfrm {
  // Move the box along its own vertical axis so PowerPoint's first baseline
  // (`ascent` below the top) falls on the PDF's (`line.baseline` below it).
  const theta = (line.rotation * Math.PI) / 180;
  const shift = height / 2 - ascent - (line.height / 2 - line.baseline);
  const cx = line.x + line.width / 2 - shift * Math.sin(theta);
  const cy = line.y + line.height / 2 + shift * Math.cos(theta);
  return {
    ...place(cx - line.width / 2, cy - height / 2, line.width, height),
    ...(line.rotation ? { rot: rotOf(line.rotation) } : {}),
  };
}

/** One run, set in `typeface` with `spacing` points after each letter. */
function deckRun(
  r: ScannedRun,
  typeface: string,
  scale: number,
  spacing: number,
): PptxRun {
  return {
    text: r.text,
    typeface,
    pitchFamily: PITCH_FAMILY[r.fontClass],
    sz: szOf(r.size * scale),
    bold: r.bold,
    italic: r.italic,
    color: r.color,
    ...(r.alpha < 0.999 ? { alpha: Math.round(r.alpha * 100_000) } : {}),
    ...(Math.abs(spacing * scale) >= 0.01
      ? { spc: Math.round(spacing * scale * 100) }
      : {}),
    ...(r.invisible ? { invisible: true } : {}),
    ...(r.href ? { href: r.href } : {}),
    ...(r.language ? { language: r.language } : {}),
  };
}

function paragraphShape(
  p: Paragraph,
  index: number,
  scale: number,
  place: (x: number, y: number, w: number, h: number) => Xfrm,
): PptxShape {
  return {
    kind: "text",
    name: `Text ${index}`,
    xfrm: place(
      p.x,
      p.baseline - EXACT_SPACING_BASELINE * p.leading,
      p.width,
      p.leading * p.lines.length,
    ),
    paragraphs: [
      p.runs.map((r) => deckRun(r, typefaceFor(r), scale, r.deckSpacing)),
    ],
    wrap: { lineSpacing: Math.round(p.leading * scale * 100) },
  };
}

function textShape(
  line: ScannedTextLine,
  index: number,
  scale: number,
  place: (x: number, y: number, w: number, h: number) => Xfrm,
): PptxShape {
  // The line's text face: its first visible-font run, for symbol runs to use.
  const face =
    line.runs
      .filter((r) => !SYMBOL_FAMILY.test(r.family))
      .map((r) => typefaceFor(r))[0] ?? undefined;
  const runs = line.runs.map((r) =>
    deckRun(r, typefaceFor(r, face), scale, sameWidths(r) ? r.spacing : 0),
  );
  const biggest = line.runs.reduce(
    (best, r) => (r.size > best.size ? r : best),
    line.runs[0]!,
  );
  const metrics = metricsFor(typefaceFor(biggest, face));
  const size = biggest.size;
  return {
    kind: "text",
    name: `Text ${index}`,
    xfrm: textBoxXfrm(line, metrics.ascent * size, metrics.line * size, place),
    paragraphs: [runs],
    ...(line.fromRight ? { fromRight: true } : {}),
  };
}

function pictureShape(
  pic: ScannedPicture,
  index: number,
  place: (x: number, y: number, w: number, h: number) => Xfrm,
): PptxShape {
  const pct = (f: number) => Math.round(f * 100_000);
  return {
    kind: "picture",
    name: `${pic.role === "image" ? "Picture" : "Drawing"} ${index}`,
    media: { key: pic.media.key, bytes: pic.media.bytes, ext: pic.media.ext },
    xfrm: {
      ...place(pic.x, pic.y, pic.width, pic.height),
      ...(pic.rotation ? { rot: rotOf(pic.rotation) } : {}),
      ...(pic.flipH ? { flipH: true } : {}),
      ...(pic.flipV ? { flipV: true } : {}),
    },
    ...(pic.crop
      ? {
          crop: {
            l: pct(pic.crop.left),
            t: pct(pic.crop.top),
            r: pct(pic.crop.right),
            b: pct(pic.crop.bottom),
          },
        }
      : {}),
  };
}

function drawingShape(
  s: ScannedShape,
  index: number,
  scale: number,
  place: (x: number, y: number, w: number, h: number) => Xfrm,
): PptxShape {
  return {
    kind: "drawing",
    name: `${s.geom === "line" ? "Line" : "Shape"} ${index}`,
    geom: s.geom,
    xfrm: {
      ...place(s.x, s.y, s.width, s.height),
      ...(s.rising ? { flipV: true } : {}),
    },
    ...(s.radius !== undefined
      ? { corner: s.radius / Math.min(s.width, s.height) }
      : {}),
    fill: s.fill,
    stroke: s.stroke && { ...s.stroke, width: s.stroke.width * scale },
  };
}

/** A page a hair larger than what is painted over it is still all painted. */
const EDGE = 0.5;

/**
 * A page that begins with a fill all over it, in one opaque colour, is a slide
 * with that background: how many of its first items say so, and the colour of
 * the last. Only on a page that fills its slide: the bars beside a page of
 * another shape are not the page's.
 */
function backgroundOf(page: PdfPageScan["pages"][number]): {
  items: number;
  color?: string;
} {
  let items = 0;
  let color: string | undefined;
  for (const s of page.items) {
    if (
      s.kind !== "shape" ||
      s.geom !== "rect" ||
      s.stroke ||
      !s.fill ||
      s.fill.alpha <= 0.999 ||
      s.x > EDGE ||
      s.y > EDGE ||
      s.x + s.width < page.width - EDGE ||
      s.y + s.height < page.height - EDGE
    )
      break;
    color = s.fill.color;
    items++;
  }
  return { items, ...(color ? { color } : {}) };
}

/**
 * The page whose size the deck's slides take (audit wave 2
 * pdf-to-powerpoint#3): the size MOST pages share, sizes counted to the
 * nearest point; a tie goes to the earliest page among the tied sizes, so
 * page 1 wins unless another size outnumbers it. Until 2026-11-29 it was
 * always page 1, and a portrait cover shrank every landscape slide after it
 * to a band about 64% wide.
 */
export function deckSlidePage<
  P extends { pageNumber: number; width: number; height: number },
>(pages: readonly P[]): P | undefined {
  const groups = new Map<string, { first: P; count: number }>();
  for (const page of pages) {
    const key = `${Math.round(page.width)}x${Math.round(page.height)}`;
    const group = groups.get(key);
    if (group) group.count += 1;
    else groups.set(key, { first: page, count: 1 });
  }
  let best: { first: P; count: number } | undefined;
  // Map keeps insertion order, i.e. the order each size first appears, so a
  // strict `>` leaves a tie with the earlier size.
  for (const group of groups.values())
    if (!best || group.count > best.count) best = group;
  return best?.first;
}

/** The deck for a scan: one slide per page, shapes in paint order. */
export function deckFromScan(scan: PdfPageScan): PptxDeck {
  const sizing = deckSlidePage(scan.pages);
  const size = sizing
    ? slideSizeFor(sizing.width, sizing.height)
    : slideSizeFor(720, 540);
  const slides = scan.pages.map((page) => {
    const fit = fitCentred(
      {
        width: page.width * EMU_PER_POINT,
        height: page.height * EMU_PER_POINT,
      },
      size,
    );
    const k = fit.scale * EMU_PER_POINT;
    const place = (x: number, y: number, w: number, h: number): Xfrm => ({
      x: fit.offsetX + x * k,
      y: fit.offsetY + y * k,
      cx: w * k,
      cy: h * k,
    });
    const fills =
      Math.max(fit.offsetX, fit.offsetY) < (EDGE / 2) * EMU_PER_POINT;
    const background = fills ? backgroundOf(page) : { items: 0 };
    const shapes = withParagraphs(page.items.slice(background.items)).map(
      (item, i) =>
        item.kind === "paragraph"
          ? paragraphShape(item, i + 1, fit.scale, place)
          : item.kind === "text"
            ? textShape(item, i + 1, fit.scale, place)
            : item.kind === "shape"
              ? drawingShape(item, i + 1, fit.scale, place)
              : pictureShape(item, i + 1, place),
    );
    // On top, as a viewer keeps the PDF's own.
    for (const { href, ...at } of page.linkAreas ?? [])
      shapes.push({
        kind: "link",
        name: `Link ${shapes.length + 1}`,
        href,
        xfrm: place(at.x, at.y, at.width, at.height),
      });
    return {
      name: `Page ${page.pageNumber}`,
      ...(background.color ? { background: background.color } : {}),
      shapes,
    };
  });
  return {
    width: size.width,
    height: size.height,
    slides,
    ...(scan.properties ? { properties: scan.properties } : {}),
  };
}
