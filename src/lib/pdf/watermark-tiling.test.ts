// @native-canvas
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { STAMP_TILES_CHUNK, tilePlacements } from "./stamp-tiles";
import { watermarkPdf, watermarkPreviewLayout } from "./watermark";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";

/**
 * Tiled watermark spacing and rows (audit watermark-pdf#4, 2026-11-06).
 *
 * THE DEFAULT IS PINNED FIRST. Normal spacing with offset rows is what Tile
 * across the page drew before this change, so the placements for a spread of
 * pages, sizes and tilts are hashed here. The hashes were recorded from the
 * code BEFORE the options existed (fix/audit-w5-w5b, 2026-12-06), when the
 * tiling lived in `stamp.ts`; it moved to `stamp-tiles.ts` unchanged, and a
 * change to the default layout fails them.
 *
 * Then the options are read back from the SAVED file with pdf.js: copies per
 * page (Tight > Normal > Loose), and each row's left-most x (Straight rows
 * share one, Offset rows alternate by half a step).
 */

const DEFAULT_CASES = [
  { box: [0, 0, 595.28, 841.89], rot: 0, w: 300, h: 40, tilt: 45 },
  { box: [0, 0, 612, 792], rot: 0, w: 120, h: 18, tilt: 0 },
  { box: [10, 20, 612, 792], rot: 90, w: 200, h: 30, tilt: -30 },
  { box: [0, 0, 1224, 792], rot: 180, w: 80, h: 12, tilt: 60 },
] as const;

const hashOf = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

function defaultPlacements(extra: Record<string, unknown> = {}) {
  return DEFAULT_CASES.map(({ box, rot, w, h, tilt }) =>
    tilePlacements({
      box: { x: box[0], y: box[1], width: box[2], height: box[3] },
      pageRotation: rot,
      width: w,
      height: h,
      tilt,
      ...extra,
    }),
  );
}

/** Recorded from the code before spacing and rows existed. */
const RECORDED_DEFAULT_HASH =
  "3c3464b963173dff1f5ecfe60a12a5a52183fb09b0dfe79d2b45de7bf356bf23";

describe("tiled watermark: today's layout is the default", () => {
  it("the placements with no spacing or rows option are byte-for-byte as before", () => {
    const placements = defaultPlacements();
    // Health: the cases draw something worth hashing.
    expect(placements.every((p) => p.length >= 2)).toBe(true);
    expect(hashOf(placements)).toBe(RECORDED_DEFAULT_HASH);
  });
});

async function blankPdf(size: [number, number]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage(size);
  return doc.save();
}

/**
 * Every drawn copy of `text` on page 1 of `bytes`: where its text matrix
 * puts it, read from the decoded content stream (pdf.js's operator list:
 * each `showText` and the `setTextMatrix` before it). The text layer is
 * no counter here: pdf.js joins copies that sit along one line into one item.
 */
async function copies(
  bytes: Uint8Array,
  text: string,
): Promise<{ x: number; y: number }[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    ...PDFJS_DOCUMENT_DEFAULTS,
  });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const ops = await page.getOperatorList();
    const out: { x: number; y: number }[] = [];
    let at: number[] = [];
    ops.fnArray.forEach((fn, i) => {
      const args = ops.argsArray[i] as unknown[];
      // The six numbers come flat in some pdf.js builds, as one array in others.
      if (fn === pdfjs.OPS.setTextMatrix)
        at = Array.from(
          (args.length === 1 ? args[0] : args) as ArrayLike<number>,
        );
      if (fn !== pdfjs.OPS.showText) return;
      const glyphs = args[0] as ({ unicode?: string } | number | null)[];
      const shown = glyphs
        .map((g) => (g && typeof g === "object" ? (g.unicode ?? "") : ""))
        .join("");
      if (shown === text) out.push({ x: at[4]!, y: at[5]! });
    });
    return out;
  } finally {
    await task.destroy();
  }
}

