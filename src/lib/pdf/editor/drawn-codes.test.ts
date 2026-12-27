// @native-canvas
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import { awaitPdfjsDocument } from "@/lib/pdf/pdfjs";
import { PDFJS_DOCUMENT_DEFAULTS } from "@/lib/pdf/wasm-assets";
import { useNodeFontSource } from "@/tests/unicode-fonts";
import { exportEditedPdf, readExportFrames } from "../editor-export";
import { openRunStyles } from "./run-styles";
import {
  ownFontCovers,
  placeRuns,
  textEditFromRun,
  type RunStyle,
  type TextRun,
} from "./runs";

/**
 * Edit text writes a character with the code the page DRAWS it with.
 *
 * A font's table may give one character to several codes. Microsoft Word's
 * does so in every file measured on 2026-12-23: its /ToUnicode maps code 0
 * (the "no such letter" shape) and the space it draws (code 4 in these
 * files) both to U+0020. Taking the table's first code made Edit text
 * believe the page's font had no space, so every changed line of a Word file
 * was written in Helvetica or Times.
 *
 * The saved file is read back with pdf.js's own operator list: the font it
 * loads, the code of every glyph and the width it advances by.
 */

const WORD = "src/tests/fixtures/word-export";

interface Drawn {
  font: string;
  code: number;
  char: string;
  /** Advance, in thousandths of the font size. */
  width: number;
}
interface Line {
  str: string;
  x: number;
  y: number;
  width: number;
  size: number;
}
interface Read {
  glyphs: Drawn[];
  lines: Line[];
  runs: TextRun[];
}

async function read(bytes: Uint8Array): Promise<Read> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const require = createRequire(join(process.cwd(), "package.json"));
  const dir = dirname(require.resolve("pdfjs-dist/package.json"))
    .split("\\")
    .join("/");
  const task = pdfjs.getDocument({
    ...PDFJS_DOCUMENT_DEFAULTS,
    wasmUrl: `${dir}/wasm/`,
    cMapUrl: `${dir}/cmaps/`,
    data: bytes.slice(),
    useWorkerFetch: false,
    disableFontFace: true,
  });
  try {
    const doc = await awaitPdfjsDocument(task);
    const page = await doc.getPage(1);
    const content = await page.getTextContent();
    const items = content.items.flatMap((i) =>
      "str" in i
        ? [{ str: i.str, transform: i.transform as number[], width: i.width }]
        : [],
    );
    const ops = await page.getOperatorList();
    const glyphs: Drawn[] = [];
    let font = "";
    ops.fnArray.forEach((fn, i) => {
      const args = ops.argsArray[i] as unknown[];
      if (fn === pdfjs.OPS.setFont) {
        const loaded = page.commonObjs.get(args[0] as string) as {
          name: string;
        };
        font = loaded.name;
      }
      if (fn !== pdfjs.OPS.showText) return;
      for (const g of args[0] as unknown[]) {
        if (typeof g !== "object" || g === null) continue;
        const glyph = g as {
          originalCharCode: number;
          unicode: string;
          width: number;
        };
        glyphs.push({
          font,
          code: glyph.originalCharCode,
          char: glyph.unicode,
          width: glyph.width,
        });
      }
    });
    return {
      glyphs,
      lines: items
        .filter((i) => i.str.trim())
        .map((i) => ({
          str: i.str,
          x: i.transform[4]!,
          y: i.transform[5]!,
          width: i.width,
          size: Math.hypot(i.transform[2]!, i.transform[3]!),
        })),
      runs: placeRuns(0, items, (await readExportFrames(bytes))[0]!),
    };
  } finally {
    await task.destroy();
  }
}

async function edit(
  bytes: Uint8Array,
  from: Read,
  match: string,
  change: (line: string) => string,
): Promise<{
  style: RunStyle;
  text: string;
  font: string;
  after: Read;
}> {
  const run = from.runs.find((r) => r.str.includes(match));
  if (!run) throw new Error(`no line has “${match}”`);
  const style = (await openRunStyles(bytes)).style(0, run);
  const text = change(run.str);
  const out = await exportEditedPdf(bytes, [
    textEditFromRun("e", run, style, text),
  ]);
  return {
    style,
    text,
    font: out.retext[0]!.font,
    after: await read(out.bytes),
  };
}

