/**
 * How the letters of a page were painted, read from mutool's drawing of it with
 * letters as shapes (2026-12-27).
 *
 * As text, mutool 1.21.1 writes an outlined letter as a filled one in the
 * outline's colour, and says nothing of the line. A yellow letter with a red
 * edge comes as a yellow word and a red one on top of it, so all of it is red.
 * As shapes it writes the same letters at the same places with their lines. So
 * `./page-svg` asks here, letter by letter: filled, or drawn as a line, and
 * with which. The engine makes the second drawing only for a PDF that may have
 * such letters (`./print-colours`).
 */
import { matrixOf, scaleOf, times, IDENTITY, type Matrix } from "./shape";
import { readPageSvg, type SvgNode } from "./scan";

/** One painting of one letter: filled, or a line as wide as this on the page. */
export type LetterPaint =
  | "fill"
  | {
      node: SvgNode;
      /** Lengths of `node` times this are points. */ scale: number;
    };

/** Two places nearer than this are one: both drawings round their numbers. */
const NEAR = 0.05;
const cell = (n: number) => Math.floor(n / (2 * NEAR));

export class LetterPaints {
  private readonly places = new Map<
    string,
    { x: number; y: number; paints: LetterPaint[] }
  >();
  /** May a letter have a line? If none can, nothing has to be asked. */
  readonly outlined: boolean;

  constructor(shapes: string) {
    // A page without a line after its first letter is not read a second time.
    const from = shapes.indexOf("<use ");
    this.outlined = from !== -1 && shapes.indexOf(' stroke="#', from) !== -1;
    if (this.outlined) this.read(readPageSvg(shapes).children, IDENTITY);
  }

  private read(nodes: readonly SvgNode[], ctm: Matrix): void {
    for (const node of nodes) {
      if (node.name !== "g" && node.name !== "use") continue;
      const at = times(ctm, matrixOf(node.attrs.get("transform")));
      if (node.name === "g") {
        this.read(node.children, at);
        continue;
      }
      const stroke = node.attrs.get("stroke") ?? "none";
      const place = this.at(at[4], at[5]) ?? {
        x: at[4],
        y: at[5],
        paints: [],
      };
      if (place.paints.length === 0)
        this.places.set(`${cell(at[4])} ${cell(at[5])}`, place);
      place.paints.push(
        stroke === "none" ? "fill" : { node, scale: scaleOf(at) ?? Number.NaN },
      );
    }
  }

  private at(x: number, y: number) {
    for (const i of [0, -1, 1])
      for (const j of [0, -1, 1]) {
        const one = this.places.get(`${cell(x) + i} ${cell(y) + j}`);
        if (one && Math.abs(one.x - x) <= NEAR && Math.abs(one.y - y) <= NEAR)
          return one;
      }
    return undefined;
  }

  /** The next painting of the letter that starts here, in the page's order. */
  next(x: number, y: number): LetterPaint | undefined {
    return this.at(x, y)?.paints.shift();
  }
}
