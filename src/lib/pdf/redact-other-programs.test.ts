// @native-canvas
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  type PDFDict,
  PDFDocument,
  PDFName,
  StandardFonts,
  degrees,
} from "pdf-lib";
import { renderPdfPages, type RenderedPage } from "@/tests/pdf-render";
import type { RedactionRect } from "./redact-defaults";
import { findTextMatches, readRedactText } from "./redact-find";
import { redactPdfByRemoval } from "./redact-remove";
import type { PdfTextReader } from "./text";

/**
 * Find text on a line of Bengali that Word or Chrome wrote, judged by the ink.
 *
 * pdf.js counts no width for a glyph that holds a mark, so the line it reports
 * is far shorter than the one on the page. Until 2026-12-24 Find trusted that
 * width: "শ্রী" was found, the black box went over the word before it, and the
 * file was saved with "শ্রী" in plain sight.
 *
 * How the files were made: `src/tests/fixtures/bengali-lines/README.md`.
 */

const legacy = (() =>
  import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfTextReader;
const fixture = (name: string) =>
  new Uint8Array(readFileSync(`src/tests/fixtures/bengali-lines/${name}.pdf`));

const SCALE = 3;
type Rect = { x: number; y: number; width: number; height: number };

/** Columns with ink, as [from, to] in points, a gap of 2.5 points between. */
function inked(page: RenderedPage): [number, number][] {
  const out: [number, number][] = [];
  for (let x = 0; x < page.width; x++) {
    let ink = false;
    for (let y = 0; y < page.height && !ink; y++)
      ink = page.data[(y * page.width + x) * 4]! < 160;
    if (!ink) continue;
    const last = out[out.length - 1];
    if (last && x / SCALE - last[1] < 2.5) last[1] = (x + 1) / SCALE;
    else out.push([x / SCALE, (x + 1) / SCALE]);
  }
  return out;
}

/**
 * The page, in pdf.js's own Helvetica. In the computer's fonts a Hebrew line
 * is whatever shapes that computer picks, and on Linux that can be none.
 */
const draw = async (bytes: Uint8Array): Promise<RenderedPage> => {
  const { width } = (await PDFDocument.load(bytes)).getPage(0).getSize();
  const own = { standardFonts: true };
  return (await renderPdfPages(bytes, width * SCALE, own))[0]!;
};

/** Ink of the page that `rects` do not cover, in the columns [from, to]. */
function uncovered(
  page: RenderedPage,
  rects: Rect[],
  from: number,
  to: number,
) {
  let count = 0;
  for (let y = 0; y < page.height; y++)
    for (let x = Math.ceil(from * SCALE); x < to * SCALE; x++) {
      if (page.data[(y * page.width + x) * 4]! >= 160) continue;
      const px = x / SCALE;
      const py = (page.height - y) / SCALE;
      const under = rects.some(
        (r) =>
          px >= r.x - 0.5 &&
          px <= r.x + r.width + 0.5 &&
          py >= r.y - 0.5 &&
          py <= r.y + r.height + 0.5,
      );
      if (!under) count++;
    }
  return count;
}

/** A page that draws `content` in Helvetica, whose letters have these names. */
async function named(names: Record<string, string>, content: string) {
  const hex = (text: string) =>
    [...text]
      .map((c) => c.charCodeAt(0).toString(16).padStart(4, "0"))
      .join("");
  const list = Object.entries(names).map(
    ([letter, name]) => `<${hex(letter).slice(2)}> <${hex(name)}>`,
  );
  const doc = await PDFDocument.create();
  const { context } = doc;
  const toUnicode = context.stream(
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n" +
      "1 begincodespacerange <00> <FF> endcodespacerange\n" +
      `${list.length} beginbfchar ${list.join(" ")} endbfchar\n` +
      "endcmap end end",
  );
  const font = {
    Type: "Font",
    Subtype: "Type1",
    BaseFont: "Helvetica",
    Encoding: "WinAnsiEncoding",
    ToUnicode: context.register(toUnicode),
  };
  const page = doc.addPage([300, 100]);
  page.node.set(PDFName.of("Resources"), context.obj({ Font: { F: font } }));
  page.node.set(
    PDFName.of("Contents"),
    context.register(context.stream(content)),
  );
  return doc.save();
}

const find = async (bytes: Uint8Array, query: string) =>
  findTextMatches(await readRedactText(bytes, legacy), query, {
    matchCase: true,
    wholeWord: false,
  }).matches;

describe.each([
  // The file, what is looked for, and which of the line's words that is.
  ["word", "আমি", 0],
  ["word", "শিক্ষা", 1],
  ["word", "মূল্য", 2],
  ["word", "শ্রী", 3],
  ["chrome", "ই,", 1],
  ["chrome", "চাই", 4],
] as const)("%s.pdf, Find %s", (file, query, at) => {
  it("boxes that word and no other, and leaves none of it", async () => {
    const bytes = fixture(file);
    const before = await draw(bytes);
    const words = inked(before);
    expect(words).toHaveLength(file === "word" ? 4 : 5);
    const [from, to] = words[at]!;

    const matches = await find(bytes, query);
    expect(matches).toHaveLength(1);
    const { rects } = matches[0]!;
    // What "Flatten every page" paints: all of the word, none of its
    // neighbours.
    // (A hair of the last stroke may lean over its cell.)
    expect(uncovered(before, rects, from, to)).toBeLessThan(10);
    for (const [i, [a, b]] of words.entries())
      if (i !== at) expect(uncovered(before, rects, a, b)).toBeGreaterThan(50);
    for (const r of rects) {
      expect(r.x).toBeGreaterThan(from - 3);
      expect(r.x + r.width).toBeLessThan(to + 3);
    }

    const out = await redactPdfByRemoval(
      bytes,
      {
        rects: rects.map((r) => ({ ...r, fromText: true })),
        fill: "white",
        verify: matches,
        loadReader: legacy,
      },
      { decodeJpeg: null },
    );
    expect(out.verified).toBe(1);
    const left = inked(await draw(out.bytes));
    expect(left.map(([a]) => Math.round(a))).toEqual(
      words.filter((_, i) => i !== at).map(([a]) => Math.round(a)),
    );
  }, 30_000);
});

/**
 * Chrome puts most letters between BDC and EMC, and pdf.js starts a new piece
 * of text at each. A joined letter after one was counted with the word before
 * it, so the box over a word went on into the next, and the start of that one
 * was removed too. By itself such a letter had no box: "no match" (2026-12-24).
 */
describe("joined letters from Chrome that begin a piece of text", () => {
  const bytes = fixture("chrome-words");
  // Where each of these stands on the page, in points.
  it.each([
    ["ড়া", [[38, 52.8]]],
    [
      "স্",
      [
        [56.6, 66.7],
        [99.8, 110],
      ],
    ],
    [
      "ষ্ণ",
      [
        [86.6, 99.9],
        [129.8, 143.2],
      ],
    ],
    [
      "কৃষ্ণ",
      [
        [74.5, 99.9],
        [117.7, 143.2],
      ],
    ],
  ] as [string, [number, number][]][])(
    "Find %s boxes it, all of it, and nothing after it",
    async (query, places) => {
      const matches = await find(bytes, query);
      expect(matches).toHaveLength(places.length);
      for (const [i, [from, to]] of places.entries()) {
        const { rects } = matches[i]!;
        expect(Math.min(...rects.map((r) => r.x))).toBeCloseTo(from, 0);
        const right = Math.max(...rects.map((r) => r.x + r.width));
        expect(right).toBeCloseTo(to, 0);
      }
      const all = (await readRedactText(bytes, legacy)).pages[0]!.text;
      const out = await redactPdfByRemoval(
        bytes,
        {
          rects: matches.flatMap((m) =>
            m.rects.map((r) => ({ ...r, fromText: true })),
          ),
          verify: matches,
          loadReader: legacy,
        },
        { decodeJpeg: null },
      );
      expect(out.verified).toBe(places.length);
      const left = (await readRedactText(out.bytes, legacy)).pages[0]!.text;
      // A shape with no name (U+0000) that hangs in the letter goes with it.
      const bare = (s: string) => s.replace(/[\s\u0000]/gu, "");
      expect(bare(left)).toBe(bare(all).replaceAll(query, ""));
    },
    30_000,
  );

  it("two of them at one place each have their own box", async () => {
    // As Chrome writes them: each between its own BDC and EMC, no space.
    const made = await named(
      { a: "ক", b: "\u09b7\u0993\u09cd", c: "\u09b8\u09cd" },
      "BT /F 20 Tf 40 50 Td /S BMC (a) Tj EMC /S BMC (b) Tj EMC " +
        "/S BMC (c) Tj EMC /S BMC (a) Tj EMC ET",
    );
    const boxes = [];
    for (const query of ["\u09b7\u0993\u09cd", "\u09b8\u09cd"]) {
      const [match] = await find(made, query);
      const [rect] = match!.rects;
      boxes.push([rect!.x, rect!.x + rect!.width]);
    }
    // Helvetica at 20: a and b are 11.12 wide, c is 10.
    expect(boxes.flat().map((n) => Math.round(n))).toEqual([51, 62, 62, 72]);
  });
});

describe("letters that lean over each other", () => {
  // "LA" and "VA", the V moved 4 points to the left, over the A before it.
  const line = "BT /F 20 Tf 40 50 Td [(LA) 200 (VA)] TJ ET";
  it.each([
    ["LA", "VA"],
    ["VA", "LA"],
  ])("Find %s takes that out and leaves %s", async (query, stays) => {
    const bytes = await named({}, line);
    const matches = await find(bytes, query);
    expect(matches).toHaveLength(1);
    const { rects } = matches[0]!;
    const redact = async (exact: boolean) => {
      const out = await redactPdfByRemoval(
        bytes,
        {
          rects: rects.map(({ page, x, y, width, height, ...r }) => ({
            ...{ page, x, y, width, height, fromText: true },
            ...(exact ? r : {}),
          })),
          verify: matches,
          loadReader: legacy,
        },
        { decodeJpeg: null },
      );
      return (await readRedactText(out.bytes, legacy)).pages[0]!.text.trim();
    };
    expect(await redact(true)).toBe(stays);
    // A box that is not known to be those letters takes all it meets.
    expect(await redact(false)).toHaveLength(1);
  });
});

/**
 * "card 4111 Hill, Tim" along a line at this angle, on a page turned by
 * `Rotate`. Up the page a match is as high as it is long, and a tenth of that
 * was a letter at each end that stayed (2026-12-24).
 */
describe.each([
  [90, 0],
  [270, 0],
  [180, 0],
  [45, 0],
  [300, 0],
  [0, 90],
  [0, 270],
  [90, 90],
  [90, 180],
  [30, 270],
])("a line at %i degrees, on a page turned by %i", (angle, turn) => {
  const cos = +Math.cos((angle * Math.PI) / 180).toFixed(4);
  const sin = +Math.sin((angle * Math.PI) / 180).toFixed(4);
  const make = async () => {
    const bytes = await named(
      {},
      `BT /F 9 Tf ${cos} ${sin} ${-sin} ${cos} ${150 - 45 * cos} ${50 - 45 * sin} Tm (card 4111 Hill, Tim) Tj ET`,
    );
    const doc = await PDFDocument.load(bytes);
    doc.getPage(0).setMediaBox(0, -100, 300, 300);
    doc.getPage(0).setRotation(degrees(turn));
    return doc.save();
  };
  const redact = async (
    bytes: Uint8Array,
    query: string,
    change: (r: RedactionRect) => object = (r) => r,
  ) => {
    const matches = await find(bytes, query);
    expect(matches).toHaveLength(1);
    const out = await redactPdfByRemoval(
      bytes,
      {
        rects: matches[0]!.rects.map((r) => ({
          ...r,
          ...change(r),
          fromText: true,
        })),
        verify: matches,
        loadReader: legacy,
      },
      { decodeJpeg: null },
    );
    const { text } = (await readRedactText(out.bytes, legacy)).pages[0]!;
    const { rects } = matches[0]!;
    return { text: text.replace(/\s/gu, ""), bytes: out.bytes, rects };
  };

  it.each(["card 4111", "4111", "Hill", "Hill, Tim", "Tim"])(
    "Find %s leaves no letter of it",
    async (query) => {
      const { text } = await redact(await make(), query);
      const [before, after] = "card4111Hill,Tim".split(query.replace(" ", ""));
      if (angle % 90 === 0) return expect(text).toBe(before! + after);
      // At a slant some of the letters beside the match are in its box too.
      let k = 0;
      while (k < before!.length && text[k] === before![k]) k++;
      expect(after!.endsWith(text.slice(k)), text).toBe(true);
    },
  );

  it("nor when the box is an estimate", async () => {
    const { text } = await redact(await make(), "Hill", ({ exact, ...r }) => {
      expect(exact).toBeDefined();
      return r;
    });
    expect(text).not.toMatch(/[Hl]/);
  });

  it("the black box is as long as the words", async () => {
    const bytes = await make();
    const { rects, bytes: out } = await redact(bytes, "Hill, Tim");
    const page = await draw(out);
    // Letters are dark in the middle only here and there; the box is solid.
    const black = (x: number, y: number) =>
      page.data[
        (Math.round(page.height - y * SCALE) * page.width +
          Math.round(x * SCALE)) *
          4
      ]! < 60;
    const { x, y, width, height } = rects[0]!;
    const ends = [
      [x + 2, y + height / 2],
      [x + width - 2, y + height / 2],
      [x + width / 2, y + 2],
      [x + width / 2, y + height - 2],
    ] as const;
    expect(ends.map(([a, b]) => black(a, b))).toEqual([true, true, true, true]);
  });
});

it("the check after a removal does not pass while a letter is left", async () => {
  const bytes = await named({}, "BT /F 20 Tf 40 50 Td (Tim Hill) Tj ET");
  const [match] = await find(bytes, "Hill");
  const cut = match!.rects.map((r) => ({
    ...r,
    // Without its last letter, 4.44 points wide.
    exact: { ...r.exact!, x1: r.exact!.x1 - 4 },
    fromText: true,
  }));
  await expect(
    redactPdfByRemoval(
      bytes,
      { rects: cut, verify: [match!], loadReader: legacy },
      { decodeJpeg: null },
    ),
  ).rejects.toThrow(/“l” of “Hill” is still in the text of page 1/);
});

describe("part of a letter", () => {
  it("a mark that is a piece of text by itself goes with its word", async () => {
    // As Chrome writes a Hebrew word with points: each point in a piece of its
    // own, where it stands on the page. "b" is one, 14 points after "a".
    const bytes = await named(
      { a: "\u05d0", b: "\u05b5", c: "\u05d2" },
      "BT /F 20 Tf 1 0 0 1 40 50 Tm /S BMC (a) Tj EMC /S BMC 14 0 Td (b) Tj EMC " +
        "/S BMC 20 0 Td (c) Tj EMC ET",
    );
    // The font gives "b" no width.
    const doc = await PDFDocument.load(bytes);
    const fonts = doc.getPage(0).node.Resources()!.lookup(PDFName.of("Font"));
    const font = (fonts as PDFDict).lookup(PDFName.of("F")) as PDFDict;
    font.set(PDFName.of("FirstChar"), doc.context.obj(97));
    font.set(PDFName.of("LastChar"), doc.context.obj(99));
    font.set(PDFName.of("Widths"), doc.context.obj([500, 0, 500]));
    const made = await doc.save();
    const matches = await find(made, "\u05d0\u05b5");
    expect(matches).toHaveLength(1);
    const out = await redactPdfByRemoval(
      made,
      {
        rects: matches[0]!.rects.map((r) => ({ ...r, fromText: true })),
        verify: matches,
        loadReader: legacy,
      },
      { decodeJpeg: null },
    );
    const { text } = (await readRedactText(out.bytes, legacy)).pages[0]!;
    expect(text.trim()).toBe("\u05d2");
  });

  it.each(["word", "chrome"])(
    "%s.pdf: a mark of no width goes too",
    async (file) => {
      const bytes = fixture(file);
      const matches = await find(bytes, "মূ");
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
      const { pages } = await readRedactText(out.bytes, legacy);
      // The sign of "মূ" was left in the file, under the black box.
      expect(pages[0]!.text).not.toContain("ূ");
      expect(pages[0]!.text).toContain("ল");
    },
    30_000,
  );

  it("a joined letter is boxed whole, whatever its parts are called", async () => {
    // Word calls the vowel sign of "শি" by the name of the letter.
    const bytes = fixture("word");
    const [whole] = await find(bytes, "শি");
    const [part] = await find(bytes, "শ");
    expect(part!.rects).toEqual(whole!.rects);
  }, 30_000);
});

describe("the check after a removal", () => {
  it("does not pass while one word of a match is left", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc
      .addPage([300, 100])
      .drawText("Signed by Jane Doe", { x: 20, y: 50, size: 14, font });
    const bytes = await doc.save();
    const [jane] = await find(bytes, "Jane");
    const both = await find(bytes, "Jane Doe");
    await expect(
      redactPdfByRemoval(
        bytes,
        {
          rects: jane!.rects.map((r) => ({ ...r, fromText: true })),
          verify: both,
          loadReader: legacy,
        },
        { decodeJpeg: null },
      ),
    ).rejects.toThrow(/“Doe” is still in the text of page 1.*by hand/);
  });
});