const key = (g: Drawn) => `${g.font} ${JSON.stringify(g.char)} ${g.code}`;

describe("a changed line of a Word file keeps the page's font", () => {
  const files = readdirSync(WORD)
    .filter((f) => f.endsWith(".pdf"))
    .sort();

  it("the four fonts are here, left and justified, tagged and not", () => {
    expect(files).toEqual([
      "aptos-left.pdf",
      "calibri-justified.pdf",
      "cambria-left-tagged.pdf",
      "times-justified-tagged.pdf",
    ]);
  });

  it.each(files)("%s", async (file) => {
    const bytes = new Uint8Array(readFileSync(join(WORD, file)));
    const before = await read(bytes);
    // The trap is in the file: two codes of the page's font are a space.
    const spaces = before.glyphs.filter((g) => g.char === " ");
    const own = before.glyphs[0]!.font;
    expect(spaces.filter((g) => g.font === own).length).toBeGreaterThan(30);
    expect(spaces.every((g) => g.code !== 0)).toBe(true);

    // One word out, and one word made of letters the page draws put in.
    const done = await edit(bytes, before, "garden committee", (line) =>
      line.replace("garden committee", "garden gate team"),
    );
    expect(done.style.ownChars).toContain(" ");
    expect(done.font).toBe("own");

    // The new line is drawn last. Every glyph of it is one the page already
    // drew: same font, same code, same advance.
    const drawn = done.after.glyphs.slice(-[...done.text].length);
    expect(drawn.map((g) => g.char).join("")).toBe(done.text);
    const known = new Map(before.glyphs.map((g) => [key(g), g.width]));
    for (const g of drawn) expect(known.get(key(g)), key(g)).toBe(g.width);

    // So the line is as wide as those glyphs, and starts where it did.
    const was = before.lines.find((l) => l.str.includes("garden committee"))!;
    const line = done.after.lines.find((l) => l.str === done.text)!;
    expect(line, done.after.lines.map((l) => l.str).join(" | ")).toBeTruthy();
    const wide =
      (drawn.reduce((sum, g) => sum + g.width, 0) / 1000) * line.size;
    expect(Math.abs(line.width - wide)).toBeLessThan(0.05);
    expect(Math.abs(line.x - was.x)).toBeLessThan(0.01);
    expect(Math.abs(line.y - was.y)).toBeLessThan(0.01);

    // The other lines are as they were.
    const rest = (r: Read, not: string) => r.lines.filter((l) => l.str !== not);
    expect(rest(done.after, done.text)).toEqual(rest(before, was.str));
  });

  it("control: a letter the page never draws is still substituted", async () => {
    const bytes = new Uint8Array(readFileSync(join(WORD, "aptos-left.pdf")));
    const done = await edit(bytes, await read(bytes), "garden", (line) =>
      line.replace("garden", "9 garden"),
    );
    expect(done.style.ownChars).not.toContain("9");
    expect(done.font).toBe("Helvetica");
  });
});

/**
 * A page in a hand-made font whose table gives several codes to one
 * character. Codes 1, 2 and 3 are all `one` and have one width, unless
 * `widths` says otherwise; 4 is "b".
 */
