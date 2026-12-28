/**
 * The Word file of a page in Arabic, Hebrew, Persian or Urdu, from poppler's
 * recorded answer to `word/document.xml` (2026-12-27): its text, and what it
 * tells Word of its sides. That Word shows it so was looked at by hand.
 */
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { documentXml, readRecording, scanOf } from "@/tests/flow-recordings";
import { rightToLeftPage, rightToLeftPages } from "@/tests/right-to-left-pages";
import { unseenWords } from "@/tests/docx-unseen";
import { docxDocumentOf } from "./docx-layout";
import { docxPackage } from "./docx-package";
import {
  type DocxBodyBlock,
  docxLayoutProblems,
  docxPageTexts,
  type DocxReadRun,
  inspectDocxStructure,
} from "./docx-structure";

type Paragraph = Extract<DocxBodyBlock, { kind: "p" }>;
type Table = Extract<DocxBodyBlock, { kind: "tbl" }>;
const BY_PLACE = /^Windows 11, Office 365 /;
const RIGHT = /[\u0590-\u08ff]/;
const RIGHT_LETTER = /(?=\p{L})[\u0590-\u08ff]/u;
const ARIAL = "Arial,Arial,Arial";
const textOf = (p: { runs: DocxReadRun[] }) =>
  p.runs.map((r) => r.text).join("");

async function wordFile(name: string) {
  const { xhtml, rules, typed } = rightToLeftPage(name);
  const read = await readRecording(xhtml);
  const flow = rules.size > 0 ? await read.readTables!(rules) : read;
  const doc = docxDocumentOf(flow, scanOf(xhtml, rules));
  const { structure, problems } = await inspectDocxStructure(
    (await docxPackage(doc)).bytes,
  );
  const blocks = structure!.blocks;
  const paragraphs = blocks.flatMap((block): Paragraph[] =>
    block.kind === "p"
      ? [block]
      : block.rows.flatMap((row) =>
          row.cells.flatMap((c) =>
            c.blocks.filter((b): b is Paragraph => b.kind === "p"),
          ),
        ),
  );
  return {
    typed,
    flow,
    doc,
    structure: structure!,
    problems: [...problems, ...docxLayoutProblems(structure!)],
    paragraphs,
    tables: blocks.filter((b): b is Table => b.kind === "tbl"),
  };
}

