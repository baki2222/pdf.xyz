// @native-canvas
import { describe, expect, it } from "vitest";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFStream,
  StandardFonts,
  degrees,
} from "pdf-lib";
import { renderPdfPages, regionMean } from "@/tests/pdf-render";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";
import { awaitPdfjsDocument } from "./pdfjs";
import { exportEditedPdf } from "./editor-export";
import { highlightQuads, snapHighlightQuads } from "./editor/comments";
import { guides } from "@/lib/guides/catalog";
import annotate from "@/lib/tools/content/annotate-pdf";
import {
  DEFAULT_TEXT_STYLE,
  type EditorObject,
  type Rect,
} from "./editor/model";
import type { TextRun } from "./editor/runs";

/**
 * "Save markups as comments": the editor's highlights, drawings, notes,
 * shapes and lines written as real PDF annotations, read back the way a
 * READER receives them — pdf.js's `getAnnotations()` for what a comment
 * panel lists, its viewport for where each one sits on the page as
 * displayed (`/Rotate` applied), and its renderer for what it paints.
 * Nothing here reads the export's own mapping back to itself.
 */

const TOL = 1; // ±1 pt, the editor's promise

async function blankPage(rotate = 0, text?: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p = doc.addPage([612, 792]);
  if (text) {
    p.drawText(text, {
      x: 100,
      y: 600,
      size: 20,
      font: await doc.embedFont(StandardFonts.Helvetica),
    });
  }
  p.setRotation(degrees(rotate));
  return doc.save();
}

interface ReadAnnotation {
  subtype: string;
  /** The annotation's /Rect on the DISPLAYED page, viewer points, top-left origin. */
  box: Rect;
  color: [number, number, number] | null;
  contents: string;
  /** Quads on the displayed page, viewer points. */
  quads: Rect[];
  /** Line ends on the displayed page, viewer points. */
  line: { x: number; y: number }[];
  inkPoints: number;
  hasAppearance: boolean;
}

async function readAnnotations(bytes: Uint8Array): Promise<{
  annotations: ReadAnnotation[];
  text: string;
}> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    ...PDFJS_DOCUMENT_DEFAULTS,
    data: bytes.slice(),
    useWorkerFetch: false,
    disableFontFace: true,
  });
  const doc = await awaitPdfjsDocument(task);
  try {
    const page = await doc.getPage(1);
    const vp = page.getViewport({ scale: 1 });
    const toBox = (r: number[]): Rect => {
      const [x0, y0] = vp.convertToViewportPoint(r[0]!, r[1]!);
      const [x1, y1] = vp.convertToViewportPoint(r[2]!, r[3]!);
      return {
        x: Math.min(x0!, x1!),
        y: Math.min(y0!, y1!),
        width: Math.abs(x1! - x0!),
        height: Math.abs(y1! - y0!),
      };
    };
    const raw = (await page.getAnnotations()) as Record<string, unknown>[];
    const annotations = raw.map((a) => {
      const q = a.quadPoints as ArrayLike<number> | undefined;
      const quads: Rect[] = [];
      if (q)
        for (let i = 0; i + 8 <= q.length; i += 8) {
          const xs = [q[i]!, q[i + 2]!, q[i + 4]!, q[i + 6]!];
          const ys = [q[i + 1]!, q[i + 3]!, q[i + 5]!, q[i + 7]!];
          quads.push(
            toBox([
              Math.min(...xs),
              Math.min(...ys),
              Math.max(...xs),
              Math.max(...ys),
            ]),
          );
        }
      const lc = a.lineCoordinates as number[] | undefined;
      const line = lc
        ? [0, 2].map((i) => {
            const [x, y] = vp.convertToViewportPoint(lc[i]!, lc[i + 1]!);
            return { x: x!, y: y! };
          })
        : [];
      const color = a.color as ArrayLike<number> | null;
      return {
        subtype: String(a.subtype),
        box: toBox(a.rect as number[]),
        color: color ? ([color[0]!, color[1]!, color[2]!] as const) : null,
        contents: (a.contentsObj as { str?: string } | undefined)?.str ?? "",
        quads,
        line,
        inkPoints: ((a.inkLists as ArrayLike<number>[] | undefined) ?? [])
          .map((l) => l.length / 2)
          .reduce((n, k) => n + k, 0),
        hasAppearance: a.hasAppearance === true,
      } as ReadAnnotation;
    });
    const content = await page.getTextContent();
    const text = content.items.map((i) => ("str" in i ? i.str : "")).join(" ");
    return { annotations, text };
  } finally {
    await task.destroy();
  }
}