async function twins(
  content: string,
  { widths = [500, 500, 500], one = "a" } = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const ctx = doc.context;
  const box = (w: number) =>
    ctx.register(
      ctx.stream(`${w} 0 0 0 ${w - 50} 700 d1 0 0 ${w - 50} 700 re f`),
    );
  const a = one.charCodeAt(0).toString(16).padStart(4, "0");
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
/CMapName /X def /CMapType 2 def
1 begincodespacerange <00> <FF> endcodespacerange
4 beginbfchar <01> <${a}> <02> <${a}> <03> <${a}> <04> <0062> endbfchar
endcmap end end`;
  const font = ctx.register(
    ctx.obj({
      Type: "Font",
      Subtype: "Type3",
      Name: "Twins",
      FontBBox: [0, 0, 1000, 700],
      FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
      CharProcs: {
        g1: box(widths[0]!),
        g2: box(widths[1]!),
        g3: box(widths[2]!),
        g4: box(600),
      },
      Encoding: {
        Type: "Encoding",
        Differences: [1, "g1", "g2", "g3", "g4"].map((v) =>
          typeof v === "number" ? v : PDFName.of(v),
        ),
      },
      FirstChar: 1,
      LastChar: 4,
      Widths: [...widths, 600],
      Resources: {},
      ToUnicode: ctx.register(ctx.stream(cmap)),
    }),
  );
  const name = page.node.newFontDictionary("F1", font);
  page.node.set(
    PDFName.of("Contents"),
    ctx.register(ctx.stream(content.replaceAll("/F1", name.toString()))),
  );
  return doc.save();
}

const at = (y: number, hex: string) =>
  `BT /F1 20 Tf 72 ${y} Td <${hex}> Tj ET\n`;

async function codesWritten(
  content: string,
  match: string,
  text: string,
): Promise<number[]> {
  const bytes = await twins(content);
  const done = await edit(bytes, await read(bytes), match, () => text);
  expect(done.font).toBe("own");
  return done.after.glyphs.slice(-text.length).map((g) => g.code);
}

describe("two drawn codes for one character", () => {
  it("takes the one the edited line draws, though the page draws another more", async () => {
    // The table's first code for "a" is 1, and line two is full of it.
    const content = at(700, "020404") + at(600, "01010101");
    expect(await codesWritten(content, "abb", "aab")).toEqual([2, 2, 4]);
  });

  it("takes the one the line draws most when the line draws both", async () => {
    const content = at(700, "010303") + at(600, "010101");
    expect(await codesWritten(content, "aaa", "aa")).toEqual([3, 3]);
  });

  it("takes the one the page draws most when the line has none", async () => {
    const content = at(700, "0404") + at(600, "010303");
    expect(await codesWritten(content, "bb", "ab")).toEqual([3, 4]);
  });

  it("takes the one drawn first when they are drawn equally", async () => {
    const content = at(700, "0404") + at(600, "0201");
    expect(await codesWritten(content, "bb", "ab")).toEqual([2, 4]);
  });

  it("does not count a code drawn only as invisible text", async () => {
    const content =
      at(700, "0404") +
      at(600, "01") +
      `BT /F1 20 Tf 3 Tr 72 500 Td <030303> Tj ET\n`;
    expect(await codesWritten(content, "bb", "ab")).toEqual([1, 4]);
  });

  /**
   * A copy made by Ghostscript calls the "fi" and "ffi" shapes "o", so the
   * page draws three codes for "o" and only one of them is an o. "of" was
   * written with a ligature in it (seen 2026-12-23).
   */
  it("offers neither when their widths differ: they are two shapes", async () => {
    const bytes = await twins(at(700, "010404") + at(600, "03030304"), {
      widths: [527, 799, 535],
    });
    const done = await edit(bytes, await read(bytes), "abb", () => "ba");
    expect(done.style.ownChars).toBe("b");
    expect(done.font).toBe("Helvetica");
  });

  it("but keeps the space the lines draw, beside a shape mislabelled one", async () => {
    // Word leaves this in a Bengali file, and English lines share its font.
    const bytes = await twins(at(700, "0401040104") + at(600, "0402"), {
      widths: [250, 400, 400],
      one: " ",
    });
    const done = await edit(bytes, await read(bytes), "b b b", () => "bb b");
    expect(done.font).toBe("own");
    expect(done.after.glyphs.slice(-4).map((g) => g.code)).toEqual([
      4, 4, 1, 4,
    ]);
  });
});

/**
 * A complete two-byte font: not marked as a subset, so a character the page
 * does not draw is written from the font's table. Code 0 is a space there
 * too, and it must not be the code taken.
 */
async function complete(
  content: string,
  [first, second] = ["a", "b"],
): Promise<Uint8Array> {
  const hex = (ch: string) => ch.charCodeAt(0).toString(16).padStart(4, "0");
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const ctx = doc.context;
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
/CMapName /X def /CMapType 2 def
1 begincodespacerange <0000> <FFFF> endcodespacerange
4 beginbfchar <0000> <0020> <0003> <0020> <0004> <${hex(first!)}> <0005> <${hex(second!)}> endbfchar
endcmap end end`;
  const font = ctx.register(
    ctx.obj({
      Type: "Font",
      Subtype: "Type0",
      BaseFont: "Helvetica",
      Encoding: "Identity-H",
      DescendantFonts: [
        ctx.obj({
          Type: "Font",
          Subtype: "CIDFontType2",
          BaseFont: "Helvetica",
          CIDSystemInfo: ctx.obj({
            Registry: PDFString.of("Adobe"),
            Ordering: PDFString.of("Identity"),
            Supplement: 0,
          }),
          FontDescriptor: ctx.obj({
            Type: "FontDescriptor",
            FontName: "Helvetica",
            Flags: 32,
            FontBBox: [0, -200, 1000, 800],
            ItalicAngle: 0,
            Ascent: 800,
            Descent: -200,
            CapHeight: 700,
            StemV: 80,
          }),
          DW: 600,
          W: [0, [750, 600, 600, 250]],
        }),
      ],
      ToUnicode: ctx.register(ctx.stream(cmap)),
    }),
  );
  const name = page.node.newFontDictionary("F1", font);
  page.node.set(
    PDFName.of("Contents"),
    ctx.register(ctx.stream(content.replaceAll("/F1", name.toString()))),
  );
  return doc.save();
}

