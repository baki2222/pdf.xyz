// @vitest-environment node
// @native-canvas
/**
 * The letters Ghostscript gets wrong, put right: on recorded files of its own
 * (`src/tests/fixtures/gs-letters`), and on small ones made by its rule for
 * the cases no recorded file has.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";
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
  stream,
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

  // What Ghostscript does to a font's name: cut at 47 bytes, spaces out,
  // prefixes off; the bytes in small digits; "Anonymous" for none.
  it.each([
    ["name-chinese", "/#CB#CE#CC#E5", "+#cb#ce#cc#e5"],
    [
      "name-long",
      "/Noto#20Sans#20Bengali#20UI#20Condensed#20ExtraBold#20Italic#20Regular",
      "+NotoSansBengaliUICondensedExtraBoldItalic",
    ],
    ["name-none", null, "+Anonymous"],
  ])("%s: the font is found by its name", async (name, was, is) => {
    const original = fixture(`${name}.pdf`);
    const written = fixture(`${name}.plain.pdf`);
    // Health: the two files spell the name so.
    const names = (pdf: Uint8Array) =>
      new Set(latin(pdf).match(/\/BaseFont ?\/[^\s/>]+/g) ?? []);
    expect([...names(original)]).toEqual(was ? [`/BaseFont ${was}`] : []);
    expect([...names(written)]).toEqual([
      expect.stringMatching(/^\/BaseFont\/[A-Z]{6}\+/),
    ]);
    expect([...names(written)][0]!.slice(16)).toBe(is);
    // The three hold one text; pdf.js reads none from a font without a name.
    const expected = await pageTexts(fixture("name-chinese.pdf"));
    expect(expected.join("").length).toBeGreaterThan(20);
    expect(await pageTexts(written)).not.toEqual(expected);
    const { bytes, report } = await restoreLetters(original, written);
    expect(report.unsure).toBe(0);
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

describe("joined files: many fonts of one name", () => {
  /** In ranges, KA and JHA come out of Ghostscript as one value. */
  const [ka, ma, jha] = ["ক", "ম", "ঝ"];

  it("one letter put right does not speak against the original it came from", async () => {
    // B has no code 1, so it always fits it. Until 2026-12-27 A's repaired
    // code 1 was taken for Ghostscript's, A was dropped, and A's code 2
    // became B's letter: fluent, and wrong.
    const a: FontSpec = {
      name: "Face",
      ranges: true,
      letters: { 1: ma, 2: ka },
      widths: { 1: 500, 2: 400 },
    };
    const b: FontSpec = {
      name: "Face",
      ranges: true,
      letters: { 2: jha },
      widths: { 2: 700 },
    };
    const damaged = [ka, jha].map((letter) =>
      ghostscriptLetters([...Buffer.from(utf16(letter), "hex")], "range"),
    );
    expect(damaged[0]).toBe(damaged[1]);
    for (const fonts of [
      [a, b],
      [b, a],
    ])
      expect((await restoredFrom(fonts)).letters).toEqual(
        fonts.map((f) => f.letters),
      );
    // With one width for both, nothing tells them apart: it stays.
    const alike = [a, b].map((f) => ({ ...f, widths: { 1: 500, 2: 500 } }));
    const { letters } = await restoredFrom(alike);
    expect(letters[0]![1]).toBe(ma);
    expect(letters[0]![2]).not.toBe(jha);
    expect(letters[1]![2]).not.toBe(ka);
  });

  it("a hundred copies of one report, and seventy reports of their own", async () => {
    const copies = Array.from({ length: 100 }, () => ({
      name: "Face",
      letters: { 1: "ক্ষ", 2: "স্ত" },
    }));
    // Two letters each: some become one value, so widths decide.
    const own = Array.from({ length: 70 }, (_, n) => ({
      name: "Face",
      letters: {
        1: "ক্ষ",
        2: String.fromCharCode(0x995 + (n % 20), 0x9cd, 0x995 + n),
      },
      widths: { 1: 500, 2: 400 + 3 * n },
    }));
    for (const fonts of [copies, own]) {
      const { letters, report, given } = await restoredFrom(fonts);
      expect(await lettersIn(given)).not.toEqual(letters);
      expect(letters).toEqual(fonts.map((f) => f.letters));
      expect(report).toMatchObject({ unsure: 0, skipped: 0 });
    }
  });

  it("at the limit on the work, what is certain is kept and the rest stays", async () => {
    const fonts = Array.from({ length: 6 }, () => ({
      name: "Face",
      letters: { 1: "ক্ষ", 2: "স্ত" },
    }));
    const given = ghostscriptPdf(fonts);
    const { bytes, report } = await restoreLetters(
      originalPdf(fonts),
      given,
      5,
    );
    // Six copies count as one: two comparisons a font.
    expect(report).toMatchObject({ restored: 4, skipped: 4 });
    const damaged = await lettersIn(given);
    expect(await lettersIn(bytes!)).toEqual(
      fonts.map((f, n) => (n < 2 ? f.letters : damaged[n])),
    );
  });

  it("a one-byte font of the name is another font", async () => {
    const composite = { name: "Face", ranges: true, letters: { 1: ka } };
    const simple = { ...composite, letters: { 1: jha }, simple: true };
    const { letters } = await restoredFrom([composite, simple]);
    expect(letters).toEqual([composite.letters]);
    // Control: as a composite one, it leaves both without an answer.
    const { report } = await restoredFrom([
      composite,
      { ...simple, simple: false },
    ]);
    expect(report).toMatchObject({ restored: 0, unsure: 2 });
  });

  it("two fonts of the copy with one table: put right when both agree", async () => {
    const face = { name: "Face", letters: { 1: "ক্ষ" } };
    const other = { name: "Other", letters: { 1: "ক্ষ" } };
    const pair = [face, { ...other, shares: true }];
    expect((await restoredFrom([face, other], pair)).letters).toEqual([
      face.letters,
      face.letters,
    ]);
    // Of one that has no original by its name, nothing is known.
    expect((await restoredFrom([face], pair)).bytes).toBeNull();
    expect(
      (await restoredFrom([face], [other, { ...face, shares: true }])).bytes,
    ).toBeNull();
  });
});

