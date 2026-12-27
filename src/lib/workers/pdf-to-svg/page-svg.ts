/**
 * One page of mutool's SVG, written anew for the programs people open it in
 * (audit catalogue-missing-tools#4, 2026-12-27).
 *
 * ── WHY IT IS NOT DELIVERED AS IT COMES ─────────────────────────────────────
 *
 * 1. THE BROWSER. An SVG opened from a disk or a site can run script. The
 *    page is read into a tree (`./scan`) and written from numbers, colours and
 *    names this file made or checked: no tag, attribute or text of the source
 *    is copied. Seven elements can leave ({@link WRITTEN_ELEMENTS}), and not
 *    one attribute that names an address, but for a PNG or JPEG in the file.
 *
 * 2. THE CUTTER AND THE DESIGN PROGRAM. mutool writes a letter once, in
 *    `<defs>`, and places it with `<use>`.
 *    - LightBurn 2.0.04 draws no `<use>` of a `<symbol>`:
 *      https://forum.lightburnsoftware.com/t/svg-support-for-symbols/181719
 *      (and 100754 there, where its staff reproduced it with clones).
 *    - Figma's forum has staff saying that `defs` and `use` are not taken:
 *      https://forum.figma.com/t/1996
 *    - Cricut's list of what Design Space refuses has clipping paths and text
 *      on it: https://help.cricut.com/hc/en-us/articles/360009553213
 *    So every letter is a `<path>` of its own with its place in its numbers,
 *    and a clip is written only where it hides something. What a clip or the
 *    page's edge hides whole is left out: a cutter would cut it.
 *    A white sheet under everything is left out too, for the same reason.
 *
 * 3. THE SIZE. `width` and `height` stay in `pt` beside a `viewBox` of the
 *    same numbers. A program that knows units reads the true size; one that
 *    reads the number alone gets it at 72 to the inch, which is what
 *    Silhouette Studio asks for:
 *    https://silhouetteamerica.freshdesk.com/support/solutions/articles/35000276938
 *    In `in` or `mm` such a program would make a letter page 8.5 units wide.
 *
 * And three faults of mutool 1.21.1 are put right:
 *  - an even-odd clip comes with `fill-rule`, which means nothing in a clip,
 *    so the hole in it was filled;
 *  - a pattern's tile is laid only to one side, and by steps on the page and
 *    not in the tile, so parts of it were missing (`pattern`);
 *  - a letter's outline is as wide as if the page had never been made larger or
 *    smaller, and as text it comes as a letter filled with the outline's colour
 *    (`./letter-outlines`).
 *
 * It runs in the process that reads the PDF (`../isolate/child-entry`), never
 * in the daemon.
 */
import { plainJpeg } from "./jpeg";
import { isXmlChar, PageRefusedError, readPageSvg, type SvgNode } from "./scan";
import {
  LetterPaints,
  LetterScales,
  type LetterPaint,
} from "./letter-outlines";
import {
  boxOf,
  fine,
  holds,
  IDENTITY,
  isStretched,
  matrixOf,
  moved,
  numbersOf,
  outlineOf,
  overlap,
  pathData,
  rectangle,
  rectangleOf,
  scaleOf,
  short,
  sizeOf,
  times,
  TOUCH,
  type Box,
  type Matrix,
  type Outline,
} from "./shape";

/** Every element a delivered page may hold, in the order of first use. */
export const WRITTEN_ELEMENTS = [
  "svg",
  "defs",
  "clipPath",
  "mask",
  "pattern",
  "g",
  "path",
  "image",
  "text",
  "tspan",
] as const;

/** Every attribute one may carry. No `href` but an image's, no `on…`. */
export const WRITTEN_ATTRIBUTES = [
  "xmlns",
  "xmlns:xlink",
  "version",
  "width",
  "height",
  "viewBox",
  "id",
  "x",
  "y",
  "d",
  "transform",
  "clip-path",
  "clip-rule",
  "mask",
  "maskUnits",
  "patternUnits",
  "patternTransform",
  "opacity",
  "style",
  "fill",
  "fill-rule",
  "fill-opacity",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
  "xlink:href",
  "xml:space",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "writing-mode",
] as const;

export interface PageSvg {
  svg: string;
  /**
   * Lines, areas and letters on the page. A picture seen through an outline
   * counts here: the outline is in the file, as with a logo in a gradient.
   */
  shapes: number;
  /** Pictures on the page: photos, scans, and colour gradients. */
  pictures: number;
  /** Is a repeating pattern on it? */
  patterned: boolean;
  /** May the line around a letter be missing, or not be as the PDF has it? */
  outlinesUnsure: boolean;
}

/** Work one page may ask for, before its bytes are counted. */
const MAX_STEPS = 2_000_000;
const MAX_POINT_NUMBERS = 16_000_000;
/** The clock is read once for this many points and items. */
const LOOK_EVERY = 20_000;
/**
 * A line of no width is the thinnest a printer can draw; in an SVG it is not
 * there at all. A quarter of a point is a tenth of a millimetre.
 */
const THINNEST = 0.25;
/** A Type 3 letter may draw with letters; a chain of them is no document. */
const MAX_USE_DEPTH = 16;

