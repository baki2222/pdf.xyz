// @vitest-environment node
/**
 * Markdown to PDF's page, held to the renderer the runner calls.
 *
 * The L09 fixes (20ba6ce: wrapped long words, tables drawn as grids, rules as
 * lines, setext headings, ~~~ and indented code, underscores inside words
 * kept) and the monospace pack (Geist Mono, `role: "monospace"`) each made a
 * sentence on this page false, and on 2026-10-06 it still served eleven of
 * them: lines "break only at spaces" and run off the page, a Chinese
 * paragraph "does not wrap", a table "collapses into a single paragraph",
 * === headings, ~~~ fences and indented code are "not recognised",
 * snake_case_name "prints as snakecasename", a --- rule "prints as three
 * hyphens", levels 3 to 6 share one size, the quote bar sits beside the first
 * line only, one ż makes code "no longer monospaced", and a Unicode document
 * "usually" fetches one font file. The only guard on the page's syntax copy
 * read the derived "Which Markdown does it support?" answer, which was true;
 * nothing read the authored intro, use cases or FAQ the page serves beside it.
 *
 * So this reads everything the page SERVES and holds it to the renderer:
 *
 *   - the sentences that shipped are the corpus of a ban list, in both
 *     directions (house rule 1), and each ban is licensed by running the
 *     parser or the renderer to show the claim false — if the code ever makes
 *     one true again, the licence goes red first, not the ban;
 *   - the font answers are checked by rendering the very examples the page
 *     names, with the shipped font files, and reading which faces the saved
 *     PDF embeds.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PDFArray,
  PDFDocument,
  PDFName,
  PDFRawStream,
  type PDFFont,
} from "pdf-lib";
import { getToolBySlug } from "@/lib/tools";
import { missingPageMarker } from "@/lib/workers/translate/chunking";
import { toolFacts } from "./tool-facts";
import {
  pageDescription,
  pageFaq,
  pageIntro,
  pageSteps,
  pageUseCases,
  stepText,
} from "./page-copy";
import { getRunnerKind, supportedToolSlugs } from "@/lib/pdf/registry";
import { markdownToPdf, parseMarkdownBlocks } from "@/lib/pdf/markdown-to-pdf";
import { wrapTextLine } from "@/lib/pdf/text-to-pdf";
import { fontPack, MONOSPACE_CLAIMS } from "@/lib/pdf/font-packs";
import { formatBytes } from "@/lib/utils";
import {
  embeddedFaces,
  proveGlyphs,
  useNodeFontSource,
} from "@/tests/unicode-fonts";

const SLUGS = supportedToolSlugs.filter(
  (s) => getRunnerKind(s) === "markdown-to-pdf",
);

/** Everything the tool page renders, as the page renders it. */
/**
 * The runner's info tiles (`body="..."`), read from the runner file the
 * tool's runner kind names: the tile copy is served on the page too, and the
 * review of markdown-to-pdf#6 found its "open when clicked" unscoped, where
 * no test read it.
 */
function runnerTiles(slug: string): string[] {
  const file = join(
    process.cwd(),
    "src/components/tools/runner",
    `${getRunnerKind(slug)}-runner.tsx`,
  );
  return [...readFileSync(file, "utf8").matchAll(/ body="([^"]+)"/g)].map(
    (m) => m[1]!,
  );
}

function served(slug: string): string[] {
  const tool = getToolBySlug(slug)!;
  return [
    ...runnerTiles(slug),
    tool.tagline,
    pageDescription(tool),
    ...pageIntro(tool),
    ...pageUseCases(tool).flatMap((u) => [u.title, u.body]),
    ...pageSteps(tool).map(stepText),
    ...toolFacts(slug).map((f) => f.value),
    ...pageFaq(tool).flatMap((f) => [f.question, f.answer]),
  ];
}

const sentences = (texts: readonly string[]) =>
  texts.flatMap((t) => t.split(/(?<=[.!?])\s+/));

const answer = (pattern: RegExp) =>
  pageFaq(getToolBySlug(SLUGS[0]!)!).find((f) => pattern.test(f.question))
    ?.answer ?? "";

/* ------------------------------------------------------------------ *
 *  Reading the saved PDF: Western European runs, their size, and the
 *  rectangles drawn.
 * ------------------------------------------------------------------ */

const winAnsi = new TextDecoder("windows-1252");

