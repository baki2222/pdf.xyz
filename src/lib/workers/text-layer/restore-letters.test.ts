// @vitest-environment node
// @native-canvas
/**
 * The letters Ghostscript gets wrong, put right: on recorded files of its own
 * (`src/tests/fixtures/gs-letters`), and on small ones made by its rule for
 * the cases no recorded file has.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  decodePDFRawStream,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  ghostscriptPdf,
  originalPdf,
  utf16,
  type FontSpec,
} from "@/tests/gs-written-pdf";
import { loadNodePdfjs } from "../pdf-office-export/pdfjs-node";
import { changeGsFile, openGsFile } from "./gs-file";
import { ghostscriptLetters } from "./gs-letters";
import { restoreLetters } from "./restore-letters";
import {
  readToUnicode,
  TableTooLargeError,
  writeToUnicode,
} from "./to-unicode";

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(
      path.join(process.cwd(), "src/tests/fixtures/gs-letters", name),
    ),
  );
const latin = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");
const table = (text: string, left = 100_000) =>
  readToUnicode(new Uint8Array(Buffer.from(text, "latin1")), { left });

/** Each page's text as a viewer copies it, without the spaces. */
async function pageTexts(pdf: Uint8Array): Promise<string[]> {
  const { getDocument } = await loadNodePdfjs();
  const task = getDocument({ data: pdf.slice(), verbosity: 0 });
  const doc = await task.promise;
  const out: string[] = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const { items } = await (await doc.getPage(n)).getTextContent();
    out.push(
      items
        .map((item) => ("str" in item ? item.str : ""))
        .join("")
        .replace(/\s+/g, ""),
    );
  }
  await task.destroy();
  return out;
}

/** Each font's code → letters, read back out of the finished bytes. */
async function lettersIn(pdf: Uint8Array) {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const out: Record<number, string>[] = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict)) continue;
    if (String(object.get(PDFName.of("Subtype"))) !== "/Type0") continue;
    const stream = object.lookup(PDFName.of("ToUnicode"));
    const letters: Record<number, string> = {};
    if (stream instanceof PDFRawStream)
      for (const [code, entry] of table(
        latin(decodePDFRawStream(stream).decode()),
      ).entries)
        letters[code] = Buffer.from(entry.letters ?? "", "hex")
          .swap16()
          .toString("utf16le");
    out.push(letters);
  }
  return out;
}

const restoredFrom = async (fonts: FontSpec[], written = fonts) => {
  const given = ghostscriptPdf(written);
  const { bytes, report } = await restoreLetters(originalPdf(fonts), given);
  return { report, letters: await lettersIn(bytes ?? given), bytes, given };
};

describe("recorded files of Ghostscript 10.00.0", () => {
  for (const name of ["bengali", "ligature", "lost-table"])
    for (const way of ["deep", "pdfa"])
      it(`${name}, ${way}: the text is the original's again`, async () => {
        const original = fixture(`${name}.pdf`);
        const written = fixture(`${name}.${way}.pdf`);
        const expected = await pageTexts(original);
        // Health: there is text, and Ghostscript's differs.
        expect(expected.join("").length).toBeGreaterThan(20);
        expect(await pageTexts(written)).not.toEqual(expected);
        const { bytes } = await restoreLetters(original, written);
        expect(await pageTexts(bytes!)).toEqual(expected);
      });

  it("changes the tables and nothing else", async () => {
    const written = fixture("bengali.pdfa.pdf");
    const { bytes } = await restoreLetters(fixture("bengali.pdf"), written);
    const [before, after] = [openGsFile(written)!, openGsFile(bytes!)!];
    expect(after.size).toBe(before.size);
    const object = (file: typeof before, n: number) => {
      const from = file.offsets.get(n)!;
      const next = file.starts[file.starts.indexOf(from) + 1]!;
      return latin(file.bytes.subarray(from, next));
    };
    const changed = [...before.offsets.keys()].filter(
      (n) => object(before, n) !== object(after, n),
    );
    expect(changed).toHaveLength(1);
    // The file's ID, the end, and no second section: PDF/A keeps its promise.
    const tail = (file: typeof before) =>
      latin(file.bytes.subarray(file.trailerAt)).replace(/\d+\s+%%EOF/, "");
    expect(tail(after)).toBe(tail(before));
    expect(latin(bytes!).split("%%EOF")).toHaveLength(2);
    expect(bytes!.length - written.length).toBeLessThan(200);
  });

  it("a second run finds nothing to change", async () => {
    const original = fixture("bengali.pdf");
    const { bytes } = await restoreLetters(
      original,
      fixture("bengali.deep.pdf"),
    );
    expect((await restoreLetters(original, bytes!)).bytes).toBeNull();
  });
});

describe("the damage", () => {
  // Pairs read out of recorded files: original, how, Ghostscript's.
  it.each([
    ["0041", "char", 0, "0041"],
    ["09ae", "char", 0, "09ae"],
    ["0938094d", "char", 0, "0938384d"],
    ["0924094d0930", "char", 0, "094d4d54"],
    ["00660069", "char", 0, "66006900"],
    ["0985", "range", 0, "008d"],
    ["0926094d092f", "range", 0, "006f"],
    ["00660069", "range", 0, "006f"],
  ] as const)("%s as a %s is written %s + %s", (hex, how, offset, wrong) => {
    expect(ghostscriptLetters([...Buffer.from(hex, "hex")], how, offset)).toBe(
      wrong,
    );
  });
});

