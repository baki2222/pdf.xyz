// @native-canvas
/**
 * Words in Indian scripts come out whole (2026-12-27), on pages from Word,
 * Excel, Chrome, LibreOffice and pdf-lib, each with the answer the worker's
 * poppler gave for it: see `@/tests/fixtures/cut-words/README.md`.
 */
import { describe, expect, it } from "vitest";
import {
  cutWordsPage,
  cutWordsPages,
  type CutWordsPage,
  missingFrom,
  otherRecordings,
  STILL_CUT,
  STILL_CUT_IN_LAYOUT,
  type TypedBox,
  typedWords,
  wordsOf,
} from "@/tests/cut-words";
import { flowRecordings } from "@/tests/flow-recordings";
import { userPasswordEncryptedPdf } from "@/tests/encrypted-pdf-fixture";
import { rightToLeftPages } from "@/tests/right-to-left-pages";
import { AttemptAbortedError } from "../attempt-abort";
import { atOnce } from "../breathe";
import {
  type GlyphReader,
  MAX_PAGE_GLYPHS,
  readDrawnGlyphs,
} from "./drawn-glyphs";
import { type DrawnGlyph, stretchSteps } from "./drawn-stretches";
import { joinPage, MOST_PARTS, wholeWords } from "./whole-words";
import {
  joinLayoutPage,
  joinLayoutPages,
  mayBeCutInLayout,
} from "./whole-words-layout";

const inTime = () => Date.now() + 60_000;
const whole = (
  page: Pick<CutWordsPage, "xhtml" | "bytes">,
  read = readDrawnGlyphs,
) => wholeWords(page.xhtml, page.bytes, { deadline: inTime(), read });
const textsOf = (xhtml: string) => wordsOf(xhtml).map((w) => w.text);
const lettersOf = (texts: readonly string[]) =>
  [...texts.join("").replace(/\s+/g, "")].sort().join("");

const PAGES = cutWordsPages();
const TYPED = PAGES.filter((p) => p.typed);
const BOXED = PAGES.filter((p) => p.boxes);

describe("the words of a page", () => {
  it.each(TYPED.map((p) => p.name))("%s: as they were typed", async (name) => {
    const page = cutWordsPage(name);
    const typed = typedWords(page.typed!);
    const { xhtml } = await whole(page);
    expect(missingFrom(typed, textsOf(xhtml))).toEqual(STILL_CUT[name] ?? []);
    // CONTROL: poppler's own answer does not pass this, by many words.
    expect(missingFrom(typed, textsOf(page.xhtml)).length).toBeGreaterThan(
      (STILL_CUT[name]?.length ?? 0) + 3,
    );
  });

  it("no letter is lost, and nothing but words is changed", async () => {
    const bare = (xhtml: string) =>
      xhtml.replace(/<word [^>]*>[^<]*<\/word>/g, "").replace(/\s+/g, "");
    for (const page of PAGES) {
      const { xhtml } = await whole(page);
      expect(xhtml, page.name).not.toBe(page.xhtml);
      expect(lettersOf(textsOf(xhtml)), page.name).toBe(
        lettersOf(textsOf(page.xhtml)),
      );
      expect(bare(xhtml), page.name).toBe(bare(page.xhtml));
    }
  });

  it("a joined word has the box of its pieces", async () => {
    const page = cutWordsPage("excel-sheet");
    const words = wordsOf((await whole(page)).xhtml);
    const pieces = wordsOf(page.xhtml);
    const joined = words.filter(
      (w) => !pieces.some((p) => p.text === w.text && p.x0 === w.x0),
    );
    expect(joined.length).toBeGreaterThanOrEqual(5);
    for (const word of joined) {
      const own = pieces.filter(
        (p) =>
          p.x0 >= word.x0 &&
          p.x1 <= word.x1 &&
          p.y0 >= word.y0 &&
          p.y1 <= word.y1,
      );
      expect(own.length, word.text).toBeGreaterThan(1);
      expect(Math.min(...own.map((p) => p.x0))).toBe(word.x0);
      expect(Math.max(...own.map((p) => p.x1))).toBe(word.x1);
    }
  });
});

