// @native-canvas
import { readdirSync, readFileSync } from "node:fs";
import { PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { covered, draw, SCALE, wordsOn } from "@/tests/ink-words";
import { pageOf } from "@/tests/named-letters-page";
import { cellsOf, INDIC_LINES, indicFile } from "@/tests/indic-lines";
import { findTextMatches, readRedactText } from "./redact-find";
import { legacyReader, lettersOf, removeFound } from "@/tests/redact-page";

const EXACT = { matchCase: true, wholeWord: false };

/**
 * Find's boxes hold the whole cell of every glyph of a found word. Which
 * glyphs are the word's is told by the ink of the page and what was typed, not
 * by the code that makes the boxes.
 */
describe.each([
  ["word-telugu", 17],
  ["word-sinhala", 16],
  ["word-bengali", 13],
  ["word-reph", 22],
  ["writer-bengali", 267],
  ["writer-tamil", 60],
  ["chrome-reph", 48],
] as const)("%s", (name, least) => {
  it("every word that is found is covered whole, and no other word", async () => {
    const bytes = indicFile(name);
    const page = await draw(bytes);
    const words = wordsOn(page, INDIC_LINES[name]);
    const cells = await cellsOf(bytes);
    const index = await readRedactText(bytes, legacyReader);
    const missing: string[] = [];
    const over: string[] = [];
    const wide: string[] = [];
    let found = 0;
    for (const [i, word] of words.entries()) {
      const { matches } = findTextMatches(index, word.text, EXACT);
      if (matches.length === 0) continue;
      found++;
      const rects = matches.flatMap((m) => m.rects);
      const middle = ({ x0, x1 }: { x0: number; x1: number }) =>
        ((x0 + x1) / 2) * SCALE;
      const own = cells.filter((cell) => {
        const y = page.height - ((cell.y0 + cell.y1) / 2) * SCALE;
        const x = middle(cell);
        return x > word.x[0] && x < word.x[1] && y > word.y[0] && y < word.y[1];
      });
      expect(own.length, word.text).toBeGreaterThan(0);
      // The tip of a sign may lean over its own cell ("र्दी": 3 in 100 pixels).
      const E = 0.05;
      const bare = own.filter(
        (cell) =>
          !rects.some(
            (r) =>
              cell.x0 >= r.x - E &&
              cell.x1 <= r.x + r.width + E &&
              cell.y0 >= r.y - E &&
              cell.y1 <= r.y + r.height + E,
          ),
      );
      const ink = covered(page, word, rects);
      expect(ink.all, word.text).toBeGreaterThan(20);
      if (bare.length > 0 || ink.all - ink.under > ink.all * 0.04)
        missing.push(
          `${word.text}: ${bare.length} of ${own.length} cells, ${ink.all - ink.under} of ${ink.all} pixels bare`,
        );
      // A box that is marked wide may hold more: a look at it is asked for.
      if (matches.some((m) => m.wide)) {
        wide.push(word.text);
        continue;
      }
      for (const next of [words[i - 1], words[i + 1]])
        if (next && next.y === word.y && !next.text.includes(word.text)) {
          const { all, under } = covered(page, next, rects);
          if (under > all * 0.02) over.push(`${word.text} on ${next.text}`);
        }
    }
    expect(found).toBeGreaterThanOrEqual(least);
    expect(missing).toEqual([]);
    expect(over).toEqual([]);
    expect(wide).toEqual(name === "word-reph" ? ["সত্য"] : []);
  }, 60_000);
});

describe("the first word of a page is taken out", () => {
  it.each([
    ["word-telugu", "పాఠశాలలో"],
    ["word-sinhala", "සිසුන්"],
  ] as const)(
    "%s: %s",
    async (name, query) => {
      const bytes = indicFile(name);
      const words = wordsOn(await draw(bytes), INDIC_LINES[name]);
      const index = await readRedactText(bytes, legacyReader);
      const [match] = findTextMatches(index, query, EXACT).matches;
      const out = await removeFound(bytes, [match!]);
      const [before, after] = [await draw(bytes), await draw(out.bytes)];
      const all = [{ x: 0, y: 0, width: 9999, height: 9999 }];
      const at = words.findIndex(({ text }) => text === query);
      expect(at).toBeGreaterThan(-1);
      const had = words.map((word) => covered(before, word, all).under);
      // Under the black box there is nothing: the file has no letter there.
      expect(await lettersIn(out.bytes)).toBe(
        (await lettersIn(bytes)) - [...query].length,
      );
      for (const [i, word] of words.entries())
        if (i !== at)
          expect(covered(after, word, all).under, word.text).toBe(had[i]);

      // With the box beside the word it is still there, and nothing is saved.
      const beside = match!.rects.map(({ page, x, y, width, height }) => ({
        page,
        x: x + width + 2,
        y,
        width,
        height,
      }));
      await expect(removeFound(bytes, [match!], beside)).rejects.toThrow(
        /is still in the text of page 1/,
      );
    },
    60_000,
  );

  const lettersIn = async (bytes: Uint8Array) =>
    [...(await lettersOf(bytes))].length;
});

describe("a line whose letters are told from their order", () => {
  it("a shape without a name counts for the letter it is read as", async () => {
    // Writer names no shape of these: pdf.js reads each as something.
    const { placement } = await readRedactText(
      indicFile("writer-bengali"),
      legacyReader,
    );
    expect(placement.glyphs).toBeGreaterThan(100);
    expect(placement.estimated).toBeLessThanOrEqual(placement.glyphs * 0.05);
  });

  it("has room for wide letters where there is no glyph to go by", async () => {
    // Two forms deep the letters are not read one by one.
    const doc = await PDFDocument.load(
      await pageOf("", "BT /F 20 Tf 20 50 Td (jjj) Tj ET", { j: "జూ" }),
    );
    const page = doc.getPage(0).node;
    const { context } = doc;
    const outer = context.register(
      context.stream("/X Do", {
        Type: "XObject",
        Subtype: "Form",
        BBox: [0, 0, 300, 100],
        Resources: context.obj({
          XObject: page.Resources()!.get(PDFName.of("XObject"))!,
        }),
      }),
    );
    page.Resources()!.set(PDFName.of("XObject"), context.obj({ Y: outer }));
    page.set(PDFName.of("Contents"), context.register(context.stream("/Y Do")));
    const bytes = await doc.save();
    const index = await readRedactText(bytes, legacyReader);
    expect(index.placement).toEqual({ glyphs: 0, estimated: 1 });
    const [match] = findTextMatches(index, "జూ", EXACT).matches;
    expect(match!.wide).toBe(true);
    const [rect] = match!.rects;
    // Three letters as wide as the widest there are, 1.45 em each.
    expect(rect!.x).toBeLessThanOrEqual(20);
    expect(rect!.x + rect!.width).toBeGreaterThanOrEqual(20 + 3 * 1.45 * 20);
  });
});

/**
 * Recorded on purpose with letters that nobody can read: two copies whose letter
 * table Ghostscript left out, and a font without a name, which pdf.js skips.
 */
const WITHOUT_LETTERS = [
  "src/tests/fixtures/gs-letters/lost-table.deep.pdf",
  "src/tests/fixtures/gs-letters/lost-table.pdfa.pdf",
  "src/tests/fixtures/gs-letters/name-none.pdf",
];

describe("the PDFs in this repository", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? walk(`${dir}/${e.name}`)
        : e.name.endsWith(".pdf")
          ? [`${dir}/${e.name}`]
          : [],
    );

  it("every glyph of a first page is in the box of a letter that Find reads", async () => {
    let read = 0;
    let all = 0;
    const bare: string[] = [];
    const nameless = new Set<string>();
    for (const file of ["src", "e2e", "docs", "public"].flatMap(walk)) {
      const bytes = new Uint8Array(readFileSync(file));
      let cells, index;
      try {
        cells = await cellsOf(bytes);
        index = await readRedactText(bytes, legacyReader);
      } catch {
        continue; // Locked or damaged on purpose: the count below is of the rest.
      }
      read++;
      all += cells.length;
      const boxes = index.pages[0]!.runs.flatMap(({ charBoxes, drawn }) =>
        (charBoxes ?? [drawn]).filter((b) => b != null),
      );
      for (const { x0, x1, y0, y1 } of cells)
        if (
          !boxes.some(
            (b) =>
              x0 >= b.x0 - 0.05 &&
              x1 <= b.x1 + 0.05 &&
              y0 >= b.y0 - 0.05 &&
              y1 <= b.y1 + 0.05,
          )
        )
          if (WITHOUT_LETTERS.includes(file)) nameless.add(file);
          else bare.push(`${file} ${x0.toFixed(1)}, ${y0.toFixed(1)}`);
    }
    expect(read).toBeGreaterThan(100);
    expect(all).toBeGreaterThan(20_000);
    expect(bare).toEqual([]);
    expect([...nameless].sort()).toEqual(WITHOUT_LETTERS);
  }, 120_000);
});
