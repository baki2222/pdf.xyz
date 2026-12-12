// @native-canvas
import { describe, expect, it } from "vitest";
import { PDFDocument, degrees } from "pdf-lib";
import {
  exportEditedPdf,
  readExportFrames,
  validateEditorObjects,
} from "./editor-export";
import { DEFAULT_TEXT_STYLE, type EditorObject } from "./editor/model";
import { lineBaseline } from "./editor/text";
import { readAsViewer, type Box } from "@/tests/pdf-viewer-read";

/**
 * Edit PDF, read back the way a READER receives it.
 *
 * Every assertion here goes through pdfjs — the engine behind our own previews
 * and Firefox's viewer — and its viewport transform, which is where `/Rotate`
 * and the CropBox are applied. Nothing reads the export's own arithmetic back
 * to itself: a hand-derived formula checked against the same hand-derived
 * formula is how the original defect shipped.
 *
 * The defect (audit at 67e8d0f): coordinates were taken in the page's unrotated
 * MediaBox. Our own Rotate PDF writes `/Rotate`, our own Crop PDF writes a
 * CropBox, and on those pages a caption at "x 72, y 100" came out sideways, at
 * another corner, or outside the visible page — while the UI reported the page
 * as its unrotated MediaBox size.
 *
 * And a second one: text was validated at its ANCHOR only. A default-sized line
 * of ~80 characters ran off the right edge, the viewer clipped it silently, and
 * the tool said "Edited PDF ready".
 *
 * RETARGETED 2026-12-12. Until then every test here ran `editPdf`,
 * `getEditPageSizes` and `checkEditTextFit` from `edit.ts`: the coordinate
 * form's engine, which no page had called since Edit PDF moved to the shared
 * editor on 2026-10-24, and which is now deleted. The tests run the path the
 * editor's Apply runs (`exportEditedPdf`, `readExportFrames`). Two things
 * changed with the subject, and both are recorded rather than smoothed over:
 *
 *  - The editor stores positions top-left, y down; pdf.js reads bottom-left,
 *    y up. Expectations convert with `topLeft` (as editor-export.test.ts
 *    does), never by reading the export's mapping back to itself.
 *  - The second defect above was OPEN on the live path. The deleted engine
 *    refused clipped text; the export refused only an object wholly off its
 *    page, and the editor had no add-time fit check. The property was stated
 *    below as `it.fails`. FIXED 2026-12-12: the editor keeps a box on its
 *    page as it is typed in, and the export refuses words past an edge
 *    (`validateEditorObjects`' `wordsOf`); both cases were flipped to `it`.
 */

const PNG_1X1 = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
    "base64",
  ),
);

const TOL = 0.05;

/** A one-page Letter PDF with the page geometry our own tools write. */
async function letterPage(opts: {
  rotate: number;
  crop?: Box;
  media?: Box;
}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  if (opts.media) page.setMediaBox(...opts.media);
  if (opts.crop) page.setCropBox(...opts.crop);
  page.setRotation(degrees(opts.rotate));
  return doc.save();
}

/** pdf.js reads bottom-left, y up; the editor stores top-left, y down. */
function topLeft(b: Box, height: number) {
  return { x: b[0], y: height - b[3], width: b[2] - b[0], height: b[3] - b[1] };
}

/**
 * The geometries under test. "uncropped" is the positive control: a plain
 * page, where the mapping must change nothing. The others are what Rotate PDF
 * and Crop PDF produce, plus a MediaBox whose origin is not 0,0.
 */
const BOXES: { name: string; crop?: Box; media?: Box }[] = [
  { name: "uncropped" },
  { name: "cropped (Crop PDF)", crop: [40, 55, 520, 690] },
  { name: "offset MediaBox", media: [100, 50, 500, 700] },
];
const ROTATIONS = [0, 90, 180, 270];

const style16 = { ...DEFAULT_TEXT_STYLE, size: 16 };
const style12 = { ...DEFAULT_TEXT_STYLE, size: 12 };

// Every object sits inside 400 × 400 so it fits the smallest displayed page
// above. What editor-export.test.ts's matrix does not already draw: text with
// a typed line break, a FILLED box beside an outlined one, and a plain line.
const OBJECTS: EditorObject[] = [
  {
    id: "placed",
    kind: "text",
    page: 0,
    x: 72,
    y: 60,
    width: 200,
    text: "PLACED",
    ...style16,
  },
  {
    id: "two",
    kind: "text",
    page: 0,
    x: 250,
    y: 20,
    width: 140,
    text: "LINEONE\nLINETWO",
    ...style12,
  },
  {
    id: "filled",
    kind: "shape",
    shape: "rect",
    page: 0,
    x: 100,
    y: 200,
    width: 80,
    height: 30,
    stroke: null,
    strokeWidth: 1,
    fill: "#ff0000",
    opacity: 1,
  },
  {
    id: "outlined",
    kind: "shape",
    shape: "rect",
    page: 0,
    x: 300,
    y: 250,
    width: 60,
    height: 40,
    stroke: "#0000ff",
    strokeWidth: 1.5,
    fill: null,
    opacity: 1,
  },
  {
    id: "line",
    kind: "line",
    page: 0,
    x1: 300,
    y1: 50,
    x2: 350,
    y2: 120,
    arrow: false,
    stroke: "#000000",
    strokeWidth: 1.5,
    opacity: 1,
  },
  {
    id: "arrow",
    kind: "line",
    page: 0,
    x1: 20,
    y1: 300,
    x2: 120,
    y2: 300,
    arrow: true,
    stroke: "#000000",
    strokeWidth: 2,
    opacity: 1,
  },
  {
    id: "img",
    kind: "image",
    page: 0,
    x: 200,
    y: 300,
    width: 40,
    height: 20,
    format: "png",
    bytes: PNG_1X1,
    opacity: 1,
  },
];