describe("two words or cells with a gap between them", () => {
  /** Which typed words a word of the answer lies on. */
  const under = (
    boxes: readonly TypedBox[],
    word: { x0: number; x1: number; y0: number; y1: number },
  ) =>
    boxes.filter(([, x0, y0, x1, y1]) => {
      const y = (word.y0 + word.y1) / 2;
      const over = Math.min(word.x1, x1) - Math.max(word.x0, x0);
      return (
        y >= y0 &&
        y <= y1 &&
        over > 0 &&
        (over > 0.45 * (x1 - x0) || over > 0.6 * (word.x1 - word.x0))
      );
    });
  /** The ems between two typed words side by side (Nirmala UI's line is 1.33). */
  const room = ([, , top, right, bottom]: TypedBox, [, left]: TypedBox) =>
    ((left - right) / (bottom - top)) * 1.33;

  it.each([
    // Label and value 0, 1, 2, 3 and 4 pixels apart.
    ["chrome-form", { cut: 10, touching: 3 }],
    // One text object, its cells at 0.05 em and more.
    ["library-one-object", { cut: 15, touching: 11 }],
  ])("%s: stay two", async (name, { cut, touching }) => {
    const page = cutWordsPage(name);
    const boxes = page.boxes!;
    const poppler = wordsOf(page.xhtml);
    const words = wordsOf((await whole(page)).xhtml);
    const joins: number[] = [];
    for (const word of words) {
      const own = under(boxes, word).sort((a, b) => a[1] - b[1]);
      // What poppler joined by itself is not ours to part.
      if (
        poppler.some(
          (p) =>
            under(boxes, p).length === own.length &&
            p.x0 === word.x0 &&
            p.x1 === word.x1,
        )
      )
        continue;
      own.slice(1).forEach((box, i) => {
        const both = poppler.some((p) => {
          const on = under(boxes, p);
          return on.includes(box) && on.includes(own[i]!);
        });
        if (!both) joins.push(room(own[i]!, box));
      });
    }
    // Where the page shows no gap at all there is nothing to go by.
    expect(joins.length).toBeLessThanOrEqual(touching);
    for (const gap of joins) expect(gap).toBeLessThanOrEqual(0.06);
    // Every typed word that poppler cut is whole.
    const pieces = (of: typeof words) =>
      boxes.filter(
        (box) => of.filter((w) => under(boxes, w).includes(box)).length > 1,
      );
    expect(pieces(poppler).length).toBeGreaterThanOrEqual(cut);
    expect(pieces(words)).toEqual([]);
  });

  it("HEALTH: pages with places are there", () => {
    expect(BOXED.map((p) => p.name).sort()).toEqual([
      "chrome-form",
      "library-one-object",
    ]);
  });
});

