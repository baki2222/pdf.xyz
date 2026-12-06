// @native-canvas
import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { PdfEngineError } from "./engine";
import {
  annotatedOutputName,
  arrowHeadSegments,
  clampOpacity,
  parseHexColor,
  sanitizeNoteText,
  wrapText,
} from "./annotate";
// Re-exported by annotate.ts until 2026-12-06 (audit annotate-pdf#6); read
// from their own modules now that nothing else there needs them.
import { isWinAnsiEncodable, nonWinAnsiCharacters } from "./winansi";
import { displayedSize, toContentSpace, type PageFrame } from "./page-frame";
import {
  exportEditedPdf,
  readExportFrames,
  validateEditorObjects,
} from "./editor-export";
import { DEFAULT_TEXT_STYLE, type EditorObject } from "./editor/model";
import { STAMP_POSITIONS, placeStamp, resolveAlign } from "./stamp";
import { readAsViewer } from "@/tests/pdf-viewer-read";

/**
 * RETARGETED 2026-12-06 (audit annotate-pdf#6). The `validateAnnotations`,
 * `annotatePdf`, `noteFitIssues` and `getAnnotatePageSizes` blocks below
 * tested the Annotate PDF form's engine, which no shipped code had called
 * since the page moved to the shared editor on 2026-10-24. The engine was
 * deleted; each block now asks the SAME question of what the page really
 * runs — `validateEditorObjects`, `exportEditedPdf` and `readExportFrames` —
 * and says where the editor's answer differs from the form's.
 */

/** A blank PDF with the given page sizes (points). */
async function blankPdf(sizes: [number, number][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const [w, h] of sizes) doc.addPage([w, h]);
  return doc.save();
}

/** A note in the editor's frame (top-left origin, y down), as the page adds one. */
function editorNote(over: Partial<EditorObject> = {}): EditorObject {
  return {
    id: "n",
    kind: "note",
    page: 0,
    x: 20,
    y: 40,
    width: 240,
    text: "See here",
    fill: "#fef08a",
    ...DEFAULT_TEXT_STYLE,
    size: 12,
    ...over,
  } as EditorObject;
}

describe("annotatedOutputName", () => {
  it("derives the name from the source file", () => {
    expect(annotatedOutputName("report.pdf")).toBe("report-annotated.pdf");
    expect(annotatedOutputName("")).toBe("document-annotated.pdf");
  });
});

// isValidHexColor moved into edit.ts on 2026-12-06 (only its uncalled
// engine used it); the rejection below reads the same through parseHexColor.
describe("parseHexColor", () => {
  it("parses #rrggbb into 0–1 channels", () => {
    expect(parseHexColor("#ffffff")).toEqual({ r: 1, g: 1, b: 1 });
    expect(parseHexColor("#000000")).toEqual({ r: 0, g: 0, b: 0 });
    expect(parseHexColor("#ff0000")).toEqual({ r: 1, g: 0, b: 0 });
  });

  it("accepts shorthand #rgb and a missing leading #", () => {
    expect(parseHexColor("#fff")).toEqual({ r: 1, g: 1, b: 1 });
    expect(parseHexColor("0080ff")).toEqual({ r: 0, g: 128 / 255, b: 1 });
  });

  it("rejects invalid colors", () => {
    for (const bad of ["", "#12", "#12345", "#gggggg", "red", "#1234567"]) {
      expect(parseHexColor(bad)).toBeNull();
      expect(parseHexColor(bad) !== null).toBe(false);
    }
    // Not a string at the type boundary.
    expect(parseHexColor(undefined as unknown as string)).toBeNull();
  });
});

describe("clampOpacity", () => {
  it("clamps into [0, 1] and defaults NaN to opaque", () => {
    expect(clampOpacity(0.4)).toBe(0.4);
    expect(clampOpacity(2)).toBe(1);
    expect(clampOpacity(-1)).toBe(0);
    expect(clampOpacity(Number.NaN)).toBe(1);
  });
});

