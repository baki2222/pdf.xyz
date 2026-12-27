import { expect } from "vitest";
import { PDFDocument } from "pdf-lib";
import { renderPdfPages, type RenderedPage } from "@/tests/pdf-render";

/** Where the words of a drawn page are, told by nothing but its ink. */

export const SCALE = 3;
export type Rect = { x: number; y: number; width: number; height: number };
export type Span = [number, number];

export const draw = async (bytes: Uint8Array): Promise<RenderedPage> => {
  const { width, height } = (await PDFDocument.load(bytes))
    .getPage(0)
    .getSize();
  const side = Math.max(width, height) * SCALE;
  return (await renderPdfPages(bytes, side, { standardFonts: true }))[0]!;
};
export const dark = (page: RenderedPage, x: number, y: number) =>
  page.data[(y * page.width + x) * 4]! < 160;

/** Runs of `size` places that have ink, with the widest `parts` - 1 gaps out. */
function spans(size: number, ink: (at: number) => boolean, parts: number) {
  const runs: Span[] = [];
  for (let at = 0; at < size; at++) {
    if (!ink(at)) continue;
    const last = runs.at(-1);
    if (last && last[1] === at) last[1]++;
    else runs.push([at, at + 1]);
  }
  const gaps = runs.slice(1).map((r, i) => r[0] - runs[i]![1]);
  const least = [...gaps].sort((a, b) => b - a)[parts - 2] ?? Infinity;
  const out: Span[] = [];
  runs.forEach((run, i) => {
    if (i === 0 || gaps[i - 1]! >= least) out.push([...run]);
    else out.at(-1)![1] = run[1];
  });
  return out;
}

export interface Word {
  text: string;
  x: Span;
  y: Span;
}

/** Every word of `lines` and where its ink is, in pixels. */
export function wordsOn(page: RenderedPage, lines: readonly string[]): Word[] {
  const { width, height } = page;
  const some = (n: number, is: (i: number) => boolean) => {
    for (let i = 0; i < n; i++) if (is(i)) return true;
    return false;
  };
  const rows = spans(
    height,
    (y) => some(width, (x) => dark(page, x, y)),
    lines.length,
  );
  expect(rows).toHaveLength(lines.length);
  return lines.flatMap((line, i) => {
    const [top, bottom] = rows[i]!;
    const texts = line.split(" ");
    const columns = spans(
      width,
      (x) => some(bottom - top, (y) => dark(page, x, top + y)),
      texts.length,
    );
    expect(columns, line).toHaveLength(texts.length);
    return texts.map((text, k) => ({ text, x: columns[k]!, y: rows[i]! }));
  });
}

/** Of a word's ink: how much there is, and how much of it `rects` cover. */
export function covered(
  page: RenderedPage,
  { x, y }: Word,
  rects: readonly Rect[],
) {
  let all = 0;
  let under = 0;
  for (let py = y[0]; py < y[1]; py++)
    for (let px = x[0]; px < x[1]; px++) {
      if (!dark(page, px, py)) continue;
      all++;
      const at = [
        (px + 0.5) / SCALE,
        (page.height - py - 0.5) / SCALE,
      ] as const;
      if (
        rects.some(
          (r) =>
            at[0] >= r.x &&
            at[0] <= r.x + r.width &&
            at[1] >= r.y &&
            at[1] <= r.y + r.height,
        )
      )
        under++;
    }
  return { all, under };
}
