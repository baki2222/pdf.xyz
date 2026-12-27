// @vitest-environment node
// @native-canvas
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import banglaLines from "@/tests/fixtures/bangla-text/lines.json";
import printed from "@/tests/fixtures/named-letters/lines.json";
import { pageOf, says } from "@/tests/named-letters-page";
import { awaitPdfjsDocument } from "./pdfjs";
import { PAGE_BUDGET } from "./named-letters";
import { namedLettersOf, SHAPED } from "./shaped-text";
import {
  extractPdfText,
  extractPdfTextItems,
  textItemsToPlainText,
  type PdfTextReader,
  type TextItemLike,
} from "./text";

/**
 * A page's text with the letters the file names (`./named-letters`).
 *
 * Until 2026-12-26 every tool read a Bengali or Hindi PDF from Chrome as
 * pdf.js gives it: joined letters missing, vowel signs before their letter,
 * spaces inside words. What each cluster of shapes says stands in the file.
 */
const legacy = (() =>
  import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfTextReader;
const NAMED = "src/tests/fixtures/named-letters";
const BANGLA = "src/tests/fixtures/bangla-text";
const read = (file: string) => new Uint8Array(readFileSync(file));

const wordsOf = (text: string) =>
  text.normalize("NFC").split(/\s+/).filter(Boolean);

/** How many of the words of `truth` stand in `text`, each used once. */
function right(truth: string, text: string): number {
  const have = wordsOf(text);
  return wordsOf(truth).filter((word) => {
    const at = have.indexOf(word);
    if (at >= 0) have.splice(at, 1);
    return at >= 0;
  }).length;
}

describe("words that come back exactly as they were printed", () => {
  // The file, what was printed, and how many words pdf.js alone gets right.
  it.each([
    [`${NAMED}/bengali.pdf`, printed.bengali.join("\n"), 13],
    [`${NAMED}/hindi.pdf`, printed.hindi.join("\n"), 16],
    [`${BANGLA}/chromium-noto-bengali.pdf`, banglaLines.join("\n"), 3],
    [
      `${BANGLA}/translate-job-bn.pdf`,
      readFileSync(`${BANGLA}/translate-job-bn.txt`, "utf8"),
      11,
    ],
  ])("%s: all of them", async (file, truth, before) => {
    const { pages } = await extractPdfTextItems(read(file), legacy);
    const all = wordsOf(truth).length;
    expect(all).toBeGreaterThan(8);
    const drawn = pages.map((p) => textItemsToPlainText(p.drawn)).join("\n");
    // What it was, so that "all of them" is a change and not the fixture.
    expect(right(truth, drawn)).toBe(before);
    const { text } = await extractPdfText(read(file), legacy);
    expect(right(truth, text)).toBe(all);
    expect(text).not.toContain("\0");
    // And nothing beside them.
    if (file.startsWith(NAMED)) expect(wordsOf(text)).toEqual(wordsOf(truth));
  });
});

/** Every PDF in the repository's fixtures, wherever a folder is added. */
const everyFixture = ["src", "e2e"].flatMap((root) =>
  readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".pdf"))
    .map((f) => path.join(root, f).split(path.sep).join("/")),
);

type Doc = Awaited<ReturnType<typeof open>>;
async function open(bytes: Uint8Array) {
  const pdfjs = await legacy();
  return awaitPdfjsDocument(
    pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 } as never) as never,
  ) as Promise<{
    numPages: number;
    getPage(n: number): Promise<{
      getTextContent(o?: object): Promise<{ items: TextItemLike[] }>;
    }>;
  }>;
}