/** The rows of upright copies, bottom first: each row's left-most x. */
function rowStarts(found: { x: number; y: number }[]): number[] {
  const rows = new Map<number, number>();
  for (const { x, y } of found) {
    const key = Math.round(y);
    rows.set(key, Math.min(rows.get(key) ?? Infinity, x));
  }
  return [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, x]) => x);
}

const TEXT = "DRAFT";
const LETTER: [number, number] = [612, 792];

describe("tiled watermark: spacing and rows, read from the saved file", () => {
  it("Tight draws more copies than Normal, and Normal more than Loose", async () => {
    const counts: Record<string, number> = {};
    for (const spacing of ["tight", "normal", "loose"] as const) {
      const report = await watermarkPdf(await blankPdf(LETTER), TEXT, {
        position: "tile",
        fontSize: 24,
        rotation: 30,
        tiling: { spacing },
      });
      const found = await copies(report.bytes, TEXT);
      expect(found.length, spacing).toBe(report.placements);
      counts[spacing] = found.length;
    }
    expect(counts.tight!).toBeGreaterThan(counts.normal!);
    expect(counts.normal!).toBeGreaterThan(counts.loose!);
  });

  it("Straight rows all start at one x; Offset rows alternate by half a step", async () => {
    const run = async (rows: "straight" | "offset") =>
      rowStarts(
        await copies(
          (
            await watermarkPdf(await blankPdf(LETTER), TEXT, {
              position: "tile",
              fontSize: 24,
              rotation: 0,
              tiling: { rows },
            })
          ).bytes,
          TEXT,
        ),
      );
    const straight = await run("straight");
    const offset = await run("offset");
    // Health: enough rows to tell the two apart.
    expect(straight.length).toBeGreaterThanOrEqual(3);
    expect(offset.length).toBeGreaterThanOrEqual(3);
    const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
    expect(spread(straight)).toBeLessThan(0.5);
    // Offset: neighbouring rows differ, every other row lines up.
    for (let i = 1; i < offset.length; i += 1)
      expect(Math.abs(offset[i]! - offset[i - 1]!)).toBeGreaterThan(5);
    for (let i = 2; i < offset.length; i += 1)
      expect(Math.abs(offset[i]! - offset[i - 2]!)).toBeLessThan(0.5);
  });

  it("Normal and Offset, asked for by name, draw what no option draws", async () => {
    const named = await watermarkPdf(await blankPdf(LETTER), TEXT, {
      position: "tile",
      fontSize: 24,
      rotation: 30,
      tiling: { spacing: "normal", rows: "offset" },
    });
    const plain = await watermarkPdf(await blankPdf(LETTER), TEXT, {
      position: "tile",
      fontSize: 24,
      rotation: 30,
    });
    expect(await copies(named.bytes, TEXT)).toEqual(
      await copies(plain.bytes, TEXT),
    );
  });

  it("the preview lays out the same copies as the run", async () => {
    for (const tiling of [
      { spacing: "tight", rows: "straight" },
      { spacing: "loose", rows: "offset" },
    ] as const) {
      const report = await watermarkPdf(await blankPdf(LETTER), TEXT, {
        position: "tile",
        fontSize: 24,
        rotation: 30,
        tiling,
      });
      const pdf = await PDFDocument.create();
      const font = await pdf.embedFont("Helvetica-Bold");
      const layout = watermarkPreviewLayout({
        view: { width: LETTER[0], height: LETTER[1] },
        mark: {
          width: font.widthOfTextAtSize(TEXT, 24),
          height: font.heightAtSize(24),
        },
        tilt: 30,
        position: "tile",
        tiling,
      });
      expect(layout.marks.length, JSON.stringify(tiling)).toBe(
        report.placements,
      );
    }
  });
});