describe("isWinAnsiEncodable / sanitizeNoteText", () => {
  it("accepts ASCII, Latin-1, and CP1252 punctuation", () => {
    expect(isWinAnsiEncodable("A".codePointAt(0)!)).toBe(true);
    expect(isWinAnsiEncodable("é".codePointAt(0)!)).toBe(true);
    expect(isWinAnsiEncodable("—".codePointAt(0)!)).toBe(true); // em dash
    expect(isWinAnsiEncodable("€".codePointAt(0)!)).toBe(true);
  });

  it("rejects code points the encoder can't represent", () => {
    expect(isWinAnsiEncodable("😀".codePointAt(0)!)).toBe(false);
    expect(isWinAnsiEncodable("日".codePointAt(0)!)).toBe(false);
  });

  it("keeps encodable text and expands tabs", () => {
    expect(sanitizeNoteText("Hello — “world”")).toBe("Hello — “world”");
    expect(sanitizeNoteText("a\tb")).toBe("a    b");
    // Newlines survive so wrapping can break on them.
    expect(sanitizeNoteText("a\nb")).toBe("a\nb");
  });

  it("passes non-WinAnsi text through UNCHANGED — it neither substitutes nor refuses", () => {
    // THIRD STATE OF THIS ASSERTION. Kept in one place so the history is
    // legible rather than archaeology:
    //
    //   1. Originally it required `sanitizeNoteText("日本語")` to return "???"
    //      and the export to succeed. It was pinning the defect: a user
    //      annotating a contract in Chinese was told "Markups applied" and
    //      downloaded a PDF of question marks.
    //   2. On 2026-08-10 it was inverted to require a THROW — silent corruption
    //      is worse than refusal.
    //   3. Now the throw is gone from here, because the alphabet limit is gone.
    //      A real Noto face is embedded by `embedStampFont`, so "日本語" is
    //      drawn rather than refused, and the refusal that remains — for the
    //      scripts we still cannot draw — belongs to the one place that knows
    //      what the fonts can do. Keeping a second, narrower refusal here would
    //      have meant Bengali notes rejected by a check that never noticed the
    //      fonts arrived.
    //
    // What survived all three: this function NEVER substitutes. That is the
    // invariant, and it is asserted directly.
    expect(sanitizeNoteText("日本語")).toBe("日本語");
    expect(sanitizeNoteText("গোপনীয়")).toBe("গোপনীয়");
    expect(sanitizeNoteText("Привет")).toBe("Привет");
    expect(sanitizeNoteText("emoji 😀 test")).toBe("emoji 😀 test");
    // The character that started it all must never appear from nowhere.
    expect(sanitizeNoteText("日本語")).not.toContain("?");
  });

  it("still reports which characters need a downloaded face", () => {
    // Renamed from `unsupportedNoteCharacters`: the predicate is unchanged but
    // the WORD was wrong the moment a Unicode face could be embedded. "語" is
    // not unsupported; it is not WinAnsi, which is a statement about the
    // built-in fonts and a routing decision, not a refusal.
    expect(nonWinAnsiCharacters("Hello — “world”")).toEqual([]);
    expect(nonWinAnsiCharacters("a\tb\nc")).toEqual([]);
    // Distinct characters only, so a long CJK note does not produce a wall.
    expect(nonWinAnsiCharacters("語語語")).toEqual(["語"]);
  });
});

describe("wrapText", () => {
  // A fake monospace measure: every character is 1 unit wide.
  const measure = (s: string) => s.length;

  it("returns one line per input line when width-wrapping is disabled", () => {
    expect(wrapText("one\ntwo", 0, measure)).toEqual(["one", "two"]);
    expect(wrapText("one\ntwo", Number.NaN, measure)).toEqual(["one", "two"]);
  });

  it("greedily wraps words to the width", () => {
    expect(wrapText("aaa bbb ccc", 7, measure)).toEqual(["aaa bbb", "ccc"]);
  });

  it("always breaks on explicit newlines even while wrapping", () => {
    expect(wrapText("aaa\nbbb ccc", 100, measure)).toEqual(["aaa", "bbb ccc"]);
  });

  it("splits a single word longer than the width", () => {
    expect(wrapText("abcdefgh", 3, measure)).toEqual(["abc", "def", "gh"]);
  });
});

describe("arrowHeadSegments", () => {
  it("returns two barbs anchored at the end point", () => {
    const segs = arrowHeadSegments(0, 0, 10, 0, 4);
    expect(segs).toHaveLength(2);
    for (const seg of segs) {
      expect(seg.start).toEqual({ x: 10, y: 0 });
      // Barbs point back toward the start (x < 10).
      expect(seg.end.x).toBeLessThan(10);
    }
  });

  it("returns nothing for a zero-length line or non-positive size", () => {
    expect(arrowHeadSegments(5, 5, 5, 5, 4)).toEqual([]);
    expect(arrowHeadSegments(0, 0, 10, 0, 0)).toEqual([]);
  });
});