describe("over every fixture", () => {
  it("asking pdf.js for the marks gives the same text, and a page without shaped letters or an accent apart is not read twice", async () => {
    expect(everyFixture.length).toBeGreaterThan(40);
    const seen = { plain: 0, shaped: 0, marks: 0, locked: 0 };
    /** Read twice since 2026-12-27. */
    const apart: string[] = [];
    for (const file of everyFixture) {
      const bytes = read(file);
      let doc: Doc;
      try {
        doc = await open(bytes);
      } catch {
        seen.locked++;
        continue;
      }
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        const { items } = await page.getTextContent();
        const { items: marked } = await page.getTextContent({
          includeMarkedContent: true,
        });
        const isMark = (i: TextItemLike) => typeof i.str !== "string";
        seen.marks += marked.filter(isMark).length;
        expect(
          marked.filter((i) => !isMark(i)),
          file,
        ).toEqual(items);

        const shaped = items.some((i) => SHAPED.test(String(i.str)));
        if (shaped) seen.shaped++;
        else if (items.some((i) => /[\u0300-\u036f]/.test(String(i.str))))
          apart.push(path.basename(file));
        else seen.plain++;
        let asked = 0;
        const counted = {
          getTextContent: (o: { includeMarkedContent: boolean }) => {
            asked++;
            return page.getTextContent(o);
          },
        };
        const named = await namedLettersOf(bytes)(counted, n, items);
        // Not one more call, so neither the marks nor the second parser.
        const again = shaped || apart.includes(path.basename(file));
        expect(asked, file).toBe(again ? 1 : 0);
        if (!again) expect(named, file).toBeNull();
      }
    }
    // Health: both kinds of page, marks, and few files that do not open.
    expect(seen.plain).toBeGreaterThan(40);
    expect(apart.sort()).toEqual(["accents.pdf", "latin.pdf"]);
    expect(seen.shaped).toBeGreaterThanOrEqual(8);
    expect(seen.marks).toBeGreaterThan(200);
    expect(seen.locked).toBeLessThan(everyFixture.length / 2);
  }, 120_000);
});

const textOf = async (
  content: string,
  form?: string,
  more?: Record<string, string>,
) => (await extractPdfText(await pageOf(content, form, more), legacy)).text;
const line = (inside: string) => `BT /F 20 Tf 20 50 Td ${inside} ET`;

describe("a span that names its shapes", () => {
  it("gives the letters it says", async () => {
    expect(await textOf(line(`(mu) Tj ${says("ল্য")} (x) Tj EMC`))).toBe(
      "মূল্য",
    );
  });

  it("also when the page names the list, and when a form draws it", async () => {
    for (const name of ["P", "P#23dd"])
      expect(await textOf(line(`(mu) Tj /Span /${name} BDC (x) Tj EMC`))).toBe(
        "মূল্য",
      );
    expect(
      await textOf("/X Do", line(`(mu) Tj ${says("ল্য")} (x) Tj EMC`)),
    ).toBe("মূল্য");
  });

  it("does not speak for shapes that have their own Latin letters", async () => {
    // One Bengali letter, so that the page is looked at.
    const content = line(`${says("public")} (secret) Tj EMC ( m) Tj`);
    expect(await textOf(content)).toBe("secret ম");
  });

  it.each([
    ["nothing", ""],
    ["a space", " "],
    ["a control character", "\u0001"],
    ["the sign for an unknown letter", "\ufffd"],
    // Until the review of 2026-12-26 these two took the note on unread letters
    // away and gave nothing for it.
    ["a full stop", "."],
    ["a space of no width", "\u200b"],
  ])("is not used when it says %s", async (_, said) => {
    expect(await textOf(line(`(m) Tj ${says(said)} (x) Tj EMC`))).toBe("ম\0");
  });

  it("is not used for more than its own shapes, or for two lines", async () => {
    // Marks inside the span: which of its shapes the text is for, nobody says.
    const outer = `${says("ল্য")} (x) Tj /Span BMC (m) Tj EMC EMC`;
    expect(await textOf(line(outer))).toContain("\0");
    const lines = `${says("ল্য")} (x) Tj 0 -30 Td (m) Tj EMC`;
    expect(await textOf(line(lines))).toBe("\0\nম");
  });

  it("an EMC too many does not move the names to other shapes", async () => {
    // pdf.js gives no marker for it, and neither may our own reading.
    const content = line(`EMC (m) Tj ${says("ল্য")} (x) Tj EMC`);
    expect(await textOf(content)).toBe("মল্য");
  });
});