/**
 * A page too big for the copy cap (review of fix/audit-w5-w5b, 2026-12-06).
 *
 * `tilePlacements` stops at `MAX_TILES_PER_PAGE` copies. It used to stop by
 * walking the rows from the bottom and returning at the 400th copy, so a
 * small mark on a large sheet covered only the bottom of the page: A3 at
 * 16 pt with Tight spacing put all 400 copies below y 227 of 1191. The cap
 * stays (it keeps the file small); what must hold is that the copies that
 * are drawn spread over the WHOLE page, read back from the saved file.
 */
describe("tiled watermark: a page that reaches the copy cap is still covered", () => {
  const A3: [number, number] = [842, 1191];

  for (const spacing of ["tight", "normal"] as const) {
    it(`A3 at 16 pt, ${spacing}: copies reach the top and the bottom of the page`, async () => {
      const report = await watermarkPdf(await blankPdf(A3), TEXT, {
        position: "tile",
        fontSize: 16,
        rotation: 45,
        tiling: { spacing },
      });
      const found = await copies(report.bytes, TEXT);
      // Health: this input really does reach the cap's neighbourhood, so
      // the case exercises the capped path and not a page with room to spare.
      expect(found.length).toBe(report.placements);
      expect(found.length).toBeGreaterThan(200);
      expect(found.length).toBeLessThanOrEqual(400);
      const ys = found.map((c) => c.y);
      const xs = found.map((c) => c.x);
      expect(Math.min(...ys)).toBeLessThan(A3[1] * 0.15);
      expect(Math.max(...ys)).toBeGreaterThan(A3[1] * 0.8);
      expect(Math.min(...xs)).toBeLessThan(A3[0] * 0.2);
      expect(Math.max(...xs)).toBeGreaterThan(A3[0] * 0.7);
      // Even, not just stretched: every horizontal band of the page has copies.
      for (let band = 0; band < 5; band += 1) {
        const lo = (A3[1] * band) / 5;
        const hi = (A3[1] * (band + 1)) / 5;
        expect(
          ys.some((y) => y >= lo && y < hi),
          `band ${band}`,
        ).toBe(true);
      }
    });
  }

  it("the engine covers A0 at 40 pt with Tight spacing, top to bottom", () => {
    const placements = tilePlacements({
      box: { x: 0, y: 0, width: 2384, height: 3370 },
      pageRotation: 0,
      width: 120,
      height: 40,
      tilt: 45,
      spacing: 0.35,
    });
    expect(placements.length).toBeLessThanOrEqual(400);
    expect(placements.length).toBeGreaterThan(200);
    const ys = placements.map((p) => p.y);
    expect(Math.min(...ys)).toBeLessThan(3370 * 0.15);
    expect(Math.max(...ys)).toBeGreaterThan(3370 * 0.8);
  });
});

/**
 * A mark with no size (verify of fix/audit-w5-w5b, 2026-12-06). The spread
 * above widens the gap until the copies fit under the cap; the gap is a
 * multiple of the mark's size, so a 0 x 0 mark never widened and the loop
 * never ended (`npx tsx` killed by `timeout 20`). The page cannot ask for
 * one (a text mark is as tall as its font size), but the exported function
 * must still stop: it now refuses, naming its module, at once.
 */
describe("tiled watermark: a mark with no size is refused, not looped on", () => {
  const box = { x: 0, y: 0, width: 600, height: 800 };

  it("0 x 0 throws instead of hanging", () => {
    expect(() =>
      tilePlacements({ box, pageRotation: 0, width: 0, height: 0, tilt: 45 }),
    ).toThrow(STAMP_TILES_CHUNK);
  });

  it("positive control: a mark with only one side still tiles", () => {
    for (const [width, height] of [
      [10, 0],
      [0, 10],
    ] as const) {
      const placements = tilePlacements({
        box,
        pageRotation: 0,
        width,
        height,
        tilt: 45,
      });
      expect(placements.length, `${width} x ${height}`).toBeGreaterThan(1);
      expect(placements.length).toBeLessThanOrEqual(400);
    }
  });
});
