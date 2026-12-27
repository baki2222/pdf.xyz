// @vitest-environment node
// @native-canvas
import { readFileSync } from "node:fs";
import * as pdfLib from "pdf-lib";
import { decodePDFRawStream, PDFDocument, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import printed from "@/tests/fixtures/named-letters/lines.json";
import { covered, draw, wordsOn } from "@/tests/ink-words";
import { pageOf, says, withoutNames } from "@/tests/named-letters-page";
import { retypeEdit } from "@/tests/paragraph-pages";
import { exportEditedPdf, readExportFrames } from "./editor-export";
import { editorPdfjs, openEditorPdf } from "./editor/page-render";
import { ownText } from "./editor/content-edit";
import { findParagraphs, readPage, type NamedRun } from "./editor/paragraphs";
import { openRunStyles } from "./editor/run-styles";
import { findMatches, placeRuns, textEditFromRun } from "./editor/runs";
import { findTextMatches, readRedactText } from "./redact-find";
import { bareLetters, sameDrawing } from "./same-drawing";
import { namedLettersOf } from "./shaped-text";
import {
  extractPdfText,
  extractPdfTextItems,
  type PdfTextReader,
} from "./text";
import { findInItems, viewerSearchPattern } from "./viewer-search";

/**
 * Words whose accents are drawn apart, and a letter that shares its drawing
 * with one of another script, in everything that reads a page in the browser.
 *
 * Until 2026-12-27 "phố" from Chrome was four letters and an accent, "Tiếng" in
 * Georgia was cut in two, and a Kazakh "ә" came out as the Latin one: of 5,300
 * words in 25 fonts and four styles 374 were wrong in PDF to Text.
 */
const legacy = (() =>
  import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfTextReader;
const accents = () =>
  new Uint8Array(readFileSync("src/tests/fixtures/named-letters/accents.pdf"));
const lines = printed.accents.map((line) => line.replace(/<\/?b>/g, ""));

/** Letters of a font for `pageOf`: "z" is a shape that has none. */
const FONT = {
  a: "\u0430",
  b: "\u0431",
  e: "\u0259",
  E: "\u018f",
  j: "\u0436",
  k: "\u043a",
  n: "\u043d",
  o: "\u043e",
  r: "\u0440",
  y: "\u0438",
  z: "\0",
  g: "\u00ea",
  q: "\u0301",
  t: "\u0163",
  w: "\u00b5",
  v: "\u03bf",
};
const line = (inside: string) => `BT /F 20 Tf 20 50 Td ${inside} ET`;
const page = (inside: string) => pageOf(line(inside), undefined, FONT);
const textOf = async (bytes: Uint8Array) =>
  (await extractPdfText(bytes, legacy)).text;

describe("PDF to Text", () => {
  it("has every printed word, in one character for each letter, in the made-up bold too", async () => {
    const bytes = accents();
    expect(await textOf(bytes)).toBe(lines.join("\n"));
    // Control: the names say it.
    const drawn = await textOf(await withoutNames(bytes));
    expect(drawn).not.toBe(lines.join("\n"));
    expect(drawn.normalize("NFC")).toBe(lines.join("\n"));
  });

  it.each<[string, string, string]>([
    [
      "a shape without a letter is the accent",
      `(ra) Tj ${says("\u0439")} (yz) Tj EMC (on) Tj`,
      "\u0440\u0430\u0439\u043e\u043d",
    ],
    [
      "an accent with a width is no space",
      `(A) Tj ${says("\u1ebf")} (gq) Tj EMC 1 0 0 1 56 50 Tm (B) Tj`,
      "A\u1ebfB",
    ],
    [
      "an arrow over a letter, whose shape has no letter",
      `${says("\u03bf\u20d7")} (vz) Tj EMC (A) Tj`,
      "\u03bf\u20d7A",
    ],
    [
      "a Romanian letter that is called by its old name",
      `${says("\u021b")} (t) Tj EMC (A) Tj`,
      "\u021bA",
    ],
  ])("%s", async (_, inside, said) => {
    expect(await textOf(await page(inside))).toBe(said);
  });

  it("a name that is not what is drawn is not believed, beside a shape without a letter too", async () => {
    // "z" has no letter, so it may be an accent, and no more than that.
    const inside = `${says("\u043d\u0435\u0442")} (az) Tj EMC (v) Tj`;
    const text = await textOf(await page(inside));
    expect(text).toContain("\u0430");
    expect(text).not.toContain("\u043d");
  });

  it("a page that the second parser cannot read has its Cyrillic schwas", async () => {
    const items = ["\u0436", "\u0259\u043d "].map((str) => ({ str, width: 9 }));
    const broken = namedLettersOf(new Uint8Array([1, 2, 3]));
    const read = { getTextContent: async () => ({ items }) };
    const named = await broken(read as never, 1, items as never);
    expect(named!.items.map(({ str }) => str)).toEqual([
      "\u0436",
      "\u04d9\u043d ",
    ]);
  });

  it("a Latin schwa between Cyrillic letters is the Cyrillic one, whatever the file says", async () => {
    const plain = await page("(Eb jene erb) Tj");
    const said = "\u04d8\u0431 \u0436\u04d9\u043d\u04d9 \u04d9\u0440\u0431";
    expect(await textOf(plain)).toBe(said);
    // Two texts, in two fonts or not, are one word where nothing is between.
    expect(await textOf(await page("(j) Tj /P BMC (e) Tj EMC (n) Tj"))).toBe(
      "\u0436\u04d9\u043d",
    );
    // With a word that has no other letter the file must say so.
    expect(await textOf(await page("(e n) Tj"))).toBe("\u0259 \u043d");
    expect(
      await textOf(await page(`${says("\u04d9")} (e) Tj EMC ( n) Tj`)),
    ).toBe("\u04d9 \u043d");
  });

  it("the second parser is not asked for where nothing can be better", async () => {
    // An accent apart, and no name on the page; a name, and no such letter.
    for (const inside of ["(gq) Tj", `${says("Due")} (Pad) Tj EMC`]) {
      const { pages } = await extractPdfTextItems(
        await pageOf(line(inside), undefined, { ...FONT, a: "a" }),
        legacy,
      );
      expect(pages[0]!.drawn.length).toBeGreaterThan(0);
      expect(pages[0]!.named).toBeNull();
    }
  });
});

const MATCH = { matchCase: true, wholeWord: true };

describe("Find in Redact PDF and the PDF Viewer", () => {
  it("every printed word is found, and its boxes cover all of its ink", async () => {
    const bytes = accents();
    const drawn = await draw(bytes);
    const words = wordsOn(drawn, lines);
    expect(words).toHaveLength(6);
    const index = await readRedactText(bytes, legacy);
    for (const word of words) {
      const { matches } = findTextMatches(index, word.text, MATCH);
      expect(matches, word.text).toHaveLength(2);
      const own = covered(
        drawn,
        word,
        matches.flatMap((m) => m.rects),
      );
      expect(own.all).toBeGreaterThan(20);
      expect(own.all - own.under, word.text).toBeLessThan(own.all * 0.005);
    }
  });

  /** What the page says, what it draws, and a word that a reader sees. */
  const told: [string, string, string[]][] = [
    [`${says("\u0439")} (yz) Tj EMC`, "\u0439", []],
    [`(j) Tj ${says("\u04d9")} (e) Tj EMC`, "\u0436\u0259", ["\u0436\u04d9"]],
    [`(A) Tj ${says("\u0259")} (E) Tj EMC`, "A\u018f", []],
    [`(A) Tj ${says("\u021b")} (t) Tj EMC`, "A\u0163", ["A\u021b"]],
    [`(v) Tj ${says("\u03bc")} (w) Tj EMC`, "\u03bf\u03bc", []],
    [`(A) Tj ${says("\u1ebf")} (gq) Tj EMC`, "A\u00ea\u0301", ["A\u1ebf"]],
    // Names that are not what is drawn are not believed.
    [`${says("\u043d\u043d\u043d")} (rab) Tj EMC`, "\u0440\u0430\u0431", []],
    [`${says("\u00ea")} (gq) Tj EMC`, "\u00ea\u0301", ["\u1ebf"]],
    // Nor of a script that the page has none of: Bengali and Hebrew.
    ...["\u09ae", "\u05d0"].map((name): [string, string, string[]] => [
      `${says(name)} (rab) Tj EMC ( gq) Tj`,
      "\u0440\u0430\u0431",
      [],
    ]),
  ];
  it.each(told)(
    "a name never hides what is seen: %s",
    async (inside, seen, others) => {
      const bytes = await page(inside);
      const index = await readRedactText(bytes, legacy);
      const { named, drawn } = (await extractPdfTextItems(bytes, legacy))
        .pages[0]!;
      const read = (named?.items ?? drawn).map((i) => ({
        str: String(i.str),
        hasEOL: i.hasEOL === true,
      }));
      for (const word of [seen, ...others]) {
        const { matches } = findTextMatches(index, word, MATCH);
        expect(matches, word).toHaveLength(1);
        expect(matches[0]!.rects.length).toBeGreaterThan(0);
        const pattern = viewerSearchPattern(word, { matchCase: true })!;
        expect(findInItems(read, pattern), word).toHaveLength(1);
      }
    },
  );
});

it("PDF Viewer finds a letter by what is drawn, whatever name it lets through", () => {
  // Every letter with an accent, by its bare letter: those are what may be said
  // for each other.
  const groups = new Map<string, string[]>();
  for (let code = 0x20; code < 0x3000; code++) {
    const letter = String.fromCharCode(code);
    if (!/\p{L}/u.test(letter)) continue;
    const bare = bareLetters(letter);
    groups.set(bare, [...(groups.get(bare) ?? []), letter]);
  }
  /** One letter in each way that a font may have its shapes. */
  const drawings = (letter: string) => {
    const [base, ...accents] = [...letter.normalize("NFD")];
    const last = accents.pop();
    const rest = [base, ...accents].join("").normalize("NFC");
    const parts = last ? [rest + last, letter.normalize("NFD")] : [];
    const dotless = parts.map((p) => p.replace(/^[i\u0456]/, "\u0131"));
    return [...new Set([letter, ...parts, ...dotless])];
  };
  const hidden: string[] = [];
  let pairs = 0;
  for (const letters of groups.values())
    for (const drawn of letters.flatMap(drawings))
      for (const says of new Set(letters.map((l) => l.normalize("NFC")))) {
        if (says === drawn || !sameDrawing(says, drawn)) continue;
        pairs++;
        for (const typed of [drawn, drawn.normalize("NFC")]) {
          const pattern = viewerSearchPattern(typed, { matchCase: true })!;
          if (!findInItems([{ str: says, hasEOL: false }], pattern).length)
            hidden.push(`${typed} drawn, ${says} said`);
        }
      }
  expect(pairs).toBeGreaterThan(1000);
  expect(hidden).toEqual([]);
});

describe("a Bengali word in drawn order on the same page", () => {
  it("is read as it is without the accent beside it", async () => {
    // "i" is a sign that stands before its letter "m" on the page, and after it
    // in the word. Nothing says so here, for the name is of another letter.
    const of = async (name: string) => {
      const bytes = await page(`(imm) Tj ( A) Tj ${name} (gq) Tj EMC`);
      const index = await readRedactText(bytes, legacy);
      const found = findTextMatches(index, "\u09ae\u09bf\u09ae", MATCH);
      return {
        text: (await textOf(bytes)).normalize("NFC"),
        found: found.matches.map((m) => m.rects),
      };
    };
    const plain = await of("/P BMC");
    expect(await of(says("\u1ebf"))).toEqual(plain);
    expect(plain.found).toHaveLength(1);
  });
});

it("so is a line of Hebrew", async () => {
  // Drawn letter by letter from the right, with a narrow gap after the first.
  const word = "c@54.2 l@46.7 v@36.7 m@20"
    .split(" ")
    .map((at) => at.split("@"))
    .map(([letter, x]) => `1 0 0 1 ${x} 50 Tm (${letter}) Tj`);
  const of = async (name: string) =>
    textOf(
      await pageOf(
        `BT /F 20 Tf ${word.join(" ")} 1 0 0 1 100 20 Tm ${name} (gq) Tj EMC ET`,
        undefined,
        { ...FONT, m: "\u05dd", v: "\u05d5", l: "\u05dc", c: "\u05e9" },
      ),
    );
  const plain = (await of("/P BMC")).normalize("NFC");
  expect(plain).toContain("\u05e9 \u05dc\u05d5\u05dd");
  expect(await of(says("\u1ebf"))).toBe(plain);
});

describe("Edit PDF", () => {
  async function open(bytes: Uint8Array) {
    const real = editorPdfjs.load;
    editorPdfjs.load = legacy as unknown as typeof real;
    try {
      const doc = await openEditorPdf(bytes);
      const items = await doc.textContent(0);
      await doc.destroy();
      const [frame] = await readExportFrames(bytes);
      const styles = await openRunStyles(bytes);
      return placeRuns(0, items, frame!).map((run) => ({
        run,
        style: styles.style(0, run),
      }));
    } finally {
      editorPdfjs.load = real;
    }
  }

  it("offers the words that are seen, and finds them", async () => {
    const runs = await open(accents());
    expect(runs.map(({ run }) => run.str)).toContain("\u1ebf");
    expect(runs.filter(({ style }) => style.refusal !== null)).toEqual([]);
    const kazakh = await open(await page("(jene) Tj"));
    expect(kazakh.map(({ run }) => run.str)).toEqual([
      "\u0436\u04d9\u043d\u04d9",
    ]);
    const list = kazakh.map(({ run }) => ({
      key: "k",
      page: 0,
      text: run.str,
    }));
    for (const query of ["\u0436\u04d9", "\u0436\u0259"])
      expect(findMatches(list, query, true)).toHaveLength(1);
  });

  it("a letter that is drawn with an accent apart can be retyped", async () => {
    // Refused until 2026-12-27: its accent has no letter.
    const [only] = await open(await page(`${says("\u0439")} (yz) Tj EMC`));
    expect(only!.run.str).toBe("\u0439");
    expect(only!.style.refusal).toBeNull();
  });

  it("a retyped Kazakh word keeps its font and its letters, for every reader", async () => {
    const bytes = await page("(jene) Tj");
    const [{ run, style }] = (await open(bytes)) as [
      Awaited<ReturnType<typeof open>>[number],
    ];
    const typed = "\u04d9\u0436\u04d9";
    const { bytes: saved } = await exportEditedPdf(bytes, [
      textEditFromRun("one", run, style, typed),
    ]);
    expect(await textOf(saved)).toBe(typed);
    const drawn = (await PDFDocument.load(saved)).context
      .enumerateIndirectObjects()
      .flatMap(([, o]) =>
        o instanceof PDFRawStream ? [decodePDFRawStream(o).decode()] : [],
      )
      .map((b) => Buffer.from(b).toString("latin1"))
      .join("\n");
    // The font's own shape, and beside it what the letter is.
    expect(drawn.match(/\/ActualText <feff04d9>/g)).toHaveLength(2);
    expect(drawn).toContain("<65> Tj");
  });

  it.each([
    ["in one piece", "e"],
    // Chrome names each of them, and pdf.js ends a text there.
    ["cut at each schwa", `) Tj ${says("\u04d9")} (e) Tj EMC (`],
  ])("so does a paragraph %s, with its kerning", async (_, schwa) => {
    const words = "raben jene boran rabe jene ran beren joran ";
    const lines = [words, words, "raben jene."].map(
      (text, k) =>
        `1 0 0 1 20 ${80 - 14 * k} Tm (${text.trim().replaceAll("e", schwa)}) Tj`,
    );
    const bytes = await pageOf(
      `BT /F 11 Tf ${lines.join(" ")} ET`,
      undefined,
      FONT,
    );
    const { edit, p, set } = await retypeEdit(
      bytes,
      "\u0440\u0430\u0431\u04d9",
      (text) => text.replace(/^\S+/, "\u04d9\u0436\u04d9"),
    );
    expect(p.text).not.toContain("\u0259");
    expect(set.font).toBe("own");
    const { bytes: saved } = await exportEditedPdf(bytes, [edit]);
    const text = await textOf(saved);
    expect(text).toMatch(/^\u04d9\u0436\u04d9 \u0436\u04d9\u043d\u04d9 /);
    expect(text).not.toContain("\u0259");
  });
});

it("a paragraph with an accent apart is offered as before, whole or not", async () => {
  // The editor has the name, "\u0457", and the font a dotless i and two dots.
  const word = `k) Tj ${says("\u0457")} (hd) Tj EMC (n`;
  const plain = "raben kn boran rabe jene ran beren joran ";
  const of = async (name: string) => {
    const lines = [plain, plain, "raben kn."].map(
      (text, i) =>
        `1 0 0 1 20 ${80 - 14 * i} Tm (${text.trim().replace("kn", name)}) Tj`,
    );
    const bytes = await pageOf(`BT /F 11 Tf ${lines.join(" ")} ET`, undefined, {
      ...FONT,
      h: "\u0131",
      d: "\u0308",
    });
    const real = editorPdfjs.load;
    editorPdfjs.load = legacy as unknown as typeof real;
    try {
      const doc = await openEditorPdf(bytes.slice());
      const runs = (await doc.textContent(0)).filter(
        ({ str, width }) => str.trim() !== "" && width > 0,
      );
      await doc.destroy();
      const [page] = (await PDFDocument.load(bytes)).getPages();
      const found = findParagraphs(readPage(pdfLib, page!), runs as NamedRun[]);
      return {
        read: runs.map(({ str }) => str).join(""),
        offered: found.paragraphs.length,
      };
    } finally {
      editorPdfjs.load = real;
    }
  };
  const named = await of(word);
  expect(named.read).toContain("\u043a\u0457\u043d");
  expect(named.offered).toBe(1);
  // CONTROL: the same lines without such a letter.
  expect((await of("kn")).offered).toBe(1);
});

it("ownText moves the pen before a letter that has its name beside it", async () => {
  const font = { unicode: () => "\u0259", codeBytes: (c: number) => [c] };
  const codes = new Map([
    ["\u0259", 1],
    ["\u04d9", 1],
  ]);
  const text = (said: string, apart?: string) =>
    ownText(font as never, codes, said, (i) =>
      i === 1 ? (apart ?? null) : null,
    );
  expect(text("\u0259\u0259")).toBe("<0101> Tj");
  expect(text("\u0259\u0259", "50")).toBe("[<01> 50 <01>] TJ");
  expect(text("\u0259\u04d9", "50")).toBe(
    "[<01> 50] TJ /Span <</ActualText <feff04d9>>> BDC <01> Tj EMC",
  );
});