const near = (a: Rect, b: Rect, tol = TOL) => {
  expect(Math.abs(a.x - b.x)).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.width - b.width)).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.height - b.height)).toBeLessThanOrEqual(tol);
};

/**
 * The quads are the box: every point of a grid inside the box lies in some
 * quad, no quad reaches outside the box, and no two quads overlap (a viewer
 * that paints each quad by itself would darken an overlap). `tol` is how far
 * an edge may sit from where it was drawn.
 */
function expectTiles(quads: readonly Rect[], box: Rect, tol = 0): void {
  expect(quads.length).toBeGreaterThan(0);
  for (const q of quads) {
    expect(q.x).toBeGreaterThanOrEqual(box.x - tol);
    expect(q.y).toBeGreaterThanOrEqual(box.y - tol);
    expect(q.x + q.width).toBeLessThanOrEqual(box.x + box.width + tol);
    expect(q.y + q.height).toBeLessThanOrEqual(box.y + box.height + tol);
  }
  const inset = tol + 0.25;
  const missed: { x: number; y: number }[] = [];
  const step = Math.max(1, Math.min(box.width, box.height) / 40);
  for (let y = box.y + inset; y <= box.y + box.height - inset; y += step)
    for (let x = box.x + inset; x <= box.x + box.width - inset; x += step)
      if (
        !quads.some(
          (q) =>
            x >= q.x - tol &&
            x <= q.x + q.width + tol &&
            y >= q.y - tol &&
            y <= q.y + q.height + tol,
        )
      )
        missed.push({ x, y });
  expect(missed.slice(0, 5)).toEqual([]);
  for (let i = 0; i < quads.length; i++)
    for (let j = i + 1; j < quads.length; j++) {
      const a = quads[i]!;
      const b = quads[j]!;
      const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      expect(Math.min(w, h), `quads ${i} and ${j} overlap`).toBeLessThanOrEqual(
        tol,
      );
    }
}

const NOTE_TEXT = "COMMENT-NOTE-TEXT";

/** One of each comment kind, plus a whiteout that must stay page content. */
function markups(): EditorObject[] {
  return [
    {
      id: "h",
      kind: "highlight",
      page: 0,
      x: 300,
      y: 250,
      width: 70,
      height: 14,
      color: "#facc15",
      opacity: 0.4,
    },
    {
      id: "i",
      kind: "ink",
      page: 0,
      points: [
        { x: 60, y: 400 },
        { x: 120, y: 430 },
        { x: 180, y: 410 },
      ],
      stroke: "#1d4ed8",
      strokeWidth: 4,
      opacity: 1,
    },
    {
      id: "n",
      kind: "note",
      page: 0,
      x: 60,
      y: 60,
      width: 160,
      text: NOTE_TEXT,
      fill: "#fef08a",
      ...DEFAULT_TEXT_STYLE,
      size: 11,
      color: "#111827",
    },
    {
      id: "r",
      kind: "shape",
      shape: "rect",
      page: 0,
      x: 100,
      y: 160,
      width: 80,
      height: 30,
      stroke: "#ff0000",
      strokeWidth: 2,
      fill: null,
      opacity: 1,
    },
    {
      id: "e",
      kind: "shape",
      shape: "ellipse",
      page: 0,
      x: 220,
      y: 160,
      width: 60,
      height: 40,
      stroke: null,
      strokeWidth: 1,
      fill: "#00ff00",
      opacity: 0.5,
    },
    {
      id: "l",
      kind: "line",
      page: 0,
      x1: 20,
      y1: 330,
      x2: 140,
      y2: 330,
      arrow: true,
      stroke: "#000000",
      strokeWidth: 2,
      opacity: 1,
    },
    {
      id: "w",
      kind: "whiteout",
      page: 0,
      x: 400,
      y: 400,
      width: 50,
      height: 20,
    },
  ];
}