describe("Edit PDF places content where the reader sees it", () => {
  for (const box of BOXES) {
    for (const rotate of ROTATIONS) {
      it(`${box.name}, /Rotate ${rotate}`, async () => {
        const base = await letterPage({
          rotate,
          crop: box.crop,
          media: box.media,
        });
        const out = await exportEditedPdf(base, OBJECTS);
        const read = await readAsViewer(out.bytes);
        const H = read.height;

        // The UI's page size IS the size the reader sees — the composed
        // chain, not the export's opinion of itself.
        const frames = await readExportFrames(base);
        expect(frames.map(({ width, height }) => ({ width, height }))).toEqual([
          { width: read.width, height: read.height },
        ]);

        // Health: the reader found what was drawn. A blind reader would pass
        // every "is inside" assertion below vacuously.
        expect(read.texts.map((t) => t.str).sort()).toEqual([
          "LINEONE",
          "LINETWO",
          "PLACED",
        ]);
        expect(read.images.length).toBe(1);

        const text = (s: string) => read.texts.find((t) => t.str === s)!;
        for (const t of read.texts) expect(t.upright, t.str).toBe(true);
        const baseline = (s: string) => H - text(s).y;
        expect(Math.abs(text("PLACED").x - 72)).toBeLessThan(TOL);
        expect(
          Math.abs(baseline("PLACED") - (60 + lineBaseline(0, style16))),
        ).toBeLessThan(TOL);
        // A typed line break flows DOWN the viewer's page, at the same x.
        expect(Math.abs(text("LINEONE").x - 250)).toBeLessThan(TOL);
        expect(Math.abs(text("LINETWO").x - 250)).toBeLessThan(TOL);
        expect(
          Math.abs(baseline("LINEONE") - (20 + lineBaseline(0, style12))),
        ).toBeLessThan(TOL);
        expect(
          Math.abs(baseline("LINETWO") - (20 + lineBaseline(1, style12))),
        ).toBeLessThan(TOL);

        const boxes = read.paths.map((p) => topLeft(p, H));
        const has = (w: {
          x: number;
          y: number;
          width: number;
          height: number;
        }) =>
          boxes.some(
            (b) =>
              Math.abs(b.x - w.x) < TOL &&
              Math.abs(b.y - w.y) < TOL &&
              Math.abs(b.width - w.width) < TOL &&
              Math.abs(b.height - w.height) < TOL,
          );
        expect(
          has({ x: 100, y: 200, width: 80, height: 30 }),
          "filled box",
        ).toBe(true);
        expect(
          has({ x: 300, y: 250, width: 60, height: 40 }),
          "outlined box",
        ).toBe(true);
        expect(has({ x: 300, y: 50, width: 50, height: 70 }), "line").toBe(
          true,
        );
        expect(
          has({ x: 20, y: 300, width: 100, height: 0 }),
          "arrow shaft",
        ).toBe(true);
        // The two arrowhead strokes sit BEHIND the tip (120, 300) in the
        // viewer's frame — the head points the way the user drew the arrow.
        const heads = boxes.filter(
          (b) => Math.abs(b.x + b.width - 120) < TOL && b.x < 119 && b.x > 100,
        );
        expect(heads.length).toBe(2);
        const img = topLeft(read.images[0]!, H);
        expect(
          [img.x - 200, img.y - 300, img.width - 40, img.height - 20].every(
            (d) => Math.abs(d) < TOL,
          ),
          "image",
        ).toBe(true);

        // And nothing lands outside the visible page.
        for (const b of [...read.paths, ...read.images]) {
          expect(b[0]).toBeGreaterThanOrEqual(-TOL);
          expect(b[1]).toBeGreaterThanOrEqual(-TOL);
          expect(b[2]).toBeLessThanOrEqual(read.width + TOL);
          expect(b[3]).toBeLessThanOrEqual(read.height + TOL);
        }
      });
    }
  }

  it("control: the same reading sees a box moved by 5 pt", async () => {
    // The matrix above must be able to see a wrong position, or it certifies
    // anything. (Was: a byte-for-byte comparison with pdf-lib's own drawing,
    // which held for the deleted engine's operators and not for the
    // editor's, which draws text by line box rather than by baseline.)
    const base = await letterPage({ rotate: 90 });
    const moved = OBJECTS.map((o) =>
      o.id === "filled" && o.kind === "shape" ? { ...o, x: o.x + 5 } : o,
    );
    const read = await readAsViewer((await exportEditedPdf(base, moved)).bytes);
    const boxes = read.paths.map((p) => topLeft(p, read.height));
    const at = (x: number) =>
      boxes.some(
        (b) =>
          Math.abs(b.x - x) < TOL &&
          Math.abs(b.y - 200) < TOL &&
          Math.abs(b.width - 80) < TOL,
      );
    expect(at(100)).toBe(false);
    expect(at(105)).toBe(true);
  });
});

