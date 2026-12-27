import { PDFDocument, PDFName, PDFString, type PDFRef } from "pdf-lib";

/**
 * PDFs whose words are in Type 3 fonts, as their makers write them. Letters
 * are blocks with the heights of Computer Modern: what a page reader can go by
 * is how high a letter is and what the file says, not its drawing.
 */

/** How far a letter goes above and below the line, in a font of size 1. */
export function letterReach(char: string): [bottom: number, top: number] {
  if (/[A-Z]/.test(char)) return [0, 0.683];
  if (/[0-9]/.test(char)) return [0, 0.644];
  if (/[bdfhkl]/.test(char)) return [0, 0.694];
  if (/[gpqy]/.test(char)) return [-0.194, 0.431];
  if (/[ij]/.test(char)) return [0, 0.66];
  if (char === "t") return [0, 0.615];
  return [0, 0.431];
}

export interface OwnFont {
  /** Units of the glyphs to a size of 1. */
  units: number;
  /** `/FontMatrix`, by its first and its fourth number. */
  matrix: [number, number];
  /** Letters drawn as whole pixels in a picture, not as a path. */
  bitmap?: boolean;
  /** Drawn by going round the outline, as Chrome makes a font bold itself. */
  wentRound?: boolean;
  /** How much the glyphs' uprights lean: across for each unit up. */
  lean?: number;
  /** No `d1`: only what is drawn says how high a letter is. */
  noBounds?: boolean;
  /** What every `d1` says instead of the letter's box. */
  box?: [number, number, number, number];
  /** How far every letter goes below and above the line. */
  reach?: [bottom: number, top: number];
  /** No `/ToUnicode`, and glyphs called by their codes: dvips and pdfTeX. */
  unnamed?: boolean;
  /** `/FontMatrix`'s third number. */
  skew?: number;
  /** Not on its head, whatever the matrix does with it. */
  headUp?: boolean;
  /** The pen's inner line on the far side of a hair stroke. */
  hair?: boolean;
  /** The pen's inner line this far (in sizes) from where it would be. */
  innerOff?: number;
  /** Every letter as wide as every other. */
  mono?: boolean;
  /** The font's descriptor, if it has one. */
  says?: {
    name: string;
    family?: string;
    weight?: number;
    angle?: number;
    flags?: number;
  };
}

export interface OwnRun {
  text: string;
  font: OwnFont;
  /** The number beside `Tf`. */
  size: number;
  /** The text matrix, without the place. */
  matrix?: [number, number, number, number];
  x: number;
  y: number;
}

const widthOf = ({ mono }: OwnFont, char: string) =>
  mono ? 0.6 : /[ijlI. ]/.test(char) ? 0.28 : /[mwMW]/.test(char) ? 0.83 : 0.5;

function glyph(font: OwnFont, char: string): string {
  const { units, matrix } = font;
  // Chrome's glyphs stand on their heads, and its /FontMatrix turns them.
  const way = font.headUp ? 1 : Math.sign(matrix[1]) || 1;
  const wide = Math.round(widthOf(font, char) * units * 1000) / 1000;
  const bounds = (box: readonly number[]) =>
    font.noBounds
      ? `${wide} 0 d0`
      : `${wide} 0 ${(font.box ?? box).join(" ")} d1`;
  if (char === " ") return `${wide} 0 0 0 0 0 d1`;
  const px = font.bitmap || units >= 50 ? Math.round : (v: number) => v;
  const [low, high] = (font.reach ?? letterReach(char)).map((v) =>
    px(v * units),
  );
  const [left, right] = [px(0.05 * units), px(wide - 0.05 * units)];
  const at = (x: number, y: number) => `${x + (font.lean ?? 0) * y} ${way * y}`;
  // `out` past the outline on every side, or inside it; `off` further along.
  const outline = (out: number, off = 0) =>
    `${at(left - out + off, low! - out)} m ${at(left - out + off, high! + out)} l ` +
    `${at(right + out + off, high! + out)} l ${at(right + out + off, low! - out)} l h`;
  if (font.bitmap) {
    const [w, h] = [right - left, high! - low!];
    const row = "f".repeat(Math.ceil(w / 8) * 2);
    return (
      `${bounds([left, low!, right, high!])} q ${w} 0 0 ${h} ${left} ${low!} cm ` +
      `BI /IM true /W ${w} /H ${h} /BPC 1 /D [1 0] /F /AHx ID ${row.repeat(h)}> EI Q`
    );
  }
  const pen = font.wentRound ? units / 64 : 0;
  const ys = [way * (low! - pen), way * (high! + pen)].sort((a, b) => a - b);
  const box = [left - pen, ys[0]!, right + pen, ys[1]!];
  const drawn = font.wentRound
    ? `${outline(pen)} ${outline(0)} ${outline(font.hair ? 0.6 * pen : -pen, (font.innerOff ?? 0) * units)}`
    : outline(0);
  return `${bounds(box)} ${drawn} f`;
}