describe("a page with no word of an Indian script cut", () => {
  /** A reader that says it was asked. */
  const never: GlyphReader = () => {
    throw new Error("the glyphs of this page were read");
  };
  const INDIC = /[\u0900-\u0dff]/u;

  it("is the same bytes, and its glyphs are never read", async () => {
    const others = [
      ...otherRecordings(),
      ...rightToLeftPages(),
      ...(await flowRecordings()).filter(({ xhtml }) => !INDIC.test(xhtml)),
    ];
    // English, Russian, Thai, Japanese, Arabic, Hebrew, Persian, Urdu, and
    // Bengali in a font that draws it from Latin letters.
    for (const script of [
      /[a-z]{4}/,
      /[а-я]{4}/,
      /[ก-๛]{4}/,
      /[ぁ-ん]/,
      /[\u0600-\u06ff]/,
      /[\u05d0-\u05ea]/,
      /we.{0,4}vj/,
    ])
      expect(
        others.some(({ xhtml }) => script.test(textsOf(xhtml).join(" "))),
        String(script),
      ).toBe(true);
    expect(others.length).toBeGreaterThanOrEqual(30);
    for (const { name, xhtml } of others) {
      let asked = false;
      const answer = await wholeWords(xhtml, new Uint8Array([1]), {
        deadline: inTime(),
        read: async () => void (asked = true),
      });
      expect(asked, name).toBe(false);
      expect(answer.xhtml, name).toBe(xhtml);
    }
  });

  it("CONTROL: the same reader is asked for a cut word", async () => {
    let asked = 0;
    await whole(cutWordsPage("word-bengali"), async (_, pages) => {
      asked = pages.length;
    });
    expect(asked).toBeGreaterThan(0);
    // And one that throws leaves the answer as it was.
    const page = cutWordsPage("word-bengali");
    expect((await whole(page, never)).xhtml).toBe(page.xhtml);
  });
});

describe("a line with Arabic, Hebrew and Bengali", () => {
  it("has its Bengali words whole, and the others where they were", async () => {
    const page = cutWordsPage("chrome-mixed");
    const before = textsOf(page.xhtml);
    const after = textsOf((await whole(page)).xhtml);
    expect(after.filter((w) => !before.includes(w))).toEqual(["নতুন", "খাতুন"]);
    const others = (texts: string[]) =>
      texts.filter((w) => !/[\u0900-\u0dff]/u.test(w));
    expect(others(after)).toEqual(others(before));
    expect(others(after).length).toBeGreaterThan(15);
  });
});

describe("an Arabic and a Bengali word that touch", () => {
  const read =
    (texts: [string, string]): GlyphReader =>
    async (_, __, ___, use) =>
      use(
        1,
        texts.map((text, i) => ({
          object: 1,
          x: 100 + i * 10,
          end: 110 + i * 10,
          y: 100,
          size: 10,
          text,
          shape: `f ${text}`,
          font: "f",
        })),
      );
  const page = (texts: [string, string]) => ({
    bytes: new Uint8Array([1]),
    xhtml: `<page width="600" height="800"><line>${texts
      .map(
        (text, i) =>
          `<word xMin="${100 + i * 10}" yMin="91" xMax="${110 + i * 10}" yMax="103">${text}</word>`,
      )
      .join("")}</line></page>`,
  });

  it("stay two: they are read from two sides", async () => {
    for (const texts of [
      ["ক", "ب"],
      ["ש", "ক"],
    ] as [string, string][])
      expect((await whole(page(texts), read(texts))).xhtml).toBe(
        page(texts).xhtml,
      );
    // CONTROL: two Bengali ones there are one.
    const both: [string, string] = ["ক", "র"];
    expect(textsOf((await whole(page(both), read(both))).xhtml)).toEqual([
      "কর",
    ]);
  });
});