const hexRgb = (hex: string): [number, number, number] => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

describe.each([0, 90])(
  "markups saved as comments on a /Rotate %i page",
  (rotate) => {
    it("pdf.js lists each as its own annotation, where it was placed, in its colour", async () => {
      const out = await exportEditedPdf(
        await blankPage(rotate),
        markups(),
        undefined,
        { markups: "comments" },
      );
      expect(out.comments).toBe(6);
      const { annotations, text } = await readAnnotations(out.bytes);
      const bySubtype = (s: string) =>
        annotations.filter((a) => a.subtype === s);
      expect(annotations.map((a) => a.subtype).sort()).toEqual(
        ["Circle", "FreeText", "Highlight", "Ink", "Line", "Square"].sort(),
      );
      for (const a of annotations) expect(a.hasAppearance).toBe(true);

      const [h] = bySubtype("Highlight");
      near(h!.box, { x: 300, y: 250, width: 70, height: 14 });
      expect(h!.quads).toHaveLength(1);
      near(h!.quads[0]!, { x: 300, y: 250, width: 70, height: 14 });
      expect(h!.color).toEqual(hexRgb("#facc15"));

      const [n] = bySubtype("FreeText");
      expect(n!.contents).toBe(NOTE_TEXT);
      expect(n!.box.x).toBeCloseTo(60, 0);
      expect(n!.box.y).toBeCloseTo(60, 0);
      expect(Math.abs(n!.box.width - 160)).toBeLessThanOrEqual(TOL + 1);
      // The note is a comment, not page text.
      expect(text).not.toContain(NOTE_TEXT);

      const [sq] = bySubtype("Square");
      // The border is drawn inside the annotation's rectangle: the box
      // grown by half the stroke on every side.
      near(sq!.box, { x: 99, y: 159, width: 82, height: 32 });
      expect(sq!.color).toEqual(hexRgb("#ff0000"));
      const [ci] = bySubtype("Circle");
      near(ci!.box, { x: 220, y: 160, width: 60, height: 40 });

      const [ln] = bySubtype("Line");
      expect(ln!.line).toHaveLength(2);
      expect(Math.abs(ln!.line[0]!.x - 20)).toBeLessThanOrEqual(TOL);
      expect(Math.abs(ln!.line[0]!.y - 330)).toBeLessThanOrEqual(TOL);
      expect(Math.abs(ln!.line[1]!.x - 140)).toBeLessThanOrEqual(TOL);
      expect(Math.abs(ln!.line[1]!.y - 330)).toBeLessThanOrEqual(TOL);

      const [ink] = bySubtype("Ink");
      expect(ink!.inkPoints).toBe(3);
      // The points' box, grown by half the stroke (the round caps) and a
      // point of margin.
      near(ink!.box, { x: 57, y: 397, width: 126, height: 36 });
      expect(ink!.color).toEqual(hexRgb("#1d4ed8"));
    });

    it("pdf.js paints them: the highlight's colour at its quad, the note's paper, the ink", async () => {
      const out = await exportEditedPdf(
        await blankPage(rotate),
        markups(),
        undefined,
        { markups: "comments" },
      );
      const [page] = await renderPdfPages(out.bytes, 612);
      // Viewer points → the normalised frame regionMean reads.
      const W = rotate === 90 ? 792 : 612;
      const H = rotate === 90 ? 612 : 792;
      const at = (x: number, y: number, w: number, h: number) =>
        regionMean(page!, x / W, y / H, (x + w) / W, (y + h) / H);
      // #facc15 at 0.4, multiplied over white: red and green stay high,
      // blue drops well below white.
      const [hr, hg, hb] = at(305, 253, 60, 8);
      expect(hr).toBeGreaterThan(230);
      expect(hg).toBeGreaterThan(200);
      expect(hb).toBeLessThan(200);
      // The note's paper (#fef08a) inside its box, right of its one line
      // of words (x 66 to about 176).
      const [nr, , nb] = at(196, 66, 16, 8);
      expect(nr).toBeGreaterThan(240);
      expect(nb).toBeLessThan(180);
      // The ink stroke's middle point: blue.
      const [ir, , ib] = at(118, 428, 4, 4);
      expect(ib).toBeGreaterThan(ir + 60);
      // Paper elsewhere stays white.
      const [wr, wg, wb] = at(500, 600, 20, 20);
      expect(Math.min(wr, wg, wb)).toBeGreaterThan(250);
    });
  },
);