/** One page with `runs` on it. */
export async function ownUnitPdf(
  runs: readonly OwnRun[],
  { widthPt = 595, heightPt = 842 } = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const page = doc.addPage([widthPt, heightPt]);
  const letters = new Map<OwnFont, Set<string>>();
  for (const { font, text } of runs) {
    const known = letters.get(font) ?? new Set();
    for (const char of text) known.add(char);
    letters.set(font, known);
  }
  const fonts = new Map<OwnFont, string>();
  const resources: Record<string, PDFRef> = {};
  for (const [font, used] of letters) {
    const chars = [...used].sort();
    const codes = chars.map((c) => c.charCodeAt(0));
    const name = (c: string) =>
      font.unnamed ? `a${c.charCodeAt(0)}` : `g${c.charCodeAt(0).toString(16)}`;
    const { units, matrix, says } = font;
    // The code before the first letter is no letter, and has a width of its own
    // where the letters all have one: Chrome's Lucida Console.
    const [first, last] = [Math.min(...codes) - 1, Math.max(...codes)];
    const hex = (c: string) => c.charCodeAt(0).toString(16).padStart(2, "0");
    const ref = context.register(
      context.obj({
        Type: "Font",
        Subtype: "Type3",
        FontMatrix: [matrix[0], 0, font.skew ?? 0, matrix[1], 0, 0],
        FontBBox: [0, 0, 0, 0],
        FirstChar: first,
        LastChar: last,
        Widths: Array.from({ length: last - first + 1 }, (_, i) => {
          const char = String.fromCharCode(first + i);
          return used.has(char)
            ? widthOf(font, char) * units
            : i === 0 && font.mono
              ? 0.58 * units
              : 0;
        }),
        Encoding: {
          Type: "Encoding",
          Differences: chars.flatMap((c) => [
            c.charCodeAt(0),
            PDFName.of(name(c)),
          ]),
        },
        CharProcs: Object.fromEntries(
          chars.map((c) => [
            name(c),
            context.register(context.stream(glyph(font, c))),
          ]),
        ),
        Resources: {},
        ...(font.unnamed
          ? {}
          : {
              ToUnicode: context.register(
                context.stream(
                  `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def
1 begincodespacerange <00> <FF> endcodespacerange
${chars.length} beginbfchar ${chars.map((c) => `<${hex(c)}> <00${hex(c)}>`).join(" ")} endbfchar
endcmap end end`,
                ),
              ),
            }),
        ...(says
          ? {
              FontDescriptor: {
                Type: "FontDescriptor",
                FontName: PDFName.of(says.name),
                Flags: says.flags ?? 4,
                ItalicAngle: says.angle ?? 0,
                ...(says.weight ? { FontWeight: says.weight } : {}),
                ...(says.family
                  ? { FontFamily: PDFString.of(says.family) }
                  : {}),
              },
            }
          : {}),
      } as never),
    );
    const key = `F${fonts.size}`;
    fonts.set(font, key);
    resources[key] = ref;
  }
  page.node.set(PDFName.of("Resources"), context.obj({ Font: resources }));
  const content = runs
    .map(
      ({ text, font, size, matrix = [1, 0, 0, 1], x, y }) =>
        `BT /${fonts.get(font)} ${size} Tf ${matrix.join(" ")} ${x} ${y} Tm (${text}) Tj ET`,
    )
    .join("\n");
  page.node.set(
    PDFName.of("Contents"),
    context.register(context.stream(content)),
  );
  return doc.save({ useObjectStreams: false });
}

/* ------------------------------ the makers ------------------------------ */

/** Chrome: the units of the font file, head down; the size beside `Tf`. */
export const chromeFont = (more: Partial<OwnFont> = {}): OwnFont => ({
  units: 2048,
  matrix: [1 / 2048, -1 / 2048],
  ...more,
});
/** pdfTeX: pixels, and a /FontMatrix that makes them `points` high. */
export const pdftexFont = (points: number, dpi = 600): OwnFont => {
  const units = (points * dpi) / 72;
  return { units, matrix: [1 / units, 1 / units], bitmap: true };
};
/** dvips through a distiller: pixels as they are; the text matrix scales. */
export const dvipsFont = (points: number, dpi = 600): OwnFont => ({
  units: (points * dpi) / 72,
  matrix: [1, 1],
  bitmap: true,
});
export const dvipsScale = (dpi = 600): [number, number, number, number] => [
  72 / dpi,
  0,
  0,
  72 / dpi,
];
/** cairo: glyphs one unit high; size in the text matrix, or beside `Tf`. */
export const cairoFont = (): OwnFont => ({ units: 1, matrix: [1, 1] });
/** Matplotlib: 1,000 units, and a name in the descriptor. */
export const matplotlibFont = (name = "DejaVuSans"): OwnFont => ({
  units: 1000,
  matrix: [0.001, 0.001],
  says: { name, flags: 32 },
});
