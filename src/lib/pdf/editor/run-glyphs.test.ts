// @native-canvas
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderPdfPages } from "@/tests/pdf-render";
import { useNodeFontSource } from "@/tests/unicode-fonts";
import { exportEditedPdf, readExportFrames } from "../editor-export";
import { extractPdfTextItems, type PdfTextReader } from "../text";
import { PDFDocument, PDFName } from "pdf-lib";
import { loadPdf } from "../engine";
import { loadPdfLib } from "../pdf-lib";
import {
  allGlyphs,
  analyzePage,
  glyphsInRun,
  type StreamAnalysis,
} from "./page-content";
import { openRunStyles } from "./run-styles";
import { placeRuns, textEditFromRun, type TextRun } from "./runs";

/**
 * Which glyphs of the page a run is, and where its new words are drawn.
 *
 * Two defects of 2026-12-24, both in files Word made. A Bengali line kept its
 * end beside the new words, because pdf.js's width for it is a third short. And
 * a line made longer twice was drawn from the middle of the page the second
 * time: the first glyph in the FILE was taken for the first of the line.
 */

const legacy = (() =>
  import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfTextReader;
const fixture = (name: string) =>
  new Uint8Array(readFileSync(`src/tests/fixtures/${name}.pdf`));

let restore: () => void;
beforeAll(() => {
  restore = useNodeFontSource();
});
afterAll(() => restore());

async function runsOf(bytes: Uint8Array): Promise<TextRun[]> {
  const { pages } = await extractPdfTextItems(bytes, legacy);
  const items = pages[0]!.drawn.map((item) => ({
    str: String(item.str ?? ""),
    transform: item.transform as number[],
    width: item.width as number,
  }));
  return placeRuns(0, items, (await readExportFrames(bytes))[0]!);
}

async function change(
  bytes: Uint8Array,
  find: string,
  to: (line: string) => string,
) {
  const run = (await runsOf(bytes)).find((r) => r.str.includes(find))!;
  expect(run, find).toBeDefined();
  const style = (await openRunStyles(bytes)).style(0, run);
  const edit = textEditFromRun("e", run, style, to(run.str));
  return { run, edit, bytes: (await exportEditedPdf(bytes, [edit])).bytes };
}

/** The first and last column with ink, in points. */
async function ink(bytes: Uint8Array, width: number) {
  const page = (await renderPdfPages(bytes, width * 3))[0]!;
  let first = Infinity;
  let last = -Infinity;
  for (let i = 0; i < page.data.length; i += 4)
    if (page.data[i]! < 160) {
      const x = (i / 4) % page.width;
      first = Math.min(first, x / 3);
      last = Math.max(last, x / 3);
    }
  return { first, last };
}

describe("a Bengali line from Word", () => {
  it.each(["আমি শিক্ষা", "মূল্য শ্রী"])(
    "%s: every glyph of it is taken out, and covered in the preview",
    async (words) => {
      const bytes = fixture("bengali-lines/word");
      const whole = await ink(bytes, 300);
      const { run, edit, bytes: out } = await change(bytes, words, () => "");
      const left = (await runsOf(out)).map((r) => r.str);
      expect(left.join("")).toBe(
        words.startsWith("আ") ? "মূল্য শ্রী" : "আমি শিক্ষা",
      );
      const rest = await ink(out, 300);
      if (words.startsWith("আ")) {
        expect(rest.first).toBeGreaterThan(135);
        expect(edit.x).toBeLessThan(whole.first + 1);
        expect(edit.x + edit.width).toBeGreaterThan(130);
      } else {
        expect(rest.last).toBeLessThan(136);
        expect(edit.x + edit.width).toBeGreaterThan(whole.last - 1);
      }
      // What names the run is still what pdf.js said.
      expect(edit.run.width).toBe(run.width);
    },
    30_000,
  );
});

/**
 * pdf.js ends a piece of text at BDC, BMC, EMC, Do, a font from `gs` and
 * another font. Until 2026-12-24 a letter that holds a mark was counted with
 * the piece before it even so: in a file from Chrome, a change to one word also
 * took the first letter of the next, and said nothing.
 */
describe("the glyphs of a run are the letters of its text", () => {
  // The names of the glyphs and pdf.js's text, order and spaces aside. So is
  // U+0000, a shape with no name: a vowel sign that hangs under the letter
  // before it can be text of its own, and is still that letter's.
  const letters = (s: string) =>
    [...s.normalize("NFKC").replace(/[\s\p{Cf}\u0000]/gu, "")].sort().join("");
  const named = (page: StreamAnalysis, run: TextRun) =>
    glyphsInRun(page, run)
      .map(({ show, index }) => show.glyphs[index]!.unicode)
      .join("");
  /** The whole page's, in the order drawn. */
  const pageLetters = (page: StreamAnalysis) =>
    [...allGlyphs(page)]
      .map(({ show, index }) => show.glyphs[index]!.unicode)
      .join("");
  const read = async (bytes: Uint8Array) =>
    analyzePage(await loadPdfLib(), (await loadPdf(bytes)).getPage(0));

  it.each([
    ["bengali-lines/chrome", 5],
    ["bengali-lines/chrome-words", 7],
    ["bengali-lines/word", 2],
    ["bangla-text/chromium-noto-bengali", 30],
    ["bangla-text/translate-job-bn", 60],
    // pdf.js counts no width before the first letter that has one.
    ["indic-lines/word-telugu", 15],
    ["indic-lines/word-sinhala", 4],
    // Its made bold has a letter in one font and its accent in the next.
    ["chrome-lines/latin", 3],
  ])("%s", async (name, atLeast) => {
    const bytes = fixture(name);
    const page = await read(bytes);
    const runs = await runsOf(bytes);
    expect(runs.length).toBeGreaterThanOrEqual(atLeast);
    const other = runs.flatMap((run) => {
      const has = named(page, run);
      return letters(has) === letters(run.str) ? [] : [[run.str, has]];
    });
    expect(other).toEqual([]);
  });

  it.each([
    ["chrome-lines/latin", "x\u0302"],
    ["bangla-text/translate-job-bn", "নু"],
    ["bengali-lines/chrome-words", "ড়া"],
    ["bengali-lines/chrome-words", "কৃ"],
  ])("%s: taking out %s leaves every other letter", async (name, word) => {
    const bytes = fixture(name);
    const all = pageLetters(await read(bytes));
    const { bytes: out } = await change(bytes, word, () => "");
    const left = pageLetters(await read(out));
    expect(left).not.toBe(all);
    expect(left).toHaveLength(all.length - word.length);
    const at = [...all].findIndex((ch, i) => ch !== [...left][i]);
    expect(all.slice(0, at) + all.slice(at + word.length)).toBe(left);
  });

  /** A run of "a", then `between`, then "b", which is named for a mark. */
  async function twoLetters(between: string) {
    const doc = await PDFDocument.create();
    const { context } = doc;
    const toUnicode = context.register(
      context.stream(
        "/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n" +
          "1 begincodespacerange <00> <FF> endcodespacerange\n" +
          "2 beginbfchar <61> <0995> <62> <09B809CD> endbfchar\n" +
          "endcmap end end",
      ),
    );
    const font = (BaseFont: string) =>
      context.register(
        context.obj({
          Type: "Font",
          Subtype: "Type1",
          BaseFont,
          Encoding: "WinAnsiEncoding",
          ToUnicode: toUnicode,
        }),
      );
    const F = font("Helvetica");
    const page = doc.addPage([300, 100]);
    const X = context.register(
      context.stream("", {
        Type: "XObject",
        Subtype: "Form",
        BBox: [0, 0, 1, 1],
      }),
    );
    page.node.set(
      PDFName.of("Resources"),
      context.obj({
        // H is another font of the same name, and pdf.js reads on through it.
        Font: { F, G: font("Courier"), H: font("Helvetica") },
        ExtGState: { S: { Font: [F, 20] }, W: { LW: 1 } },
        XObject: { X },
      }),
    );
    page.node.set(
      PDFName.of("Contents"),
      context.register(
        context.stream(`BT /F 20 Tf 40 50 Td (a) Tj ${between} (b) Tj ET`),
      ),
    );
    const bytes = await doc.save();
    const [run, ...rest] = await runsOf(bytes);
    // A run of no width is not offered, so "b" is in the first or in none.
    expect(rest).toEqual([]);
    return { text: run!.str, glyphs: named(await read(bytes), run!) };
  }

  it.each([
    "/S BMC",
    "/S <</MCID 0>> BDC",
    "EMC",
    "/X Do",
    "/S gs",
    "/G 20 Tf",
    "/F 21 Tf",
  ])("a mark after %s is not of the run before", async (between) => {
    expect(await twoLetters(between)).toEqual({ text: "ক", glyphs: "ক" });
  });

  it.each([
    "",
    "/W gs",
    "/F 20 Tf",
    "/H 20 Tf",
    "0 Tc",
    "/G 20 Tf /F 20 Tf",
    "ET BT 90 50 Td",
  ])("a mark after %j is of the run before", async (between) => {
    expect(await twoLetters(between)).toEqual({ text: "কস্", glyphs: "কস্" });
  });
});

/** One page with `content`, in Times, Times italic and a font of `named`. */
async function drawn(content: string, named: Record<string, string> = {}) {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const hex = (n: number) => n.toString(16).padStart(4, "0");
  const table = Object.entries(named).map(
    ([code, text]) =>
      `<${hex(code.charCodeAt(0)).slice(2)}> <${[...text].map((ch) => hex(ch.charCodeAt(0))).join("")}>`,
  );
  const ToUnicode = context.register(
    context.stream(
      "/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n" +
        "1 begincodespacerange <00> <FF> endcodespacerange\n" +
        `${table.length} beginbfchar ${table.join(" ")} endbfchar\n` +
        "endcmap end end",
    ),
  );
  const font = (BaseFont: string, more = {}) =>
    context.register(
      context.obj({
        Type: "Font",
        Subtype: "Type1",
        BaseFont,
        Encoding: "WinAnsiEncoding",
        ...more,
      }),
    );
  // Capitals are letters half an em wide, small letters marks of no width.
  const Widths = [...Array(58).keys()].map((i) => (i < 32 ? 500 : 0));
  const page = doc.addPage([400, 100]);
  page.node.set(
    PDFName.of("Resources"),
    context.obj({
      Font: {
        R: font("Times-Roman"),
        H: font("Helvetica"),
        I: font("Times-Italic"),
        N: font("Named", { ToUnicode, FirstChar: 65, LastChar: 122, Widths }),
      },
    }),
  );
  page.node.set(
    PDFName.of("Contents"),
    context.register(context.stream(content)),
  );
  return doc.save();
}

/** What is drawn on the page, glyph by glyph, spaces aside. */
async function glyphsOn(bytes: Uint8Array) {
  const page = analyzePage(
    await loadPdfLib(),
    (await loadPdf(bytes)).getPage(0),
  );
  return [...allGlyphs(page)]
    .map(({ show, index }) => show.glyphs[index]!.unicode)
    .filter((name) => name.trim());
}

describe("a changed word and what stands beside it", () => {
  it.each([
    ["Titanic", "Avatar", "The film 's budget|Avatar"],
    ["The film", "A film", "Titanic's budget|A film"],
    ["'s budget", "", "The film Titanic|"],
  ])("%s -> %j leaves the other pieces whole", async (word, to, expected) => {
    const bytes = await drawn(
      "BT /R 16 Tf 40 50 Td (The film ) Tj /I 16 Tf (Titanic) Tj " +
        "/R 16 Tf ('s budget) Tj ET",
    );
    const { bytes: out } = await change(bytes, word, () => to);
    expect((await glyphsOn(out)).join("")).toBe(expected.replace(/[\s|]/g, ""));
  });

  it("a font the page does not have ends no piece of Helvetica", async () => {
    // pdf.js draws it as Helvetica and reads all three as one.
    const bytes = await drawn(
      "BT /H 16 Tf 40 50 Td (Hello) Tj /Zz 16 Tf (World) Tj " +
        "/H 16 Tf (Again) Tj /R 16 Tf (Times) Tj ET",
    );
    const { run, bytes: out } = await change(bytes, "Hello", () => "");
    expect(run.str).toBe("HelloWorldAgain");
    expect((await glyphsOn(out)).join("")).toBe("Times");
  });

  it("a word drawn twice to make it bold goes both times", async () => {
    const twice = [40, 40.4].map(
      (x) => `/P BMC BT /R 16 Tf ${x} 50 Td (Total) Tj ET EMC`,
    );
    const bytes = await drawn(twice.join(" "));
    const { bytes: out } = await change(bytes, "Total", () => "");
    expect(await glyphsOn(out)).toEqual([]);
  });
});

/**
 * Chrome draws the points of a Hebrew letter before it, each in a piece of its
 * own, where they stand on the page. pdf.js gives them as text of no width,
 * which is not offered, so until 2026-12-24 no change could take them away.
 */
describe("a mark that is an item by itself", () => {
  const hebrew = { A: "\u05d0", B: "\u05d1", a: "\u05b8", b: "\u05b0" };
  // Two marks at 39.5 and 47 on the letter from 40 to 50, one at 55 on the next.
  const points =
    "BT /N 20 Tf /P BMC 39.5 50 Td (a) Tj EMC /P BMC 7.5 0 Td (b) Tj EMC " +
    "/P BMC -7 0 Td (A) Tj EMC /P BMC 15 0 Td (a) Tj EMC " +
    "/P BMC -5 0 Td (B) Tj EMC ET";

  it.each([
    [hebrew.A, [hebrew.a, hebrew.B]],
    [hebrew.B, [hebrew.a, hebrew.b, hebrew.A]],
  ])("goes with the letter it is drawn on: %s", async (letter, left) => {
    const { bytes: out } = await change(
      await drawn(points, hebrew),
      letter,
      () => "",
    );
    expect(await glyphsOn(out)).toEqual(left);
  });

  it("is on the letter before it in a script that runs to the right", async () => {
    const latin = { A: "x", B: "y", a: "\u0302" };
    // The accent is drawn from where its letter ends and the next begins.
    const bytes = await drawn(
      "BT /N 20 Tf 40 50 Td (A) Tj /P BMC (a) Tj EMC (B) Tj ET",
      latin,
    );
    const x = await change(bytes, "x", () => "");
    expect(await glyphsOn(x.bytes)).toEqual(["y"]);
    const y = await change(bytes, "y", () => "");
    expect(await glyphsOn(y.bytes)).toEqual(["x", "\u0302"]);
  });

  it("a letter in one piece with its mark leaves the next letter alone", async () => {
    // The letter begins where the one before ended, so pdf.js takes it into
    // the piece of its mark. That piece begins at the mark, 4 points on, and
    // so ends 4 points into the next letter.
    const bytes = await drawn(
      "BT /N 20 Tf 40 50 Td (A) Tj /P BMC 14 0 Td (a) Tj -4 0 Td (B) Tj EMC " +
        "/P BMC 10 0 Td (A) Tj EMC ET",
      hebrew,
    );
    const { run, bytes: out } = await change(bytes, hebrew.B, () => "");
    expect(run.transform[4]).toBe(54);
    expect(await glyphsOn(out)).toEqual([hebrew.A, hebrew.A]);
  });

  it("does not move the new word away from where the old one began", async () => {
    const bytes = await drawn(points, hebrew);
    const { bytes: out } = await change(bytes, hebrew.A, () => "ab");
    const [run] = (await runsOf(out)).filter((r) => r.str.includes("ab"));
    expect(run!.transform[4]).toBeCloseTo(40, 2);
  });
});

/**
 * pdf.js moves its pen by a number of `TJ` together with the glyph before it.
 * Word writes such numbers for its letter spacing, and until 2026-12-24 each
 * soft hyphen in a line moved the place of its last letters a little more,
 * until they were not of the line and stayed when it was deleted.
 */
describe("the numbers between the letters of a line", () => {
  it.each([
    ["after a soft hyphen", "[(AB) (Z) -400 (CD) (Z) -400 (E)]"],
    ["before the first letter", "8 Tc [-100 (A)]"],
  ])("%s: the whole line is taken out", async (_, line) => {
    const named = { A: "a", B: "b", C: "c", D: "d", E: "e", Z: "\u00ad" };
    const bytes = await drawn(`BT /N 20 Tf 40 50 Td ${line} TJ ET`, named);
    const runs = await runsOf(bytes);
    expect(runs).toHaveLength(1);
    const { bytes: out } = await change(bytes, runs[0]!.str, () => "");
    expect(await glyphsOn(out)).toEqual([]);
  });
});

describe("a line changed again after it grew", () => {
  it("is drawn from its start, in the same size and font", async () => {
    const bytes = fixture("word-export/cambria-left-tagged");
    // Word draws a space at the end of the line. It stays where it is, and
    // the longer line covers it.
    const once = await change(bytes, "garden", (s) => `${s.trim()} or so`);
    const line = (await runsOf(once.bytes)).find((r) =>
      r.str.includes("or so"),
    )!;
    expect(line.transform[4]).toBeCloseTo(once.run.transform[4], 1);

    const twice = await change(once.bytes, "or so", (s) =>
      s.replace("or so", "or later"),
    );
    const again = (await runsOf(twice.bytes)).find((r) =>
      r.str.includes("or later"),
    )!;
    expect(again.str).toBe(line.str.replace("or so", "or later"));
    expect(again.transform[4]).toBeCloseTo(once.run.transform[4], 1);
    expect(again.transform[5]).toBeCloseTo(once.run.transform[5], 1);
    expect(again.size).toBeCloseTo(once.run.size, 2);
  });

  it("is described by its words, not by the old space under them", async () => {
    // "Z" is not in the file's font, so the line is written in another.
    const bytes = fixture("word-export/cambria-left-tagged");
    const once = await change(bytes, "garden", (s) => `${s.trim()} or Z`);
    const line = (await runsOf(once.bytes)).find((r) => r.str.endsWith("Z"))!;
    const style = (await openRunStyles(once.bytes)).style(0, line);
    expect(once.edit.fontName).toContain("Cambria");
    expect(style.fontName).not.toContain("Cambria");
  });
});
