// @native-canvas
import { afterEach, describe, expect, it } from "vitest";
import { PDFDocument, degrees } from "pdf-lib";
import { mergePdfs } from "./engine";
import { extractPdfText, type PdfTextReader } from "./text";
import { resetFontCache, setFontByteSource } from "./unicode-font";

/**
 * The file names Merge PDF draws, on the contents page and at the foot of the
 * pages (2026-12-28, findings organize-2 and organize-3). One name no font of
 * ours draws turned EVERY name in another script into question marks, and
 * nothing said so; and the dots on every contents page ran through the page
 * number and past the margin. Read back from the saved file through pdf.js.
 */

const legacy: PdfTextReader = async () =>
  (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as Awaited<
    ReturnType<PdfTextReader>
  >;

const BENGALI = "চুক্তিপত্র";
const RUSSIAN = "Договор";
const CHINESE = "合同";
const ARABIC = "عقد إيجار";
const PARTY = String.fromCodePoint(0x1f389);
const FAMILY = [0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f466]
  .map((c) => String.fromCodePoint(c))
  .join("");

const onePage = async () => {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  return doc.save();
};

/** Merge one-page files with these names; what is drawn, and what is said. */
async function merge(
  names: string[],
  where: "contentsPage" | "fileNames" = "contentsPage",
) {
  const file = await onePage();
  let note: string | null = null;
  const bytes = await mergePdfs(
    names.map(() => file),
    { [where]: names, onNameNote: (said) => (note = said) },
  );
  const { pages } = await extractPdfText(bytes, legacy);
  const lines =
    where === "fileNames"
      ? pages.map((p) => p.text.trim())
      : pages[0]!.text
          .split("\n")
          .filter((line) => /\. \./.test(line))
          .map((line) => line.replace(/[ .]{3,}.*$/s, "").trim());
  return { bytes, lines, note: note as string | null };
}

/** The letters of a name, without the order a text reader gives Indic signs. */
const letters = (text: string) => [...text.replace(/\s+/g, "")].sort().join("");
const same = (drawn: readonly string[], names: readonly string[]) =>
  expect(drawn.map(letters)).toEqual(names.map(letters));

afterEach(() => resetFontCache());

describe.each(["contentsPage", "fileNames"] as const)("%s", (where) => {
  it("CONTROL: names in one script are drawn letter for letter, and nothing is said", async () => {
    const names = ["Report", RUSSIAN];
    const { lines, note } = await merge(names, where);
    same(lines, names);
    expect(note).toBeNull();
  });

  it("an emoji in one name costs the others nothing, and is said", async () => {
    const names = [BENGALI, "Report", `Paid ${PARTY}`, `${FAMILY} trip`];
    const { lines, note } = await merge(names, where);
    same(lines, [BENGALI, "Report", "Paid", "trip"]);
    expect(note).toContain(`“Paid ${PARTY}” and “${FAMILY} trip”`);
    expect(note).not.toContain(BENGALI);
    expect(note).not.toContain("Report");
  });

  it("a name that is only emoji still has something on its line", async () => {
    const { lines, note } = await merge(["Report", PARTY], where);
    expect(lines).toEqual(["Report", "?"]);
    expect(note).toContain(`“${PARTY}”`);
  });

  it("names in scripts that no one font has are each drawn in their own", async () => {
    const names = [CHINESE, BENGALI, RUSSIAN];
    const { lines, note } = await merge(names, where);
    same(lines, names);
    expect(note).toBeNull();
  });

  it("two such scripts inside one name are both drawn", async () => {
    const names = [`${CHINESE} ${BENGALI} 2026`];
    const { lines, note } = await merge(names, where);
    same(lines, names);
    expect(note).toBeNull();
  });

  it("only the letters we cannot draw become ?, and the name is given", async () => {
    const names = [`${ARABIC} ${BENGALI}`, RUSSIAN];
    const { lines, note } = await merge(names, where);
    same(lines, [`??? ????? ${BENGALI}`, RUSSIAN]);
    expect(note).toContain(`“${ARABIC} ${BENGALI}”`);
    expect(note).toMatch(/no font/);
    expect(note).not.toContain(RUSSIAN);
  });

  it("a font that does not come is said as that, with what to do", async () => {
    const before = setFontByteSource(() =>
      Promise.reject(new TypeError("Failed to fetch")),
    );
    try {
      const { lines, note } = await merge(["Report", RUSSIAN], where);
      expect(lines[0]).toBe("Report");
      expect(lines[1]).toMatch(/^\?+$/);
      expect(note).toContain(`“${RUSSIAN}”`);
      expect(note).toMatch(/did not download/);
      expect(note).not.toMatch(/no font/);
    } finally {
      setFontByteSource(before);
    }
  });
});

it("an emoji built of several downloads no font for what joins them", async () => {
  // The joiner is in our Indic fonts, and a run of its own would fetch one.
  const asked: string[] = [];
  const before = setFontByteSource((pack) => {
    asked.push(pack.id);
    return before(pack);
  });
  try {
    same((await merge([`${FAMILY} trip`])).lines, ["trip"]);
    expect(asked).toEqual([]);
    // CONTROL: the count sees a font that is asked for.
    await merge([BENGALI]);
    expect(asked).toHaveLength(1);
  } finally {
    setFontByteSource(before);
  }
});

it("a name longer than its line is cut with an ellipsis, in two scripts too", async () => {
  const long = `${"annual report ".repeat(12)}${CHINESE} ${BENGALI}`;
  const back = `${CHINESE} ${BENGALI} ${"annual report ".repeat(12)}`;
  const { lines, note } = await merge([long, back]);
  expect(lines).toHaveLength(2);
  for (const line of lines) expect(line).toMatch(/annual rep.*…$/);
  expect(lines[1]).toContain(CHINESE);
  // Cut for room, not for want of a font.
  expect(note).toBeNull();
});

it("the note names five files and counts the rest", async () => {
  const names = [1, 2, 3, 4, 5, 6, 7].map((n) => `File ${n} ${PARTY}`);
  const { note } = await merge(names);
  expect(note).toContain(`“File 5 ${PARTY}” and 2 more could`);
  expect(note).not.toContain("File 6");
});

it.each([0, 90, 180, 270])(
  "a name in two scripts runs along the foot of a page turned %i degrees",
  async (turned) => {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]).setRotation(degrees(turned));
    const file = await doc.save();
    const bytes = await mergePdfs([file, file], {
      fileNames: [`${CHINESE} ${BENGALI}`, "Report"],
    });
    const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = lib.getDocument({ data: bytes.slice(), verbosity: 0 });
    try {
      const page = await (await task.promise).getPage(1);
      const view = page.getViewport({ scale: 1 });
      const { items } = await page.getTextContent();
      // Where each piece starts, as the reader sees the page.
      const starts = items.flatMap((item) =>
        "str" in item && item.str.trim() !== ""
          ? [view.convertToViewportPoint(item.transform[4], item.transform[5])]
          : [],
      ) as [number, number][];
      expect(starts.length).toBeGreaterThanOrEqual(2);
      const [first, last] = [starts[0]!, starts.at(-1)!];
      expect(first[0]).toBeCloseTo(18, 0);
      expect(last[0] - first[0]).toBeGreaterThan(8);
      for (const [, y] of starts) expect(y).toBeCloseTo(first[1], 1);
      expect(view.height - first[1]).toBeLessThan(30);
    } finally {
      await task.destroy();
    }
  },
);