describe("a page that is not read keeps poppler's text", () => {
  const page = cutWordsPage("chrome-noto-bengali");
  const as =
    (glyphs: (DrawnGlyph | null)[] | null): GlyphReader =>
    async (_, pages, __, use) => {
      for (const { pageNumber } of pages) await use(pageNumber, glyphs);
    };

  it("one with too many glyphs", async () => {
    const lines = Array(51).fill(`(${"a".repeat(1000)}) Tj 0 -1 Td`);
    const bytes = await textPdf(lines.join(" "));
    const read = async (pdf: Uint8Array) => {
      let glyphs: unknown;
      await readDrawnGlyphs(
        pdf,
        [{ pageNumber: 1, width: 600, height: 800 }],
        inTime(),
        async (_, found) => void (glyphs = found),
      );
      return glyphs as unknown[] | null;
    };
    expect(MAX_PAGE_GLYPHS).toBe(50_000);
    expect(await read(bytes)).toBeNull();
    expect(await read(await textPdf(lines.slice(2).join(" ")))).toHaveLength(
      49_000,
    );
    expect((await whole(page, as(null))).xhtml).toBe(page.xhtml);
  });

  it("one there is no time left for", async () => {
    const late = await wholeWords(page.xhtml, page.bytes, {
      deadline: Date.now() - 1,
      read: readDrawnGlyphs,
    });
    expect(late.xhtml).toBe(page.xhtml);
    expect(late.pages.size).toBe(0);
  });

  it("a file pdf.js cannot open: broken, or locked", async () => {
    for (const bytes of [
      new TextEncoder().encode("%PDF-1.7 and no more"),
      userPasswordEncryptedPdf(),
    ])
      expect((await whole({ xhtml: page.xhtml, bytes })).xhtml).toBe(
        page.xhtml,
      );
  });

  it("a reader that fails half way keeps the pages it gave", async () => {
    const second = page.xhtml.slice(page.xhtml.indexOf("<page"));
    const two = { ...page, xhtml: page.xhtml + second };
    const { xhtml, pages } = await whole(
      two,
      async (bytes, asked, deadline, use) => {
        await readDrawnGlyphs(bytes, asked.slice(0, 1), deadline, use);
        throw new Error("stopped");
      },
    );
    expect([...pages.keys()]).toEqual([1]);
    expect(xhtml).toBe((await whole(page)).xhtml + second);
  });

  it("a job that is stopped does not go on with it", async () => {
    const stop = new AbortController();
    stop.abort();
    await expect(
      wholeWords(page.xhtml, page.bytes, {
        deadline: inTime(),
        signal: stop.signal,
        read: readDrawnGlyphs,
      }),
    ).rejects.toBeInstanceOf(AttemptAbortedError);
  });
});

describe("a small crafted page does not hold the worker", () => {
  // That the work grows no faster than the page: src/tests/hostile/parse-cost.
  const HIGH = 100_000;
  /** Lines of pieces that touch, each piece in a box so much too high. */
  const joined = (lines: number, pieces: number, high = 0) => {
    const at = Array.from({ length: lines * pieces }, (_, i) => ({
      x: 5 * (i % pieces),
      y: 12 * Math.floor(i / pieces),
    }));
    const glyphs = at.map(({ x, y }): DrawnGlyph => ({
      object: y,
      x,
      end: x + 5,
      y: 10 + y,
      size: 10,
      text: "ক",
      shape: "ক",
      font: "f",
    }));
    const boxes = at.map(
      ({ x, y }) =>
        `<word xMin="${x}" yMin="${y - high}" xMax="${x + 5}" yMax="${12 + y + high}">ক</word>`,
    );
    const page = `<page><line>${boxes.join("")}</line></page>`;
    return textsOf(joinPage(page, atOnce(stretchSteps(glyphs))).part);
  };

  it("a word has at most so many pieces", () => {
    expect(joined(1, MOST_PARTS)).toEqual(["ক".repeat(MOST_PARTS)]);
    expect(joined(1, MOST_PARTS + 1)).toEqual(["ক".repeat(MOST_PARTS), "ক"]);
  });

  it("the words after so many looks keep poppler's pieces", () => {
    // CONTROL: with boxes of their own height all of them are joined.
    expect(new Set(joined(2_000, 2))).toEqual(new Set(["কক"]));
    const tall = joined(2_000, 2, HIGH);
    expect(tall.at(-1)).toBe("ক");
    expect(tall.join("").length).toBe(4_000);
  });
});

