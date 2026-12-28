// @vitest-environment node
// @native-canvas
/**
 * What the pages say about text in Indian scripts, held to what the tools give
 * for real PDFs from the programs they name (2026-12-27).
 *
 * PDF to Text's page and guide said "any script comes through as long as the
 * PDF maps its glyphs back". Pages from Word, Chrome and LibreOffice do map
 * them, and still came out with spaces inside words. So a language may be named
 * only while every word of it comes back from all three programs, and each
 * exception must stand for as long as there is a page that shows it.
 */
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { guides } from "@/lib/guides/catalog";
import {
  SHAPES_NO_FONT,
  SHAPES_NOT_LETTERS,
} from "@/lib/pdf/editor/shaped-runs";
import { SUPPORTED_SCRIPTS } from "@/lib/pdf/font-packs";
import { pdfToHtml } from "@/lib/pdf/pdf-to-html";
import { extractPdfText } from "@/lib/pdf/text";
import { getToolBySlug, tools } from "@/lib/tools";
import { INDIC_LINES, indicFile, type IndicFile } from "@/tests/indic-lines";
import { NAMED_PAGES, WHOLE_SCRIPTS, wordsLost } from "@/tests/indic-office";
import { recordedPoppler } from "@/tests/left-to-right-table-pins";
import { moved, rewritten } from "@/tests/named-letters-page";
import { readDrawnGlyphs } from "../workers/pdf-text/drawn-glyphs";
import { pdfOfficeExportDeps } from "../workers/pdf-office-export/native";
import {
  scannedPageText,
  scanPdfPages,
} from "../workers/pdf-office-export/page-scan";
import { getToolContent } from "./content";
import { pageFaq } from "./page-copy";

const reader = () => import("pdfjs-dist/legacy/build/pdf.mjs");

const SCRIPTS = {
  Bengali: /\p{Script=Bengali}/u,
  Hindi: /\p{Script=Devanagari}/u,
  Tamil: /\p{Script=Tamil}/u,
  Gujarati: /\p{Script=Gujarati}/u,
  Punjabi: /\p{Script=Gurmukhi}/u,
  Malayalam: /\p{Script=Malayalam}/u,
  Kannada: /\p{Script=Kannada}/u,
  Telugu: /\p{Script=Telugu}/u,
};
type Language = keyof typeof SCRIPTS;
const LANGUAGES = Object.keys(SCRIPTS) as Language[];
const WHOLE = LANGUAGES.slice(0, 6);

const PROGRAMS = { Word: "word", Chrome: "chrome", LibreOffice: "writer" };
/** The pages of one program in one language; the rare joined letters apart. */
const RARE: IndicFile[] = ["word-reph", "chrome-reph"];
const pagesOf = (prefix: string, language: Language) =>
  (Object.keys(INDIC_LINES) as IndicFile[]).filter(
    (name) =>
      name.startsWith(`${prefix}-`) &&
      !RARE.includes(name) &&
      INDIC_LINES[name].some((line) => SCRIPTS[language].test(line)),
  );

const wordsOf = (text: string) =>
  text
    .normalize("NFC")
    .replace(/[\u200b-\u200f]/g, "")
    .split(/\s+/)
    .filter(Boolean);
/** The typed words of a page, in one script, that a tool's text has not. */
function missing(name: IndicFile, text: string, script: RegExp) {
  const have = wordsOf(text);
  return wordsOf(INDIC_LINES[name].join("\n"))
    .filter((word) => script.test(word))
    .filter((word) => {
      const at = have.indexOf(word);
      if (at >= 0) have.splice(at, 1);
      return at < 0;
    });
}
const asText = async (name: IndicFile) =>
  (await extractPdfText(indicFile(name), reader)).text;

const faqs = (slug: string) => pageFaq(getToolBySlug(slug)!);
/** What a page says of itself: its first paragraphs and its answers. */
const answers = (slug: string) =>
  [
    ...(getToolContent(slug)?.intro ?? []),
    ...faqs(slug).map((f) => f.answer),
  ].join("\n");
const guideText = (slug: string) =>
  JSON.stringify(guides.find((g) => g.slug === slug));
const TEXT_PAGES = {
  "the page of PDF to Text": answers("pdf-to-text"),
  "its guide": guideText("how-to-convert-pdf-to-text"),
};

const named = (text: string) =>
  /([A-Z][^.]*?) from Word, Chrome and LibreOffice come through as words, though a few joined letters can still split one\./.exec(
    text,
  )?.[1];
const spaced = (text: string) =>
  /([A-Z][^.]*?) can still show a space inside (?:many|some) words\./.exec(
    text,
  )?.[1];
const list = (text = "") => text.split(/, | and /);