describe("validateEditorObjects (was validateAnnotations)", () => {
  // History: this block pinned the form's validator — page range, hex colour,
  // opacity, finite numbers, non-empty shapes and text, and geometry that
  // spills off the page, each with its own code. The editor picks colours and
  // opacity from swatches and sliders, drops empty text before it validates
  // (`exportEditedPdf`'s `hasWords`), and lets a box hang over the edge the
  // way the overlay shows it. What it still refuses, and what this block now
  // pins: a page the PDF does not have, a non-finite position, and an object
  // with no part on its page — which a viewer would never show while the
  // export reported it placed.
  const frames = [
    { width: 612, height: 792 },
    { width: 400, height: 300 },
  ];
  const textHeight = () => 14;
  const highlight = (over: Partial<EditorObject> = {}): EditorObject =>
    ({
      id: "h",
      kind: "highlight",
      page: 0,
      x: 100,
      y: 100,
      width: 200,
      height: 50,
      color: "#ffff00",
      opacity: 0.4,
      ...over,
    }) as EditorObject;
  const check = (objects: EditorObject[]) =>
    validateEditorObjects(objects, frames, textHeight);

  it("returns no issues for a valid set across the four markup kinds", () => {
    const objects: EditorObject[] = [
      highlight({ id: "a", x: 10, y: 10, width: 50, height: 12 }),
      {
        id: "b",
        kind: "shape",
        shape: "rect",
        page: 0,
        x: 10,
        y: 30,
        width: 100,
        height: 40,
        stroke: "#3b82f6",
        strokeWidth: 1.5,
        fill: null,
        opacity: 1,
      },
      editorNote({ id: "c", page: 1, x: 20, y: 20 }),
      {
        id: "d",
        kind: "line",
        page: 1,
        x1: 0,
        y1: 0,
        x2: 100,
        y2: 80,
        arrow: true,
        stroke: "#ef4444",
        strokeWidth: 1.5,
        opacity: 1,
      },
    ];
    expect(check(objects)).toEqual([]);
  });

  it("flags out-of-range and non-integer pages", () => {
    // The editor's pages are 0-based: -1 and 2 are the form's 0 and 3.
    for (const page of [-1, 2, 0.5]) {
      expect(check([highlight({ page })])[0]?.message, `page ${page}`).toMatch(
        /which this PDF does not have/,
      );
    }
  });

  it("flags non-finite positions and objects wholly off the page", () => {
    expect(check([highlight({ x: Number.NaN })])[0]?.message).toMatch(
      /invalid position/,
    );
    expect(check([highlight({ x: 700, width: 50 })])[0]?.message).toMatch(
      /entirely off the page/,
    );
    expect(check([editorNote({ y: 900 })])[0]?.message).toMatch(
      /entirely off the page/,
    );
    // CHANGED from the form: a box half over the edge is accepted, because
    // the editor's overlay shows it clipped exactly where the page clips it.
    expect(check([highlight({ x: 500, width: 200 })])).toEqual([]);
  });

  it("reports the offending object for each issue", () => {
    const issues = check([
      highlight({ id: "ok" }),
      highlight({ id: "off", x: 5000 }),
      highlight({ id: "nopage", page: 9 }),
    ]);
    expect(issues.map((issue) => issue.id)).toEqual(["off", "nopage"]);
  });
});

