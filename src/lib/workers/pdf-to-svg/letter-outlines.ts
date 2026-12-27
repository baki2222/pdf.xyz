/**
 * How the letters of a page were painted, read from mutool's second drawing of
 * it (2026-12-27). mutool 1.21.1 draws a page with its letters as shapes or as
 * text, and an outlined letter comes out wrong in both, so each drawing is
 * asked for what the other one lacks:
 *
 *  - As text it is a filled letter in the outline's colour, and nothing is said
 *    of the line. A yellow letter with a red edge comes as a yellow word and a
 *    red one on top of it, so all of it is red. {@link LetterPaints} finds the
 *    same letter among the shapes, with its line.
 *  - As shapes the line is written as if nothing had made the page larger or
 *    smaller: its width is the PDF's own number, and its dashes are that many
 *    times too long. How much larger the page was made is on the `<text>`:
 *    its `transform` is the page's, and `font-size` is the letter's.
 *    {@link LetterScales} finds it there.
 *
 * A letter is known again by where it starts and by its colour. The engine
 * makes the second drawing only where a letter may have a line.
 */
import {
  IDENTITY,
  isStretched,
  matrixOf,
  numbersOf,
  sizeOf,
  times,
  type Matrix,
} from "./shape";
import { MAX_NODES, PageRefusedError, readPageSvg, type SvgNode } from "./scan";

/** Two places nearer than this are one: both drawings round their numbers. */
const NEAR = 0.05;
/** No wider than that, so one square of it holds one place at most. */
const cell = (n: number) => Math.floor(n / NEAR);

/** What stands where, in the page's order. */
class Places<T> {
  private readonly cells = new Map<
    string,
    { x: number; y: number; here: T[]; asked: number }
  >();

  add(x: number, y: number, kind: string, one: T): void {
    const place = this.at(x, y, kind);
    if (place) place.here.push(one);
    else
      this.cells.set(`${cell(x)} ${cell(y)} ${kind}`, {
        x,
        y,
        here: [one],
        asked: 0,
      });
  }

  /** The next one that starts here. */
  next(x: number, y: number, kind: string): T | undefined {
    const place = this.at(x, y, kind);
    return place?.here[place.asked++];
  }

  private at(x: number, y: number, kind: string) {
    for (const i of [0, -1, 1])
      for (const j of [0, -1, 1]) {
        const one = this.cells.get(`${cell(x) + i} ${cell(y) + j} ${kind}`);
        if (one && Math.abs(one.x - x) <= NEAR && Math.abs(one.y - y) <= NEAR)
          return one;
      }
    return undefined;
  }
}

/** One painting of one letter: filled, or drawn as the line of `node`. */
export type LetterPaint =
  | "fill"
  | {
      node: SvgNode;
      /** The size of the letter, which `node`'s width was divided by. */
      size: number;
    };

/** Is a letter with a line in here? */
const hasLine = (node: SvgNode): boolean =>
  (node.name === "use" && (node.attrs.get("stroke") ?? "none") !== "none") ||
  node.children.some(hasLine);

/** A group nobody sees: the writer passes over it, and so must the count here. */
const isHidden = (node: SvgNode): boolean =>
  Number(node.attrs.get("opacity") ?? 1) <= 0;

/** Has a letter of this drawing, as shapes, a line? No line around a box is one. */
export const hasOutlinedLetters = (shapes: string): boolean =>
  /<use [^<]* stroke="#/.test(shapes);

/** The letters of a page, from its drawing as shapes. */
export class LetterPaints {
  private readonly places = new Places<LetterPaint>();
  /** Has a letter a line? If none has, nothing has to be asked. */
  outlined = false;
  /**
   * Does a letter in a mask or in a pattern's tile have a line? Nobody can ask
   * for those: their places are not the page's, or are another letter's too.
   */
  aside = false;

  constructor(shapes: string) {
    if (hasOutlinedLetters(shapes))
      this.read(readPageSvg(shapes).children, IDENTITY);
  }

  private read(nodes: readonly SvgNode[], ctm: Matrix): void {
    for (const node of nodes) {
      if (node.name !== "g" && node.name !== "use") {
        this.aside ||= node.children.some(hasLine);
        continue;
      }
      if (isHidden(node)) continue;
      const at = times(ctm, matrixOf(node.attrs.get("transform")));
      if (node.name === "g") {
        this.read(node.children, at);
        continue;
      }
      const filled = !hasLine(node);
      this.outlined ||= !filled;
      this.places.add(
        at[4],
        at[5],
        "",
        filled ? "fill" : { node, size: sizeOf(at) },
      );
    }
  }

  /** The next painting of the letter that starts here, in the page's order. */
  next(x: number, y: number): LetterPaint | undefined {
    return this.places.next(x, y, "");
  }
}

/** How much larger the page was made where a letter stands. */
export interface PageScale {
  scale: number;
  /** The page or the letter was, and not by the same in every direction. */
  stretched: boolean;
}

/** The page's scale at each of its letters, from its drawing as text. */
export class LetterScales {
  private readonly places = new Places<PageScale & { size: number }>();
  private letters = 0;

  constructor(text: string) {
    this.read(readPageSvg(text).children, IDENTITY);
  }

  private read(nodes: readonly SvgNode[], ctm: Matrix): void {
    for (const node of nodes) {
      // Letters in a mask or a tile are not the page's.
      if (node.name !== "g" && node.name !== "text") continue;
      if (isHidden(node)) continue;
      const at = times(ctm, matrixOf(node.attrs.get("transform")));
      if (node.name === "g") {
        this.read(node.children, at);
        continue;
      }
      const scale = sizeOf(at);
      const one = {
        scale,
        stretched: isStretched(at),
        size: scale * Number(node.attrs.get("font-size")),
      };
      const colour = node.attrs.get("fill") ?? "#000000";
      for (const span of node.children) {
        const xs = numbersOf(span.attrs.get("x") ?? "");
        const ys = numbersOf(span.attrs.get("y") ?? "");
        const count =
          xs.length > 0 && ys.length > 0 ? Math.max(xs.length, ys.length) : 0;
        this.letters += count;
        // The other drawing cannot have more: each is an element there.
        if (this.letters > MAX_NODES) throw new PageRefusedError("too_large");
        for (let n = 0; n < count; n++) {
          const [x, y] = [
            xs[Math.min(n, xs.length - 1)]!,
            ys[Math.min(n, ys.length - 1)]!,
          ];
          this.places.add(
            at[0] * x + at[2] * y + at[4],
            at[1] * x + at[3] * y + at[5],
            colour,
            one,
          );
        }
      }
    }
  }

  /** For the next letter of this colour that starts here, if it is this large. */
  next(
    x: number,
    y: number,
    colour: string,
    size: number,
  ): PageScale | undefined {
    const one = this.places.next(x, y, colour);
    return one && Math.abs(one.size - size) <= 0.01 * size ? one : undefined;
  }
}