describe("PDF to Text: the languages it names come out as words", () => {
  it.each(Object.entries(TEXT_PAGES))("%s names them", (_, text) => {
    expect(list(named(text))).toEqual(WHOLE);
    expect(list(spaced(text))).toEqual(["Kannada", "Telugu"]);
  });

  it.each(WHOLE)("%s: every word, from every program", async (language) => {
    for (const prefix of Object.values(PROGRAMS)) {
      const pages = pagesOf(prefix, language);
      expect(pages, `${prefix} ${language}`).not.toEqual([]);
      for (const name of pages)
        expect(
          missing(name, await asText(name), SCRIPTS[language]),
          name,
        ).toEqual([]);
    }
  });

  it("what they are warned of is still so: if not, take the warning out", async () => {
    for (const language of ["Kannada", "Telugu"] as const)
      expect(
        missing(
          "chrome-south",
          await asText("chrome-south"),
          SCRIPTS[language],
        ),
      ).not.toEqual([]);
    for (const name of RARE)
      expect(
        missing(name, await asText(name), SCRIPTS.Bengali),
        name,
      ).not.toEqual([]);
  });
});

/**
 * The four that run on our server. A slide has its words from the page itself,
 * so every language is asked here. Poppler gives the words of a Word file, a
 * workbook and a CSV file, and is not on every computer these tests run on:
 * what it gave for eleven pages is recorded, and those files are read in
 * `../workers/pdf-text/whole-words.chain.test.ts`. For all six languages it is
 * asked in the worker's image, by `scripts/worker-indic-words-proof.ts`.
 */
describe("the Office tools: the languages they name come out as words", () => {
  const deps = pdfOfficeExportDeps({}, recordedPoppler({ layout: "x" }).seams);

  it.each([
    "pdf-to-word",
    "pdf-to-excel",
    "pdf-to-powerpoint",
    "extract-tables",
  ])("%s names them", (slug) => {
    expect(list(named(answers(slug)))).toEqual(WHOLE);
    expect(list(spaced(answers(slug)))).toEqual(["Kannada", "Telugu"]);
  });

  it("HEALTH: the pages asked are of every language and program", () => {
    expect(Object.keys(WHOLE_SCRIPTS)).toEqual(WHOLE);
    for (const language of WHOLE)
      for (const prefix of Object.values(PROGRAMS))
        expect(
          pagesOf(prefix, language).filter((p) => NAMED_PAGES.includes(p)),
          `${prefix} ${language}`,
        ).not.toEqual([]);
  });

  it.each(NAMED_PAGES)("every word of %s is on its slide", async (name) => {
    const { typed, lost } = await wordsLost("pdf-to-powerpoint", name, deps);
    expect(typed.length).toBeGreaterThan(3);
    expect(lost).toEqual([]);
  });

  it("what they are warned of is still so: if not, take the warning out", async () => {
    const { pages } = await scanPdfPages(indicFile("chrome-south"));
    const text = pages.map(scannedPageText).join("\n");
    for (const language of ["Kannada", "Telugu"] as const)
      expect(missing("chrome-south", text, SCRIPTS[language])).not.toEqual([]);
  });
});

describe("the Office tools: turned and letter-spaced words", () => {
  const page = () => indicFile("word-bengali");

  it("HEALTH: this page's words are whole as it is", async () => {
    const { pages } = await scanPdfPages(page());
    const text = pages.map(scannedPageText).join("\n");
    expect(missing("word-bengali", text, SCRIPTS.Bengali)).toEqual([]);
  });

  it.each([
    "pdf-to-word",
    "pdf-to-excel",
    "pdf-to-powerpoint",
    "extract-tables",
  ])("%s says they can be cut", (slug) => {
    expect(answers(slug)).toMatch(
      /Words in any of these that are turned on the page or set with wide letter spacing can too\./,
    );
  });

  it("and they can: if not, take that out", async () => {
    const spaced = await rewritten(page(), /\bBT\b/g, "BT 4 Tc");
    const { pages } = await scanPdfPages(spaced);
    const text = pages.map(scannedPageText).join("\n");
    expect(missing("word-bengali", text, SCRIPTS.Bengali)).not.toEqual([]);

    // The step that mends poppler's words sees no line on a turned page.
    const seen = async (bytes: Uint8Array) => {
      let glyphs: unknown[] = [];
      const asked = [{ pageNumber: 1, width: 0, height: 0 }];
      const [size] = (await PDFDocument.load(bytes)).getPages();
      const { width, height } = size!.getSize();
      Object.assign(asked[0]!, { width, height });
      await readDrawnGlyphs(
        bytes,
        asked,
        Date.now() + 60_000,
        async (_, given) => {
          glyphs = (given ?? []).filter(Boolean);
        },
      );
      return glyphs.length;
    };
    expect(await seen(page())).toBeGreaterThan(50);
    expect(await seen(await moved(page(), [0, 1, -1, 0, 842, 0], [842, 842])))
      // Nothing on it stands on an upright line.
      .toBe(0);
  });
});