function inflateMaybe(raw: Uint8Array): string {
  try {
    return inflateSync(Buffer.from(raw)).toString("latin1");
  } catch {
    return Buffer.from(raw).toString("latin1");
  }
}

async function contentStreams(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  return doc
    .getPages()
    .flatMap((page) => {
      const contents = doc.context.lookup(
        page.node.get(PDFName.of("Contents")),
      );
      const streams =
        contents instanceof PDFArray
          ? contents.asArray().map((ref) => doc.context.lookup(ref))
          : [contents];
      return streams
        .filter((s): s is PDFRawStream => s instanceof PDFRawStream)
        .map((s) =>
          inflateMaybe((s as unknown as { contents: Uint8Array }).contents),
        );
    })
    .join("\n");
}

/** Every `<hex> Tj` with the font size in force, for standard-font output. */
async function runs(
  bytes: Uint8Array,
): Promise<{ text: string; size: number }[]> {
  const out: { text: string; size: number }[] = [];
  let size = 0;
  for (const op of (await contentStreams(bytes)).matchAll(
    /\/[^\s/]+\s+([\d.]+)\s+Tf|<([0-9A-Fa-f]*)>\s*Tj/g,
  )) {
    if (op[1]) size = Number(op[1]);
    else
      out.push({
        text: winAnsi.decode(Buffer.from(op[2]!, "hex")),
        size,
      });
  }
  return out;
}

/**
 * The width of every filled rectangle drawn. pdf-lib's `drawRectangle` writes
 * a path from the origin of a translated frame (`0 0 m 0 h l w h l w 0 l h f`),
 * not an `re` operator.
 */
async function rectangleWidths(bytes: Uint8Array): Promise<number[]> {
  return [
    ...(await contentStreams(bytes)).matchAll(
      /0 0 m\s+0 [\d.]+ l\s+([\d.]+) [\d.]+ l\s+[\d.]+ 0 l\s+h\s+f\b/g,
    ),
  ].map((m) => Number(m[1]));
}

/** A font whose every character is one em wide: the wrapper's only input. */
const EVEN_FONT = {
  widthOfTextAtSize: (text: string, size: number) =>
    Array.from(text).length * size,
} as unknown as PDFFont;