describe("markups as comments: what stays page content, and what is written", () => {
  it("whiteout stays page content — a comment can be deleted, a cover must not be", async () => {
    const out = await exportEditedPdf(await blankPage(), markups(), undefined, {
      markups: "comments",
    });
    const { annotations } = await readAnnotations(out.bytes);
    // Six comments, and no seventh for the whiteout.
    expect(annotations).toHaveLength(6);
    expect(out.counts.whiteout).toBe(1);
  });

  it("flatten (the default) writes no annotation at all — unchanged", async () => {
    const out = await exportEditedPdf(await blankPage(), markups());
    expect(out.comments).toBe(0);
    const { annotations } = await readAnnotations(out.bytes);
    expect(annotations).toEqual([]);
  });

  it("each comment has a unique /NM, a /M date, an appearance stream, and no /T author", async () => {
    const out = await exportEditedPdf(await blankPage(), markups(), undefined, {
      markups: "comments",
    });
    const doc = await PDFDocument.load(out.bytes);
    const annots = doc.getPage(0).node.lookup(PDFName.of("Annots"), PDFArray);
    const names = new Set<string>();
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i, PDFDict);
      names.add(String(a.get(PDFName.of("NM"))));
      expect(a.get(PDFName.of("M"))).toBeDefined();
      expect(a.get(PDFName.of("T"))).toBeUndefined();
      const ap = a.lookup(PDFName.of("AP"), PDFDict);
      expect(ap.lookup(PDFName.of("N"))).toBeInstanceOf(PDFStream);
      // Printed with the page (/F 4), as a viewer's own markups are.
      expect(String(a.get(PDFName.of("F")))).toBe("4");
    }
    expect(names.size).toBe(annots.size());
  });

  // INVERTED 2026-11-29 (audit annotate-pdf#1). This test was "a highlight
  // over a line of text snaps its quad to the line, inside the box drawn" and
  // asserted ONE quad, the line's height, not the 50 pt box: the slack above
  // and below the line and the 10 pt left of the run, all of which the
  // preview highlights, were dropped from the saved file. Now the line keeps
  // its own quad (so other apps can tell which words are marked) and the
  // rest of the box is saved around it.
  it("a highlight over a line of text keeps the line's own quad and the whole box around it", async () => {
    // "SNAP THIS LINE" at y = 600 from the bottom, size 20: on the displayed
    // page its run spans about y 172..197 (top-left origin).
    const bytes = await blankPage(0, "SNAP THIS LINE");
    const box = { x: 90, y: 160, width: 120, height: 50 };
    const out = await exportEditedPdf(
      bytes,
      [
        {
          id: "h",
          kind: "highlight",
          page: 0,
          ...box,
          color: "#facc15",
          opacity: 0.4,
        },
      ],
      undefined,
      { markups: "comments" },
    );
    const { annotations } = await readAnnotations(out.bytes);
    const [h] = annotations;
    // The line's quad: the run's start (x 100) to the box's right edge, the
    // line's height.
    const q = h!.quads.find((p) => Math.abs(p.x - 100) <= TOL);
    expect(q).toBeDefined();
    expect(Math.abs(q!.x + q!.width - 210)).toBeLessThanOrEqual(TOL);
    expect(q!.height).toBeLessThan(30);
    expect(q!.height).toBeGreaterThan(18);
    expect(q!.y).toBeGreaterThan(165);
    expect(q!.y + q!.height).toBeLessThan(205);
    // And the quads, together, are the box drawn: nothing dropped.
    expectTiles(h!.quads, box, TOL);
  });

  // Audit annotate-pdf#1 (2026-11-29): after audit #30 a band of the box
  // with no text was kept only when it was at least GAP_LINES lines tall,
  // and the space beside the text on its own lines never was. A one-line
  // gap between two lines and the margin right of short lines were both in
  // the preview and both missing from the saved file. Read the way a reader
  // gets it: pdf.js's QuadPoints, and pdf.js's own render of the page.
  it("a highlight over short lines with a one-line gap keeps the margin and the gap", async () => {
    const doc = await PDFDocument.create();
    const p = doc.addPage([612, 792]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    // Size 20 lines at baselines 600 and 560: runs about y 174..198 and
    // 214..238 on the displayed page, a gap of about 16 pt (under 2 lines),
    // each "SHORT" about 60 pt wide from x 100.
    p.drawText("SHORT", { x: 100, y: 600, size: 20, font });
    p.drawText("SHORT", { x: 100, y: 560, size: 20, font });
    const box = { x: 90, y: 170, width: 300, height: 72 };
    const out = await exportEditedPdf(
      await doc.save(),
      [
        {
          id: "h",
          kind: "highlight",
          page: 0,
          ...box,
          color: "#facc15",
          opacity: 0.4,
        },
      ],
      undefined,
      { markups: "comments" },
    );
    const { annotations } = await readAnnotations(out.bytes);
    expect(annotations).toHaveLength(1);
    const quads = annotations[0]!.quads;
    // Health: the two lines were found and kept as quads of their own.
    const lineQuads = quads.filter(
      (q) => Math.abs(q.x - 100) <= TOL && q.height > 18 && q.height < 30,
    );
    expect(lineQuads).toHaveLength(2);
    expectTiles(quads, box, TOL);

    // What pdf.js paints: the margin right of the words and the gap between
    // the lines are tinted (blue well below white), the paper outside the
    // box stays white.
    const [page] = await renderPdfPages(out.bytes, 612);
    const at = (x: number, y: number, w: number, h: number) =>
      regionMean(page!, x / 612, y / 792, (x + w) / 612, (y + h) / 792);
    const margin = at(250, 180, 100, 10);
    const gap = at(100, 202, 200, 6);
    const outside = at(420, 180, 60, 40);
    for (const [r, g, b] of [margin, gap]) {
      expect(r).toBeGreaterThan(230);
      expect(g).toBeGreaterThan(200);
      expect(b).toBeLessThan(200);
    }
    expect(Math.min(...outside)).toBeGreaterThan(250);
  });

  // Audit #30 (2026-11-06): a box over a line of text AND a figure below it
  // exported only the line's band; the figure's part of the box, which the
  // preview and the flattened export both highlight, was dropped.
  it("a highlight over a line and the figure below it keeps the figure's part", async () => {
    const bytes = await blankPage(0, "SNAP THIS LINE");
    const box = { x: 90, y: 160, width: 120, height: 250 };
    const out = await exportEditedPdf(
      bytes,
      [
        {
          id: "h",
          kind: "highlight",
          page: 0,
          ...box,
          color: "#facc15",
          opacity: 0.4,
        },
      ],
      undefined,
      { markups: "comments" },
    );
    const { annotations } = await readAnnotations(out.bytes);
    const quads = annotations[0]!.quads;
    const line = quads.find((q) => q.height < 30 && q.x > box.x + TOL);
    expect(line).toBeDefined();
    // The rest of the box, its full width, from the line down to its edge.
    const figure = quads.find(
      (q) => Math.abs(q.y - (line!.y + line!.height)) <= TOL,
    );
    expect(figure).toBeDefined();
    expect(Math.abs(figure!.x - box.x)).toBeLessThanOrEqual(TOL);
    expect(Math.abs(figure!.width - box.width)).toBeLessThanOrEqual(TOL);
    expect(
      Math.abs(figure!.y + figure!.height - (box.y + box.height)),
    ).toBeLessThanOrEqual(TOL);
    expectTiles(quads, box, TOL);
  });
});