describe("when the two readings cannot be put together", () => {
  it("a file that our own parser refuses keeps pdf.js's text", async () => {
    const page = await (await open(await pageOf(good))).getPage(1);
    const { items } = await page.getTextContent();
    const restricted = read(
      "src/tests/fixtures/restricted-pdf/qpdf-r6-aes256.pdf",
    );
    expect(await namedLettersOf(restricted)(page, 1, items)).toBeNull();
    // Control: with the file they are from, they are read.
    const own = await namedLettersOf(await pageOf(good))(page, 1, items);
    expect(own).not.toBeNull();
  });

  const good = line(`(m) Tj ${says("ল্য")} (x) Tj EMC`);
  /** The named page, with `change` made to what pdf.js says. */
  async function withMarks(change: (marked: TextItemLike[]) => TextItemLike[]) {
    const bytes = await pageOf(good);
    const page = await (await open(bytes)).getPage(1);
    const { items } = await page.getTextContent();
    return namedLettersOf(bytes)(
      {
        getTextContent: async (o) => ({
          items: change((await page.getTextContent(o)).items),
        }),
      },
      1,
      items,
    );
  }
  type Mark = { type?: string; tag?: string };
  const kind = (i: TextItemLike) => (i as Mark).type;

  it("control: unchanged, they are", async () => {
    const named = await withMarks((m) => m);
    expect(textItemsToPlainText(named!.items)).toBe("মল্য");
    expect(named!.clusters).toHaveLength(1);
  });

  it.each<[string, (m: TextItemLike[]) => TextItemLike[]]>([
    [
      "a mark is missing",
      (m) => m.filter((i) => kind(i) !== "endMarkedContent"),
    ],
    [
      "the last mark is missing",
      (m) => m.slice(0, m.map((i) => kind(i) !== undefined).lastIndexOf(true)),
    ],
    [
      "a mark has another tag",
      (m) =>
        m.map((i) => (kind(i)?.startsWith("begin") ? { ...i, tag: "P" } : i)),
    ],
    [
      "a mark is of another kind",
      (m) =>
        m.map((i) =>
          kind(i)?.startsWith("begin")
            ? { ...i, type: "beginMarkedContent" }
            : i,
        ),
    ],
    [
      "there is one too many",
      (m) => [...m, { type: "endMarkedContent" } as TextItemLike],
    ],
    [
      "the text is not the same",
      (m) => m.map((i) => (i.str === "ম" ? { ...i, str: "ল" } : i)),
    ],
  ])("the page keeps pdf.js's text: %s", async (_, change) => {
    expect(await withMarks(change)).toBeNull();
  });
});

