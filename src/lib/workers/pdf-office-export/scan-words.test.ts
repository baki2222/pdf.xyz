// @vitest-environment node
// @native-canvas
/**
 * What `./scan-words` writes for the glyphs of a page in an Indian script, and
 * what `./page-scan` makes of it (2026-12-27).
 *
 * Until then a slide had pdf.js's letters: of 9,512 words that Word, Chrome and
 * LibreOffice had printed, 2,764 were cut in two or had a letter that was not
 * there. These are the same three programs' files, held to what was typed.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PDFDict, PDFDocument, PDFName, PDFNumber } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  cutWordsPage,
  cutWordsPages,
  missingFrom,
  typedWords,
} from "@/tests/cut-words";
import bengaliLines from "@/tests/fixtures/bangla-text/lines.json";
import printed from "@/tests/fixtures/named-letters/lines.json";
import { INDIC_FILES, INDIC_LINES, indicFile } from "@/tests/indic-lines";
import { partsOf, recordedPoppler } from "@/tests/left-to-right-table-pins";
import {
  pageOf,
  rewritten,
  says,
  withoutNames,
} from "@/tests/named-letters-page";
import { decodeXmlEntities } from "../pdf-text/parse";
import { runPdfOfficeExport } from "./engine";
import { pdfOfficeExportDeps } from "./native";
import {
  scannedPageText,
  scanPdfPages,
  type ScannedTextLine,
} from "./page-scan";
import { openNodePdf } from "./pdfjs-node";
import { scanWords } from "./scan-words";

const FIXTURES = "src/tests/fixtures";
const INDIC = /[\u0900-\u0dff]/u;
const ACCENT = /[\u0300-\u036f]/;
const read = (file: string) => new Uint8Array(readFileSync(file));

const linesOf = async (bytes: Uint8Array): Promise<ScannedTextLine[]> =>
  (await scanPdfPages(bytes)).pages.flatMap((page) =>
    page.items.filter((i): i is ScannedTextLine => i.kind === "text"),
  );
const textOf = async (bytes: Uint8Array) =>
  (await scanPdfPages(bytes)).pages.map(scannedPageText).join("\n");
const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean);

/** Every page whose lines were typed by us. */
const PAGES = [
  ...cutWordsPages()
    .filter((page) => page.typed)
    .map(({ name, bytes, typed }) => ({ name, bytes, typed: typed! })),
  ...INDIC_FILES.map((name) => ({
    name: `indic-lines/${name}`,
    bytes: indicFile(name),
    typed: INDIC_LINES[name],
  })),
  ...(["bengali", "hindi"] as const).map((name) => ({
    name: `named-letters/${name}`,
    bytes: read(`${FIXTURES}/named-letters/${name}.pdf`),
    typed: printed[name] as string[],
  })),
  {
    name: "bangla-text/chromium-noto-bengali",
    bytes: read(`${FIXTURES}/bangla-text/chromium-noto-bengali.pdf`),
    typed: bengaliLines as string[],
  },
];

/**
 * The typed words that are still not on the slide, and why. In Kannada and
 * Telugu the letters of one word stand as far apart as two words do elsewhere.
 */
const STILL: Record<string, number> = {
  "chrome-kannada": 4,
  "indic-lines/word-telugu": 8,
  "indic-lines/word-south": 2,
  "indic-lines/chrome-south": 4,
  "indic-lines/word-telugu-names": 2,
  "indic-lines/word-kannada-names": 3,
  "indic-lines/chrome-telugu-names": 9,
  // In Noto Sans Bengali the end of "ক্ত" and "ক্র" hangs 0.2 em over what
  // follows, as wide as the gap between two cells: "ডাক্তার", "শুক্রবার".
  "named-letters/bengali": 3,
  // Cells that touch, or stand less than 0.12 em apart, are one piece of text.
  "indic-lines/excel-c4": 10,
  "indic-lines/excel-narrow": 17,
  "indic-lines/excel-tiny": 22,
};

