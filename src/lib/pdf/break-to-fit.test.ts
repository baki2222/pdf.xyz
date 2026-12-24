import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument, PDFFont, StandardFonts } from "pdf-lib";
import { useNodeFontSource } from "@/tests/unicode-fonts";
import { breakToFit } from "./break-to-fit";
import { markdownToPdf } from "./markdown-to-pdf";
import { textToPdf } from "./text-to-pdf";
import { embedDrawingFont } from "./unicode-font";

/**
 * A long word is cut where the line ends, without measuring every beginning
 * of it. To measure is to shape: on 2026-12-24 a hundred Bengali rows without
 * spaces held Text to PDF's page for 130 seconds.
 */

let restore: () => void;
beforeAll(() => {
  restore = useNodeFontSource();
});
afterAll(() => restore());

const ROW =
  "4,আয়েশা,রহমান,ময়মনসিংহ,আইনজীবী,রাজশাহী,আইনজীবী,০১৭১২৩৬৯৪৩৫,আয়েশা,হোসেন,গ্রামঃময়মনসিংহপুর,ডাকঘরঃসিলেট,উপজেলাঃঢাকাসদর,প্রকৌশলী,সালমা";

/** The rule as it was written until 2026-12-24: letter by letter. */
function letterByLetter(
  word: string,
  measure: (s: string) => number,
  room: number,
): string[] {
  const out: string[] = [];
  let current = "";
  for (const ch of word) {
    if (current && measure(current + ch) > room) {
      out.push(current);
      current = ch;
    } else current += ch;
  }
  if (current) out.push(current);
  return out;
}

describe("breakToFit", () => {
  it("cuts where the letter by letter rule did", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const measure = (s: string) => font.widthOfTextAtSize(s, 11);
    const words = [
      "https://pdf.xyz/tools/" + "a-very-long-path/".repeat(20),
      "W".repeat(90) + "i".repeat(300),
      "i".repeat(300) + "W".repeat(90),
      "short",
      "x",
    ];
    for (const word of words)
      for (const room of [1, 40, 200, 480])
        expect(breakToFit(word, measure, room), `${word} ${room}`).toEqual(
          letterByLetter(word, measure, room),
        );
  });

  it("gives the first piece the room that is left", () => {
    const measure = (s: string) => s.length;
    expect(breakToFit("abcdefghij", measure, 4, 2)).toEqual([
      "ab",
      "cdef",
      "ghij",
    ]);
    // One letter goes in even where none fits, or it would never end.
    expect(breakToFit("abc", measure, 2, -5)).toEqual(["a", "bc"]);
  });

  it("keeps a mark on its letter and a conjunct in one piece", () => {
    const measure = (s: string) => s.length;
    for (const word of ["কর্মী".repeat(9), "हिन्दी".repeat(9)])
      for (const room of [3, 4, 5, 7]) {
        const pieces = breakToFit(word, measure, room);
        expect(pieces.join("")).toBe(word);
        for (const piece of pieces) {
          expect(piece).not.toMatch(/^[\p{M}]/u);
          expect(piece).not.toMatch(/[\u09cd\u094d]$/u);
        }
      }
  });
});

/** Runs `work` and counts the characters it had measured. */
async function measured(work: () => Promise<unknown>) {
  const real = PDFFont.prototype.widthOfTextAtSize;
  let calls = 0;
  let characters = 0;
  PDFFont.prototype.widthOfTextAtSize = function (text, size) {
    calls++;
    characters += text.length;
    return real.call(this, text, size);
  };
  try {
    await work();
  } finally {
    PDFFont.prototype.widthOfTextAtSize = real;
  }
  return { calls, characters };
}

describe("a Bengali line without a space", () => {
  it.each([
    ["Text to PDF", textToPdf],
    ["Markdown to PDF", markdownToPdf],
  ] as const)(
    "%s measures it a few times, not once a letter",
    async (_, make) => {
      const row = await measured(() => make(ROW));
      expect(row.calls).toBeGreaterThan(1);
      expect(row.characters).toBeLessThan(ROW.length * 14);
      const word = "কর্মী".repeat(200);
      const long = await measured(() => make(word));
      expect(long.calls).toBeGreaterThan(1);
      expect(long.characters).toBeLessThan(word.length * 14);
    },
  );

  it("shapes a letter once, however many words it is in", async () => {
    const doc = await PDFDocument.create();
    const font = await embedDrawingFont(doc, [ROW]);
    const { _layoutEngine: engine } = (
      font as unknown as {
        embedder: {
          font: { _layoutEngine: { layout(text: string): unknown } };
        };
      }
    ).embedder.font;
    const layout = engine.layout.bind(engine);
    let characters = 0;
    engine.layout = (text, ...rest: []) => {
      characters += text.length;
      return layout(text, ...rest);
    };
    font.widthOfTextAtSize(ROW, 11);
    const first = characters;
    expect(first).toBeGreaterThan(ROW.length);
    // A line that ends one letter earlier is a new word, of known letters.
    characters = 0;
    font.widthOfTextAtSize([...ROW].slice(0, -2).join(""), 11);
    expect(characters).toBeGreaterThan(0);
    expect(characters).toBeLessThan(ROW.length + 10);
  });
});