describe("snapHighlightQuads", () => {
  const run = (rect: Rect, angle = 0): TextRun => ({
    key: "k",
    page: 0,
    index: 0,
    str: "x",
    transform: [1, 0, 0, 1, 0, 0],
    width: rect.width,
    rect,
    baseX: rect.x,
    baseY: rect.y + rect.height,
    size: rect.height,
    angle,
  });

  it("keeps the drawn box when no run is under it (health check: [] is not a pass)", () => {
    const box = { x: 10, y: 10, width: 50, height: 20 };
    expect(snapHighlightQuads(box, [])).toEqual([box]);
    expect(
      snapHighlightQuads(box, [run({ x: 200, y: 200, width: 50, height: 10 })]),
    ).toEqual([box]);
  });

  it("one quad per line, clipped to the box, two runs on a line merged", () => {
    const box = { x: 0, y: 0, width: 100, height: 40 };
    const quads = snapHighlightQuads(box, [
      run({ x: 10, y: 2, width: 30, height: 12 }),
      run({ x: 45, y: 2, width: 80, height: 12 }),
      run({ x: 5, y: 22, width: 20, height: 12 }),
    ]);
    expect(quads).toEqual([
      { x: 10, y: 2, width: 90, height: 12 },
      { x: 5, y: 22, width: 20, height: 12 },
    ]);
  });

  // INVERTED 2026-11-29 (review of audit annotate-pdf#1). This test was
  // "keeps the part of the box over no text: a figure below, above or
  // between lines" (audit #30, 2026-11-06, written when highlights went
  // through this function) and pinned a full-width quad for every blank
  // band at least GAP_LINES (2) lines tall. Highlights now use
  // highlightQuads; for the line markups left here every quad carries a
  // stroke, so those bands drew a line under empty space while the FAQ
  // said "one line per line of text". Same three boxes: the text lines
  // only.
  it("a line markup keeps only the text lines: no quad for a figure below, above or between them", () => {
    const line = run({ x: 72, y: 100, width: 300, height: 12 });
    expect(
      snapHighlightQuads({ x: 72, y: 100, width: 400, height: 300 }, [line]),
    ).toEqual([{ x: 72, y: 100, width: 300, height: 12 }]);
    expect(
      snapHighlightQuads({ x: 72, y: 0, width: 400, height: 112 }, [line]),
    ).toEqual([{ x: 72, y: 100, width: 300, height: 12 }]);
    const below = run({ x: 72, y: 300, width: 100, height: 12 });
    expect(
      snapHighlightQuads({ x: 72, y: 100, width: 400, height: 212 }, [
        line,
        below,
      ]),
    ).toEqual([
      { x: 72, y: 100, width: 300, height: 12 },
      { x: 72, y: 300, width: 100, height: 12 },
    ]);
  });

  it("a line's own spacing, and the box's slack around its text, stay snapped", () => {
    // Double-spaced 12 pt lines (a 14.4 pt gap) and 10 pt of slack above
    // and below: no quad of the box's own.
    const quads = snapHighlightQuads({ x: 0, y: 0, width: 200, height: 84 }, [
      run({ x: 0, y: 10, width: 150, height: 12 }),
      run({ x: 0, y: 36.4, width: 150, height: 12 }),
      run({ x: 0, y: 62, width: 150, height: 12 }),
    ]);
    expect(quads.map((q) => q.y)).toEqual([10, 36.4, 62]);
  });

  // INVERTED 2026-11-29 (review of audit annotate-pdf#1). This was "a band
  // of the box's own starts at exactly GAP_LINES lines: at it kept, under
  // it snapped" and pinned the 2-line threshold from both sides. The
  // threshold is gone with GAP_LINES: at it, under it and far past it, a
  // line markup keeps the text line alone.
  it("no blank band is kept at any height: 2 lines less a hair, 2 lines, 20 lines", () => {
    const h = 12;
    const line = run({ x: 72, y: 100, width: 300, height: h });
    for (const extra of [2 * h - 0.5, 2 * h, 20 * h])
      expect(
        snapHighlightQuads({ x: 72, y: 100, width: 400, height: h + extra }, [
          line,
        ]),
      ).toEqual([{ x: 72, y: 100, width: 300, height: h }]);
  });

  // INVERTED 2026-11-29 (audit annotate-pdf#1). This test was "space beside
  // the text on its own lines is not kept: a figure to the right of short
  // lines" and pinned the highlight comment to the two 100 pt text bands of
  // a 400 pt box the preview showed whole. A highlight now saves the box
  // (highlightQuads); snapHighlightQuads is kept only for the LINE markups
  // (underline, strike-out, squiggly), whose stroke under empty space would
  // mark nothing, so for them the beside-the-text space still goes.
  it("space beside the text on its own lines: a highlight keeps it, a line markup does not", () => {
    const box = { x: 72, y: 100, width: 400, height: 24 };
    const runs = [
      run({ x: 72, y: 100, width: 100, height: 12 }),
      run({ x: 72, y: 112, width: 100, height: 12 }),
    ];
    expect(highlightQuads(box, runs)).toEqual([
      { x: 72, y: 100, width: 100, height: 12 },
      { x: 172, y: 100, width: 300, height: 12 },
      { x: 72, y: 112, width: 100, height: 12 },
      { x: 172, y: 112, width: 300, height: 12 },
    ]);
    expect(snapHighlightQuads(box, runs)).toEqual([
      { x: 72, y: 100, width: 100, height: 12 },
      { x: 72, y: 112, width: 100, height: 12 },
    ]);
  });

  // The guide and the FAQ describe the highlight comment. After audit #30
  // they said a strip with no text was kept only when "at least two lines
  // tall" and that "space beside the text ... is not kept" (true of the code
  // then, and the defect audit annotate-pdf#1 named). INVERTED 2026-11-29:
  // they must now say the whole box is saved, and neither old sentence may
  // survive.
  describe("the copy that describes it", () => {
    const WORDS = ["zero", "one", "two", "three", "four", "five"];
    const guide = guides.find(
      (g) => g.slug === "how-to-highlight-text-in-a-pdf",
    );
    const faq = annotate.faqs.find(
      (f) => f.q === "Can I highlight text by selecting it?",
    );
    const sources = [
      ["the highlight guide", JSON.stringify(guide?.sections ?? null)],
      ["the Annotate PDF FAQ", faq?.a ?? ""],
    ] as const;

    it("health: both texts are found and speak of saving as comments", () => {
      expect(guide).toBeDefined();
      expect(faq).toBeDefined();
      for (const [, text] of sources) expect(text).toMatch(/comment/);
    });

    it.each(sources)(
      "%s says a highlight box is saved whole, and no longer names a threshold or a dropped part",
      (_, text) => {
        expect(text).toMatch(/the whole (area|box) you drew/);
        expect(text).not.toMatch(/at least (\w+) lines? tall/);
        expect(text).not.toMatch(/is not kept/);
      },
    );

    // Positive control: the sentences the copy carried until 2026-11-29 are
    // caught by the patterns above.
    it("positive control: the old sentences fail the check", () => {
      const old =
        "A strip of the box above, below or between the lines that has no text in it and is at least two lines tall, such as a chart below a line, stays highlighted at the full width of your box. Space beside the text on the same lines, such as a picture next to a short line, is not kept.";
      expect(old).toMatch(/at least (\w+) lines? tall/);
      // 2 was GAP_LINES, the threshold the old sentence named; the
      // constant went with the threshold on 2026-11-29.
      expect(WORDS.indexOf(/at least (\w+) lines? tall/.exec(old)![1]!)).toBe(
        2,
      );
      expect(old).toMatch(/is not kept/);
    });
  });

  describe("highlightQuads", () => {
    // The configurations the bands and sides come from: text under part of
    // the box, a run starting left of the box, a line the box covers by
    // half, overlapping lines, slack, a figure, nothing at all.
    const cases: [string, Rect, TextRun[]][] = [
      ["no text", { x: 10, y: 10, width: 50, height: 20 }, []],
      [
        "one line, slack all round",
        { x: 90, y: 160, width: 120, height: 50 },
        [run({ x: 100, y: 172, width: 150, height: 25 })],
      ],
      [
        "a line, a one-line gap, a line; margin on the right",
        { x: 90, y: 170, width: 300, height: 72 },
        [
          run({ x: 100, y: 174, width: 60, height: 24 }),
          run({ x: 100, y: 214, width: 60, height: 24 }),
        ],
      ],
      [
        "a run starting left of the box, half covered at the top",
        { x: 50, y: 106, width: 200, height: 100 },
        [
          run({ x: 0, y: 100, width: 120, height: 12 }),
          run({ x: 60, y: 140, width: 30, height: 12 }),
        ],
      ],
      [
        "overlapping lines (tight leading) and two runs on one line",
        { x: 0, y: 0, width: 100, height: 60 },
        [
          run({ x: 10, y: 5, width: 30, height: 14 }),
          run({ x: 50, y: 5, width: 30, height: 14 }),
          run({ x: 5, y: 16, width: 60, height: 14 }),
        ],
      ],
      [
        "a figure below a line",
        { x: 72, y: 100, width: 400, height: 300 },
        [run({ x: 72, y: 100, width: 300, height: 12 })],
      ],
    ];

    it("positive control: the line-markup snap of a mixed box is not the box", () => {
      const [, box, runs] = cases[2]!;
      expect(() => expectTiles(snapHighlightQuads(box, runs), box)).toThrow();
    });

    it.each(cases)("%s: the quads are the box, exactly", (_, box, runs) => {
      expectTiles(highlightQuads(box, runs), box);
      const area = highlightQuads(box, runs).reduce(
        (n, q) => n + q.width * q.height,
        0,
      );
      expect(area).toBeCloseTo(box.width * box.height, 6);
    });

    it.each(cases.slice(1))(
      "%s: each text line inside the box keeps a quad of its own",
      (_, box, runs) => {
        const quads = highlightQuads(box, runs);
        const lines = snapHighlightQuads(box, runs).filter((q) =>
          runs.some((r) => Math.abs(r.rect.height - q.height) < 1e-9),
        );
        expect(lines.length).toBeGreaterThan(0);
        for (const line of lines) {
          const top = Math.max(line.y, box.y);
          expect(
            quads.some(
              (q) =>
                Math.abs(q.x - line.x) < 1e-9 &&
                Math.abs(q.width - line.width) < 1e-9 &&
                q.y >= top - 1e-9 &&
                q.y + q.height <= line.y + line.height + 1e-9,
            ),
            JSON.stringify(line),
          ).toBe(true);
        }
      },
    );
  });

  it("ignores a run the box barely grazes, and a turned run", () => {
    const box = { x: 0, y: 0, width: 100, height: 20 };
    expect(
      snapHighlightQuads(box, [
        run({ x: 10, y: 17, width: 30, height: 12 }),
        run({ x: 10, y: 2, width: 30, height: 12 }, 90),
      ]),
    ).toEqual([box]);
  });
});