describe("the words on a slide, against the words that were typed", () => {
  it("HEALTH: pages of all three programs, in eight scripts", () => {
    expect(PAGES.length).toBeGreaterThanOrEqual(40);
    for (const program of ["word", "chrome", "writer"])
      expect(PAGES.some((p) => p.name.includes(program))).toBe(true);
    const typed = PAGES.flatMap((p) => p.typed).join("");
    for (const script of ["Bengali", "Devanagari", "Tamil", "Gujarati"])
      expect(typed).toMatch(new RegExp(`\\p{Script=${script}}`, "u"));
    for (const script of ["Gurmukhi", "Malayalam", "Kannada", "Telugu"])
      expect(typed).toMatch(new RegExp(`\\p{Script=${script}}`, "u"));
    expect(PAGES.map((p) => p.name)).toEqual(
      expect.arrayContaining(Object.keys(STILL)),
    );
  });

  it.each(PAGES.map((page) => [page.name, page] as const))(
    "%s",
    async (name, { bytes, typed }) => {
      const words = typedWords(typed);
      expect(words.length).toBeGreaterThan(8);
      expect(
        missingFrom(words, wordsIn(await textOf(bytes))).length,
      ).toBeLessThanOrEqual(STILL[name] ?? 0);
    },
  );

  it("CONTROL: without the names in the file most of a Chrome page is not", async () => {
    const page = cutWordsPage("chrome-noto-bengali");
    const slide = await textOf(await withoutNames(page.bytes));
    expect(
      missingFrom(typedWords(page.typed!), wordsIn(slide)).length,
    ).toBeGreaterThan(5);
  });

  it.each(["word-bengali", "chrome-bengali", "writer-bengali", "word-hindi"])(
    "%s, read back from the finished .pptx",
    async (name) => {
      const page = cutWordsPage(name);
      const { seams } = recordedPoppler({
        bbox: page.xhtml,
        layout: page.layout,
      });
      const run = await runPdfOfficeExport(
        "pdf-to-powerpoint",
        page.bytes,
        pdfOfficeExportDeps({}, seams),
      );
      if (!run.ok) throw new Error(run.message);
      const parts = await partsOf(run.output);
      const slides = Object.keys(parts).filter((part) =>
        /slides\/slide\d+\.xml$/.test(part),
      );
      expect(slides.length).toBeGreaterThan(0);
      const text = slides
        .map((part) =>
          parts[part]!.replace(/<\/a:p>|<a:br\/?>/g, "\n").replace(
            /<[^>]*>/g,
            "",
          ),
        )
        .join("\n");
      expect(
        missingFrom(typedWords(page.typed!), wordsIn(decodeXmlEntities(text))),
      ).toEqual([]);
    },
  );
});

/* ------------------------------------------------------------------ *
 *  Word's shapes: the font of `indic-lines/word-brackets.pdf`
 * ------------------------------------------------------------------ */

/** Codes in it, by what they are. */
const SHAPES = {
  ka: "000A",
  na: "000C",
  /** A vowel sign that is written after its letter. */
  o: "0006",
  /** One that no letter is known for. */
  nameless: "0060",
  dash: "0024",
  /** A space, as wide as 0.274 em. */
  space: "0004",
  /** The shape of a joined letter that is called a space. */
  sign: "000D",
  /** A blank that is called "(", and its shape, which is called a space. */
  blank: "0015",
  ink: "0016",
};
type Shape = keyof typeof SHAPES;
/** What a line of them under that page is; a number moves the pen, in ems. */
const word = async (...parts: (Shape | number | string)[]) => {
  const inside = parts
    .map((part) =>
      typeof part === "number"
        ? `[${-1000 * part}] TJ`
        : part in SHAPES
          ? `<${SHAPES[part as Shape]}> Tj`
          : part,
    )
    .join(" ");
  const page = await rewritten(
    indicFile("word-brackets"),
    /$/,
    ` q BT /F1 10 Tf 1 0 0 1 100 100 Tm 0 g ${inside} ET Q`,
  );
  return (await linesOf(page)).filter((l) => l.y > 640);
};
const wordText = async (...parts: (Shape | number | string)[]) =>
  (await word(...parts))
    .map((l) => l.runs.map((r) => r.text).join(""))
    .join("\n");