/* ------------------------------------------------------------------ *
 *  Text must fit the page it is drawn on
 * ------------------------------------------------------------------ */

/** A sentence, not a repeated letter: real word breaks. */
const SENTENCE =
  "Please review the attached figures before Friday and return any corrections to the finance team.";

const textBox = (over: Partial<EditorObject>): EditorObject =>
  ({
    id: "t",
    kind: "text",
    page: 0,
    x: 72,
    y: 100,
    width: 468,
    text: SENTENCE,
    ...style16,
    ...over,
  }) as EditorObject;

/** Every word of `obj` a reader receives, joined, or the export's refusal. */
async function delivered(obj: EditorObject): Promise<string> {
  const base = await letterPage({ rotate: 0 });
  return exportEditedPdf(base, [obj]).then(
    async (out) =>
      (await readAsViewer(out.bytes)).texts.map((t) => t.str).join(" "),
    (e: Error) => `REFUSED: ${e.message}`,
  );
}

const refusedOrWhole = (got: string, want: string) =>
  got.startsWith("REFUSED: ") ||
  got.replace(/\s+/g, " ") === want.replace(/\s+/g, " ");

describe("Edit PDF does not hand over text clipped at a page edge", () => {
  it("positive control: a box inside the page delivers every word, wrapped", async () => {
    const got = await delivered(textBox({}));
    expect(got).not.toMatch(/^REFUSED/);
    expect(got.replace(/\s+/g, " ")).toBe(SENTENCE);
    // Health for the cases below: this box wrapped onto several lines.
    const base = await letterPage({ rotate: 0 });
    const read = await readAsViewer(
      (await exportEditedPdf(base, [textBox({})])).bytes,
    );
    expect(read.texts.length).toBeGreaterThan(1);
  });

  // Were `it.fails` until 2026-12-12 (see the header). Observed then: the
  // export returned a PDF and the reader received "one" of five lines, and
  // "wide box past th" of the wide box. Production showed the same: five
  // lines typed near the bottom of a Letter page, three in the download.
  it("a box whose lines run below the bottom is refused, or delivered whole", async () => {
    const want = "one two three four five";
    const got = await delivered(
      textBox({ y: 770, width: 300, text: "one\ntwo\nthree\nfour\nfive" }),
    );
    expect(refusedOrWhole(got, want), got).toBe(true);
  });

  it("a box wider than the room right of it is refused, or delivered whole", async () => {
    const want = "wide box past the right edge of the page";
    const got = await delivered(textBox({ x: 500, width: 300, text: want }));
    expect(refusedOrWhole(got, want), got).toBe(true);
  });

  // The refusal is of WORDS past an edge, not of a box: neither of these
  // loses a word, and refusing them would block good edits.
  it("a wide box whose words fit is delivered, not refused", async () => {
    const got = await delivered(textBox({ x: 400, width: 300, text: "Hi" }));
    expect(got).toBe("Hi");
  });

  it("blank lines typed past the bottom lose nothing, so are not refused", async () => {
    const got = await delivered(textBox({ y: 760, text: "one\n\n\n\n" }));
    expect(got).toBe("one");
  });

  it("the export refuses an object wholly off its page, in validateEditorObjects' words", async () => {
    // The live path's own pre-draw check, asked of both. A check that
    // disagreed with the export would either block good edits or wave bad
    // ones through. (Was: the deleted engine's add-time `checkEditTextFit`
    // against its export; the editor has no add-time check.)
    const shape = (x: number, y: number, page = 0): EditorObject => ({
      id: `s${x},${y},${page}`,
      kind: "shape",
      shape: "rect",
      page,
      x,
      y,
      width: 50,
      height: 20,
      stroke: null,
      strokeWidth: 1,
      fill: "#000000",
      opacity: 1,
    });
    const cases = [
      shape(100, 100),
      shape(590, 100), // partly off the right edge: accepted
      shape(700, 100),
      shape(100, -30),
      shape(100, 100, 3),
    ];
    const base = await letterPage({ rotate: 0 });
    const frames = await readExportFrames(base);
    let refused = 0;
    for (const obj of cases) {
      const issues = validateEditorObjects([obj], frames, () => 0);
      const exported = await exportEditedPdf(base, [obj]).then(
        () => null,
        (e: Error) => e.message,
      );
      expect(issues.length > 0, JSON.stringify(obj)).toBe(exported !== null);
      if (exported !== null) {
        refused++;
        expect(exported).toBe(issues[0]!.message);
      }
    }
    // Both directions exercised.
    expect(refused).toBe(3);
    expect(cases.length - refused).toBe(2);
  });
});
