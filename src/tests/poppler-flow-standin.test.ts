// @native-canvas
/**
 * The stand-in cuts text into blocks at the step where poppler does.
 *
 * Until 2026-12-26 it joined lines up to 1.8 times their letters' size apart
 * and poppler stops at 1.5, so every test saw whole paragraphs where the
 * production reader gives a block a line. The step is read here from pages the
 * reader really gave (`wide-spacing-pages.json`), and the stand-in is held to
 * it on both sides.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { capturedPage, type CapturedPage } from "./captured-pages";
import { popplerFlowStandIn } from "./poppler-flow-standin";

const pages = Object.values(
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL("./wide-spacing-pages.json", import.meta.url)),
      "utf8",
    ),
  ) as Record<string, CapturedPage & { size: number }>,
);

/** The steps, in letter sizes, inside poppler's blocks and between them. */
function steps() {
  const inside: number[] = [];
  const between: number[] = [];
  for (const page of pages) {
    const { blocks } = capturedPage(page).pages[0]!;
    const all = blocks.flatMap((b, block) =>
      b.lines.map((line) => ({ block, line })),
    );
    all.slice(1).forEach(({ block, line }, i) => {
      const above = all[i]!;
      const step = (line.yMin - above.line.yMin) / page.size;
      if (step <= 0.5 || Math.abs(line.xMin - above.line.xMin) > 1) return;
      (block === above.block ? inside : between).push(step);
    });
  }
  return { inside, between };
}

/** How many blocks the stand-in makes of four lines `step` sizes apart. */
async function blocksAt(size: number, step: number): Promise<number> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  for (let i = 0; i < 4; i++)
    page.drawText("The boats come back at noon", {
      x: 72,
      y: 700 - i * step * size,
      size,
      font,
    });
  const { pages: read } = await popplerFlowStandIn(await doc.save());
  expect(read[0]!.blocks.flatMap((b) => b.lines)).toHaveLength(4);
  return read[0]!.blocks.length;
}

describe("popplerFlowStandIn and poppler's blocks", () => {
  it("poppler joins lines up to 1.5 sizes apart, and none further", () => {
    const { inside, between } = steps();
    expect(inside.length).toBeGreaterThan(30);
    expect(between.length).toBeGreaterThan(60);
    // The sizes are rounded in the file: a line stands a hair off.
    expect(Math.max(...inside)).toBeLessThan(1.55);
    expect(Math.min(...between)).toBeGreaterThan(1.45);
  });

  it.each([9, 12, 16])(
    "and so does the stand-in, at %i points",
    async (size) => {
      expect(await blocksAt(size, 1.4)).toBe(1);
      expect(await blocksAt(size, 1.6)).toBe(4);
    },
  );
});