describe("spaces", () => {
  it("one that the page does not have goes, one it has stays", async () => {
    // pdf.js counts no width for the mark "u", and sees a gap before an "l"
    // that is put where the "u" ends.
    const next = "(mu) Tj 1 0 0 1 47.8 50 Tm (l) Tj";
    const { pages } = await extractPdfTextItems(
      await pageOf(line(next)),
      legacy,
    );
    expect(textItemsToPlainText(pages[0]!.drawn)).toMatch(/ূ ল/);
    expect(await textOf(line(next))).toBe("মূল");
    expect(await textOf(line("(mu l) Tj"))).toBe("মূ ল");
    // Moved on instead of a space that is drawn.
    expect(await textOf(line("(mu) Tj 1 0 0 1 54 50 Tm (l) Tj"))).toBe("মূ ল");
  });

  // Until the review of 2026-12-26 one drawn space on the page, in any font,
  // was enough to take these out: a page number did it to a whole page.
  it("a program that only moves on between words keeps them, beside a page number", async () => {
    const words = "[(mul) -330 (lum) -330 (mul)] TJ";
    const foot = "0 -30 Td (Page 1 of 9) Tj";
    expect(await textOf(line(words))).toBe("মূল লূম মূল");
    expect(await textOf(line(`${words} ${foot}`))).toBe(
      "মূল লূম মূল\nPage 1 of 9",
    );
  });

  it("on a page with names it is the font of the word that says how wide one is", async () => {
    const mark = `${says("ল্য")} (x) Tj EMC`;
    const words = "0 -24 Td [(mul) -200 (lum)] TJ";
    // Helvetica's own space is wider than this gap. A page number in it says
    // nothing of the words; a line of them with such a space does.
    expect(await textOf(line(`${mark} ${words} 0 -20 Td (1 of 9) Tj`))).toBe(
      "ল্য\nমূল লূম\n1 of 9",
    );
    expect(await textOf(line(`${mark} ${words} 0 -20 Td (m l) Tj`))).toBe(
      "ল্য\nমূললূম\nম ল",
    );
  });

  /** A shape with a mark in it: pdf.js does not look at what is before it. */
  const KU = { k: "কু" };

  it("a word of one cluster at the start of a line is a word by itself", async () => {
    const one = `${says("ক্রু")} (k) Tj EMC`;
    const lines = `(mul) Tj 0 -24 Td ${one} ( mul) Tj 0 -24 Td ${one} ( lum) Tj`;
    expect(await textOf(line(lines), undefined, KU)).toBe(
      "মূল\nক্রু মূল\nক্রু লূম",
    );
  });

  it("a line that is one word of one cluster does not join the line above", async () => {
    // pdf.js sees no new line before it, and none after it that is too late.
    const one = "0 -24 Td /P BMC (k) Tj EMC";
    expect(await textOf(line(`(mul) Tj ${one}`), undefined, KU)).toBe(
      "মূল\nকু",
    );
    expect(await textOf(line(`(mul) Tj ${one} ${one}`), undefined, KU)).toBe(
      "মূল\nকু\nকু",
    );
  });

  it("the cells of a table are two words, and letters set apart are one", async () => {
    // "mul" is 1.61 em wide: 0.7 em between the two, and 0.3.
    const cells = (dx: number) =>
      textOf(line(`(mul) Tj ${dx} 0 Td /P BMC (k) Tj EMC`), undefined, KU);
    expect(await cells(46)).toBe("মূল কু");
    expect(await cells(38)).toBe("মূলকু");
  });
});

describe("a line that is read from the right", () => {
  const F = "src/tests/fixtures/named-letters/hebrew.pdf";

  // Until 2026-12-27 this pinned the words from the far end of the line
  // ("הילדים לכל שלום"); `./right-to-left` reads them as they were typed.
  it("Hebrew from Chrome: the letters of each word are in order, and so are the words", async () => {
    const { text } = await extractPdfText(read(F), legacy);
    expect(text.normalize("NFC").split("\n")).toEqual(
      printed.hebrew.map((l) => l.normalize("NFC")),
    );
    const { pages } = await extractPdfTextItems(read(F), legacy);
    expect(right(printed.hebrew.join(" "), text)).toBe(13);
    // pdf.js alone has the vowel points at the wrong letters.
    expect(
      right(printed.hebrew.join(" "), textItemsToPlainText(pages[0]!.drawn)),
    ).toBe(8);
  });

  // Chrome draws the last letter first: "سلام" is given as m, a, l, s.
  const ARABIC = { s: "س", L: "ل", a: "ا", M: "م", b: "ب", d: "َ", ",": "،" };
  const run = (inside: string) => `/ReversedChars BMC ${inside} EMC`;
  const arabic = (content: string) => textOf(line(content), undefined, ARABIC);
  // "سَلام": the first letter has a sign, and the file names the two together.
  const marked = `(MaL) Tj ${says("سَ")} (x) Tj EMC`;

  it("a word with signs is put together from its end", async () => {
    expect(await arabic(run(marked))).toBe("سَلام");
  });

  it("also when a comma stands in it by itself", async () => {
    // pdf.js calls a piece of signs alone one that runs to the right, and that
    // left every letter of the line in the order it is drawn.
    const piece = (letter: string) => `/P BMC (${letter}) Tj EMC`;
    const inside = ["b", "a", "b", " ", ",", "M", "a", "L", "s"].map(piece);
    expect(await arabic(run(inside.join(" ")))).toBe("سلام، باب");
    // No line starts with one: at the right of a word it stays after it.
    expect(await arabic(run("/P BMC (bab) Tj EMC /P BMC (,) Tj EMC"))).toBe(
      "باب،",
    );
  });

  it("the space before a word on the page is after it in the text", async () => {
    // "باب سَلام", drawn from the left: the second word, a space, the first.
    expect(await arabic(run(`${marked} ( bab) Tj`))).toBe("باب سَلام");
    // And one that is only moved over, inside the name's own marks.
    const inside = `(bab) Tj ${says("سَ")} 48 0 Td (d) Tj EMC`;
    expect(await arabic(run(inside))).toBe("سَ باب");
  });

  it("a space that the page does not have goes, and the one beside it stays", async () => {
    // Before "s" the pen is put where it is: pdf.js counts no width for "d".
    const inside = "(Md) Tj 1 0 0 1 43.32 50 Tm [(sb) -330 (a)] TJ";
    expect(await arabic(run(inside))).toBe("ا بسَم");
  });
});