interface Stroke {
  color: string;
  width: number;
  opacity: number;
  cap: string;
  join: string;
  miter: number | null;
  dash: number[];
  offset: number;
}
interface Paint {
  /** `#rrggbb`, `url(#p1-…)`, or null for none. */
  fill: string | null;
  fillOpacity: number;
  evenOdd: boolean;
  stroke: Stroke | null;
}
/** What a letter gets from the `<use>` that places it. */
interface Given {
  attrs: ReadonlyMap<string, string>;
  /**
   * For a letter with a line whose page scale is known: what the line's width
   * and its dashes are times this, in points.
   */
  line: { width: number; dash: number } | null;
}
interface PathItem {
  kind: "path";
  outline: Outline;
  /** Kept only where a line's width is not the same in every direction. */
  matrix: Matrix | null;
  paint: Paint;
  box: Box;
}
interface ImageItem {
  kind: "image";
  x: number;
  y: number;
  width: number;
  height: number;
  href: string;
  matrix: Matrix;
  box: Box;
}
interface TextItem {
  kind: "text";
  matrix: Matrix;
  attrs: string;
  spans: string[];
  paint: Paint;
  box: Box;
}
interface GroupItem {
  kind: "group";
  children: Item[];
  opacity: number;
  blend: string | null;
  mask: string | null;
  clip: string | null;
  /** What the clip leaves of it. */
  box?: Box;
}
type Item = PathItem | ImageItem | TextItem | GroupItem;

interface Clip {
  outline: Outline;
  evenOdd: boolean;
  box: Box | null;
  /** Set when the clip is one upright rectangle. */
  upright: Box | null;
  /** Its name in the file, once something needed it. */
  id: string | null;
}

const COLOR = /^#[0-9a-f]{6}$/i;
/** A definition's name: a value is written into the file between quotes. */
const TILE = /^url\(#\w+\)$/;
const PICTURE = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=\s]+)$/;
const BLENDS = new Set([
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
]);
const PAINT_ATTRIBUTES = [
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
] as const;

const unreadable = () => new PageRefusedError("unreadable");
const tooLarge = () => new PageRefusedError("too_large");

/** One number an attribute must hold; absent is `otherwise`. */
function numberOf(value: string | undefined, otherwise: number): number {
  if (value === undefined) return otherwise;
  const n = value.trim() === "" ? Number.NaN : Number(value);
  if (!Number.isFinite(n)) throw unreadable();
  return n;
}
const shareOf = (value: string | undefined) =>
  Math.min(1, Math.max(0, numberOf(value, 1)));
const oneOf = (value: string | undefined, allowed: readonly string[]) =>
  value !== undefined && allowed.includes(value) ? value : allowed[0]!;

/** A character no XML file may hold becomes a space, as in `./scan`. */
const xmlText = (text: string) =>
  Array.from(text, (char) =>
    isXmlChar(char.codePointAt(0)!) ? char : " ",
  ).join("");
