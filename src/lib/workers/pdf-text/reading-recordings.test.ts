/**
 * Real pages in Arabic, Hebrew, Persian and Urdu, through the reader PDF to
 * Word uses: whole sentences as they were typed (2026-12-27). Until that day
 * every one of these lines came out back to front.
 */
import { describe, expect, it } from "vitest";
import { flowRecordings, readRecording } from "@/tests/flow-recordings";
import {
  rightToLeftPages,
  type RightToLeftPage,
} from "@/tests/right-to-left-pages";
import { parseBboxFlow } from "./parse";
import { lettersOnPage, readingPage } from "./reading-side";

/**
 * Lines that still come out otherwise than typed, and why. A line that comes
 * out right must leave this list: the test below says so.
 */
const OVERLAP = "letters drawn over each other: their boxes do not tell which";
const STILL_WRONG: Record<string, readonly (readonly [RegExp, string])[]> = {
  "chrome-persian-invoice": [
    [/^جناب/, OVERLAP],
    [/^مدیر/, OVERLAP],
    [/^شرح$/, OVERLAP],
    [/^خدمات/, OVERLAP],
    [/^میزبانی/, OVERLAP],
    [/^پشتیبانی/, OVERLAP],
    [/^گچ/, OVERLAP],
  ],
  "chrome-arabic-invoice": [[/^مُحَمَّدٌ/, "vowel signs out of place"]],
  "chrome-hebrew-invoice": [[/^שָׁלוֹם/, "vowel signs out of place"]],
  "libreoffice-hebrew-invoice": [[/^שָׁלוֹם/, "vowel signs out of place"]],
  "libreoffice-arabic-table": [[/^توافق/, "wraps in the middle of INV-204"]],
};
/** Paragraphs with no gap between them are one, as in English. */
const JOINED = ["libreoffice-urdu-prose", "libreoffice-hebrew-invoice"];

const pages = rightToLeftPages();
/** A list's number or bullet: the page prints it, nobody typed it. */
const LABEL = /^(?:[\d\u06f0-\u06f9]+\.|•) /;

async function readCells({ xhtml, rules }: RightToLeftPage) {
  const flow = await readRecording(xhtml);
  const read = rules.size > 0 ? await flow.readTables!(rules) : flow;
  return read.pages;
}

describe("the recordings of right-to-left pages", () => {
  it("are all there: four languages, three programs, tables with their lines", () => {
    expect(pages.length).toBeGreaterThanOrEqual(14);
    const languages = new Set(pages.map((p) => p.language));
    for (const one of ["ar", "he", "fa", "ur"])
      expect(languages).toContain(one);
    expect(new Set(pages.map((p) => p.madeBy)).size).toBe(3);
    expect(pages.filter((p) => p.rules.size > 0).length).toBeGreaterThan(5);
    expect(pages.flatMap((p) => p.typed).length).toBeGreaterThan(170);
  });

  it.each(pages.map((p) => [p.name, p] as const))(
    "%s reads as it was typed",
    async (name, page) => {
      const cells = (await readCells(page)).flatMap((p) => p.paragraphs.flat());
      const all = cells.join("\n");
      const known = STILL_WRONG[name] ?? [];
      const wrong = page.typed.filter((line) =>
        JOINED.includes(name)
          ? !all.includes(line)
          : !cells.some((c) => c === line || c.replace(LABEL, "") === line),
      );
      expect(wrong.filter((l) => !known.some(([say]) => say.test(l)))).toEqual(
        [],
      );
      for (const [say] of known)
        expect(
          wrong.some((line) => say.test(line)),
          String(say),
        ).toBe(true);
    },
  );

  it.each(pages.map((p) => [p.name, p] as const))(
    "%s keeps every letter",
    (_, { xhtml }) => {
      for (const page of parseBboxFlow(xhtml).pages) {
        const read = readingPage(page).page;
        expect(read).not.toBe(page);
        const before = lettersOnPage(page);
        expect(before.size).toBeGreaterThan(15);
        expect(lettersOnPage(read)).toEqual(before);
      }
    },
  );
});

describe("a table on a page that reads from the right", () => {
  it.each(
    pages.filter((p) => p.rules.size > 0).map((p) => [p.name, p] as const),
  )("%s: its first column is the rightmost", async (_, page) => {
    const [read] = await readCells(page);
    const rows = read!.paragraphs.filter((_, i) => read!.tables?.[i]?.ruled);
    expect(rows).toHaveLength(4);
    const first = page.typed.indexOf(rows[0]![0]!);
    expect(first).toBeGreaterThan(-1);
    const letters = (cell: string) => [...cell.replaceAll(" ", "")].sort();
    expect(rows.flat().map(letters)).toEqual(
      page.typed.slice(first, first + rows.flat().length).map(letters),
    );
    const at = read!.paragraphs.indexOf(rows[0]!);
    const [start, end] = [
      read!.pieces![at]![0]![0]!,
      read!.pieces![at]!.at(-1)![0]!,
    ];
    // The words are where they are drawn, the columns from the other side.
    expect(start.box[0]).toBeGreaterThan(end.box[2]);
    const spans = read!.tables![at]!.spans;
    expect(spans.at(-1)![0]).toBeGreaterThan(spans[0]![1]);
  });
});

describe("an English page with one Arabic word in it", () => {
  it("is not mirrored, and all its other lines are the same objects", async () => {
    const recordings = await flowRecordings();
    const { xhtml } = recordings.find((r) => /reading-order/.test(r.name))!;
    const [page] = parseBboxFlow(xhtml).pages;
    const lines = page!.blocks.flatMap((b) => b.lines);
    expect(lines.length).toBeGreaterThan(10);
    const changed = lines.find((line) => line.words.length > 4)!;
    const word = changed.words[2]!;
    // "\u0633\u0644\u0627\u0645" as poppler gives it: the letter drawn first, first.
    word.text = [..."\u0633\u0644\u0627\u0645"].reverse().join("");
    const read = readingPage(page!);
    expect(read.mirror).toBeNull();
    const after = read.page.blocks.flatMap((b) => b.lines);
    expect(after).toHaveLength(lines.length);
    const texts = (line: (typeof lines)[number]) =>
      line.words.map((w) => w.text);
    lines.forEach((line, i) => {
      if (line !== changed) expect(after[i]!.words).toEqual(line.words);
      else
        expect(texts(after[i]!)).toEqual(
          texts(line).map((t, k) => (k === 2 ? "\u0633\u0644\u0627\u0645" : t)),
        );
    });
  });

  it("a page without one is the same object", async () => {
    let seen = 0;
    for (const { xhtml } of await flowRecordings())
      for (const page of parseBboxFlow(xhtml).pages) {
        const text = page.blocks
          .flatMap((b) => b.lines.flatMap((l) => l.words))
          .map((w) => w.text)
          .join("");
        if (/[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(text)) continue;
        seen += 1;
        expect(readingPage(page).page).toBe(page);
      }
    expect(seen).toBeGreaterThan(80);
  });
});