describe("the other pages that name these programs", () => {
  const NAMED = /Word, Chrome (?:and|or) LibreOffice/;

  it.each(["pdf-to-html", "pdf-to-epub"])("%s says it of two", (slug) => {
    expect(answers(slug)).toMatch(
      /Bengali and Hindi come out as they read when .* saved from Word, Chrome or LibreOffice does, though a few joined letters can still split a word\./,
    );
  });

  it.each(["Bengali", "Hindi"] as const)(
    "%s is whole on a web page made of a PDF",
    async (language) => {
      for (const prefix of Object.values(PROGRAMS))
        for (const name of pagesOf(prefix, language)) {
          const { file } = await pdfToHtml(
            indicFile(name),
            {
              sourceName: `${name}.pdf`,
              pictures: false,
              pageMarks: false,
              removeRepeatedLines: false,
            },
            reader,
          );
          const text = (await file!.text())
            .replace(/<[^>]+>/g, " ")
            .replace(/&quot;/g, '"');
          expect(missing(name, text, SCRIPTS[language]), name).toEqual([]);
        }
    },
  );

  it("are all known: the ones above, Redact and the Bangla guide", () => {
    const slugs = tools
      .map((tool) => tool.slug)
      .filter((slug) => NAMED.test(answers(slug)));
    expect(slugs.sort()).toEqual([
      "extract-tables",
      "pdf-to-epub",
      "pdf-to-excel",
      "pdf-to-html",
      "pdf-to-powerpoint",
      "pdf-to-text",
      "pdf-to-word",
      "redact-pdf",
    ]);
    expect(
      guides.map((g) => g.slug).filter((slug) => NAMED.test(guideText(slug))),
    ).toEqual([
      // Since 2026-12-28, for numbers in text that reads from the right.
      "how-to-convert-pdf-to-powerpoint",
      "how-to-convert-bangla-pdf-to-word",
      "how-to-extract-text-from-a-bangla-pdf",
      "how-to-convert-pdf-to-text",
    ]);
  });

  it("the two Bangla guides say of the Word file what its page says", () => {
    for (const slug of [
      "how-to-convert-bangla-pdf-to-word",
      "how-to-extract-text-from-a-bangla-pdf",
    ])
      expect(guideText(slug)).toMatch(
        /from a PDF saved by Word, Chrome or LibreOffice the words come through as they read, though a few joined letters can still split one/i,
      );
  });
});

describe("Edit PDF: a line that is stored as shapes", () => {
  // That real pages are refused so: src/lib/pdf/editor/shaped-runs.test.ts.
  const SAID = /as shapes, not as the letters you read/;

  it("the page and its guide say so, and what to do", () => {
    const guide = guideText("how-to-edit-text-in-a-pdf");
    const told = [answers("edit-pdf"), guide, SHAPES_NOT_LETTERS];
    for (const text of [...told, SHAPES_NO_FONT]) {
      expect(text).toMatch(SAID);
      expect(text).toMatch(
        /old text stays in the file under the box; the Redact tool removes it\./,
      );
    }
    for (const text of told)
      expect(text).toMatch(
        /Whiteout box over (?:it|the line) and type the new words with the Text tool/,
      );
  });

  it("and where the Text tool has no font, not to type them", () => {
    expect(SHAPES_NO_FONT).not.toMatch(/type the new words/);
    const guide = guideText("how-to-edit-text-in-a-pdf");
    for (const text of [answers("edit-pdf"), guide]) {
      const named =
        /can't write some scripts, such as (\w+) and (\w+): there, place a picture of the new words with the Image tool/.exec(
          text,
        );
      expect(named).not.toBeNull();
      for (const script of named!.slice(1))
        expect(SUPPORTED_SCRIPTS).not.toContain(script);
    }
    expect(SUPPORTED_SCRIPTS).toContain("Bengali");
    expect(SUPPORTED_SCRIPTS).toContain("Devanagari");
  });
});

/** What was on these pages and was not so. Each pattern has its sentence. */
const BANNED: { pattern: RegExp; shipped: string[] }[] = [
  {
    pattern: /\b(?:any|every|all) scripts? comes? (?:through|out)\b/i,
    shipped: [
      "Download TXT saves UTF-8 with Unix-style line breaks, so any script comes through as long as the PDF maps its glyphs back to Unicode.",
      "The file is UTF-8, so any script comes through as long as the PDF maps its letters back to characters.",
    ],
  },
  {
    pattern: /\bBengali or Hindi (?:text|line) (?:always takes|is always)\b/i,
    shipped: [
      "Bengali or Hindi text always takes the Noto font, because its letters change shape beside each other.",
      "A Bengali or Hindi line is always redrawn in a Noto font, because its letters change shape beside each other and the PDF's font table does not say how.",
    ],
  },
];

describe("sentences that promised more", () => {
  it("each pattern catches one, and each one is caught", () => {
    const all = BANNED.flatMap((b) => b.shipped);
    for (const s of all)
      expect(
        BANNED.some((b) => b.pattern.test(s)),
        s,
      ).toBe(true);
    for (const b of BANNED)
      expect(all.some((s) => b.pattern.test(s))).toBe(true);
  });

  it("are on no tool page and in no guide", () => {
    const pages = [
      ...tools.map((tool) => answers(tool.slug)),
      ...guides.map((g) => JSON.stringify(g)),
    ];
    expect(pages.length).toBeGreaterThan(80);
    for (const { pattern } of BANNED)
      expect(pages.filter((page) => pattern.test(page))).toEqual([]);
  });
});