describe("the shapes Word calls spaces", () => {
  it("HEALTH: letters, a space, and a gap", async () => {
    expect(await wordText("ka", "na")).toBe("কন");
    expect(await wordText("ka", "space", "na")).toBe("ক ন");
    expect(await wordText("ka", 0.2, "na")).toBe("ক ন");
    expect(await wordText("ka", 0.15, "na")).toBe("কন");
  });

  it("the shape of a joined letter is none, where an Indian letter follows", async () => {
    expect(await wordText("ka", "sign", "o", "na")).toBe("কোন");
    // Drawn over the letter before it, so it is no space either way.
    expect(await wordText("ka", -0.3, "sign", "na")).toBe("কন");
    expect(await wordText("ka", -0.3, "sign", "dash")).toBe("ক -");
  });

  it("nor is the shape of a bracket, whatever follows", async () => {
    expect(await wordText("na", "blank", -0.274, "ink", "dash")).toBe("ন(-");
    expect(await wordText("na", "blank", -0.274, "ink", "na")).toBe("ন(ন");
  });

  it("two spaces are not written where one of them was a shape", async () => {
    expect(await wordText("ka", "space", -0.45, "sign", 0.3, "na")).toBe("ক ন");
  });

  it("a blank with room of its own is the space before what it is called", async () => {
    // Word: a blank called "(" 0.27 wide, and then the bracket itself.
    expect(await wordText("ka", "blank", "ink", "na")).toBe("ক (ন");
    expect(await wordText("ka", "blank", -0.274, "ink", "na")).toBe("ক(ন");
  });

  it("not on a page of blanks, and not at the end of a line", async () => {
    expect(await wordText("ka", "blank", "blank", "na")).toBe("ক((ন");
    // The next letter is on the line below, further to the right.
    expect(await wordText("ka", "blank", "20 -20 Td", "na")).toBe("ক(\nন");
  });

  it("a space that the next letter stands on is no space", async () => {
    expect(await wordText("ka", "space", -0.45, "na")).toBe("কন");
    // One that reaches a little into it is.
    expect(await wordText("ka", "space", -0.34, "na")).toBe("ক ন");
    expect(await wordText("ka", 0.1, "space", -0.324, "na")).toBe("ক ন");
  });

  it("a sign without a width begins no word, with a letter or without one", async () => {
    // pdf.js gives a shape that no letter is known for the letter of its code.
    const thin = (shape: Shape) => ["0 Tz", shape, "100 Tz"] as const;
    expect(await wordText("ka", 0.3, ...thin("o"), "na")).toBe("কোন");
    expect(await wordText("ka", 0.3, ...thin("nameless"), "na")).toBe("ক`ন");
    // CONTROL: with its width it does.
    expect(await wordText("ka", 0.3, "nameless", "na")).toBe("ক `ন");
    // And a joined letter's shape before it is no space.
    expect(await wordText("ka", -0.3, "sign", "nameless")).toBe("ক`");
  });

  it("a line that begins with one has not its colour, and one of nothing else is none", async () => {
    const begins = await word("1 0 0 rg", "ink", "0 g", "ka");
    expect(begins.map((l) => l.runs.map((r) => [r.text, r.color]))).toEqual([
      [["ক", "000000"]],
    ]);
    expect(await word("ink")).toEqual([]);
  });
});