describe("exportEditedPdf (was annotatePdf)", () => {
  it("flattens all four markup kinds, preserving page count and sizes", async () => {
    const sizes: [number, number][] = [
      [612, 792],
      [400, 300],
    ];
    const base = await blankPdf(sizes);
    const objects: EditorObject[] = [
      {
        id: "h",
        kind: "highlight",
        page: 0,
        x: 72,
        y: 76,
        width: 200,
        height: 16,
        color: "#ffee00",
        opacity: 0.4,
      },
      {
        id: "r",
        kind: "shape",
        shape: "rect",
        page: 0,
        x: 60,
        y: 112,
        width: 240,
        height: 80,
        stroke: "#3b82f6",
        strokeWidth: 2,
        fill: null,
        opacity: 1,
      },
      editorNote({ page: 1, x: 24, y: 40, text: "Reviewed — looks good" }),
      {
        id: "l",
        kind: "line",
        page: 1,
        x1: 20,
        y1: 260,
        x2: 300,
        y2: 100,
        arrow: true,
        stroke: "#ef4444",
        strokeWidth: 2,
        opacity: 1,
      },
    ];

    const result = await exportEditedPdf(base, objects);

    expect(result.pageCount).toBe(2);
    expect(result.objectCount).toBe(4);
    expect(result.counts).toMatchObject({
      highlight: 1,
      shape: 1,
      note: 1,
      line: 1,
    });
    // Adding content grows the file beyond the blank base.
    expect(result.bytes.byteLength).toBeGreaterThan(base.byteLength);

    const out = await PDFDocument.load(result.bytes);
    expect(out.getPageCount()).toBe(2);
    expect(out.getCreator()).toBe("pdf.xyz");
    out.getPages().forEach((page, i) => {
      expect(page.getWidth()).toBeCloseTo(sizes[i]![0]);
      expect(page.getHeight()).toBeCloseTo(sizes[i]![1]);
    });
  });

  it("refuses a note it cannot draw rather than exporting question marks", async () => {
    // Inverted 2026-08-10. This asserted the export SUCCEEDED for
    // "Emoji 😀 and 日本語 note" — which it did, by writing "Emoji ? and ??? note"
    // into the user's contract and reporting "Markups applied". The test was
    // agreeing with the bug. Retargeted to the editor on 2026-12-06: the
    // refusal is the same chooser's (`embedDrawingFont`).
    const base = await blankPdf([[300, 300]]);
    await expect(
      exportEditedPdf(base, [
        editorNote({ text: "Emoji 😀 and 日本語 note", width: 260 }),
      ]),
    ).rejects.toThrow(PdfEngineError);
  });

  it("still draws a note whose characters the standard fonts cover", async () => {
    const base = await blankPdf([[300, 300]]);
    const result = await exportEditedPdf(base, [
      editorNote({ text: "Café — “note”", width: 260 }),
    ]);
    expect(result.counts.note).toBe(1);
    const out = await PDFDocument.load(result.bytes);
    expect(out.getPageCount()).toBe(1);
  });

  it("rejects an empty object list", async () => {
    const base = await blankPdf([[200, 200]]);
    await expect(exportEditedPdf(base, [])).rejects.toBeInstanceOf(
      PdfEngineError,
    );
  });

  it("rejects invalid objects before saving", async () => {
    const base = await blankPdf([[200, 100]]);
    await expect(
      exportEditedPdf(base, [
        {
          id: "h",
          kind: "highlight",
          page: 1,
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          color: "#000000",
          opacity: 0.4,
        },
      ]),
    ).rejects.toThrow(/page 2, which this PDF does not have/);
  });

  it("rejects a file that isn't a PDF", async () => {
    const notPdf = new TextEncoder().encode("this is not a pdf");
    await expect(
      exportEditedPdf(notPdf, [
        {
          id: "r",
          kind: "shape",
          shape: "rect",
          page: 0,
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          stroke: "#000000",
          strokeWidth: 1,
          fill: null,
          opacity: 1,
        },
      ]),
    ).rejects.toBeInstanceOf(PdfEngineError);
  });
});

