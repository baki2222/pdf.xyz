import type { PDFPage } from "pdf-lib";
import type { PdfLibModule } from "../pdf-lib";
import { isNum } from "./content-stream";
import {
  apply,
  boxOf,
  mul,
  type Box,
  type Mat,
  type StreamAnalysis,
} from "./page-content";

/**
 * Where a page has drawings and pictures: a box for each piece of each path it
 * fills or strokes, and for each image, in the page's user space.
 *
 * An underline, a strike-through and a highlight are drawings to a PDF, with
 * nothing that ties them to the words. Text that wraps again would leave them
 * behind, so a paragraph with one is not offered as a paragraph
 * (`paragraphs.ts`). `page-content.ts` reads text and pictures only.
 *
 * A path of many pieces (all the borders of a table in one fill) gives a box
 * for each piece: the box round them all would cover every word between.
 */
export function paintedBoxes(page: StreamAnalysis): Box[] {
  const out = drawnIn(page, [1, 0, 0, 1, 0, 0]);
  for (const { analysis, ctm } of page.forms)
    if (analysis) for (const box of drawnIn(analysis, ctm)) out.push(box);
  return out;
}

/**
 * Where the page draws an object that `page-content.ts` did not read: a form
 * in a form. Nothing says what is in there, so nothing may rest on it.
 */
export function unreadBoxes(
  lib: PdfLibModule,
  page: PDFPage,
  analysis: StreamAnalysis,
): Box[] {
  const { PDFArray, PDFName, PDFNumber, PDFStream } = lib;
  const ctx = page.doc.context;
  const unread = [analysis, ...analysis.forms.map((f) => f.analysis)]
    .flatMap((stream) => stream?.forms ?? [])
    .filter((f) => !f.analysis);
  return unread.map(({ ref, ctm }) => {
    const form = ref && ctx.lookup(ref);
    const box =
      form instanceof PDFStream
        ? ctx.lookup(form.dict.get(PDFName.of("BBox")))
        : undefined;
    const n =
      box instanceof PDFArray
        ? box.asArray().map((v) => {
            const side = ctx.lookup(v);
            return side instanceof PDFNumber ? side.asNumber() : NaN;
          })
        : [];
    if (n.length !== 4 || n.some(Number.isNaN))
      return { x0: -Infinity, y0: -Infinity, x1: Infinity, y1: Infinity };
    const [x0, y0, x1, y1] = n as [number, number, number, number];
    return boxOf([
      apply(ctm, x0, y0),
      apply(ctm, x1, y0),
      apply(ctm, x0, y1),
      apply(ctm, x1, y1),
    ]);
  });
}

const CELL = 32;
/** A box over more cells than this is looked at for every question. */
const MANY_CELLS = 64;

/** Things of a page by where they are: those that may touch a box, in order. */
export function byPlace<T>(
  items: readonly T[],
  place: (item: T) => Box,
): (box: Box) => T[] {
  const cells = new Map<string, number[]>();
  const large: number[] = [];
  const span = ({ x0, y0, x1, y1 }: Box) =>
    [x0, y0, x1, y1].map((v) => Math.floor(v / CELL)) as [
      number,
      number,
      number,
      number,
    ];
  const count = ([x0, y0, x1, y1]: ReturnType<typeof span>) =>
    (x1 - x0 + 1) * (y1 - y0 + 1);
  items.forEach((item, i) => {
    const at = span(place(item));
    // Written so that a number that is none counts as large.
    if (!(count(at) <= MANY_CELLS)) {
      large.push(i);
      return;
    }
    for (let x = at[0]; x <= at[2]; x++)
      for (let y = at[1]; y <= at[3]; y++) {
        const key = `${x} ${y}`;
        const cell = cells.get(key);
        if (cell) cell.push(i);
        else cells.set(key, [i]);
      }
  });
  return (box) => {
    const at = span(box);
    if (!(count(at) <= cells.size + MANY_CELLS)) return [...items];
    const found = new Set(large);
    for (let x = at[0]; x <= at[2]; x++)
      for (let y = at[1]; y <= at[3]; y++)
        for (const i of cells.get(`${x} ${y}`) ?? []) found.add(i);
    return [...found].sort((a, b) => a - b).map((i) => items[i]!);
  };
}

const STROKES = new Set(["S", "s", "B", "B*", "b", "b*"]);
const FILLS = new Set(["f", "F", "f*"]);

function drawnIn(stream: StreamAnalysis, base: Mat): Box[] {
  const out: Box[] = [];
  let gs = { ctm: base, line: 1 };
  const stack: (typeof gs)[] = [];
  let pieces: { x: number; y: number }[][] = [];
  for (const { op, args } of stream.ops) {
    const n = args.filter(isNum);
    const to = (i: number) => apply(gs.ctm, n[i]!, n[i + 1]!);
    const last = () => {
      if (pieces.length === 0) pieces.push([]);
      return pieces[pieces.length - 1]!;
    };
    if (op === "q") stack.push(gs);
    else if (op === "Q") gs = stack.pop() ?? gs;
    else if (op === "cm" && n.length === 6)
      gs = { ...gs, ctm: mul(n as Mat, gs.ctm) };
    else if (op === "w" && n.length === 1) gs = { ...gs, line: n[0]! };
    else if (op === "m" && n.length === 2) pieces.push([to(0)]);
    else if (op === "l" && n.length === 2) last().push(to(0));
    else if ((op === "c" && n.length === 6) || (op === "v" && n.length === 4))
      for (let i = 0; i < n.length; i += 2) last().push(to(i));
    else if (op === "y" && n.length === 4) last().push(to(0), to(2));
    else if (op === "re" && n.length === 4) {
      const [x, y, w, h] = n as [number, number, number, number];
      pieces.push(
        [
          [x, y],
          [x + w, y],
          [x, y + h],
          [x + w, y + h],
        ].map(([px, py]) => apply(gs.ctm, px!, py!)),
      );
    } else if (op === "n") pieces = [];
    else if (STROKES.has(op) || FILLS.has(op)) {
      const [a, b, c, d] = gs.ctm;
      const half = STROKES.has(op)
        ? (gs.line * Math.max(Math.hypot(a, b), Math.hypot(c, d))) / 2
        : 0;
      for (const piece of pieces) {
        if (piece.length < 2) continue;
        const { x0, y0, x1, y1 } = boxOf(piece);
        out.push({
          x0: x0 - half,
          y0: y0 - half,
          x1: x1 + half,
          y1: y1 + half,
        });
      }
      pieces = [];
    }
  }
  for (const { ctm } of [...stream.images, ...stream.inlineImages])
    out.push(
      boxOf([
        apply(ctm, 0, 0),
        apply(ctm, 1, 0),
        apply(ctm, 0, 1),
        apply(ctm, 1, 1),
      ]),
    );
  return out;
}