describe("two cells of a table", () => {
  /** "ক", and "ন" in a text object of its own `gap` ems after it. */
  const cells = (gap: number) => {
    const at = 100 + 10 * gap;
    return ["ka", `ET BT /F1 10 Tf 1 0 0 1 ${at} 100 Tm`, "na"] as const;
  };

  it("stay two where the page shows a gap, however narrow", async () => {
    // The browser's own table: a pixel of padding on each side of letters of
    // 16 pixels, 0.125 em.
    const [ka] = await word("ka");
    const wide = ka!.width / 10;
    expect(await wordText(...cells(wide + 0.124))).toBe("ক ন");
    // CONTROL: less is no gap that is seen, and in one text object a word may
    // have one inside it.
    expect(await wordText(...cells(wide + 0.11))).toBe("কন");
    expect(await wordText("ka", 0.13, "na")).toBe("কন");
  });

  it("that begin with a sign are none: it belongs to the letter before", async () => {
    const [ka] = await word("ka");
    const at = 100 + ka!.width + 1.5;
    expect(
      await wordText(
        "ka",
        `ET BT /F1 10 Tf 1 0 0 1 ${at} 100 Tm`,
        "0 Tz",
        "o",
        "100 Tz",
        "na",
      ),
    ).toBe("কোন");
  });
});

describe("a sign that is cut off with its cell", () => {
  it("is on the slide with its letter", async () => {
    // Word cuts a cell off where its letters end, and draws a sign without a
    // width a hair after that: "দূ" was "দ".
    const [ka] = await word("ka");
    const shut = 100 + ka!.width;
    const cell = async (clip: number, from = 100, ...more: string[]) =>
      (
        await word(
          `ET 0 0 ${clip} 800 re W n BT /F1 10 Tf 1 0 0 1 ${from} 100 Tm`,
          "ka",
          0.05,
          "0 Tz",
          "o",
          ...more,
        )
      )
        .map((l) => l.runs.map((r) => r.text).join(""))
        .join();
    expect(await cell(shut)).toBe("কো");
    // CONTROLS: a letter behind the sign is off, and so may all of it be.
    expect(await cell(shut, 100, "100 Tz", "na")).toBe("কো");
    expect(await cell(shut, 100 + 3 * ka!.width)).toBe("");
  });
});

describe("a file that is locked against changes", () => {
  it("has its words whole too: pdf-lib is given a decrypted copy", async () => {
    const locked = read(`${FIXTURES}/locked-indic/chrome-noto.pdf`);
    const lib = await PDFDocument.load(locked, { ignoreEncryption: true });
    expect(lib.isEncrypted).toBe(true);
    const text = await textOf(locked);
    expect(text).toBe(await textOf(indicFile("chrome-noto")));
    expect(
      missingFrom(typedWords(INDIC_LINES["chrome-noto"]), wordsIn(text)),
    ).toEqual([]);
  });
});

/** A page of a few shapes: see `named-letters-page.ts`. */
const line = (inside: string) => `BT /F 20 Tf 20 50 Td ${inside} ET`;
const small = async (
  inside: string,
  more?: Record<string, string>,
): Promise<string> => textOf(await pageOf(line(inside), undefined, more));