describe("a line that runs to the left", () => {
  it("is boxed whole, because a share of its width is another word", async () => {
    // Nine shapes named, from left to right, as a Hebrew line is drawn. pdf.js
    // answers in reading order, so its first word is the one on the right.
    const letters = Object.fromEntries(
      [..."abcdefgh"].map((ch, i) => [ch, String.fromCodePoint(0x5d0 + i)]),
    );
    const bytes = await named(
      { ...letters, " ": " " },
      "BT /F 20 Tf 40 50 Td (abc defgh) Tj ET",
    );
    // The word on the right, read from its right end: h g f e d.
    const word = String.fromCodePoint(0x5d7, 0x5d6, 0x5d5, 0x5d4, 0x5d3);
    const matches = await find(bytes, word);
    expect(matches).toHaveLength(1);
    const ink = inked(await draw(bytes));
    const [rect] = matches[0]!.rects;
    expect(rect!.x).toBeLessThan(ink[0]![0] + 1);
    expect(rect!.x + rect!.width).toBeGreaterThan(ink[ink.length - 1]![1] - 1);
  });

  it("from its first shape to its last, not by the width pdf.js gives it", async () => {
    // "c" holds a vowel point, so pdf.js counts no width for it.
    const point = "\u05d3\u05b8";
    const bytes = await named(
      { a: "\u05d0", b: "\u05d1", c: point, d: "\u05d4" },
      "BT /F 20 Tf 40 50 Td (abcd) Tj ET",
    );
    const [match] = await find(bytes, "\u05d1");
    const [rect] = match!.rects;
    // Helvetica at 20: 11.12 for each letter but "c", which is 10 wide.
    expect(rect!.x).toBeCloseTo(40, 1);
    expect(rect!.x + rect!.width).toBeCloseTo(40 + 3 * 11.12 + 10, 1);
  });
});