describe("which original a font is", () => {
  const ma = "ম"; // 09AE
  const ya = "য"; // 09AF
  const conjunct = "ক্ষ";

  it("two fonts of one name, one code, other letters: each gets its own", async () => {
    // Two subsets of a face in a joined report: 1, 2 and 3 in both.
    const fonts = [
      { name: "Kalpurush", letters: { 1: conjunct, 2: "ক", 3: "ন্ত" } },
      { name: "Kalpurush", letters: { 1: "স্ত", 2: "খ", 3: "ঙ্গ" } },
    ];
    expect((await restoredFrom(fonts)).letters).toEqual(
      fonts.map((f) => f.letters),
    );
    // In the other order too: the first of a name has no right to it.
    expect((await restoredFrom(fonts, [...fonts].reverse())).letters).toEqual(
      [...fonts].reverse().map((f) => f.letters),
    );
  });

  /** Two values the damage makes one: 0001 + 0004 is 0002 + 0003. */
  const twin = ["\u0905\u0001\u0905\u0004", "\u0905\u0002\u0905\u0003"];
  const damagedTwin = ghostscriptLetters(
    [...Buffer.from(utf16(twin[0]!), "hex")],
    "char",
  );

  it("the same wrong letters from two originals: the whole table decides", async () => {
    const fonts = [
      { name: "Face", letters: { 1: twin[0]!, 2: ma } },
      { name: "Face", letters: { 1: twin[1]!, 2: ya } },
    ];
    expect(utf16(twin[0]!)).not.toBe(utf16(twin[1]!));
    expect((await restoredFrom(fonts)).letters).toEqual(
      fonts.map((f) => f.letters),
    );
  });

  it("and decides alone when the widths fit neither", async () => {
    const fonts = [
      { name: "Face", letters: { 1: twin[0]!, 2: ma } },
      { name: "Face", letters: { 1: twin[1]!, 2: ya } },
    ];
    const wider = fonts.map((f) => ({ ...f, widths: { 1: 900, 2: 900 } }));
    expect((await restoredFrom(fonts, wider)).letters).toEqual(
      fonts.map((f) => f.letters),
    );
  });

  it("a font whose codes are not glyph numbers must explain the whole table", async () => {
    // Ghostscript numbers its glyphs anew, so one code may fit by chance.
    const written = [{ name: "Face", letters: { 1: conjunct, 2: "স্ত" } }];
    const other = { name: "Face", letters: { 1: conjunct, 2: "ঙ্গ" } };
    const encoding = "UniGB-UCS2-H";
    expect(
      (await restoredFrom([{ ...other, encoding }], written)).bytes,
    ).toBeNull();
    // Control: with glyph numbers the one code that fits is put right.
    expect((await restoredFrom([other], written)).report.restored).toBe(1);
  });

  it("then the widths", async () => {
    const fonts = [
      { name: "Face", letters: { 1: twin[0]! }, widths: { 1: 400 } },
      { name: "Face", letters: { 1: twin[1]! }, widths: { 1: 700 } },
    ];
    expect((await restoredFrom(fonts)).letters).toEqual(
      fonts.map((f) => f.letters),
    );
  });

  it("and with nothing to tell them apart, the entry stays", async () => {
    const fonts = [
      { name: "Face", letters: { 1: twin[0]!, 2: conjunct } },
      { name: "Face", letters: { 1: twin[1]!, 2: conjunct } },
    ];
    const { letters, report } = await restoredFrom(fonts);
    const kept = Buffer.from(damagedTwin, "hex").swap16().toString("utf16le");
    // The code they agree on is put right in the same table.
    expect(letters).toEqual([
      { 1: kept, 2: conjunct },
      { 1: kept, 2: conjunct },
    ]);
    expect(report).toMatchObject({ restored: 2, unsure: 2 });
  });

  it("a table that is not the original's damaged is left alone", async () => {
    const { letters, bytes } = await restoredFrom(
      [{ name: "Face", letters: { 1: conjunct } }],
      [{ name: "Face", letters: { 1: "স্ত" } }],
    );
    expect(bytes).toBeNull();
    expect(letters[0]![1]).not.toBe(conjunct);
  });

  it("a font of another name is not asked", async () => {
    const { bytes, report } = await restoredFrom(
      [{ name: "Face", letters: { 1: conjunct } }],
      [{ name: "Other", letters: { 1: conjunct } }],
    );
    expect(bytes).toBeNull();
    expect(report.fonts).toBe(0);
  });
});