describe("an original whose table is stored another way", () => {
  // Damaged, KA and JHA are one value, so B's table answers for A's font as
  // soon as A's own is passed over.
  const a: FontSpec = { name: "Face", ranges: true, letters: { 1: "ক" } };
  const b: FontSpec = { name: "Face", ranges: true, letters: { 1: "ঝ" } };
  const wide: FontSpec = { ...b, widths: { 1: 900 } };
  const hex = (data: string) =>
    `${Buffer.from(data, "latin1").toString("hex")}>`;
  const flate = (data: string) =>
    deflateSync(Buffer.from(data, "latin1")).toString("latin1");
  const run = async (first: FontSpec, second: FontSpec) =>
    (await restoredFrom([first, second])).letters;

  it.each<[string, (table: string) => string]>([
    ["hex", (t) => stream(hex(t), "/Filter /ASCIIHexDecode")],
    [
      "hex over Flate",
      (t) => stream(hex(flate(t)), "/Filter [/ASCIIHexDecode /FlateDecode]"),
    ],
    [
      "Flate that names no predictor",
      (t) =>
        stream(
          flate(t),
          "/Filter /FlateDecode /DecodeParms << /Predictor 1 >>",
        ),
    ],
  ])("%s: read", async (_name, stored) => {
    expect((await restoredFrom([{ ...a, stored }])).letters).toEqual([
      a.letters,
    ]);
    expect(await run({ ...a, stored }, wide)).toEqual([a.letters, b.letters]);
  });

  it.each<[string, Partial<FontSpec>]>([
    ["a filter not known here", { stored: (t) => stream(t, "/Filter /Other") }],
    [
      "a predictor",
      {
        stored: (t) =>
          stream(
            flate(t),
            "/Filter /FlateDecode /DecodeParms << /Predictor 12 >>",
          ),
      },
    ],
    [
      "a table that grows past the limit",
      {
        stored: (t) =>
          stream(flate(t + " ".repeat(5_000_000)), "/Filter /FlateDecode"),
      },
    ],
    [
      "and one that does so through two filters",
      {
        stored: (t) =>
          stream(
            hex(flate(t + " ".repeat(5_000_000))),
            "/Filter [/ASCIIHexDecode /FlateDecode]",
          ),
      },
    ],
    [
      "a table built on another",
      { table: "/Base usecmap 1 beginbfchar <0009> <0041> endbfchar endcmap" },
    ],
    [
      "a value far too long",
      {
        table: `1 beginbfchar <0001> <${"0995".repeat(200)}> endbfchar endcmap`,
      },
    ],
    ["a table cut off", { table: "1 beginbfchar <0009> <0041> endbfchar" }],
    ["a glyph's name", { table: "1 beginbfchar <0001> /ka endbfchar endcmap" }],
  ])("%s: not read, and no namesake answers for it", async (_name, how) => {
    // Both keep Ghostscript's: which font is the namesake's cannot be told.
    const kept = (await lettersIn(ghostscriptPdf([a, b])))[0]!;
    expect(kept[1]).not.toBe(a.letters![1]);
    expect(await run({ ...a, ...how }, b)).toEqual([kept, kept]);
    // Nor is it half believed when it is the only one.
    expect((await restoredFrom([{ ...a, ...how }])).bytes).toBeNull();
    // Control: a namesake of another width answers for itself alone.
    const apart = await run({ ...a, ...how }, wide);
    expect(apart[1]).toEqual(b.letters);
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

  it("nor for a code that one of its name has no letters for", async () => {
    // Two monospaced subsets, each with a glyph its table leaves out.
    const widths = { 1: 600, 2: 600, 3: 600 };
    const one = { name: "Face", widths, letters: { 1: "ক", 2: "ম" } };
    const two = { name: "Face", widths, letters: { 1: "ক", 3: "ট" } };
    const drawn = { name: "Face", letters: { 1: "x", 2: "x", 3: "x" }, widths };
    for (const font of [one, two])
      (font as FontSpec).table = `2 beginbfchar ${Object.entries(font.letters)
        .map(([n, text]) => `<000${n}> <${utf16(text)}>`)
        .join(" ")} endbfchar endcmap`;
    const originals = [one, two].map((f) => ({
      ...f,
      letters: drawn.letters,
    }));
    expect(await restored(originals, [drawn, drawn])).toEqual([
      { 1: "ক" },
      { 1: "ক" },
    ]);
    // Control: alone, each gives what it has.
    expect(await restored([originals[0]!], [drawn])).toEqual([one.letters]);
  });

  it("gets none from a table that is only half read", async () => {
    const half = {
      ...face,
      table: "/Base usecmap 1 beginbfchar <0001> <0995> endbfchar endcmap",
    };
    expect(await restored([half], [face])).toBeNull();
  });

  it("gets none when a code is not a glyph's number, in either file", async () => {
    const renumbered = { ...face, encoding: "UniGB-UCS2-H" };
    expect(await restored([renumbered], [face])).toBeNull();
    expect(await restored([face], [renumbered])).toBeNull();
    // Control: with glyph numbers in both it does.
    expect(await restored([face], [face])).toEqual([face.letters]);
  });

  it("gets nothing for code 0, the missing glyph", async () => {
    const zero = { name: "Face", letters: { 0: " ", 1: "ক" } };
    expect(await restored([zero], [zero])).toEqual([{ 1: "ক" }]);
  });

  it("gets none when the widths are other glyphs'", async () => {
    expect(
      await restored([face], [{ ...face, widths: { 1: 500, 2: 620 } }]),
    ).toBeNull();
  });
});

describe("no code gets a letter from nowhere", () => {
  // A fixed sequence: the same files on every run.
  const random = () => {
    let state = 7;
    return (n: number) => (state = (state * 48271) % 2147483647) % n;
  };

  // The second kind is Word's: values in ranges, where many letters become
  // one, and tables with gaps. The first alone cannot see a witness spoiled
  // by its own repairs.
  it.each([
    { name: "for each code, no gaps", ranges: false, gaps: 0, codes: 4 },
    { name: "in ranges, with gaps", ranges: true, gaps: 15, codes: 45 },
  ])("holds over many made files: $name", async ({ ranges, gaps, codes }) => {
    const next = random();
    const word = () =>
      Array.from({ length: ranges ? 1 : 1 + next(3) }, () =>
        String.fromCharCode(0x985 + next(24)),
      ).join("");
    let restored = 0;
    let alike = 0;
    for (let round = 0; round < 60; round += 1) {
      const fonts: FontSpec[] = Array.from({ length: 1 + next(4) }, () => {
        const last = 1 + next(codes);
        const letters: Record<number, string> = {};
        const widths: Record<number, number> = {};
        for (let code = 1; code <= last; code += 1) {
          // Few widths, so that they seldom decide alone.
          widths[code] = 400 + 100 * next(3);
          if (code === last || next(100) >= gaps) letters[code] = word();
        }
        return { name: "Face", ranges, letters, widths };
      });
      const { letters, report, given } = await restoredFrom(fonts);
      restored += report.restored;
      const wrong = await lettersIn(given);
      letters.forEach((font, i) => {
        for (const [code, text] of Object.entries(font)) {
          const [was, right] = [
            wrong[i]![Number(code)],
            fonts[i]!.letters![Number(code)],
          ];
          expect([was, right]).toContain(text);
          if (was !== right && text === right) alike += 1;
        }
      });
    }
    expect(restored).toBeGreaterThan(100);
    expect(alike).toBe(restored);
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

describe("the name a font has in the copy", () => {
  const letters = { 3: "ক্ষ", 4: "fi" };
  /** Is the font of this name found under that one? */
  const found = async (original: string, copy: string) => {
    const { report } = await restoredFrom(
      [{ name: original, letters }],
      [{ name: copy, letters }],
    );
    return report.fonts === 1 && report.restored > 0;
  };
  const B = "B".repeat(60);
  // As recorded. Each original also has a prefix of its own, seven of the bytes.
  it.each([
    ["two prefixes", "GHIJKL+Foo", "Foo"],
    ["a prefix of its own kind", "ABC123+Foo", "ABC123+Foo"],
    ["a prefix in small letters", "abcdef+Foo", "abcdef+Foo"],
    ["one cut at 47 bytes, the prefix counted", B, B.slice(0, 40)],
    ["two prefixes counted", `GHIJKL+${B}`, B.slice(0, 33)],
    ["cut first, and then the spaces", "B#20".repeat(30), "B".repeat(20)],
    ["a tab stays", "Foo#09Bar", "Foo#09Bar"],
    ["a byte that is a space elsewhere", "Foo#A0Bar", "Foo#a0Bar"],
    ["a # of its own", "Font#23cb", "Font#23cb"],
  ])("%s", async (_, original, copy) => {
    expect(await found(original, copy)).toBe(true);
  });

  it("is not the name of another font", async () => {
    expect(await found("Foo", "Fob")).toBe(false);
    expect(await found("Foo#09Bar", "FooBar")).toBe(false);
    expect(await found(B, B.slice(0, 39))).toBe(false);
    expect(await found(B, B.slice(0, 41))).toBe(false);
    // The copy's name is not cut again.
    expect(await found(B.slice(0, 40), B.slice(0, 45))).toBe(false);
  });

  // The two fonts of a composite one may differ in name: by the standard the
  // outer one also names the encoding, and not every program writes that.
  const inner = (name: string, descendant: string) => ({
    name,
    descendant,
    letters,
  });
  it.each([
    ["the copy adds the encoding", inner("Foo", "Foo"), "Foo-Identity-H"],
    [
      "both have the encoding",
      inner("Foo-Identity-H", "Foo"),
      "Foo-Identity-H",
    ],
    ["the copy drops the encoding", inner("Foo-Identity-H", "Foo"), "Foo"],
    ["the inner name is long", inner(`${B}-Identity-H`, B), B.slice(0, 40)],
  ])("a composite font: %s", async (_, original, copy) => {
    const kept = original.descendant.slice(0, 40);
    const { report } = await restoredFrom([original], [inner(copy, kept)]);
    expect(report).toMatchObject({ fonts: 1, restored: 2, unsure: 0 });
  });

  it("a composite font is found by its outer name too", async () => {
    const original = inner("Arial", "ArialMT");
    for (const name of ["Arial", "ArialMT"])
      expect(
        (await restoredFrom([original], [inner(name, name)])).report,
      ).toMatchObject({ fonts: 1, restored: 2 });
    expect(
      (await restoredFrom([original], [inner("Aria", "Aria")])).report.fonts,
    ).toBe(0);
  });

  it("two composite fonts alike but for the inner name are both asked", async () => {
    const fonts = [inner("Outer", "One"), inner("Outer", "Two")];
    const { report } = await restoredFrom(fonts, [inner("Two", "Two")]);
    expect(report).toMatchObject({ fonts: 1, restored: 2 });
  });

  it("a composite font with nothing inside does not stop the others", async () => {
    const fonts = [inner("Empty", "Empty"), inner("Foo", "Foo")];
    const original = latin(originalPdf(fonts)).replace(
      /\[<< \/Type \/Font .*?>>\]/,
      "[null]",
    );
    expect(original).toContain("/DescendantFonts [null]");
    const { report } = await restoreLetters(
      new Uint8Array(Buffer.from(original, "latin1")),
      ghostscriptPdf(fonts),
    );
    expect(report.restored).toBe(4);
  });

  it("an outer name that is another font's inner one gives no wrong letter", async () => {
    const [a, b] = [
      { ...inner("One", "Two"), letters: { 3: "ক্ষ" } },
      { ...inner("Two", "One"), letters: { 3: "ত্র" } },
    ];
    const { letters: got } = await restoredFrom([a!, b!]);
    expect(got.map((l) => l[3])).toEqual(["ক্ষ", "ত্র"]);
  });

  it("a drawn font has none in either file", async () => {
    const font = { name: "Foo", letters: { 3: "ক্ষ" }, simple: true };
    // As long as before, so every object is where the table says.
    const drawn = (pdf: Uint8Array) =>
      new Uint8Array(
        Buffer.from(
          latin(pdf).replace("/TrueType /BaseFont", "/Type3 /NoBaseFont "),
          "latin1",
        ),
      );
    const original = drawn(originalPdf([font]));
    expect(latin(original)).toContain("/Subtype /Type3");
    const { report } = await restoreLetters(
      original,
      drawn(ghostscriptPdf([font])),
    );
    expect(report).toMatchObject({ fonts: 1, restored: 1 });
  });

  it("two fonts whose names become one are namesakes", async () => {
    const one = { name: `${B}One`, letters: { 3: "ক্ষ" } };
    const two = { name: `${B}Two`, letters: { 3: "ত্র" } };
    const copy = B.slice(0, 40);
    const { letters: got, report } = await restoredFrom(
      [one, two],
      [
        { ...one, name: copy },
        { ...two, name: copy },
      ],
    );
    expect(report).toMatchObject({ fonts: 2, unsure: 0 });
    expect(got.map((l) => l[3])).toEqual(["ক্ষ", "ত্র"]);
  });
});