describe("markdown-to-pdf: the page describes what the renderer draws", () => {
  it("finds the one tool, and the page it serves is not empty (health)", () => {
    expect(SLUGS).toEqual(["markdown-to-pdf"]);
    expect(sentences(served(SLUGS[0]!)).length).toBeGreaterThan(30);
    // The runner's tiles are read too (three: private, structured, honest).
    expect(runnerTiles(SLUGS[0]!).length).toBeGreaterThanOrEqual(3);
  });

  /*
   * The sentences that shipped, verbatim (the size range interpolated as it
   * rendered), and the shapes that ban them.
   */
  // Built from code points (the sentences added since backlog #24): the
  // tool layer has turned escapes raw before (invisible-characters note).
  const Z_DOT = String.fromCodePoint(0x017c);
  const RIGHT_ARROW = String.fromCodePoint(0x2192);
  const SHIPPED = [
    "Lines break only at spaces.",
    "A long unbroken string, such as a URL or a minified line of code, is not split and can run off the right edge of the page.",
    "Chinese and Japanese are usually written without spaces, so a paragraph in either stays on one line and most of it falls off the page; put line breaks or spaces into long passages before converting.",
    "A Chinese or Japanese translation converts, but its paragraphs do not wrap.",
    "Chinese and Japanese draw correctly too, but read the question on long lines before converting paragraphs that have no spaces.",
    "Delete colour emoji such as ✅ or 🚀 first, since one stops the conversion, and expect a table in the reply to collapse into a single paragraph.",
    "A table's rows run together into one paragraph with the pipes left in, strikethrough markers are removed without drawing a line, raw HTML prints literally, and task-list boxes print as [ ] or [x].",
    "Underlined === headings, four-space indented code and ~~~ fences are not recognised: their lines are read as ordinary Markdown, so they mostly merge into body text, and a line inside them that starts with # or - turns into a heading or a bullet.",
    "Paired underscores or asterisks outside ``` fences are read as emphasis and deleted, inside backticks too, so snake_case_name prints as snakecasename.",
    "Nested items sit at their parent's indent, and numbered lists keep the numbers you typed.",
    "Tables and YAML front matter are not recognised, so their lines are parsed like any other Markdown and mostly print as plain paragraphs, and a --- rule prints as three hyphens rather than a line.",
    "For Western European text, # headings are bold, with level 1 largest, level 2 next and levels 3 to 6 sharing one size; list items are indented; each > quote line is italic with an accent bar beside its first line; and fenced code is set in a monospaced face under its language tag.",
    "One character outside that set anywhere in the text or the file name, even a Polish ż or an arrow such as →, moves the whole document to a single regular-weight Noto face: headings then differ by size only, quotes are upright and code is no longer monospaced.",
    // Audit #11 (2026-11-06): true of the parser until then, false since.
    "Strikethrough markers are removed without drawing a line, raw HTML prints literally, and task-list boxes print as [ ] or [x].",
    "A badge prints as its alt text followed by the image and link addresses, a screenshot with no alt text as its bare address, and any HTML in the README as literal tags.",
    "Numbered lists keep the numbers you typed.",
    // Audit markdown-to-pdf#6 (2026-11-08): inline styling and clickable
    // links are drawn now.
    "Inline bold, italics and backtick code are flattened into plain body text.",
    "A link prints as its label followed by the address in parentheses and is not clickable.",
    "Bold and italics print as plain text, and a link keeps its address in parentheses.",
    "Bold and italic print as plain text, links print as the label with its URL, and images as their alt text and URL.",
    // The review of markdown-to-pdf#6 (2026-11-08): "opens when clicked"
    // with no scope, while a table cell's link only prints, and a relative
    // link said to print "the same way" as a blue, underlined web link.
    "A link prints as its label followed by the address in parentheses, in blue and underlined, and a web or email address (http, https or mailto) opens when the label or address is clicked; a relative link such as docs/setup.md prints the same way but does not open.",
    // Two more sentences of that review's corpus are true since backlog #24
    // and live in RETIRED below, with the ban that caught them.
    // Backlog #24 (2026-11-17): table cells draw styled runs and open their
    // links, and text that is both bold and italic has a face of its own.
    "Turn Markdown into a styled PDF in your browser: headings, lists, quotes, code and tables. Web links open when clicked, except in tables.",
    "A web or email address (http, https or mailto) is printed in blue and underlined and opens when the label or address is clicked, in a paragraph, list item, quote or heading; in a table cell it prints but does not open.",
    "Bold, italic and code are styled, links print with their URL and, outside table cells, open when clicked, and images print as their alt text and URL.",
    `One character outside that set anywhere in the text or the file name, even a Polish ${Z_DOT} or an arrow such as ${RIGHT_ARROW}, moves the body text to a single regular-weight Noto face: headings then differ by size only, quotes are upright, and inline bold and italics print in that same face, though links outside table cells still open when clicked.`,
    "A link keeps its address in parentheses, and outside table cells it opens when clicked if that address is http, https or mailto.",
    "For Western European text, in paragraphs, list items and quotes, bold text is set in the bold face, italics in the oblique face, and backtick code in the monospaced face on a light grey wash; text that is both bold and italic is set in the bold face, and headings and table cells keep their one face.",
    "Besides the tool's own code, the only other thing it may fetch is Noto font data from pdf.xyz's own server, when your text or file name goes beyond the Western European set: usually one file, from 137.8 KB for Bengali to 10.1 MB for Chinese, and a second only if the first cannot shape every character.",
    // The review of backlog #24 (2026-11-17): the runner tile said bold and
    // italic are styled with no scope, while a document with one character
    // outside Western European text sets them in the same Noto face as the
    // body (the page's own Alphabets answer says so). It shipped through
    // backlog #24, vouched for by RETIRED below, whose ban only asked about
    // links.
    "Bold, italic and code are styled, links print with their URL and open when clicked, and images print as their alt text and URL.",
    // Until 2026-12-28 a character no font here has, or two scripts that need
    // two fonts, stopped the conversion.
    "READMEs often carry emoji, and one colour emoji stops the conversion, so strip those first.",
    "An empty box, text over the limit, characters no bundled font can draw, or two scripts no single bundled font draws together stop it with a message saying which.",
    "Colour emoji such as ✅, ⭐ or 😀 are pictures, not letters, and no emoji font is bundled, so a document containing one is refused rather than converted with gaps.",
    "The same refusal applies to a script pdf.xyz has no font for, right-to-left scripts it would otherwise draw backwards, and text mixing two scripts no single bundled font covers, such as Chinese with Bengali.",
    "A translation into Arabic or Thai is refused here, because this tool cannot draw those scripts.",
    // Until 2026-12-28 one such character took bold, italic and code out of
    // their faces everywhere. The first stood in RETIRED until then, for its
    // clause on links.
    `One character outside that set anywhere in the text or the file name, even a Polish ${Z_DOT} or an arrow such as ${RIGHT_ARROW}, moves the body text to a single regular-weight Noto face: headings then differ by size only, quotes are upright, and inline bold and italics print in that same face, though links still open when clicked.`,
    "Code stays in a monospaced face as long as that face can draw every character in the document; one character it cannot draw, such as Greek or Bengali, sets the code in the Noto face too.",
    "It also refuses a translation.md carrying any page notice, because the ⚠️ in each notice counts as emoji there; delete that sign first.",
  ];
  const BANNED: RegExp[] = [
    // Wrapping said to happen only at spaces, or long text said to overflow.
    /\b(?:break|wrap)s? only at spaces\b/i,
    /\b(?:runs?|falls?) off\b/i,
    /\b(?:do|does) not wrap\b|\bstays? on one line\b/i,
    /\bparagraphs? that (?:have|has) no spaces\b/i,
    // Tables, setext headings, fences and front matter said to be unparsed.
    /\btables?\b[^.]*\b(?:collapse|run together|plain paragraphs?)\b/i,
    /\bnot recognised\b/i,
    /\bsnakecasename\b/,
    /\bat (?:their|its) parent's indent\b/i,
    /\bthree hyphens\b/i,
    // Heading sizes and the quote bar.
    /\bsharing one size\b/i,
    /\bbeside its first line\b/i,
    // Fonts.
    /\bcode is no longer monospaced\b/i,
    /\busually one file\b/i,
    // Raw HTML said to print as typed, and lazy numbering said to be kept.
    /\bHTML\b[^.]*\bliteral(?:ly)?\b/i,
    /\bnumbers you typed\b/i,
    // Inline styling said to be dropped, and links said not to open.
    /\b(?:bold|italics?)\b[^.]*\b(?:plain (?:body )?text|flattened)\b/i,
    /\bnot clickable\b/i,
    // A relative link said to print like a web link.
    /\bprints? the same way but does not open\b/i,
    // Links said not to open in tables (backlog #24: they do), and both
    // bold and italic said to be set in the bold face, or table cells in one
    // face (it has a face of its own, and cells draw every style).
    /\b(?:except in|outside(?: of)?) tables?(?: cells?)?\b/i,
    /\btable cells?\b[^.;]*\bdoes not open\b/i,
    /\bboth bold and italic\b[^.;]*\bset in the bold face\b/i,
    /\btable cells? keeps? (?:their|its) one face\b/i,
    // Bold and italic said to be styled with no Western European scope.
    /^(?!.*\bWestern European\b).*\bbold, italic\b[^.;]*\bstyled\b/i,
    // One character said to change the face of the whole document.
    /\bone character\b[^.;]*\b(?:moves|sets) the\b/i,
    // A character or a script said to stop the conversion.
    /\bstops? (?:it|the conversion)\b|\brefus(?:al|es|ed)\b/i,
  ];

  /**
   * A ban the renderer outgrew, kept with the sentences it caught. From the
   * review of markdown-to-pdf#6 (2026-11-08) until backlog #24 (2026-11-17)
   * a table cell's link printed but did not open, so "links open when
   * clicked" with no word on table cells was banned. Cells open their links
   * now, so the LINK clause of each sentence below is true: the ban would
   * forbid honest copy, and the page's tile and FAQ say them again. This
   * vouches for that clause only, which is all the ban ever asked about;
   * the rest of each sentence answers to the live bans. Until the review of
   * backlog #24 this list held the tile with its unscoped "bold, italic
   * and code are styled", false for any non-Western document, and called
   * the whole sentence true.
   */
  const RETIRED = {
    ban: /^(?!.*\btable cells?\b).*\blinks?\b.*\bopens? when\b.*\bclicked\b/i,
    nowTrue: [
      "For Western European text, bold, italic and code are styled; links print with their URL and open when clicked, and images print as their alt text and URL.",
    ],
  };

  it("the retired ban still catches its sentences, which no live ban does (history)", () => {
    for (const sentence of RETIRED.nowTrue) {
      expect(RETIRED.ban.test(sentence), sentence).toBe(true);
      expect(
        BANNED.filter((p) => p.test(sentence)).map(String),
        sentence,
      ).toEqual([]);
    }
    // Retired, not merely moved: no live ban is the old one.
    expect(BANNED.map(String)).not.toContain(String(RETIRED.ban));
  });

  it("the banned shapes and the sentences that shipped catch each other (both directions)", () => {
    const uncaught = SHIPPED.filter((s) => !BANNED.some((p) => p.test(s)));
    expect(uncaught).toEqual([]);
    const idle = BANNED.filter((p) => !SHIPPED.some((s) => p.test(s))).map(
      String,
    );
    expect(idle).toEqual([]);
  });

  it("no served sentence matches a banned shape", () => {
    const offenders = SLUGS.flatMap((slug) =>
      sentences(served(slug))
        .filter((s) => BANNED.some((p) => p.test(s)))
        .map((s) => `${slug}: "${s}"`),
    );
    expect(offenders, offenders.join("\n")).toEqual([]);
  });

  describe("each banned claim is false of the renderer (the bans' licence)", () => {
    // INVERTED 2026-11-17 (backlog #24): until then "...and not in a table
    // cell", asserting 0 annotations for the cell; a cell's link opens now.
    it("a link opens in a paragraph, a heading and a table cell", async () => {
      const annots = async (markdown: string) => {
        const doc = await PDFDocument.load(await markdownToPdf(markdown));
        const found = doc.getPages()[0]!.node.lookup(PDFName.of("Annots"));
        return found instanceof PDFArray ? found.size() : 0;
      };
      const link = "[x](https://example.com/t)";
      expect(await annots(`Text ${link}.`)).toBe(1);
      expect(await annots(`# Head ${link}`)).toBe(1);
      expect(await annots(`| a | b |\n| - | - |\n| ${link} | y |`)).toBe(1);
      // The relative link's colour is read in markdown-runs.test.ts.
    });

    it("a word wider than the line is split, in Latin and in unspaced Chinese", async () => {
      const url = `https://example.com/${"segment/".repeat(20)}end`;
      const drawn = (await runs(await markdownToPdf(`See ${url} now.`)))
        .map((r) => r.text)
        .filter((t) => /segment|end|https/.test(t));
      expect(drawn.length).toBeGreaterThan(1);
      expect(
        drawn
          .join("")
          .replace(/^See /, "")
          .replace(/ now\.$/, ""),
      ).toBe(url);
      const chinese = "机密文件测试".repeat(30);
      const lines = wrapTextLine(chinese, EVEN_FONT, 200, 10);
      expect(lines.length).toBeGreaterThan(1);
      expect(lines.join("")).toBe(chinese);
    });

    it("tables, setext headings, fences, indented code, front matter and rules are parsed as such", () => {
      const kinds = (md: string) => parseMarkdownBlocks(md).map((b) => b.kind);
      expect(kinds("| a | b |\n| - | - |\n| 1 | 2 |")).toEqual(["table"]);
      expect(kinds("Title\n=====")).toEqual(["heading"]);
      expect(kinds("~~~\n# not a heading\n- not a bullet\n~~~")).toEqual([
        "code",
      ]);
      expect(kinds("    # code\n    - code")).toEqual(["code"]);
      expect(kinds("---\ntitle: x\n---\n\nBody")).toEqual([
        "code",
        "paragraph",
      ]);
      expect(kinds("Above\n\n---\n\nBelow")).toEqual([
        "paragraph",
        "rule",
        "paragraph",
      ]);
    });

    it("underscores inside words survive, and nested items go deeper", () => {
      const [para] = parseMarkdownBlocks("snake_case_name and `my_var_x`");
      expect(para && "text" in para && para.text).toBe(
        "snake_case_name and my_var_x",
      );
      const depths = parseMarkdownBlocks("- a\n  - b\n    - c").map((b) =>
        b.kind === "list-item" ? b.depth : -1,
      );
      expect(depths).toEqual([0, 1, 2]);
    });

    it("raw HTML reads as a browser shows it, and a numbered list counts on (audit #11)", () => {
      const text = (md: string) =>
        parseMarkdownBlocks(md).map((b) => ("text" in b ? b.text : b.kind));
      expect(text("a <!-- hidden --> b<br>c &amp; <b>d</b>")).toEqual([
        "a b\nc & d",
      ]);
      expect(text('<img src="s.png" alt="Shot">')).toEqual(["Shot (s.png)"]);
      // Review of audit #11: the page said "other HTML tags are left out"
      // while <script> printed its body and <input> its tag. Each clause the
      // page names runs through the parser here.
      expect(
        text(
          "x <script>alert(1)</script> y <style>p{}</style> z <template>t</template>",
        ),
      ).toEqual(["x y z"]);
      expect(
        text('<input type="checkbox" checked> done <label>l</label>'),
      ).toEqual(["[x] done l"]);
      for (const tag of ["video", "audio", "iframe", "embed"]) {
        expect(text(`<${tag} src="m.bin"></${tag}>`)).toEqual(["m.bin"]);
      }
      // "other HTML tags are left out": an input that is not a checkbox, and
      // a tag between words, leave only the words.
      expect(
        text('name <input type="text"> <span class="c">kept</span>'),
      ).toEqual(["name kept"]);
      expect(text("caf&eacute;")).toEqual(["café"]);
      const numbers = parseMarkdownBlocks("1. a\n1. b\n1. c").map((b) =>
        b.kind === "list-item" ? b.index : 0,
      );
      expect(numbers).toEqual([1, 2, 3]);
      // The page names each of these.
      const page = served(SLUGS[0]!).join(" ");
      for (const claim of [
        "<!-- comment --> is hidden",
        "<br> starts a new line",
        "1. 1. 1. print as 1, 2, 3",
        "&amp;",
        "&eacute;",
        "a <script>, <style> or <template> is hidden with its content",
        "a video, audio, iframe or embed tag its address",
        "a checkbox [ ] or [x]",
        "other HTML tags are left out with the text between them kept",
      ]) {
        expect(page).toContain(claim);
      }
    });

    it("an emoji, two scripts, Thai and a translation's page notice all convert, and the page says what they leave", async () => {
      const restore = useNodeFontSource();
      try {
        const notice = missingPageMarker({ pageNumber: 1, characters: 9 });
        for (const text of ["Hi 😀", "机密 বাংলা", "ไทย", notice])
          expect((await markdownToPdf(text)).length, text).toBeGreaterThan(500);
        // The notice's sign is one a face here has, so nothing is lost.
        const notes: string[] = [];
        await markdownToPdf(notice, { onNote: (s) => notes.push(s) });
        expect(notes).toEqual([]);
      } finally {
        restore();
      }
      expect(answer(/empty boxes/)).toMatch(
        /an empty box stands in place of each one, and a note on the result names them/,
      );
    }, 60_000);

    it("each heading level has its own size, and the quote bar runs every line", async () => {
      const levels = [1, 2, 3, 4, 5, 6];
      const pdf = await markdownToPdf(
        levels.map((n) => `${"#".repeat(n)} Level${n}`).join("\n\n"),
      );
      const drawn = await runs(pdf);
      const sized = levels.map(
        (n) => drawn.find((r) => r.text === `Level${n}`)?.size ?? 0,
      );
      expect(new Set(sized).size).toBe(levels.length);
      expect([...sized].sort((a, b) => b - a)).toEqual(sized);
      const quote = `> ${"A quoted sentence that keeps going. ".repeat(12)}`;
      const quoteRuns = (await runs(await markdownToPdf(quote))).filter((r) =>
        /quoted|keeps|going/.test(r.text),
      );
      expect(quoteRuns.length).toBeGreaterThan(2);
      const bars = (await rectangleWidths(await markdownToPdf(quote))).filter(
        (w) => w === 3,
      );
      expect(bars.length).toBe(quoteRuns.length);
    });
  });

  /*
   * INVERTED 2026-12-23, the day it was written: the page promised "select,
   * copy and search it" while a joined Bengali or Hindi word read back in
   * drawn order, so it named the limit. The word reads back as typed now.
   */
  describe("Bengali and Hindi: the promise to copy and search holds for them", () => {
    let restore: () => void;
    beforeEach(() => {
      restore = useNodeFontSource();
    });
    afterEach(() => restore());

    const PROMISE = /\bselect, copy and search\b/;
    const LIMITS =
      /\bmay not copy or search exactly as typed\b|\bunder the wrong letter\b/;
    const SHIPPED = [
      "Bengali and Hindi words are the exception: they may not copy or search exactly as typed.",
      "In Bengali, parts of some joined letters can land under the wrong letter, so check the PDF before you print it.",
    ];

    it.each(["কর্মী", "হিসাব", "हिन्दी", "कर्म", "기밀"])(
      "%s copies back as typed, alone and after Latin (the promise's licence)",
      async (word) => {
        for (const source of [word, `Name: ${word}`]) {
          const proof = await proveGlyphs(await markdownToPdf(source));
          expect(proof.embeddedFonts).toBe(1);
          expect(proof.emptyOutlineIds).toEqual([]);
          expect(proof.extractedText).toContain(source);
        }
      },
    );

    it("the page promises copying, offers Bengali, and names neither old limit", () => {
      const tool = getToolBySlug(SLUGS[0]!)!;
      const answers = pageFaq(tool).map((f) => f.answer);
      const offers = pageUseCases(tool).filter((u) =>
        /\bBengali\b/.test(u.title),
      );
      expect(answers.filter((a) => PROMISE.test(a))).toHaveLength(1);
      expect(offers).toHaveLength(1);
      for (const sentence of SHIPPED) expect(sentence).toMatch(LIMITS);
      for (const text of [...answers, ...offers.map((u) => u.body)])
        expect(text).not.toMatch(LIMITS);
    });
  });

  describe("the font answers, rendered with the shipped font files", () => {
    let restore: () => void;
    beforeEach(() => {
      restore = useNodeFontSource();
    });
    afterEach(() => restore());

    const CODE = "\n\n```\ncode()\n```";
    const monoDrawsCode = async (markdown: string) =>
      (await embeddedFaces(await markdownToPdf(markdown))).some(
        (face) =>
          face.baseFont.includes("GeistMono") &&
          face.characters.includes("c") &&
          face.characters.includes("("),
      );

    it("the alphabets answer names the monospace face's set, and its examples keep code monospaced", async () => {
      const text = answer(/Which alphabets/);
      expect(text.length).toBeGreaterThan(100);
      expect(text).toMatch(/a note on the result names the words that lost/);
      for (const claim of MONOSPACE_CLAIMS)
        expect(text, `does not name ${claim.label}`).toContain(claim.label);
      for (const example of ["ż", "→"]) {
        expect(text).toContain(example);
        expect(
          await monoDrawsCode(`# Head\n\nGo ${example} there${CODE}`),
          `code beside ${example} left the monospace face`,
        ).toBe(true);
      }
    }, 60_000);

    // INVERTED 2026-12-28: a script the monospace face lacks moved code to a
    // Noto face, and this asked for that. Code keeps a monospaced face now.
    it("code stays monospaced beside a script the monospace face lacks, as the answer says", async () => {
      const SAMPLES: Record<string, string> = {
        Greek: "Απόρρητο έγγραφο",
        "✓": "Done ✓",
        Bengali: "গোপনীয় নথি",
        Chinese: "机密文件",
        Japanese: "ひらがなカタカナ",
        Korean: "기밀 문서",
      };
      expect(answer(/Which alphabets/)).toContain(
        "Code stays monospaced: in one bundled face where that face can draw every character in the document",
      );
      for (const [name, sample] of Object.entries(SAMPLES)) {
        const markdown = `# Head\n\n${sample}${CODE}`;
        // Not in the bundled face, which lacks the sample...
        expect(await monoDrawsCode(markdown), name).toBe(false);
        // ...but in the built-in one.
        const content = await contentStreams(await markdownToPdf(markdown));
        const code = Buffer.from("code()").toString("hex").toUpperCase();
        expect(content, name).toMatch(
          new RegExp(`/Courier-\\d+ [^/]*<${code}> Tj`),
        );
      }
    }, 120_000);

    it("the upload answer names the monospace download, and a Polish document embeds exactly it and one Noto face", async () => {
      const text = answer(/uploaded/);
      expect(text).toContain(formatBytes(fontPack("mono").bytes));
      const faces = await embeddedFaces(
        await markdownToPdf(`# Zażółć\n\ngęślą jaźń${CODE}`),
      );
      expect(
        faces.map((f) => f.baseFont.replace(/^\/|-\d+$/g, "")).sort(),
      ).toEqual(["GeistMono-Regular", "NotoSans-Regular"]);
    }, 60_000);
  });
});