describe("a font that lost its table", () => {
  const face = { name: "Face", letters: { 1: "ক", 2: "ক্ষ" } };
  const restored = async (originals: FontSpec[], written: FontSpec[]) => {
    const given = ghostscriptPdf(written, true);
    const { bytes } = await restoreLetters(originalPdf(originals), given);
    return bytes && lettersIn(bytes);
  };

  it("gets it back, for the codes it uses", async () => {
    const more = { ...face, letters: { ...face.letters, 9: "Z" } };
    expect(await restored([more], [face])).toEqual([face.letters]);
  });

  it("gets none when two of its name disagree", async () => {
    const other = { name: "Face", letters: { 1: "খ", 2: "ক্ষ" } };
    expect(await restored([face, other], [face])).toBeNull();
    // Control: the widths tell them apart.
    expect(
      await restored([face, { ...other, widths: { 1: 300, 2: 300 } }], [face]),
    ).toEqual([face.letters]);
  });

  it("gets none when an original of its name has no table", async () => {
    const bare = { name: "Face", widths: { 1: 500, 2: 500 } };
    expect(await restored([face, bare], [face])).toBeNull();
  });

  it("gets none when the widths are other glyphs'", async () => {
    expect(
      await restored([face], [{ ...face, widths: { 1: 500, 2: 620 } }]),
    ).toBeNull();
  });
});

describe("no code gets a letter from nowhere", () => {
  it("holds over many made files with fonts of one name", async () => {
    // A fixed sequence: the same files on every run.
    let state = 7;
    const next = (n: number) => (state = (state * 48271) % 2147483647) % n;
    const word = () =>
      Array.from({ length: 1 + next(3) }, () =>
        String.fromCharCode(0x985 + next(24)),
      ).join("");
    let restored = 0;
    for (let round = 0; round < 60; round += 1) {
      const fonts = Array.from({ length: 1 + next(4) }, () => ({
        name: "Face",
        letters: Object.fromEntries(
          Array.from({ length: 1 + next(4) }, (_, i) => [i + 1, word()]),
        ),
      }));
      const { letters, report, given } = await restoredFrom(fonts);
      restored += report.restored;
      const wrong = await lettersIn(given);
      letters.forEach((font, i) => {
        for (const [code, text] of Object.entries(font))
          expect([
            wrong[i]![Number(code)],
            fonts[i]!.letters[Number(code)],
          ]).toContain(text);
      });
    }
    expect(restored).toBeGreaterThan(100);
  });
});

describe("the table", () => {
  it("reads codes, ranges, lists, comments, and a surrogate pair", () => {
    const { entries, codeBytes } = table(`%<01> <0058>
/Name (a \\) <02> string) def
1 begincodespacerange <00> <FF> endcodespacerange
2 beginbfchar <01> <D835DC00> <02> /space endbfchar
2 beginbfrange <10> <12> <0061> <20> <21> [<0062> <00660069>] endbfrange`);
    expect(codeBytes).toBe(1);
    expect([...entries].map(([c, e]) => [c, e.letters])).toEqual([
      [1, "d835dc00"],
      [0x10, "0061"],
      [0x11, "0062"],
      [0x12, "0063"],
      [0x20, "0062"],
      [0x21, "00660069"],
    ]);
  });

  it("is written so that it reads the same", () => {
    const letters = new Map<number, string>();
    for (let code = 1; code < 700; code += 1)
      if (code % 13)
        letters.set(
          code,
          code % 7 ? (0x900 + code).toString(16).padStart(4, "0") : "0915094d",
        );
    const text = writeToUnicode(letters, 2);
    expect(
      new Map([...table(text).entries].map(([c, e]) => [c, e.letters])),
    ).toEqual(letters);
    const blocks = [...text.matchAll(/^(\d+) begin(?:bfchar|bfrange)$/gm)];
    expect(blocks.length).toBeGreaterThan(2);
    for (const [, lines] of blocks) expect(Number(lines)).toBeLessThan(101);
  });

  it("stops at the budget, however few bytes ask for more", () => {
    const greedy = `1 beginbfrange ${"<0000> <FFFF> <0041> ".repeat(50)} endbfrange`;
    expect(() => table(greedy, 100_000)).toThrow(TableTooLargeError);
  });
});

describe("a file this cannot edit for certain is left", () => {
  const fonts = [{ name: "Face", letters: { 1: "ক্ষ" } }];
  const written = ghostscriptPdf(fonts);

  it("opens one Ghostscript wrote, and no other shape", () => {
    const text = latin(written);
    const open = (t: string) =>
      openGsFile(new Uint8Array(Buffer.from(t, "latin1")));
    expect(open(text)).not.toBeNull();
    expect(open(text.replace("/Root", "/Prev 9 /Root"))).toBeNull();
    expect(open(text.replace("%%EOF\n", "%%EOF\n1 0 obj"))).toBeNull();
    expect(open(text.replace("/Size", "/Sise"))).toBeNull();
    expect(open("%PDF-1.7\n%%EOF")).toBeNull();
  });

  it("refuses an object that is not where the table says", () => {
    const file = openGsFile(written)!;
    file.offsets.set(4, file.offsets.get(5)!);
    expect(
      changeGsFile(file, {
        streams: new Map([[4, new Uint8Array(3)]]),
        tables: new Map(),
      }),
    ).toBeNull();
  });
});
