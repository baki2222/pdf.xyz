// @vitest-environment node
// @native-canvas
import { describe, expect, it } from "vitest";
import { rightToLeftPdf, type RightCell } from "@/tests/right-to-left-page";
import { asDrawn } from "./as-drawn";
import { extractPdfTextItems, type PdfTextReader } from "./text";

/**
 * `asDrawn` takes pdf.js's bidi step back. Held against pdf.js itself: lines
 * are drawn, read by pdf.js, turned back, drawn as that says, and read again.
 * The second reading has to be the first.
 */
const legacy = (() =>
  import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfTextReader;

const PER_PAGE = 45;

/** pdf.js's item for each of `lines`, null where it made several of it. */
async function readBack(lines: readonly string[]) {
  const pages: RightCell[][] = [];
  lines.forEach((text, i) => {
    if (i % PER_PAGE === 0) pages.push([]);
    const y = 820 - (i % PER_PAGE) * 18;
    pages.at(-1)!.push({ text, right: 20, y, fromLeft: true });
  });
  const found = await extractPdfTextItems(await rightToLeftPdf(pages), legacy);
  return lines.map((_, i) => {
    const y = 820 - (i % PER_PAGE) * 18;
    const items = found.pages[Math.floor(i / PER_PAGE)]!.drawn.filter(
      (item) => item.str && Number((item.transform as number[])[5]) === y,
    );
    return items.length === 1 ? items[0]! : null;
  });
}

/** Lines of words, numbers and signs, the same ones in each run. */
function madeUp(count: number): string[] {
  let seed = 7;
  const pick = <T>(list: readonly T[]): T => {
    seed = (seed * 48271) % 2147483647;
    return list[seed % list.length]!;
  };
  const WORDS =
    "אבג דהו שלום ب سلام مرحبا كتاب abc Tel 15 3,480.75 01/02 ٣٤ ۱۲ -5 7% $9 2027".split(
      " ",
    );
  const SIGNS = ["", "", "", ".", ",", ":", "(", ")", "-", "/", "!", "\u060c"];
  return Array.from({ length: count }, () =>
    Array.from(
      { length: 1 + Number(pick("12345".split(""))) },
      () => pick(SIGNS) + pick(WORDS) + pick(SIGNS),
    ).join(pick([" ", " ", ""])),
  );
}

describe("asDrawn", () => {
  it("gives what pdf.js reads as the same text", async () => {
    const lines = madeUp(900);
    const first = await readBack(lines);
    const known = first.flatMap((item) => (item ? [item] : []));
    // The check has a corpus, of both directions, and pdf.js did turn it.
    expect(known.length).toBeGreaterThan(700);
    for (const dir of ["rtl", "ltr"])
      expect(known.filter((i) => i.dir === dir).length).toBeGreaterThan(100);
    expect(
      first.filter((item, i) => item && item.str !== lines[i]).length,
    ).toBeGreaterThan(300);

    const drawn = known.map((i) => asDrawn(String(i.str), i.dir === "rtl"));
    const again = await readBack(drawn);
    const wrong = known.flatMap((item, i) =>
      again[i]?.str === item.str ? [] : [[item.str, drawn[i], again[i]?.str]],
    );
    expect(wrong).toEqual([]);
  });

  it("gives back a line as it was drawn, where pdf.js leaves no doubt", async () => {
    const lines = [
      ".7202/10/51 םויב העש לכ",
      "15/01/2027 םויב",
      "ريال 3,480.75 غلبملا",
      "(Tel Aviv) ריעה",
      "The report by קפוא תרבח is ready",
      "plain English, 5-7 days",
      // The sign typed after the number, and before it.
      "٪٥٠",
      "٥٠٪",
    ];
    const items = await readBack(lines);
    expect(items.map((i) => asDrawn(String(i!.str), i!.dir === "rtl"))).toEqual(
      lines,
    );
  });
});
