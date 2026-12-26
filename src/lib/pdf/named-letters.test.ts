// @vitest-environment node
// @native-canvas
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import banglaLines from "@/tests/fixtures/bangla-text/lines.json";
import printed from "@/tests/fixtures/named-letters/lines.json";
import { pageOf, says } from "@/tests/named-letters-page";
import { awaitPdfjsDocument } from "./pdfjs";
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
  it("asking pdf.js for the marks gives the same text, and a page without shaped letters is not read twice", async () => {
    expect(everyFixture.length).toBeGreaterThan(40);
    const seen = { plain: 0, shaped: 0, marks: 0, locked: 0 };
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
        expect(asked, file).toBe(shaped ? 1 : 0);
        if (!shaped) expect(named, file).toBeNull();
      }
    }
    // Health: both kinds of page, marks, and few files that do not open.
    expect(seen.plain).toBeGreaterThan(40);
    expect(seen.shaped).toBeGreaterThanOrEqual(8);
    expect(seen.marks).toBeGreaterThan(200);
    expect(seen.locked).toBeLessThan(everyFixture.length / 2);
  }, 120_000);
});

const textOf = async (content: string, form?: string) =>
  (await extractPdfText(await pageOf(content, form), legacy)).text;
const line = (inside: string) => `BT /F 20 Tf 20 50 Td ${inside} ET`;

describe("a span that names its shapes", () => {
  it("gives the letters it says", async () => {
    expect(await textOf(line(`(mu) Tj ${says("ল্য")} (x) Tj EMC`))).toBe(
      "মূল্য",
    );
  });

  it("also when the page names the list, and when a form draws it", async () => {
    expect(await textOf(line("(mu) Tj /Span /P BDC (x) Tj EMC"))).toBe("মূল্য");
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
});
