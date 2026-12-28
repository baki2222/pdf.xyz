// @native-canvas
import { afterEach, describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { mergePdfs } from "./engine";
import { extractPdfText, type PdfTextReader } from "./text";
import { resetFontCache, setFontByteSource } from "./unicode-font";

/**
 * The file names Merge PDF draws, on the contents page and at the foot of the
 * pages (2026-12-28, finding organize-2). One name no font of
 * ours draws turned EVERY name in another script into question marks, and
 * nothing said so. Read back from the saved file through pdf.js.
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