describe("the Word file of a page that reads from the right", () => {
  // Until 2026-12-27 none of these words named a typeface. The recordings'
  // scan gives every run the family Arial (`scanOf`).
  it("sets every word in the page's typeface", async () => {
    let words = 0;
    const nameless: string[] = [];
    for (const { name } of rightToLeftPages())
      for (const p of (await wordFile(name)).paragraphs)
        for (const run of p.runs.filter((r) => RIGHT_LETTER.test(r.text))) {
          words += run.text.trim().split(/\s+/).length;
          if ([run.fonts, run.fontsHAnsi, run.fontsCs].join() !== ARIAL)
            nameless.push(`${name}: ${run.text.trim()}`);
        }
    expect(words).toBeGreaterThan(300);
    // One word is in no line of the recording's scan, so it has no style at
    // all: its points are drawn beside it, each a word of its own.
    expect(nameless).toHaveLength(1);
    expect(nameless[0]).toMatch(/^libreoffice-hebrew-invoice: /);
  });

  it.each(rightToLeftPages().map((p) => p.name))("%s", async (name) => {
    const { flow, structure, problems, paragraphs, tables } =
      await wordFile(name);
    expect(problems).toEqual([]);
    expect(docxPageTexts(structure)).toEqual(
      flow.pages.map((p) => p.paragraphs.map((c) => c.join("\t")).join("\n")),
    );
    let sided = 0;
    for (const p of paragraphs) {
      const text = textOf(p);
      const words = text.split(/\s+/);
      const right = words.filter((w) => RIGHT.test(w) && /\p{L}/u.test(w));
      const left = words.filter((w) => /[A-Za-z]/.test(w));
      if (right.length > left.length) {
        expect(p.bidi, text).toBe(true);
        sided += 1;
      }
      // One by its place, until 2026-12-28 from the left: the page has
      // "ועוד" of "Windows 11, Office 365 ועוד" at its left end.
      if (left.length > right.length)
        expect(p.bidi, text).toBe(BY_PLACE.test(text) ? true : undefined);
      // Every letter from the right, and no Latin one, is in such a run.
      for (const run of p.runs) {
        if (RIGHT_LETTER.test(run.text)) expect(run.rtl, run.text).toBe(true);
        if (/[A-Za-z]/.test(run.text)) expect(run.rtl).toBeUndefined();
        if (/\p{Nd}\/\p{Nd}/u.test(run.text))
          expect(run.rtl, run.text).toBeUndefined();
        if (run.sz !== undefined) expect(run.szCs).toBe(run.sz);
        expect(run.bCs).toBe(run.b);
      }
    }
    expect(sided).toBeGreaterThan(0);
    for (const table of tables) expect(table.bidiVisual).toBe(true);
  });

  it("has its words' own sizes: they are matched where they are DRAWN", async () => {
    for (const { name } of rightToLeftPages()) {
      const { paragraphs } = await wordFile(name);
      const letters = (runs: DocxReadRun[]) =>
        runs.reduce((n, r) => n + r.text.trim().length, 0);
      const runs = paragraphs.flatMap((p) => p.runs);
      const sized = runs.filter((r) => r.sz !== undefined);
      expect(letters(sized) / letters(runs), name).toBeGreaterThan(0.95);
    }
  });

  it.each([
    ["chrome-hebrew-invoice", "he-IL"],
    ["chrome-arabic-prose", "ar-SA"],
    ["word-persian-prose", "fa-IR"],
    ["chrome-urdu-invoice", "ur-PK"],
  ])("%s names its language", async (name, language) => {
    const { paragraphs } = await wordFile(name);
    const named = new Set(
      paragraphs
        .flatMap((p) => p.runs)
        .filter((r) => r.rtl && RIGHT.test(r.text))
        .map((r) => r.language),
    );
    expect([...named]).toEqual([language]);
  });
});

describe("white words on such a page", () => {
  /** The page with every word in white, on what `color` says. */
  async function whiteOn(name: string, color: string | null) {
    const { xhtml } = rightToLeftPage(name);
    const scan = scanOf(xhtml);
    for (const page of scan.pages)
      for (const item of page.items)
        if (item.kind === "text")
          for (const run of item.runs) {
            const { x, y, width, height } = item;
            run.color = "FFFFFF";
            run.on = Array.from({ length: 40 }, (_, k) => ({
              x: x + ((k + 0.5) / 40) * width,
              y: y + height / 2,
              color,
              wide: true as const,
            }));
          }
    const doc = docxDocumentOf(await readRecording(xhtml), scan);
    const { structure, problems } = await inspectDocxStructure(
      (await docxPackage(doc)).bytes,
    );
    expect(problems).toEqual([]);
    return structure!;
  }

  it("bring the band they stand on, and are seen where there is none", async () => {
    const band = await whiteOn("chrome-arabic-prose", "003366");
    expect(unseenWords(band)).toEqual([]);
    const lines = band.blocks.filter((b): b is Paragraph => b.kind === "p");
    expect(lines.length).toBeGreaterThan(2);
    expect(new Set(lines.map((p) => p.shade))).toEqual(new Set(["003366"]));
    expect(lines.some((p) => p.runs.some((r) => r.color === "FFFFFF"))).toBe(
      true,
    );
    for (const ground of [null, "FFFFFF"]) {
      const plain = await whiteOn("chrome-arabic-prose", ground);
      expect(unseenWords(plain)).toEqual([]);
      expect(JSON.stringify(plain)).not.toContain('"shade"');
    }
  });
});