describe("a character the page does not draw, in a complete font", () => {
  it("comes from the table, never as code 0", async () => {
    const bytes = await complete(at(700, "00040005"));
    const done = await edit(bytes, await read(bytes), "ab", () => "a b");
    expect(ownFontCovers(done.style.ownChars, "a b")).toBe(true);
    expect(done.font).toBe("own");
    expect(done.after.glyphs.slice(-3).map((g) => g.code)).toEqual([4, 3, 5]);
  });
});

/**
 * Covering every letter is not enough where letters join, stack or run right
 * to left. On 2026-12-23 the first version of this fix wrote such lines in
 * the page's own font: Bengali and Thai with wrong letters, Hebrew and Arabic
 * back to front, all four under the note "Own font", and the text read back
 * from the file was right. Seen on PDFs made with desktop Word.
 *
 * The page draws both letters and a space, so nothing is missing from the
 * font: only the script decides. (Letters without a sign: since 2026-12-27 a
 * line with a vowel sign after a space is not offered at all, see
 * shaped-runs.test.ts.)
 */
describe("a line whose letters join, stack or run right to left", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = useNodeFontSource();
  });
  afterEach(() => restore());

  const swap = async (letters: readonly [string, string]) => {
    const bytes = await complete(at(700, "0004000300050004"), [...letters]);
    const from = await read(bytes);
    const run = from.runs[0]!;
    const style = (await openRunStyles(bytes)).style(0, run);
    const text = `${letters[1]} ${letters[0]}`;
    return {
      style,
      text,
      save: () =>
        exportEditedPdf(bytes, [textEditFromRun("e", run, style, text)]),
    };
  };

  it.each([
    ["Bengali", "ক", "ম"],
    ["Devanagari", "क", "म"],
  ] as const)("%s is drawn in Noto", async (_, a, b) => {
    const { style, text, save } = await swap([a, b]);
    expect(ownFontCovers(style.ownChars, text)).toBe(false);
    expect((await save()).retext[0]!.font).toBe("Noto Sans");
  });

  it.each([
    ["Hebrew", "ה", "ל"],
    ["Arabic", "ا", "ل"],
    ["Tamil", "க", "ம"],
    ["Thai", "ท", "ี"],
  ] as const)("%s is refused, and no file is made", async (name, a, b) => {
    const { style, text, save } = await swap([a, b]);
    expect(ownFontCovers(style.ownChars, text)).toBe(false);
    await expect(save()).rejects.toThrow(`${name} is not supported`);
  });

  it.each([
    ["Latin", "x", "\u0301"],
    ["Cyrillic", "м", "ы"],
    ["Greek", "τ", "ο"],
    ["Georgian", "დ", "ა"],
    ["Han", "庭", "会"],
    ["Hangul", "문", "을"],
    ["a symbol font", "\uf0b7", "\uf0fc"],
  ] as const)("control: %s keeps the page's font", async (_, a, b) => {
    const { save } = await swap([a, b]);
    expect((await save()).retext[0]!.font).toBe("own");
  });
});
