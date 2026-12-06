// @native-canvas
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { tilePlacements } from "./stamp";
import { watermarkPdf, watermarkPreviewLayout } from "./watermark";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";

/**
 * Tiled watermark spacing and rows (audit watermark-pdf#4, 2026-11-06).
 *
 * THE DEFAULT IS PINNED FIRST. Normal spacing with offset rows is what Tile
 * across the page drew before this change, and `stamp.ts` is also loaded by
 * the worker, so the placements for a spread of pages, sizes and tilts are
 * hashed here. The hashes were recorded from the code BEFORE the options
 * existed (fix/audit-w5-w5b, 2026-12-06); a change to the default layout
 * fails them.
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