describe("a small file cannot make it do much work", () => {
  it("a long text beside every shape is not read for each of them", async () => {
    const long = "ক".repeat(20_000);
    const { text } = await extractPdfText(
      await pageOf(line(`(m) Tj ${`${says(long)} (x) Tj EMC `.repeat(3)}`)),
      legacy,
    );
    expect(text).toBe("ম\0\0\0");
    // Control: one that its shapes can stand for is.
    const short = "ক".repeat(20);
    expect(await textOf(line(`(m) Tj ${says(short)} (x) Tj EMC`))).toBe(
      `ম${short}`,
    );
  });

  it("many short pieces of text, on a page without marks, are each read once", async () => {
    // How many items every walk over a list has before it, added up: the same
    // number on a busy machine. (The page has one line drawn over and over.)
    const walks = ["filter", "map", "flatMap", "forEach", "some"] as const;
    const walked = async (pieces: number) => {
      const content = "(mul) Tj 1 0 0 1 20 50 Tm ".repeat(pieces);
      const bytes = await pageOf(`BT /F 1 Tf 20 50 Td ${content} ET`);
      let items = 0;
      const spies = walks.map((name) => {
        const walk = Array.prototype[name] as (...a: unknown[]) => unknown;
        return vi
          .spyOn(Array.prototype, name as "filter")
          .mockImplementation(function (this: unknown[], ...args: unknown[]) {
            items += this.length;
            return walk.apply(this, args) as never;
          });
      });
      try {
        const { text } = await extractPdfText(bytes, legacy);
        expect(text.match(/মূল/g)).toHaveLength(pieces);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      return items;
    };
    const few = await walked(100);
    expect(few).toBeGreaterThan(100);
    // Eight times the pieces, and not 64 times the work.
    const ratio = (await walked(800)) / few;
    expect(ratio).toBeGreaterThan(6);
    expect(ratio).toBeLessThan(12);
  }, 60_000);

  it("a page past its budget keeps pdf.js's text, and one within it does not", async () => {
    const letters = 2_000;
    const form = `${line(`${says("ল্য")} (x) Tj EMC`)} BT /F 1 Tf (${"m".repeat(letters)}) Tj ET`;
    const drawn = (times: number) => textOf("/X Do ".repeat(times), form);
    // A letter counts for four.
    const most = Math.ceil(PAGE_BUDGET / (letters * 4));
    expect(await drawn(2)).toContain("ল্য");
    expect(await drawn(most + 1)).not.toContain("ল্য");
  }, 60_000);
});

it("what is loaded beforehand is what loadPdf loads", () => {
  // If they part, a chunk that does not arrive looks like a file that cannot
  // be read, and Redact would say "No matches".
  const source = (file: string) => readFileSync(`src/lib/pdf/${file}`, "utf8");
  const imports = (text: string) =>
    [...text.matchAll(/import\("([^"]+)"\)/g)].map((m) => m[1]).sort();
  const loadPdf = /export async function loadPdf\([\s\S]*?\n}\n/.exec(
    source("engine.ts"),
  )![0];
  const parts = /export const loadNamedLettersParts[\s\S]*?\]\);\n/.exec(
    source("named-letters.ts"),
  )![0];
  expect(imports(loadPdf).length).toBeGreaterThan(1);
  expect(imports(parts)).toEqual(imports(loadPdf));
  for (const text of [loadPdf, parts]) expect(text).toContain("loadPdfLib()");
});