describe("a name for a cluster of shapes", () => {
  const NAMED = `${says("ল্য")} (x) Tj EMC`;

  it("is written once, for all of them", async () => {
    expect(await small(`(mu) Tj ${NAMED}`)).toBe("মূল্য");
    expect(await small(`(mu) Tj ${says("ল্য")} (lx) Tj EMC (m) Tj`)).toBe(
      "মূল্যম",
    );
  });

  it("the space at its edge stands between two words, and is written once", async () => {
    expect(await small(`(m) Tj ${says(" ল্য")} (x) Tj EMC`)).toBe("ম ল্য");
    expect(await small(`${says("ল্য ")} (x) Tj EMC (m) Tj`)).toBe("ল্য ম");
    expect(await small(`${says("ল্য ")} (x) Tj EMC ( m) Tj`)).toBe("ল্য ম");
    // CONTROL: no space in the name, none on the page.
    expect(await small(`${NAMED} (m) Tj`)).toBe("ল্যম");
  });

  // Until 2026-12-27 a slide had such a line as painted, and this name was left
  // out of it. It is read now (./right-to-left-lines), by the names as well.
  it("in Arabic or Hebrew is written where it names one shape", async () => {
    const seen = { s: "س" };
    expect(await small(`(m s) Tj`, seen)).toBe("ম س");
    expect(await small(`(m ) Tj ${says("سَ")} (s) Tj EMC`, seen)).toBe("ম سَ");
  });

  it("does not speak for a cluster inside another, nor for Latin shapes", async () => {
    // pdf.js's letter for "x" is no character that is seen.
    const nested = `${says("ল্য")} (l) Tj /P BMC (m) Tj EMC EMC`;
    expect(await small(nested)).toBe("লম");
    const latin = { a: "a", b: "b" };
    expect(await small(`(m ) Tj ${says("যত")} (ab) Tj EMC`, latin)).toBe(
      "ম ab",
    );
    expect(await small(`(m ) Tj ${says("cd")} (ab) Tj EMC`, latin)).toBe(
      "ম ab",
    );
  });

  it("is one word, however far apart its shapes are", async () => {
    const apart = `${says("ল্য")} [(l) -400 (l)] TJ EMC`;
    expect(await small(`(m) Tj ${apart} (m) Tj`)).toBe("মল্যম");
    // CONTROL: without the name those are two.
    expect(await small("(m) Tj [(l) -400 (l)] TJ (m) Tj")).toBe("মল লম");
  });

  it("keeps the room its other shapes take", async () => {
    const [one] = await linesOf(await pageOf(line(`(mull) Tj`)));
    const [two] = await linesOf(
      await pageOf(line(`(m) Tj ${says("ূল্য")} (ull) Tj EMC`)),
    );
    expect(two!.runs.map((r) => r.text).join("")).toBe("মূল্য");
    expect(two!.width).toBeCloseTo(one!.width, 5);
    expect(two!.runs[0]!.extent).toBeCloseTo(one!.runs[0]!.extent!, 5);
    // So the letters are not set apart to fill it.
    expect(two!.runs[0]!.spacing ?? 0).toBeCloseTo(0, 5);
  });
});

describe("a font with a letter at code 32", () => {
  const LETTER = { " ": "d" };

  it("has that letter on the slide", async () => {
    // pdf.js calls every glyph with this code a space: it was "go".
    expect(await small("(go ) Tj 50 0 Td (o ) Tj", LETTER)).toBe("god od");
    expect(await small("(m) Tj 40 0 Td ( og) Tj", LETTER)).toBe("ম dog");
  });

  it("CONTROL: and a space there is one, by any of its names", async () => {
    for (const space of [" ", "\u00a0", "\u200b"])
      expect((await small("(go og) Tj", { " ": space })).length).toBe(5);
    // The pen jumps after a space that is drawn: one space, not two.
    expect(await small("(go ) Tj 40 0 Td (o) Tj")).toBe("go o");
    // At the end of a line it is left out.
    expect(await small("(go ) Tj", { " ": "\u200b" })).toBe("go");
  });
});

describe("lines", () => {
  it("none is written without text", async () => {
    for (const page of PAGES)
      for (const { runs } of await linesOf(page.bytes)) {
        expect(runs.length, page.name).toBeGreaterThan(0);
        for (const run of runs) expect(run.text, page.name).not.toBe("");
      }
  }, 60_000);
});

/* ------------------------------------------------------------------ *
 *  When the page keeps pdf.js's letters
 * ------------------------------------------------------------------ */