describe("toContentSpace / displayedSize", () => {
  const QUARTER_TURNS = Array.from(
    { length: 4 },
    (_, q) => (q * 90) as PageFrame["rotation"],
  );
  const frameFor = (rotation: PageFrame["rotation"]): PageFrame => ({
    x: 0,
    y: 0,
    width: 600,
    height: 800,
    rotation,
  });

  it("agrees with placeStamp, the site's other viewer-frame placement, on every rotation", () => {
    // Every alignment is an anchor on the displayed page; with a zero-size
    // text the anchor IS the point.
    //
    // CHANGED 2026-09-27 (integration), history kept. This was "two
    // independent statements of the same transform": placeStamp carried its
    // own rotation switch, over a box at 0,0. The merge made both map through
    // page-frame's `viewToContent`, and gave placeStamp the VISIBLE box
    // (header/footer fix) — origin included. So what this now pins is
    // placeStamp's alignment anchors AND its use of the box origin against
    // annotate's displayed-frame mapping, on a box that does not start at 0,0.
    let compared = 0;
    for (const rotation of QUARTER_TURNS) {
      const frame = { ...frameFor(rotation), x: 30, y: 50 };
      const shown = displayedSize(frame);
      for (const position of STAMP_POSITIONS) {
        const { h, v } = resolveAlign(position);
        const margin = 36;
        const stamp = placeStamp({
          box: {
            x: frame.x,
            y: frame.y,
            width: frame.width,
            height: frame.height,
          },
          pageRotation: rotation,
          textWidth: 0,
          textHeight: 0,
          h,
          v,
          margin,
        });
        const vx =
          h === "left"
            ? margin
            : h === "right"
              ? shown.width - margin
              : shown.width / 2;
        const vy =
          v === "bottom"
            ? margin
            : v === "top"
              ? shown.height - margin
              : shown.height / 2;
        expect(toContentSpace({ x: vx, y: vy }, frame)).toEqual({
          x: stamp.x,
          y: stamp.y,
        });
        expect(stamp.rotate).toBe(rotation);
        compared += 1;
      }
    }
    expect(compared).toBe(QUARTER_TURNS.length * STAMP_POSITIONS.length);
  });

  it("maps the displayed page onto the whole box, offset by its origin", () => {
    for (const rotation of QUARTER_TURNS) {
      const frame = { ...frameFor(rotation), x: 30, y: 50 };
      const { width, height } = displayedSize(frame);
      expect([width, height]).toEqual(
        rotation % 180 === 0 ? [600, 800] : [800, 600],
      );
      const mapped = [
        [0, 0],
        [width, 0],
        [0, height],
        [width, height],
      ].map(([x, y]) => toContentSpace({ x: x!, y: y! }, frame));
      const xs = mapped.map((p) => p.x).sort((a, b) => a - b);
      const ys = mapped.map((p) => p.y).sort((a, b) => a - b);
      expect([xs[0], xs[3], ys[0], ys[3]]).toEqual([30, 630, 50, 850]);
    }
  });
});

describe("a note's words stay inside its box (was noteFitIssues)", () => {
  // History: `noteFitIssues` refused a form note whose words ran past an edge
  // of the page, because the form placed a note by its anchor and the words
  // went wherever the font took them — a page clips silently. The editor's
  // note is a BOX: its words wrap inside the box's width
  // (`editor/text.ts` `layoutText`) and the box grows down to hold them, so
  // what the overlay shows is what is drawn. The property kept: no word of a
  // note is drawn outside the box the reader placed. Read back from the saved
  // file, not from our layout.
  async function wordsOf(bytes: Uint8Array) {
    return (await readAsViewer(bytes)).texts.filter((t) => t.str.trim());
  }

  it("POSITIVE CONTROL: a short note draws one line inside its box", async () => {
    const base = await blankPdf([[400, 300]]);
    const out = await exportEditedPdf(base, [
      editorNote({ x: 20, width: 200, text: "hello" }),
    ]);
    const words = await wordsOf(out.bytes);
    expect(words).toHaveLength(1);
    expect(words[0]!.x).toBeGreaterThanOrEqual(20);
    expect(words[0]!.x + words[0]!.width).toBeLessThanOrEqual(220);
  });

  it("wraps a long note inside its width instead of running past it", async () => {
    const base = await blankPdf([[400, 300]]);
    const text =
      "This sentence is deliberately long enough that no reasonable wrap keeps it on one line";
    const out = await exportEditedPdf(base, [
      editorNote({ x: 20, width: 150, text }),
    ]);
    const words = await wordsOf(out.bytes);
    // Health: it really wrapped — a reader that found one run would make the
    // bound below vacuous for the wrong reason.
    expect(words.length).toBeGreaterThan(2);
    for (const w of words) {
      expect(w.x).toBeGreaterThanOrEqual(20);
      expect(w.x + w.width).toBeLessThanOrEqual(20 + 150 + 0.5);
    }
  });
});

describe("readExportFrames (was getAnnotatePageSizes)", () => {
  // Rotated and cropped pages are pinned against what pdfjs displays, in
  // annotate.pdfjs.test.ts.
  it("reads each unrotated page's size", async () => {
    const base = await blankPdf([
      [612, 792],
      [400, 300],
    ]);
    const frames = await readExportFrames(base);
    expect(frames.map(({ width, height }) => ({ width, height }))).toEqual([
      { width: 612, height: 792 },
      { width: 400, height: 300 },
    ]);
  });
});