const escapeText = (text: string) =>
  xmlText(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/** PostScript names whose family is not the same words with spaces. */
const FAMILIES: Readonly<Record<string, string>> = {
  ArialMT: "Arial",
  SymbolMT: "Symbol",
  TimesNewRomanPSMT: "Times New Roman",
  TimesNewRomanPS: "Times New Roman",
  CourierNewPSMT: "Courier New",
  CourierNewPS: "Courier New",
  DejaVuSans: "DejaVu Sans",
  DejaVuSerif: "DejaVu Serif",
  DejaVuSansMono: "DejaVu Sans Mono",
};

export interface Font {
  /** For `font-family`: the name a computer lists it under, then the PDF's. */
  family: string;
  bold: boolean;
  italic: boolean;
}

/**
 * A PDF names a font `NirmalaUI` or `Aptos,Bold`; a computer has it as
 * "Nirmala UI" and "Aptos", and finds nothing under the PDF's spelling. What is
 * written holds letters, figures, spaces, `-`, `_` and `.` only.
 */
export function fontOf(name: string): Font {
  const style = /[,-] ?((?:bold|italic|oblique|regular)+)(?:mt|psmt)?$/i.exec(
    name.slice(0, 200),
  );
  const base = style ? name.slice(0, style.index) : name;
  const clean = base
    .replace(/[^\p{L}\p{M}\p{N} _.-]/gu, "")
    .trim()
    .slice(0, 80);
  const known = FAMILIES[clean];
  const spaced = clean
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2");
  const family = (known ? [known] : [...new Set([spaced, clean])])
    .filter((one) => one !== "")
    .map((one) => (/^[A-Za-z][A-Za-z -]*$/.test(one) ? one : `'${one}'`))
    .join(", ");
  return {
    family: family || "sans-serif",
    bold: /bold/i.test(style?.[1] ?? ""),
    italic: /italic|oblique/i.test(style?.[1] ?? ""),
  };
}

/**
 * In a column (`writing-mode="tb"`) mutool still gives where a letter starts on
 * its baseline, as in a line. A browser reads those numbers as the middle of
 * the letter's top edge, and a column stands half a letter to the left and
 * most of one too low. Half and 0.88 of the letter's size are what a PDF takes
 * between the two when its font says nothing else; the half is true of letters
 * as wide as they are high, as Chinese and Japanese ones are.
 */
const COLUMN_RIGHT = 0.5;
const COLUMN_UP = 0.88;

/**
 * Eight figures for a page, the same each time (FNV-1a). Two SVGs placed in one
 * web page share its names, and the second would be cut by the first one's
 * clip. Pages that are the same get the same names, and those mean the same.
 */
function tagOf(raw: string): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < raw.length; at++)
    hash = Math.imul(hash ^ raw.charCodeAt(at), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

const matrixText = (m: Matrix) =>
  `matrix(${m.map((n, i) => (i < 4 ? fine(n) : short(n))).join(" ")})`;

class Page {
  private readonly byId = new Map<string, SvgNode>();
  /** Definitions already written, by what they are. */
  private readonly written = new Map<string, string>();
  /** The masks that are a picture and nothing else. */
  private readonly pictureMasks = new Set<string>();
  /** The clips that are an outline and not an upright rectangle. */
  private readonly outlineClips = new Set<string>();
  /** What was read once and is needed again: letters, and their pictures. */
  private readonly outlines = new Map<SvgNode, Outline>();
  private readonly hrefs = new Map<SvgNode, string>();
  private readonly defs: string[] = [];
  private steps = 0;
  private pointNumbers = 0;
  private sinceLook = 0;
  private bytes = 0;
  private blended = false;
  private pictured = false;
  private patterned = false;
  private outlinesUnsure = false;
  /** In a mask or a tile, whose letters `letters` does not know. */
  private aside = false;

  constructor(
    private readonly root: SvgNode,
    /** What the names of this page's definitions end with. */
    private readonly tag: string,
    private readonly maxBytes: number,
    private readonly late: () => boolean,
    private readonly letters: LetterPaints | LetterScales | null,
  ) {
    const index = (node: SvgNode) => {
      const id = node.attrs.get("id");
      // As a browser does: the first of two with one name.
      if (id !== undefined && !this.byId.has(id)) this.byId.set(id, node);
      node.children.forEach(index);
    };
    index(root);
  }

  write(): PageSvg {
    const view = numbersOf(this.root.attrs.get("viewBox") ?? "");
    const [x, y, width, height] = view as [number, number, number, number];
    if (view.length !== 4 || x !== 0 || y !== 0 || !(width > 0 && height > 0))
      throw unreadable();
    const page: Box = [0, 0, width, height];

    let items = this.walk(this.root.children, IDENTITY, null, page, 0);
    items = this.within(items, page, null, null);
    if (!this.blended) while (isSheet(items[0], page)) items = items.slice(1);

    let shapes = 0;
    let pictures = 0;
    // A black and white scan is a rectangle seen through a picture of it.
    const count = (list: readonly Item[], through: boolean, cut: boolean) => {
      for (const item of list)
        if (item.kind === "group")
          count(
            item.children,
            through || (item.mask !== null && this.pictureMasks.has(item.mask)),
            cut || (item.clip !== null && this.outlineClips.has(item.clip)),
          );
        else {
          const picture = through || item.kind === "image";
          if (picture) pictures++;
          if (!picture || cut) shapes++;
        }
    };
    count(items, false, false);

    const body = this.lines(items);
    const size = `width="${fine(width)}pt" height="${fine(height)}pt" viewBox="0 0 ${fine(width)} ${fine(height)}"`;
    const xlink = this.pictured
      ? ' xmlns:xlink="http://www.w3.org/1999/xlink"'
      : "";
    const svg = [
      `<svg xmlns="http://www.w3.org/2000/svg"${xlink} version="1.1" ${size}>`,
      ...(this.defs.length > 0 ? ["<defs>", ...this.defs, "</defs>"] : []),
      ...body,
      "</svg>\n",
    ].join("\n");
    if (svg.length > this.maxBytes) throw tooLarge();
    return {
      svg,
      shapes,
      pictures,
      patterned: this.patterned,
      outlinesUnsure:
        this.outlinesUnsure ||
        (this.letters instanceof LetterPaints && this.letters.aside),
    };
  }

  /** So much work is done: the page's own share of time may be over. */
  private work(amount: number): void {
    this.sinceLook += amount;
    if (this.sinceLook < LOOK_EVERY) return;
    this.sinceLook = 0;
    if (this.late()) throw new PageRefusedError("too_slow");
  }

  private points(amount: number): void {
    this.pointNumbers += amount;
    if (this.pointNumbers > MAX_POINT_NUMBERS) throw tooLarge();
    this.work(amount);
  }

  /** A path's outline; `again` when it may be asked for more than once. */
  private outline(node: SvgNode, again: boolean): Outline {
    const known = this.outlines.get(node);
    if (known) return known;
    const outline = outlineOf(node.attrs.get("d") ?? "");
    if (again) this.outlines.set(node, outline);
    return outline;
  }

  /* ---------------------------- reading ---------------------------- */

  /**
   * The nodes as items in the page's own coordinates. `paint` is what a
   * letter gets from the `<use>` that places it. `page` is null inside a
   * pattern's tile, which has no page around it.
   */
  private walk(
    nodes: readonly SvgNode[],
    ctm: Matrix,
    paint: Given | null,
    page: Box | null,
    depth: number,
  ): Item[] {
    const out: Item[] = [];
    for (const node of nodes) {
      if (++this.steps > MAX_STEPS) throw tooLarge();
      this.work(1);
      const at = () => times(ctm, matrixOf(node.attrs.get("transform")));
      switch (node.name) {
        case "g":
          for (const item of this.group(node, at(), paint, page, depth))
            out.push(item);
          break;
        case "path": {
          const outline = this.outline(node, paint !== null);
          this.addPath(out, node, outline, at(), paint, page, depth);
          break;
        }
        case "rect": {
          const x = numberOf(node.attrs.get("x"), 0);
          const y = numberOf(node.attrs.get("y"), 0);
          const w = numberOf(node.attrs.get("width"), 0);
          const h = numberOf(node.attrs.get("height"), 0);
          if (w > 0 && h > 0)
            this.addPath(
              out,
              node,
              rectangle([x, y, x + w, y + h]),
              at(),
              paint,
              page,
              depth,
            );
          break;
        }
        case "image":
          out.push(this.image(node, at()));
          break;
        case "text": {
          const item = this.text(node, at(), paint);
          const last = out.at(-1);
          if (item && last?.kind === "text" && isLineOf(item, last))
            last.paint.stroke = item.paint.stroke;
          else if (item) out.push(item);
          break;
        }
        case "use": {
          if (depth >= MAX_USE_DEPTH) throw unreadable();
          const { line, unsure } = this.lineOf(node, at(), paint !== null);
          const target = this.byId.get(
            /^#(\w+)$/.exec(node.attrs.get("xlink:href") ?? "")?.[1] ?? "",
          );
          // A letter with no outline, and one mutool did not define.
          if (!target) break;
          const passed = new Map(paint?.attrs);
          for (const name of PAINT_ATTRIBUTES) {
            const value = node.attrs.get(name);
            if (value !== undefined) passed.set(name, value);
          }
          const placed = times(at(), [
            1,
            0,
            0,
            1,
            numberOf(node.attrs.get("x"), 0),
            numberOf(node.attrs.get("y"), 0),
          ]);
          const drawn = this.walk(
            [target],
            placed,
            { attrs: passed, line },
            page,
            depth + 1,
          );
          // A space has no outline, and so no line to lose.
          if (unsure && drawn.length > 0) this.outlinesUnsure = true;
          for (const item of drawn) out.push(item);
          break;
        }
        // `defs` and what is in them are read where they are used, and
        // nothing else is known to this file, so nothing else leaves it.
      }
    }
    return out;
  }

  /**
   * The line of a letter as shapes, on the page. Every letter is asked for, so
   * that the next one in its place gets the next. `inside`: another letter's
   * part, which the drawing as text does not have.
   */
  private lineOf(
    node: SvgNode,
    at: Matrix,
    inside: boolean,
  ): { line: Given["line"]; unsure: boolean } {
    const stroke = node.attrs.get("stroke") ?? "none";
    const outlined = stroke !== "none";
    const size = sizeOf(at);
    const page =
      this.letters instanceof LetterScales && !this.aside && !inside
        ? this.letters.next(
            at[4],
            at[5],
            outlined ? stroke : (node.attrs.get("fill") ?? "#000000"),
            size,
          )
        : undefined;
    return outlined
      ? {
          line: page ? { width: size * page.scale, dash: page.scale } : null,
          unsure: !page || page.stretched,
        }
      : { line: null, unsure: false };
  }

  private group(
    node: SvgNode,
    ctm: Matrix,
    paint: Given | null,
    page: Box | null,
    depth: number,
  ): Item[] {
    const opacity = shareOf(node.attrs.get("opacity"));
    if (opacity === 0) return [];
    let items = this.walk(node.children, ctm, paint, page, depth);
    const clip = this.reference(node.attrs.get("clip-path"));
    if (clip && items.length > 0)
      items = this.clipped(items, clip, ctm, page, paint !== null);
    const blend =
      /^mix-blend-mode:([a-z-]+)$/.exec(node.attrs.get("style") ?? "")?.[1] ??
      null;
    const mode = blend !== null && BLENDS.has(blend) ? blend : null;
    const masked = this.reference(node.attrs.get("mask"));
    const mask = masked ? this.mask(masked, ctm, page, depth) : null;
    if (items.length === 0) return [];
    if (opacity === 1 && !mode && !mask) return items;
    if (mode) this.blended = true;
    return [
      {
        kind: "group",
        children: items,
        opacity,
        blend: mode,
        mask,
        clip: null,
      },
    ];
  }

  private reference(value: string | undefined): SvgNode | null {
    const id = /^url\(#(\w+)\)$/.exec(value ?? "")?.[1];
    return (id !== undefined && this.byId.get(id)) || null;
  }

  private paintOf(node: SvgNode, given: Given | null): Paint {
    const get = (name: string) =>
      node.attrs.get(name) ?? given?.attrs.get(name);
    const fill = get("fill") ?? "#000000";
    if (fill !== "none" && !COLOR.test(fill) && !TILE.test(fill))
      throw unreadable();
    const stroke = get("stroke") ?? "none";
    if (stroke !== "none" && !COLOR.test(stroke)) throw unreadable();
    const miter = get("stroke-miterlimit");
    return {
      fill: fill === "none" ? null : fill.toLowerCase(),
      fillOpacity: shareOf(get("fill-opacity")),
      evenOdd: get("fill-rule") === "evenodd",
      stroke:
        stroke === "none"
          ? null
          : {
              color: stroke.toLowerCase(),
              width: Math.max(0, numberOf(get("stroke-width"), 1)),
              opacity: shareOf(get("stroke-opacity")),
              cap: oneOf(get("stroke-linecap"), ["butt", "round", "square"]),
              join: oneOf(get("stroke-linejoin"), ["miter", "round", "bevel"]),
              miter:
                miter === undefined ? null : Math.max(1, numberOf(miter, 4)),
              dash: numbersOf(get("stroke-dasharray") ?? "").map(Math.abs),
              offset: numberOf(get("stroke-dashoffset"), 0),
            },
    };
  }

  private addPath(
    out: Item[],
    node: SvgNode,
    outline: Outline,
    ctm: Matrix,
    given: Given | null,
    page: Box | null,
    depth: number,
  ): void {
    const paint = this.paintOf(node, given);
    if (outline.points.length === 0) return;
    this.points(outline.points.length);
    if (paint.fill?.startsWith("url(")) {
      const tile = this.reference(paint.fill);
      paint.fill = tile && this.pattern(tile, ctm, depth);
    }
    if (paint.fillOpacity === 0) paint.fill = null;
    if (paint.stroke?.opacity === 0) paint.stroke = null;
    if (!paint.fill && !paint.stroke) return;

    const inPlace = moved(outline, ctm);
    let box = boxOf(inPlace.points)!;
    let kept: Matrix | null = null;
    if (paint.stroke) {
      // A letter that is a drawing (Type 3) may have lines of its own.
      const line = node.attrs.has("stroke") ? null : given?.line;
      // One width in every direction: where the letters are narrow or slanted,
      // their line is not.
      const scale = line ? 1 : scaleOf(ctm);
      if (line) toPage(paint.stroke, line.width, line.dash);
      const widest =
        scale ?? (Math.max(...ctm.slice(0, 4).map(Math.abs)) * 2 || 1);
      // A corner may reach out by its miter limit, a square end by the root
      // of two.
      const reach =
        (paint.stroke.width / 2) *
        widest *
        (paint.stroke.join === "miter"
          ? Math.max(1.5, paint.stroke.miter ?? 4)
          : 1.5);
      box = [box[0] - reach, box[1] - reach, box[2] + reach, box[3] + reach];
      if (scale === null) kept = ctm;
      else toPage(paint.stroke, scale, scale);
      if (paint.stroke.width === 0)
        paint.stroke.width = kept ? THINNEST / widest : THINNEST;
    }
    const item: PathItem = {
      kind: "path",
      outline: kept ? outline : inPlace,
      matrix: kept,
      paint,
      box,
    };
    // mutool paints a one-colour picture as a rectangle with a mask on it.
    const masked = this.reference(node.attrs.get("mask"));
    out.push(
      masked
        ? {
            kind: "group",
            children: [item],
            opacity: 1,
            blend: null,
            mask: this.mask(masked, ctm, page, depth),
            clip: null,
          }
        : item,
    );
  }

  private image(node: SvgNode, matrix: Matrix): ImageItem {
    const href = this.hrefs.get(node) ?? pictureOf(node);
    this.hrefs.set(node, href);
    const x = numberOf(node.attrs.get("x"), 0);
    const y = numberOf(node.attrs.get("y"), 0);
    const width = numberOf(node.attrs.get("width"), 0);
    const height = numberOf(node.attrs.get("height"), 0);
    if (!(width > 0 && height > 0)) throw unreadable();
    return {
      kind: "image",
      x,
      y,
      width,
      height,
      href,
      matrix,
      box: boxOf(
        moved(rectangle([x, y, x + width, y + height]), matrix).points,
      )!,
    };
  }

  private text(
    node: SvgNode,
    matrix: Matrix,
    given: Given | null,
  ): TextItem | null {
    const size = numberOf(node.attrs.get("font-size"), 1);
    const down = node.attrs.get("writing-mode") === "tb";
    const spans: string[] = [];
    const places: number[] = [];
    let painted: LetterPaint | undefined;
    const asks =
      this.letters instanceof LetterPaints &&
      this.letters.outlined &&
      !this.aside
        ? this.letters
        : null;
    for (const span of node.children) {
      if (span.name !== "tspan") continue;
      const empty = span.text.trim() === "";
      if (empty && !asks) continue;
      this.points(span.text.length);
      const right = down ? COLUMN_RIGHT * size : 0;
      const up = down ? COLUMN_UP * size : 0;
      const xs = numbersOf(span.attrs.get("x") ?? "");
      const ys = numbersOf(span.attrs.get("y") ?? "");
      if (xs.length === 0 || ys.length === 0) throw unreadable();
      if (asks)
        // Each letter is asked for, a space too, so that the next text on it
        // gets the next.
        for (let n = 0; n < Math.max(xs.length, ys.length); n++) {
          const [, , , , x, y] = times(matrix, [
            ...[1, 0, 0, 1],
            xs[Math.min(n, xs.length - 1)]!,
            ys[Math.min(n, ys.length - 1)]!,
          ] as unknown as Matrix);
          painted = first(painted, asks.next(x, y));
        }
      if (empty) continue;
      xs.forEach((x, n) => (xs[n] = x + right));
      ys.forEach((y, n) => (ys[n] = y - up));
      for (const x of [Math.min(...few(xs)), Math.max(...few(xs))])
        for (const y of [Math.min(...few(ys)), Math.max(...few(ys))])
          // How wide the last letter is depends on the font on the screen.
          places.push(x - size, y - 2 * size, x + 3 * size, y + 2 * size);
      const list = (numbers: number[]) => numbers.map(fine).join(" ");
      spans.push(
        `<tspan x="${list(xs)}" y="${list(ys)}">${escapeText(span.text)}</tspan>`,
      );
    }
    let paint = this.paintOf(node, given);
    const line = painted === "fill" ? undefined : painted;
    const pageSize = sizeOf(matrix);
    if (line && line.size > 0 && pageSize > 0) {
      paint = this.paintOf(line.node, null);
      // `transform` is the page's scale, so the dashes are right as they are.
      toPage(paint.stroke!, line.size, 1);
      paint.stroke!.width ||= THINNEST / pageSize;
      // The line is stretched as the letters are.
      if (isStretched(matrix)) this.outlinesUnsure = true;
    } else if (asks && painted !== "fill" && spans.length > 0)
      this.outlinesUnsure = true;
    // mutool cuts a pattern by the letters; it never fills them with one.
    if (paint.fill?.startsWith("url(")) throw unreadable();
    if (paint.fillOpacity === 0) paint.fill = null;
    if (spans.length === 0 || (!paint.fill && !paint.stroke)) return null;
    const font = fontOf(node.attrs.get("font-family") ?? "");
    const attrs = [
      `font-family="${font.family}"`,
      `font-size="${fine(size)}"`,
      ...(font.bold || node.attrs.get("font-weight") === "bold"
        ? ['font-weight="bold"']
        : []),
      ...(font.italic || node.attrs.get("font-style") === "italic"
        ? ['font-style="italic"']
        : []),
      ...(down ? ['writing-mode="tb"'] : []),
    ].join(" ");
    const box = boxOf(moved({ ops: "", points: places }, matrix).points)!;
    return { kind: "text", matrix, attrs, spans, paint, box };
  }

  /* -------------------------- definitions -------------------------- */

  /** Write a definition once; `key` says what it is. */
  private define(
    letter: "c" | "m" | "p",
    key: string,
    make: (id: string) => string[],
  ): string {
    const known = this.written.get(key);
    if (known !== undefined) return known;
    const id = `${letter}${this.written.size + 1}-${this.tag}`;
    this.written.set(key, id);
    const was = this.aside;
    this.aside = true;
    const lines = make(id);
    this.aside = was;
    for (const line of lines) this.spend(line);
    this.defs.push(...lines);
    return id;
  }

  private mask(
    node: SvgNode,
    ctm: Matrix,
    page: Box | null,
    depth: number,
  ): string {
    if (depth >= MAX_USE_DEPTH) throw unreadable();
    return this.define("m", `m ${node.attrs.get("id")} ${ctm}`, (id) => {
      const items = this.within(
        this.walk(node.children, ctm, null, page, depth + 1),
        page,
        null,
        null,
      );
      if (items.length > 0 && isPictures(items)) this.pictureMasks.add(id);
      let region = "";
      if (node.attrs.get("maskUnits") === "userSpaceOnUse") {
        const [x, y, w, h] = ["x", "y", "width", "height"].map((name) =>
          numberOf(node.attrs.get(name), 0),
        ) as [number, number, number, number];
        const b = boxOf(moved(rectangle([x, y, x + w, y + h]), ctm).points)!;
        region = ` maskUnits="userSpaceOnUse" x="${short(b[0])}" y="${short(b[1])}" width="${short(b[2] - b[0])}" height="${short(b[3] - b[1])}"`;
      }
      return [`<mask id="${id}"${region}>`, ...this.lines(items), "</mask>"];
    });
  }

  /**
   * What a `<pattern>` of mutool's shows, laid anew.
   *
   * An SVG shows of a tile what is between its corner and one step from it. A
   * PDF's tile may start before that corner or be larger than its step, and
   * then its neighbours reach in too. mutool lays some of them, but only
   * towards one side, and moves each by its step on the page, where the tile
   * can be turned round and larger. So its own places are left aside, and the
   * tile is laid at every step from which it reaches in.
   */
  private pattern(node: SvgNode, ctm: Matrix, depth: number): string {
    if (depth >= MAX_USE_DEPTH) throw unreadable();
    this.patterned = true;
    // A tile whose unit is not about a point is written in points, or what is
    // rounded in it is seen (`short`, `TOUCH`, `THINNEST`).
    const size = sizeOf(ctm);
    const unit = size >= 0.5 && size <= 2 ? 1 : size;
    const id = this.define("p", `p ${node.attrs.get("id")} ${ctm}`, (name) => {
      const width = numberOf(node.attrs.get("width"), 0) * unit;
      const height = numberOf(node.attrs.get("height"), 0) * unit;
      if (!(width > 0 && height > 0)) return [];
      const tile = this.tile(node.children, [unit, 0, 0, unit, 0, 0]);
      // A box with no room in it: mutool lays it nowhere, and nor do we.
      const at = (x: number, y: number) =>
        tile === null
          ? []
          : this.walk(
              [tile.node],
              times([1, 0, 0, 1, x, y], tile.matrix),
              null,
              null,
              depth + 1,
            );
      const box = boxAround(at(0, 0));
      const items: Item[] = [];
      if (box) {
        const cell: Box = [0, 0, width, height];
        const [left, right] = reaching(box[0], box[2], width);
        const [low, high] = reaching(box[1], box[3], height);
        for (let j = low; j <= high; j++)
          for (let i = left; i <= right; i++)
            for (const item of this.within(
              at(i * width, j * height),
              cell,
              null,
              null,
            ))
              items.push(item);
      }
      return [
        `<pattern id="${name}" patternUnits="userSpaceOnUse" width="${fine(width)}" height="${fine(height)}" patternTransform="${matrixText(times(ctm, [1 / unit, 0, 0, 1 / unit, 0, 0]))}">`,
        ...this.lines(items),
        "</pattern>",
      ];
    });
    return `url(#${id})`;
  }

  /** The one drawing a pattern repeats, and how it comes into the tile. */
  private tile(
    nodes: readonly SvgNode[],
    ctm: Matrix,
  ): { node: SvgNode; matrix: Matrix } | null {
    for (const node of nodes) {
      if (node.name === "use") {
        const id = /^#(\w+)$/.exec(node.attrs.get("xlink:href") ?? "")?.[1];
        const target = id === undefined ? undefined : this.byId.get(id);
        return target ? { node: target, matrix: ctm } : null;
      }
      if (node.name !== "g") continue;
      return this.tile(
        node.children,
        times(ctm, matrixOf(node.attrs.get("transform"))),
      );
    }
    return null;
  }

  private clipped(
    items: Item[],
    node: SvgNode,
    ctm: Matrix,
    page: Box | null,
    again: boolean,
  ): Item[] {
    const parts = node.children
      .filter((child) => child.name === "path")
      .map((child) => {
        const m = times(ctm, matrixOf(child.attrs.get("transform")));
        const own = this.outline(child, again);
        this.points(own.points.length);
        return {
          outline: moved(own, m),
          // The first is what 1.21.1 writes, the second what is right.
          evenOdd: ["fill-rule", "clip-rule"].some(
            (rule) => child.attrs.get(rule) === "evenodd",
          ),
        };
      });
    const outline: Outline = {
      ops: parts.map((p) => p.outline.ops).join(""),
      points: parts.flatMap((p) => p.outline.points as number[]),
    };
    const clip: Clip = {
      outline,
      evenOdd: parts.some((p) => p.evenOdd),
      box: boxOf(outline.points),
      upright: rectangleOf(outline),
      id: null,
    };
    if (!clip.box) return [];
    return this.within(items, clip.box, clip, page);
  }

  /**
   * The items cut to a box: what is outside is left out, a straight filled
   * rectangle is made smaller, what is inside is as it was. The rest is put
   * under `clip`, or, for the page's own edge (null), left as it is: the
   * picture ends there anyway.
   *
   * `clip` with a shape other than an upright rectangle is needed by every
   * item it touches, but for a rectangle that covers it: that IS the shape, in
   * the rectangle's colour. `page` is the part anyone can see.
   */
  private within(
    items: readonly Item[],
    box: Box | null,
    clip: Clip | null,
    page: Box | null,
  ): Item[] {
    if (!box) return [...items];
    const straight = clip === null || clip.upright !== null;
    const out: Item[] = [];
    let run: Item[] = [];
    const flush = () => {
      if (run.length > 0)
        out.push({
          kind: "group",
          children: run,
          opacity: 1,
          blend: null,
          mask: null,
          clip: this.clip(clip!),
          box,
        });
      run = [];
    };
    for (const item of items) {
      this.work(1);
      if (item.kind === "group") {
        const children = this.within(item.children, box, clip, page);
        if (children.length === 0) continue;
        flush();
        out.push({ ...item, children });
        continue;
      }
      const seen = page ? overlap(item.box, page) : item.box;
      const both = seen && overlap(seen, box);
      if (!both) continue;
      const filled =
        item.kind === "path" && item.paint.fill && !item.paint.stroke
          ? rectangleOf(item.outline)
          : null;
      if (straight) {
        if (holds(box, seen)) {
          flush();
          out.push(item);
          continue;
        }
        const part = filled && overlap(filled, box);
        if (part && item.kind === "path") {
          flush();
          if (part[2] > part[0] && part[3] > part[1])
            out.push({ ...item, outline: rectangle(part), box: part });
          continue;
        }
        if (!clip) {
          out.push(item);
          continue;
        }
      } else if (filled && item.kind === "path" && holds(filled, box)) {
        flush();
        out.push({
          ...item,
          outline: clip!.outline,
          paint: { ...item.paint, evenOdd: clip!.evenOdd },
          box,
        });
        continue;
      }
      run.push(item);
    }
    flush();
    return out;
  }

  private clip(clip: Clip): string {
    if (clip.id !== null) return clip.id;
    const d = pathData(clip.outline);
    const rule = clip.evenOdd ? ' clip-rule="evenodd"' : "";
    clip.id = this.define("c", `c ${rule} ${d}`, (id) => [
      `<clipPath id="${id}"><path d="${d}"${rule}/></clipPath>`,
    ]);
    if (!clip.upright) this.outlineClips.add(clip.id);
    return clip.id;
  }

  /* ---------------------------- writing ---------------------------- */

  private spend(line: string): void {
    this.bytes += line.length + 1;
    if (this.bytes > this.maxBytes) throw tooLarge();
  }

  private lines(items: readonly Item[]): string[] {
    const out: string[] = [];
    const add = (line: string) => {
      this.spend(line);
      out.push(line);
    };
    const write = (item: Item) => {
      switch (item.kind) {
        case "path": {
          const place = item.matrix
            ? ` transform="${matrixText(item.matrix)}"`
            : "";
          const rule =
            item.paint.evenOdd && item.paint.fill ? ' fill-rule="evenodd"' : "";
          return add(
            `<path${place} d="${pathData(item.outline)}"${rule}${paintText(item.paint)}/>`,
          );
        }
        case "image":
          this.pictured = true;
          return add(
            `<image${item.x ? ` x="${short(item.x)}"` : ""}${item.y ? ` y="${short(item.y)}"` : ""} width="${short(item.width)}" height="${short(item.height)}" transform="${matrixText(item.matrix)}" xlink:href="${item.href}"/>`,
          );
        case "text":
          return add(
            `<text xml:space="preserve" transform="${matrixText(item.matrix)}" ${item.attrs}${paintText(item.paint)}>${item.spans.join("")}</text>`,
          );
        case "group": {
          const attrs = [
            item.clip && ` clip-path="url(#${item.clip})"`,
            item.mask && ` mask="url(#${item.mask})"`,
            item.opacity !== 1 && ` opacity="${fine(item.opacity)}"`,
            item.blend && ` style="mix-blend-mode:${item.blend}"`,
          ];
          add(`<g${attrs.filter(Boolean).join("")}>`);
          item.children.forEach(write);
          return add("</g>");
        }
      }
    };
    items.forEach(write);
    return out;
  }
}

/** An image's own bytes as they may leave (`./jpeg`), and no other address. */
function pictureOf(node: SvgNode): string {
  const [, kind, data] = PICTURE.exec(node.attrs.get("xlink:href") ?? "") ?? [];
  if (!kind || !data) throw unreadable();
  const bytes = data.replace(/\s+/g, "");
  const plain = kind === "jpeg" ? plainJpeg(bytes) : bytes;
  if (plain === null) throw unreadable();
  return `data:image/${kind};base64,${plain}`;
}

/** The outer places of a long list, without spreading all of it. */
const few = (numbers: readonly number[]): number[] => {
  let low = Infinity;
  let high = -Infinity;
  for (const n of numbers) {
    low = Math.min(low, n);
    high = Math.max(high, n);
  }
  return [low, high];
};

/** A line of the drawing in the units it is written in. */
function toPage(stroke: Stroke, width: number, dash: number): void {
  stroke.width *= width;
  stroke.offset *= dash;
  stroke.dash = stroke.dash.map((n) => n * dash);
}

function paintText({ fill, fillOpacity, stroke }: Paint): string {
  const parts: string[] = [];
  // Black is what a shape without a colour gets.
  if (fill === null) parts.push('fill="none"');
  else {
    if (fill !== "#000000") parts.push(`fill="${fill}"`);
    if (fillOpacity !== 1) parts.push(`fill-opacity="${fine(fillOpacity)}"`);
  }
  if (stroke) {
    parts.push(
      `stroke="${stroke.color}"`,
      `stroke-width="${fine(stroke.width)}"`,
    );
    if (stroke.cap !== "butt") parts.push(`stroke-linecap="${stroke.cap}"`);
    if (stroke.join !== "miter") parts.push(`stroke-linejoin="${stroke.join}"`);
    else if (stroke.miter !== null && stroke.miter !== 4)
      parts.push(`stroke-miterlimit="${fine(stroke.miter)}"`);
    if (stroke.dash.some((n) => n > 0)) {
      parts.push(`stroke-dasharray="${stroke.dash.map(fine).join(" ")}"`);
      if (stroke.offset !== 0)
        parts.push(`stroke-dashoffset="${fine(stroke.offset)}"`);
    }
    if (stroke.opacity !== 1)
      parts.push(`stroke-opacity="${fine(stroke.opacity)}"`);
  }
  return parts.map((part) => ` ${part}`).join("");
}

/** The first letter that says anything speaks for its word. */
const first = <T>(known: T | undefined, next: T | undefined) => known ?? next;

/** Is `line` the outline of the letters in `text`, drawn right after them? */
const isLineOf = (line: TextItem, text: TextItem): boolean =>
  line.paint.fill === null &&
  text.paint.stroke === null &&
  line.attrs === text.attrs &&
  line.matrix.join() === text.matrix.join() &&
  line.spans.join() === text.spans.join();

/** The box around everything that is seen of the items. */
function boxAround(items: readonly Item[]): Box | null {
  const boxes = items.flatMap((item) => {
    const own = item.kind === "group" ? boxAround(item.children) : item.box;
    const seen =
      own && item.kind === "group" && item.box ? overlap(own, item.box) : own;
    return seen ? [seen] : [];
  });
  return boxOf(boxes.flat());
}

/**
 * From which step to which does `from` to `to` reach into 0 to `step`? What
 * only touches it does not.
 */
const reaching = (from: number, to: number, step: number): [number, number] => [
  Math.floor((TOUCH - to) / step) + 1,
  Math.ceil((step - from - TOUCH) / step) - 1,
];

const isPictures = (items: readonly Item[]): boolean =>
  items.every((item) =>
    item.kind === "group" ? isPictures(item.children) : item.kind === "image",
  );

/** The white sheet a program draws under a page: as big as it, and opaque. */
function isSheet(item: Item | undefined, page: Box): boolean {
  if (item?.kind !== "path" || item.matrix) return false;
  const { fill, fillOpacity, stroke } = item.paint;
  if (fill !== "#ffffff" || fillOpacity !== 1 || stroke) return false;
  const box = rectangleOf(item.outline);
  // Half a point: some programs draw it to the last whole pixel.
  return (
    box !== null &&
    box[0] <= 0.5 &&
    box[1] <= 0.5 &&
    box[2] >= page[2] - 0.5 &&
    box[3] >= page[3] - 0.5
  );
}

/**
 * One page, ready to hand over. Throws {@link PageRefusedError}: `unreadable`
 * when it is not a page mutool writes, `too_large` past `maxBytes` or past the
 * work one page may ask for, `too_slow` once `late` says its time is over.
 * `letters`, from the page's other drawing: how each letter was painted for one
 * with letters as text, how large the page is at each for one with shapes.
 */
export function cleanPageSvg(
  raw: string,
  maxBytes: number,
  late: () => boolean = () => false,
  letters: LetterPaints | LetterScales | null = null,
): PageSvg {
  return new Page(
    readPageSvg(raw),
    tagOf(raw),
    maxBytes,
    late,
    letters,
  ).write();
}