async function parted(bytes: Uint8Array) {
  const { pdfjs, doc, close } = await openNodePdf(bytes, { maxImageSize: 1 });
  try {
    const ol = await (await doc.getPage(1)).getOperatorList();
    return {
      OPS: pdfjs.OPS,
      fnArray: [...ol.fnArray],
      argsArray: ol.argsArray,
    };
  } finally {
    await close();
  }
}

describe("a page stays as pdf.js reads it", () => {
  const CONTENT = line(`(mu) Tj ${says("ল্য")} (x) Tj EMC`);
  const setUp = async () => {
    const bytes = await pageOf(CONTENT);
    const { OPS, ...ol } = await parted(bytes);
    const doc = await PDFDocument.load(bytes);
    return { doc: async () => doc, ol, OPS };
  };

  it("CONTROL: this one does not", async () => {
    const { doc, ol, OPS } = await setUp();
    const words = [...(await scanWords(doc, 1, ol, OPS))!.values()].flat();
    expect(words.map((w) => w.text)).toEqual([undefined, undefined, "ল্য"]);
  });

  it("when the two readings differ in one glyph, or in one mark", async () => {
    const { doc, ol, OPS } = await setUp();
    const at = (fn: number) => ol.fnArray.indexOf(fn);
    const { fnArray, argsArray } = ol;
    const other = (change: (args: { originalCharCode: number }[]) => unknown) =>
      argsArray.map((args, i) =>
        i === at(OPS.showText) ? [change(args[0])] : args,
      );
    const without = (i: number) => ({
      fnArray: fnArray.filter((_, k) => k !== i),
      argsArray: argsArray.filter((_, k) => k !== i),
    });
    for (const [why, list] of Object.entries({
      "another code": {
        fnArray,
        argsArray: other(([a, ...rest]) => [
          { ...a, originalCharCode: 1 },
          ...rest,
        ]),
      },
      "the last glyph gone": {
        fnArray,
        argsArray: other((glyphs) => glyphs.slice(0, -1)),
      },
      "one glyph fewer": {
        fnArray,
        argsArray: other((glyphs) => glyphs.slice(1)),
      },
      "one glyph more": {
        fnArray,
        argsArray: other((glyphs) => [...glyphs, glyphs[0]]),
      },
      "a mark fewer": without(at(OPS.beginMarkedContentProps)),
      "the last mark gone": without(at(OPS.endMarkedContent)),
      "a mark of another kind": {
        fnArray: fnArray.map((fn) =>
          fn === OPS.beginMarkedContentProps ? OPS.beginMarkedContent : fn,
        ),
        argsArray,
      },
    }))
      expect(await scanWords(doc, 1, list, OPS), why).toBeNull();
  });

  it("when the file is encrypted, is not read by pdf-lib, or has no such page", async () => {
    const { doc, ol, OPS } = await setUp();
    expect(await scanWords(async () => null, 1, ol, OPS)).toBeNull();
    expect(await scanWords(doc, 2, ol, OPS)).toBeNull();
    const locked = Object.create(await doc(), {
      isEncrypted: { value: true },
    }) as PDFDocument;
    expect(await scanWords(async () => locked, 1, ol, OPS)).toBeNull();
  });

  it("not because there is an annotation on it", async () => {
    const doc = await PDFDocument.load(await pageOf(CONTENT));
    const { context } = doc;
    const page = doc.getPage(0);
    const appearance = context.register(
      context.stream("BT /F 20 Tf 5 5 Td (note) Tj ET", {
        Type: "XObject",
        Subtype: "Form",
        BBox: [0, 0, 80, 20],
        Resources: page.node.Resources()!,
      }),
    );
    page.node.addAnnot(
      context.register(
        context.obj({
          Type: "Annot",
          Subtype: "FreeText",
          Rect: [150, 10, 230, 30],
          F: 4,
          AP: { N: appearance },
        }),
      ),
    );
    expect(await textOf(await doc.save())).toBe("মূল্য\nnote");
  });
});

/* ------------------------------------------------------------------ *
 *  Every PDF of the repository
 * ------------------------------------------------------------------ */

