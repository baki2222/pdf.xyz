// @native-canvas
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PDFArray,
  PDFDocument,
  PDFName,
  PDFRawStream,
  decodePDFRawStream,
} from "pdf-lib";
import { renderPdfPages, type RenderedPage } from "@/tests/pdf-render";
import { useNodeFontSource } from "@/tests/unicode-fonts";
import { exportEditedPdf } from "./editor-export";
import { findTextMatches, readRedactText } from "./redact-find";
import { redactPdfByRemoval, type RemovalBox } from "./redact-remove";
import { extractPdfText, type PdfTextReader } from "./text";
import { embedDrawingFont } from "./unicode-font";

/**
 * Redaction over a joined Bengali or Hindi letter, judged with the black
 * rectangle taken OFF: by the ink still in the file, not by its text.
 *
 * All the ink of such a letter is in one glyph and the glyphs after it are
 * blank (`cluster-glyphs.ts`). On 2026-12-23 a box over the right part of one
 * removed only blanks: the whole letter could be read under the rectangle, and
 * Find's own check, which reads text, said the match was gone.
 */

const legacy = (() =>
  import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfTextReader;

let restore: () => void;
beforeAll(() => {
  restore = useNodeFontSource();
});
afterAll(() => restore());

const s = String.fromCodePoint;
const LETTERS: [string, string][] = [
  ["kssa", s(0x995, 0x9cd, 0x9b7)],
  ["rmii", s(0x9b0, 0x9cd, 0x9ae, 0x9c0)],
  ["ndra", s(0x9a8, 0x9cd, 0x9a6, 0x9cd, 0x9b0)],
  ["jnyaa", s(0x99c, 0x9cd, 0x99e, 0x9be)],
  ["shrii", s(0x9b6, 0x9cd, 0x9b0, 0x9c0)],
  ["Hindi rmaa", s(0x930, 0x94d, 0x92e, 0x93e)],
  ["Hindi ksse", s(0x915, 0x94d, 0x937, 0x947)],
];

const WIDTH = 300;
const HEIGHT = 80;
const LEFT = 60;
const BASE = 34;
const SCALE = 4;

/** `text` at 28 pt, between two Latin letters that nobody asks to remove. */
async function pageWith(text: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await embedDrawingFont(doc, [text, "Ab"]);
  const page = doc.addPage([WIDTH, HEIGHT]);
  page.drawText("A", { x: 10, y: BASE, size: 28, font });
  page.drawText(text, { x: LEFT, y: BASE, size: 28, font });
  page.drawText("b", { x: 260, y: BASE, size: 28, font });
  return doc.save();
}

/** The file with every content stream that shows no text taken out. */
async function withoutRectangles(bytes: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const { node } = doc.getPage(0);
  const contents = node.lookup(PDFName.of("Contents"), PDFArray);
  const kept = contents.asArray().filter((ref) => {
    const stream = doc.context.lookup(ref) as PDFRawStream;
    const data = decodePDFRawStream(stream).decode();
    return /\bT[jJ]\b/.test(Buffer.from(data).toString("latin1"));
  });
  expect(kept.length).toBeGreaterThan(0);
  expect(kept.length).toBeLessThan(contents.size());
  node.set(PDFName.of("Contents"), doc.context.obj(kept));
  return doc.save();
}

const render = async (bytes: Uint8Array): Promise<RenderedPage> =>
  (await renderPdfPages(bytes, WIDTH * SCALE))[0]!;

/** Dark pixels between two places across the page, in points. */
function inkIn(page: RenderedPage, from: number, to: number) {
  let count = 0;
  let first = Infinity;
  let last = -Infinity;
  for (let y = 0; y < page.height; y++)
    for (let x = Math.ceil(from * SCALE); x < to * SCALE; x++)
      if (page.data[(y * page.width + x) * 4]! < 160) {
        count++;
        first = Math.min(first, x / SCALE);
        last = Math.max(last, (x + 1) / SCALE);
      }
  return { count, first, last };
}

const removeUnder = (bytes: Uint8Array, rects: RemovalBox[]) =>
  redactPdfByRemoval(
    bytes,
    { rects, loadReader: legacy },
    { decodeJpeg: null },
  ).then((r) => r.bytes);

const inEditor = (bytes: Uint8Array, [box]: RemovalBox[]) =>
  exportEditedPdf(bytes, [
    {
      id: "r",
      kind: "redact",
      page: 0,
      x: box!.x,
      y: HEIGHT - box!.y - box!.height,
      width: box!.width,
      height: box!.height,
      fill: "black",
    },
  ]).then((r) => ("bytes" in r ? r.bytes : r) as Uint8Array);

describe.each([
  ["Redact PDF, Remove text under boxes", removeUnder],
  ["Edit PDF, Redact", inEditor],
] as const)("%s", (_, redact) => {
  it.each(LETTERS)(
    "a box over part of %s leaves none of its ink",
    async (_name, text) => {
      const bytes = await pageWith(text);
      const before = await render(bytes);
      const ink = inkIn(before, 45, 250);
      expect(ink.count).toBeGreaterThan(500);
      const wide = ink.last - ink.first;
      for (const [from, to] of [
        [0.6, 1],
        [0, 0.3],
        [0.45, 0.55],
      ] as const) {
        const box = {
          page: 1,
          x: ink.first + wide * from,
          y: 5,
          width: wide * (to - from),
          height: 70,
        };
        const out = await redact(bytes, [box]);
        // The box itself is drawn over the place...
        const shown = await render(out);
        const black = inkIn(shown, box.x, box.x + box.width).count;
        const area = box.width * box.height * SCALE * SCALE;
        expect(black).toBeGreaterThan(area * 0.75);
        // ...and under it there is nothing, nor beside it.
        const bare = await render(await withoutRectangles(out));
        expect(inkIn(bare, 45, 250).count, `${from}-${to}`).toBe(0);
        // The letters next to it are the ones that were there.
        for (const [a, b] of [
          [0, 45],
          [250, WIDTH],
        ] as const) {
          expect(inkIn(before, a, b).count).toBeGreaterThan(100);
          expect(inkIn(bare, a, b)).toEqual(inkIn(before, a, b));
        }
      }
    },
    60_000,
  );
});

describe("Find text on part of a joined letter", () => {
  const CASES: [string, string, string][] = [
    ["Hindi sharma", s(0x936, 0x930, 0x94d, 0x92e, 0x93e), s(0x92e, 0x93e)],
    ["shiksha", s(0x9b6, 0x9bf, 0x995, 0x9cd, 0x9b7, 0x9be), s(0x9b7, 0x9be)],
    [
      "bidyasagar",
      s(0x9ac, 0x9bf, 0x9a6, 0x9cd, 0x9af, 0x9be, 0x9b8, 0x9be, 0x997, 0x9b0),
      s(0x9af, 0x9be, 0x9b8, 0x9be, 0x997, 0x9b0),
    ],
    [
      "sardar",
      s(0x9b8, 0x9b0, 0x9cd, 0x9a6, 0x9be, 0x9b0),
      s(0x9a6, 0x9be, 0x9b0),
    ],
  ];

  it.each(CASES)(
    "%s: the box covers the whole letter, and nothing of it is left",
    async (_name, word, query) => {
      const bytes = await pageWith(word);
      const { matches } = findTextMatches(
        await readRedactText(bytes, legacy),
        query,
        { matchCase: true, wholeWord: false },
      );
      expect(matches).toHaveLength(1);
      const rects = matches[0]!.rects;
      expect(rects).toHaveLength(1);
      const [rect] = rects;
      const result = await redactPdfByRemoval(
        bytes,
        {
          rects: rects.map((r) => ({ ...r, fromText: true })),
          verify: matches,
          loadReader: legacy,
        },
        { decodeJpeg: null },
      );
      expect(result.verified).toBe(1);
      // Under the rectangle: nothing, with half a point for the last letter
      // that stays, whose ink may lean over its own edge.
      const bare = await render(await withoutRectangles(result.bytes));
      expect(inkIn(bare, rect!.x + 0.5, rect!.x + rect!.width + 5).count).toBe(
        0,
      );
      // What "Flatten every page" paints over is every bit of ink the removal
      // took: the picture outside the rectangle is the same either way.
      const before = await render(bytes);
      const gone: number[] = [];
      for (let i = 0; i < before.data.length; i += 4)
        if (before.data[i]! < 160 && bare.data[i]! > 200) {
          const x = ((i / 4) % before.width) / SCALE;
          const y = HEIGHT - Math.floor(i / 4 / before.width) / SCALE;
          if (
            x < rect!.x - 0.5 ||
            x > rect!.x + rect!.width + 0.5 ||
            y < rect!.y - 0.5 ||
            y > rect!.y + rect!.height + 0.5
          )
            gone.push(x);
        }
      expect(gone).toEqual([]);
      const { pages } = await extractPdfText(result.bytes, legacy);
      const text = JSON.stringify(pages[0]);
      expect(text).toContain("A");
      expect(text).toContain("b");
      expect(text).toContain([...word][0]);
    },
    60_000,
  );
});

describe("what is not a joined letter is still taken glyph by glyph", () => {
  const word = s(0x995, 0x9cd, 0x9b7);

  it("a box over the space after a joined letter leaves the letter", async () => {
    const bytes = await pageWith(`${word}   ${word}`);
    const before = await render(bytes);
    const all = inkIn(before, 45, 250);
    const middle = (all.first + all.last) / 2;
    expect(inkIn(before, middle - 5, middle + 5).count).toBe(0);
    const out = await redactPdfByRemoval(
      bytes,
      {
        rects: [{ page: 1, x: middle - 2, y: 5, width: 4, height: 70 }],
        loadReader: legacy,
      },
      { decodeJpeg: null },
    );
    const bare = await render(await withoutRectangles(out.bytes));
    expect(inkIn(bare, 45, 250)).toEqual(all);
  });

  it("a scan's invisible text, whose font draws nothing at all, is not one piece", async () => {
    // What OCR writes: every glyph is blank and names a letter.
    const doc = await PDFDocument.load(await pageWith(`kitten ${word}`));
    let emptied = 0;
    for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
      if (!(object instanceof PDFRawStream)) continue;
      const file = decodePDFRawStream(object).decode();
      const names = Buffer.from(file.subarray(0, 400)).toString("latin1");
      const entry = names.indexOf("loca");
      if (entry < 0 || !names.includes("glyf")) continue;
      const view = new DataView(file.buffer, file.byteOffset, file.length);
      const at = view.getUint32(entry + 8);
      file.fill(0, at, at + view.getUint32(entry + 12));
      doc.context.assign(ref, doc.context.flateStream(file));
      emptied++;
    }
    expect(emptied).toBe(1);
    const bytes = await doc.save();
    const { matches } = findTextMatches(
      await readRedactText(bytes, legacy),
      "tt",
      { matchCase: true, wholeWord: false },
    );
    expect(matches).toHaveLength(1);
    const out = await redactPdfByRemoval(
      bytes,
      {
        rects: matches[0]!.rects.map((r) => ({ ...r, fromText: true })),
        verify: matches,
        loadReader: legacy,
      },
      { decodeJpeg: null },
    );
    const { pages } = await extractPdfText(out.bytes, legacy);
    const text = JSON.stringify(pages[0]).replace(/\s+/g, "");
    expect(text).toContain("ki");
    expect(text).toContain("en");
  });
});