describe("the dots of the contents page (organize-3)", () => {
  interface Piece {
    text: string;
    x: number;
    end: number;
  }
  /** Each piece drawn on page 1, in order: where it starts, and where it ends by the widths a reader takes. */
  async function pieces(bytes: Uint8Array): Promise<Piece[]> {
    const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = lib.getDocument({ data: bytes.slice(), verbosity: 0 });
    try {
      const page = await (await task.promise).getPage(1);
      const { fnArray, argsArray } = await page.getOperatorList();
      const found: Piece[] = [];
      let x = 0;
      let size = 0;
      fnArray.forEach((fn, k) => {
        const args = argsArray[k] as unknown[];
        if (fn === lib.OPS.setFont) size = args[1] as number;
        else if (fn === lib.OPS.setTextMatrix)
          x = Array.from((args.length === 1 ? args[0] : args) as number[])[4]!;
        else if (fn === lib.OPS.showText) {
          const glyphs = (
            args[0] as (number | { unicode: string; width: number })[]
          ).filter((g) => typeof g === "object");
          const wide = glyphs.reduce((sum, g) => sum + g.width, 0);
          found.push({
            text: glyphs.map((g) => g.unicode).join(""),
            x,
            end: x + (wide / 1000) * size,
          });
        }
      });
      return found;
    } finally {
      await task.destroy();
    }
  }

  it.each([
    ["Latin names", ["a", "AVAVAV Tariff 11.1", "quarterly statement"]],
    [
      "names in other scripts",
      [BENGALI, `${CHINESE} ${BENGALI} AVAV`, `${"long name ".repeat(12)}`],
    ],
  ])(
    "%s: the dots start after the name and end before the number",
    async (_, names) => {
      const all = await pieces((await merge(names)).bytes);
      expect(all[0]!.text).toBe("Contents");
      const at = all.flatMap((p, k) => (/^[. ]{3,}$/.test(p.text) ? [k] : []));
      // The long name leaves room for few dots, and still for some.
      expect(at).toHaveLength(names.length);
      for (const [i, k] of at.entries()) {
        const [name, dots, number] = [all[k - 1]!, all[k]!, all[k + 1]!];
        expect(number.text).toBe(String(i + 2));
        expect(number.end).toBeCloseTo(595 - 56, 1);
        expect(dots.x - name.end).toBeGreaterThan(5.9);
        expect(dots.x - name.end).toBeLessThan(14);
        expect(number.x - dots.end).toBeGreaterThan(5.9);
        expect(number.x - dots.end).toBeLessThan(8);
      }
    },
  );
});