describe("the text of `-layout`", () => {
  const joined = async (page: CutWordsPage) =>
    atOnce(joinLayoutPages(page.layout, (await whole(page)).pages));
  const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean);
  it.each(TYPED.map((p) => p.name))("%s: whole there too", async (name) => {
    const page = cutWordsPage(name);
    const typed = typedWords(page.typed!);
    const after = await joined(page);
    const missing = missingFrom(typed, wordsIn(after));
    expect(missing.length, missing.join(" ")).toBeLessThanOrEqual(
      STILL_CUT_IN_LAYOUT[name] ?? 0,
    );
    expect(missingFrom(typed, wordsIn(page.layout)).length).toBeGreaterThan(
      missing.length + 2,
    );
    expect(lettersOf([after])).toBe(lettersOf([page.layout]));
    expect(mayBeCutInLayout(page.layout)).toBe(true);
  });

  it("no column moves: what starts after a wide gap starts where it did", async () => {
    const page = cutWordsPage("excel-sheet");
    const starts = (text: string) =>
      text
        .split("\n")
        .map((line) =>
          [...line.matchAll(/(?<=\s{2})\S/gu)].map((m) => m.index),
        );
    const after = await joined(page);
    expect(after).not.toBe(page.layout);
    expect(starts(after)).toEqual(starts(page.layout));
  });

  const beside = (key: string, before?: string, after?: string) => ({
    key: [...key].sort().join(""),
    before,
    after,
  });
  const word = (text: string, before?: string, after?: string) => ({
    ...beside(text, before, after),
    text,
    parts: 2,
  });

  it("two cells with the letters of a word joined elsewhere stay two", () => {
    const text = "নতু ন বই\nখাতা নতু ন কলম\n";
    const joins = {
      joined: [word("নতুন", undefined, "বই")],
      apart: [beside("নতুন", "খাতা", "কলম")],
    };
    expect(joinLayoutPage(text, joins)).toBe("নতুন বই\nখাতা নতু ন কলম\n");
    // The order they are printed in is not what tells them apart.
    expect(joinLayoutPage("খাতা নতু ন কলম\nনতু ন বই\n", joins)).toBe(
      "খাতা নতু ন কলম\nনতুন বই\n",
    );
  });

  it("two cells are not taken for a word that is printed otherwise", () => {
    // The word itself is in two lines here; the cells begin their line, as it
    // does, and end otherwise.
    const text = "নতু ন কলম\nনতু\n   ন বই\n";
    const joins = {
      joined: [word("নতুন", undefined, "বই")],
      apart: [beside("নতুন", undefined, "কলম")],
    };
    expect(joinLayoutPage(text, joins)).toBe(text);
    // CONTROL: with nothing known of the cells they would be.
    expect(joinLayoutPage(text, { ...joins, apart: [] })).not.toBe(text);
  });

  it("a word none of whose neighbours is there is not joined", () => {
    const joins = { joined: [word("নতুন", "আমার", "বই")], apart: [] };
    expect(joinLayoutPage("আমার নতু ন বই", joins)).toBe("আমার নতুন বই");
    expect(joinLayoutPage("আমার নতু ন কলম", joins)).toBe("আমার নতুন কলম");
    expect(joinLayoutPage("তোমার নতু ন কলম", joins)).toBe("তোমার নতু ন কলম");
  });

  it("two pieces more than one space apart are two cells", () => {
    const joins = { joined: [word("নতুন", "আমার", "বই")], apart: [] };
    expect(joinLayoutPage("আমার নতু  ন বই", joins)).toBe("আমার নতু  ন বই");
  });

  it("a line that reads from the right is left as it is", () => {
    const joins = { joined: [word("নতুন", "আমার", "বই")], apart: [] };
    const text = "আমার নতু ন বই مرحبا";
    expect(joinLayoutPage(text, joins)).toBe(text);
  });
});

/** A PDF of one page with this for its text, in Helvetica at one point. */
async function textPdf(shows: string): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const page = doc.addPage([600, 800]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const name = page.node.newFontDictionary("F", font.ref);
  page.node.addContentStream(
    doc.context.register(
      doc.context.flateStream(
        `BT /${name.decodeText()} 1 Tf 0 790 Td ${shows} ET`,
      ),
    ),
  );
  return doc.save();
}