describe("a drawn table on such a page", () => {
  it("starts at the right, its first column first, where it is drawn", async () => {
    for (const { name, rules } of rightToLeftPages()) {
      if (rules.size === 0) continue;
      const { tables, typed, structure } = await wordFile(name);
      expect(tables, name).toHaveLength(1);
      const [table] = tables;
      const cells = table!.rows.flatMap((row) =>
        row.cells.map((c) =>
          c.blocks.map((b) => (b.kind === "p" ? textOf(b) : "")).join("\n"),
        ),
      );
      const at = typed.indexOf(cells[0]!);
      // The letters of each cell; their order is `reading-recordings.test.ts`.
      const letters = (cell: string) => [...cell.replaceAll(" ", "")].sort();
      expect(cells.map(letters), name).toEqual(
        typed.slice(at, at + cells.length).map(letters),
      );
      // Its lines at the page's right: the indent is counted from there.
      const xs = rules
        .get(1)!
        .lines.flatMap(({ box }) => [box[0], box[2]])
        .sort((a, b) => a - b);
      const width = table!.gridCols.reduce((s, w) => s + w, 0) / 20;
      const pageWidth = Number(
        /<page width="([\d.]+)"/.exec(rightToLeftPage(name).xhtml)![1],
      );
      const drawnWidth = xs.at(-1)! - xs[0]!;
      // One as wide as the page is made to fit between Word's least margins.
      if (drawnWidth > pageWidth - 36) {
        expect(width, name).toBeCloseTo(pageWidth - 36, -0.5);
        continue;
      }
      expect(width, name).toBeCloseTo(drawnWidth, -0.5);
      const white = table!.cellMargins!.right!;
      const from = (structure.textRight! + table!.indent! - white) / 20;
      expect(Math.abs(pageWidth - xs.at(-1)! - from), name).toBeLessThan(2);
    }
  });
});

describe("a tall Persian word in a narrow cell", () => {
  it("is not taken for one written up the page", async () => {
    const { xhtml, rules } = rightToLeftPage("chrome-persian-invoice");
    const flow = await (await readRecording(xhtml)).readTables!(rules);
    const xml = await documentXml(docxDocumentOf(flow, scanOf(xhtml, rules)));
    expect(xml).toContain("<w:bidiVisual/>");
    expect(xml).not.toContain("w:textDirection");
  });
});

describe("the margins of such a page", () => {
  it("are those of the side the text starts from", async () => {
    for (const name of ["word-urdu-table", "word-hebrew-table"]) {
      const { flow, doc, structure } = await wordFile(name);
      const ends = flow.pages[0]!.boxes!.map((box) => box[2]);
      const beside = doc.page.width - Math.max(...ends);
      expect(beside, name).toBeGreaterThan(50);
      expect(Math.abs(structure.textRight! / 20 - beside), name).toBeLessThan(
        6,
      );
    }
  });
});

describe("a page that reads from the left", () => {
  it("says nothing of sides", async () => {
    const { xhtml } = rightToLeftPage("chrome-arabic-prose");
    // The same page with a Latin letter for each Arabic one.
    const latin = xhtml.replace(/[\u0600-\u06ff]/g, "e");
    const xml = async (page: string) =>
      documentXml(docxDocumentOf(await readRecording(page), scanOf(page)));
    expect(await xml(xhtml)).toMatch(/<w:bidi\/>[\s\S]*<w:rtl\/>/);
    expect(await xml(latin)).not.toMatch(/bidi|w:rtl|w:lang/);
  });
});

describe("the structure check", () => {
  it("refuses a side out of place and a language Word does not read", async () => {
    const { doc } = await wordFile("chrome-urdu-table");
    const { bytes } = await docxPackage(doc);
    const broken = async (from: string | RegExp, to: string) => {
      const zip = await JSZip.loadAsync(bytes);
      const xml = await zip.file("word/document.xml")!.async("string");
      expect(xml).toMatch(from);
      zip.file("word/document.xml", xml.replace(from, to));
      return inspectDocxStructure(
        await zip.generateAsync({ type: "uint8array" }),
      );
    };
    expect((await broken('w:bidi="ur-PK"', 'w:bidi="Urdu"')).problems).toEqual([
      'w:lang bidi "Urdu" is not a language',
    ]);
    expect(
      (await broken(/<w:bidiVisual\/>(<w:tblW[^>]*>)/, "$1<w:bidiVisual/>"))
        .problems,
    ).toEqual(["<w:tblPr> children out of schema order at <w:bidiVisual>"]);
  });
});