const EVERY = ["src", "e2e"].flatMap((root) =>
  (readdirSync(root, { recursive: true }) as string[])
    .filter((name) => name.endsWith(".pdf"))
    .map((name) => path.join(root, name).split(path.sep).join("/")),
);

describe("the PDFs of this repository", () => {
  const seen = { without: 0, locked: 0 };
  const again: string[] = [];
  const accents: string[] = [];
  // In parts: all of them together are too long for one test on a busy machine.
  const PARTS = [0, 1, 2, 3, 4, 5, 6, 7];
  EVERY.sort();
  it.each(PARTS)(
    "only a page with an Indian script, or an accent drawn apart, is read again, and its slide has no hole (part %i)",
    async (part) => {
      for (const file of EVERY.filter((_, i) => i % PARTS.length === part)) {
        const bytes = read(file);
        const opened = await openNodePdf(bytes, { maxImageSize: 1 }).catch(
          () => null,
        );
        if (!opened) {
          seen.locked++;
          continue;
        }
        const { pdfjs, doc, close } = opened;
        let words = false;
        try {
          const lib = await PDFDocument.load(bytes, {
            ignoreEncryption: true,
          }).catch(() => null);
          for (let n = 1; n <= doc.numPages; n++) {
            const page = await doc.getPage(n);
            const { items } = await page.getTextContent();
            const has = items.some((i) => "str" in i && INDIC.test(i.str));
            const apart =
              !has && items.some((i) => "str" in i && ACCENT.test(i.str));
            if (apart) accents.push(file.replace(`${FIXTURES}/`, ""));
            let asked = 0;
            const counted = async () => {
              asked++;
              return lib;
            };
            const ol = await page.getOperatorList();
            const answer = await scanWords(counted, n, ol, pdfjs.OPS);
            if (!has && !apart) expect(answer, file).toBeNull();
            if (!has && !apart) expect(asked, file).toBe(0);
            words ||= answer !== null;
          }
        } finally {
          await close();
        }
        if (!words) {
          seen.without++;
          continue;
        }
        again.push(file.replace(`${FIXTURES}/`, ""));
        const slide = (await linesOf(bytes))
          .map(({ runs }) => runs.map((r) => r.text).join(""))
          .join("\n");
        // Their letters are lost in the files themselves: see their READMEs.
        if (!/library-one-object|gs-letters\//.test(file))
          expect(slide, file).not.toMatch(/(?!\n)\p{Cc}/u);
        expect(slide, file).not.toMatch(/ {2}|^ *$/m);
      }
    },
    60_000,
  );

  it("HEALTH: most have no such page, and many have", () => {
    // 48 of 193 when this was written.
    expect(seen.without).toBeGreaterThanOrEqual(130);
    expect(again.length).toBeGreaterThanOrEqual(45);
    expect(seen.locked).toBeLessThan(10);
    // Since 2026-12-27.
    expect(accents.sort()).toEqual([
      "chrome-lines/latin.pdf",
      "named-letters/accents.pdf",
    ]);
    expect(again).toEqual(
      expect.arrayContaining([
        "bangla-text/chromium-noto-bengali.pdf",
        "bangla-text/translate-job-bn.pdf",
        "bengali-lines/chrome-words.pdf",
        "bengali-lines/chrome.pdf",
        "named-letters/bengali.pdf",
        "named-letters/hindi.pdf",
      ]),
    );
  });
});

/**
 * Until 2026-12-27 these pages were read by pdf.js alone: of 5,300 words that
 * Chrome had printed in 25 fonts 373 were not on the slide as they were typed.
 */
describe("a letter whose accent is apart, or that looks like another", () => {
  const FONT = {
    a: "\u0430",
    e: "\u0259",
    j: "\u0436",
    n: "\u043d",
    o: "\u043e",
    r: "\u0440",
    w: "\u00b5",
    v: "\u03bf",
    y: "\u0438",
    z: "\0",
    g: "\u00ea",
    q: "\u0301",
    ê: "\u1ebf",
  };
  const slide = (inside: string) => small(inside, FONT);

  it("has every printed word of Chrome, in the made-up bold too", async () => {
    const bytes = read(`${FIXTURES}/named-letters/accents.pdf`);
    const typed = printed.accents.map((l) => l.replace(/<\/?b>/g, ""));
    expect(await textOf(bytes)).toBe(typed.join("\n"));
    // CONTROL: the names say it.
    expect(await textOf(await withoutNames(bytes))).not.toBe(typed.join("\n"));
  });

  it("is written as the file names it, where that is what is drawn", async () => {
    expect(await slide(`(ra) Tj ${says("\u0439")} (yz) Tj EMC (on) Tj`)).toBe(
      "\u0440\u0430\u0439\u043e\u043d",
    );
    expect(await slide(`(v) Tj ${says("\u03bc")} (w) Tj EMC`)).toBe(
      "\u03bf\u03bc",
    );
    // An accent that takes room is no space.
    expect(await slide(`(A) Tj ${says("\u1ebf")} (gq) Tj EMC (B) Tj`)).toBe(
      "A\u1ebfB",
    );
    // CONTROLS: a name that is not what is drawn, and one of another script.
    for (const name of ["\u043d\u043d", "\u09ae"])
      expect(await slide(`${says(name)} (rag) Tj EMC`)).toBe(
        "\u0440\u0430\u00ea",
      );
  });

  it("a cell that begins where its accent ends is another word", async () => {
    // The accent stands on the letter, whose end is 11.1 (0.56 em) from its start.
    const word = `1 0 0 1 20 50 Tm ${says("\u0439")} (y) Tj 1 0 0 1 28 50 Tm (z) Tj EMC`;
    const of = (x: number, between: string) =>
      slide(`${word} ${between} 1 0 0 1 ${x} 50 Tm (B) Tj`);
    expect(await of(38, "ET BT /F 20 Tf")).toBe("\u0439 B");
    // CONTROLS: the same place in one text, and a cell that touches the letter.
    expect(await of(38, "")).toBe("\u0439B");
    expect(await of(32, "ET BT /F 20 Tf")).toBe("\u0439B");
  });

  it("a Cyrillic schwa needs no name in a Cyrillic word", async () => {
    expect(await slide("(jene er) Tj")).toBe(
      "\u0436\u04d9\u043d\u04d9 \u04d9\u0440",
    );
    expect(await slide("(Ae e) Tj")).toBe("A\u0259 \u0259");
  });

  /** The page with `width` for its space, and half an em for all the rest. */
  const spaced = async (inside: string, width: number) => {
    const doc = await PDFDocument.load(
      await pageOf(line(inside), undefined, FONT),
    );
    const { context } = doc;
    for (const [, object] of context.enumerateIndirectObjects())
      if (object instanceof PDFDict && object.has(PDFName.of("BaseFont"))) {
        object.set(PDFName.of("FirstChar"), PDFNumber.of(32));
        object.set(PDFName.of("LastChar"), PDFNumber.of(255));
        const widths = Array.from({ length: 224 }, (_, i) => (i ? 500 : width));
        object.set(PDFName.of("Widths"), context.obj(widths));
      }
    return textOf(await doc.save());
  };

  it("an accent that Word calls a space is none", async () => {
    // Word draws it over the letter, which has it in its own name already.
    expect(await spaced("<ea> Tj (  ) Tj (B) Tj", 0)).toBe("\u1ebfB");
    // CONTROLS: a space has a width, and an A has no accent.
    expect(await spaced("<ea> Tj ( ) Tj (B) Tj", 250)).toBe("\u1ebf B");
    expect(await spaced("(A) Tj ( ) Tj (B) Tj", 0)).toBe("A B");
  });
});
