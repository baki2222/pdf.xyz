import {
  emOf,
  glyphBox,
  letterBox,
  shapeOf,
  type GlyphOperators,
  type OwnUnitFont,
  type Shape,
} from "../own-unit-fonts";
import { isNum, type ContentOp } from "./content-stream";

/**
 * How a Type 3 font looks, read from the glyphs in the file: the editor has a
 * font from pdf-lib, where `../own-unit-fonts` has pdf.js's. The glyphs' own
 * operators are put in the form pdf.js gives them, so one set of rules judges
 * both.
 */

/** The operators read here; any numbers will do, if no two are the same. */
const OPS: GlyphOperators = {
  save: 1,
  restore: 2,
  transform: 3,
  constructPath: 4,
  setCharWidthAndBounds: 5,
  paintImageMaskXObject: 6,
  paintInlineImageXObject: 7,
  paintImageXObject: 8,
};

type GlyphList = NonNullable<OwnUnitFont["charProcOperatorList"]>[string];

/** `ops` as pdf.js has them: the pieces of a path in one operator. */
function likePdfjs(ops: readonly ContentOp[]): GlyphList {
  const fnArray: number[] = [];
  const argsArray: (unknown[] | null)[] = [];
  let path: number[] = [];
  const xs: number[] = [];
  const ys: number[] = [];
  const add = (fn: number, args: unknown[] | null) => {
    fnArray.push(fn);
    argsArray.push(args);
  };
  const piece = (kind: number, ...at: number[]) => {
    path.push(kind, ...at);
    at.forEach((v, i) => (i % 2 ? ys : xs).push(v));
  };
  for (const { op, args } of ops) {
    const n = args.filter(isNum);
    const last = path.slice(-2);
    if (op === "m" && n.length === 2) piece(0, ...n);
    else if (op === "l" && n.length === 2) piece(1, ...n);
    else if (op === "c" && n.length === 6) piece(2, ...n);
    else if (op === "v" && n.length === 4 && last.length === 2)
      piece(2, ...last, ...n);
    else if (op === "y" && n.length === 4) piece(2, ...n, ...n.slice(2));
    else if (op === "re" && n.length === 4) {
      const [x, y, w, h] = n as [number, number, number, number];
      piece(0, x, y);
      piece(1, x + w, y);
      piece(1, x + w, y + h);
      piece(1, x, y + h);
    } else if (/^(?:[fFBbSsn]|[fBb]\*)$/.test(op) && path.length > 0) {
      const reach = [
        Math.min(...xs),
        Math.min(...ys),
        Math.max(...xs),
        Math.max(...ys),
      ];
      add(OPS.constructPath, [op, [path], reach]);
      path = [];
      xs.length = ys.length = 0;
    } else if (op === "q") add(OPS.save, null);
    else if (op === "Q") add(OPS.restore, null);
    else if (op === "cm" && n.length === 6) add(OPS.transform, n);
    else if (op === "d1" && n.length === 6 && n[2] !== n[4] && n[3] !== n[5])
      add(OPS.setCharWidthAndBounds, n);
    else if (op === "BI" || op === "Do" || op === "EI")
      add(OPS.paintImageXObject, null);
  }
  return { fnArray, argsArray };
}

/** A glyph longer than this is not a letter whose outline says anything. */
const MAX_OPS = 5_000;

/**
 * The size, weight and slant of a font with `fontMatrix` whose glyphs `glyphs`
 * are, each with the text it stands for, if any, and how far that moves the next
 * one, in units of text space.
 */
export function lookOfGlyphs(
  fontMatrix: readonly number[],
  glyphs: Iterable<
    readonly [text: string | undefined, ops: ContentOp[], width: number]
  >,
): Shape & { em: number } {
  const letters = [];
  const widths = [];
  const charProcOperatorList: Record<string, GlyphList> = {};
  let at = 0;
  for (const [text, ops, width] of glyphs) {
    if (text) widths.push({ text, width: Math.abs(width) });
    if (ops.length > MAX_OPS) continue;
    const list = likePdfjs(ops);
    charProcOperatorList[at++] = list;
    const box = text ? glyphBox(list, OPS) : null;
    if (box) letters.push(letterBox(text!, box, fontMatrix[3]!));
  }
  const em = emOf(fontMatrix[3]!, letters, widths);
  const shape = shapeOf({ fontMatrix, charProcOperatorList }, em, OPS);
  return { em, bold: !!shape?.bold, italic: !!shape?.italic };
}
