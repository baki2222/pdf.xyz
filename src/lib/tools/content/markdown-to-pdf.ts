import type { ToolContent } from "./types";
import { MAX_SOURCE_MB } from "@/lib/tools/limits";
import {
  FONT_PACKS,
  fontPack,
  MONOSPACE_CLAIMS,
  SUPPORTED_SCRIPTS,
  UNSUPPORTED_SCRIPTS,
} from "@/lib/pdf/font-packs";
import { markdownPdfOutputName } from "@/lib/pdf/markdown-to-pdf";
import { LANGUAGE_NAMES, TRANSLATE_LANGUAGES } from "@/lib/jobs/translate-pdf";
import { formatBytes } from "@/lib/utils";

/**
 * Every claim below was read off the implementation, not the marketing:
 *  - parser and renderer: src/lib/pdf/markdown-to-pdf.ts (block kinds are
 *    heading, paragraph, list-item, quote, code, rule and table — no image;
 *    HEADING_SIZES gives each of H1–H6 its own size. Until 2026-10-06 this
 *    line said "no table, image or rule" and "one shared by H3–H6", true
 *    before L09 (20ba6ce) and copied onto the page long after);
 *  - controls and labels: src/components/tools/runner/markdown-to-pdf-runner.tsx
 *    and runner-kit.tsx (Dropzone "Drop a Markdown file here, or" + "browse",
 *    "Markdown content", "Create PDF" / "Creating PDF…", "PDF created",
 *    "Download PDF");
 *  - font routing and refusals: src/lib/pdf/unicode-font.ts + font-packs.ts.
 * The download names come from `markdownPdfOutputName`, the function the
 * runner itself calls, so a rename moves this copy with it.
 *
 * Checked by RUNNING `markdownToPdf` against the shipped Noto TTFs
 * (2026-09-27, via `setFontByteSource`), not only by reading:
 *  - ASCII input embeds Helvetica, Helvetica-Bold, Helvetica-Oblique and
 *    Courier; adding one "→" or one Bengali word leaves exactly ONE font in
 *    the file (a Noto Regular), so bold/italic/mono all collapse;
 *  - a Chinese file name alone moves an English body onto Noto Sans SC;
 *  - Chinese + Bengali is refused ("This text mixes Bengali and Chinese");
 *    emoji and Arabic are refused with the characters and reason named;
 *  - a 330-character Chinese paragraph with no spaces draws as ONE text line
 *    (wrapText breaks only at whitespace), and a 300-character URL is not
 *    split — both run off the right edge;
 *  - parseMarkdownBlocks turns `snake_case_name` into "snakecasename",
 *    "2 * 3 * 4" into "2  3  4", a ~~~ fence into "~js … ~", and a setext
 *    "Title\n=====" into the paragraph "Title =====".
 *
 * SUPERSEDED, history kept: L09 (20ba6ce) and the monospace pack made most
 * of the 2026-09-27 findings above and below false. Re-run 2026-10-06
 * through parseMarkdownBlocks / markdownToPdf with the shipped font files:
 *  - every block goes through wrapTextLine, whose breakToFit cuts a word
 *    wider than the column between characters: a long URL and an unspaced
 *    Chinese paragraph both wrap inside the margins;
 *  - `snake_case_name` and `my_var_x` keep their underscores; "2 * 3 * 4"
 *    keeps its asterisks; a ~~~ fence and four-space indented code are code
 *    blocks (a "# " line inside stays code); "Title" over "=====" is a
 *    level-1 heading; YAML front matter is a code block; `---`, `***` and
 *    `___` are rules drawn as a line; a GFM table is drawn as a grid; nested
 *    items get depth 1, 2, ... and indent further; the quote bar is drawn
 *    once per wrapped line;
 *  - "ż", "→" and Cyrillic still move body, bold and italic to ONE Noto
 *    face, but code stays in Geist Mono (two faces in the file); Greek, ✓,
 *    Bengali and Chinese, which Geist Mono cannot draw, leave one Noto face.
 * markdown-to-pdf-copy.test.ts now holds what the page serves to these.
 *
 * SUPERSEDED 2026-12-28, history kept: emoji, Arabic and Chinese beside
 * Bengali no longer stop the conversion. What no face draws leaves an empty
 * box the result names, and two scripts are drawn in two faces
 * (`run-faces.test.ts`). And "ż", "→" and Cyrillic no longer move bold,
 * italic or code out of their faces: the face is chosen word by word
 * (`markdown-run-faces.test.ts`).
 *
 * Re-checked by an adversarial pass (2026-09-27, same harness):
 *  - "→" and "✓" route to Noto Sans JP, "ż" and Cyrillic to Noto Sans; each
 *    file still carries exactly one font;
 *  - ✅ ❌ ❤ ⭐ 🚀 are refused, but ✓ ☀ ➡ are drawn — so "one emoji stops it"
 *    is only true of colour emoji, and the copy names examples of both;
 *  - inside a ~~~ fence or four-space indented code, a line starting with
 *    "# " becomes a heading and "- " a bullet — NOT body text;
 *  - backtick code loses paired underscores too (`my_var_x` → "myvarx");
 *  - `- [x] done` prints "[x] done", so task boxes print as [ ] or [x];
 *  - a badge `[![b](img)](link)` prints "b (img) (link)";
 *  - a translation.md-shaped Chinese and Japanese sample both convert;
 *  - embedDrawingFont walks its candidate packs in order, so a second face
 *    is fetched when the first shapes a character to .notdef — "one font
 *    file" is the usual case, not a bound.
 *
 * Not mentioned: the result panel's "Start over" link. HISTORY: its `onReset`
 * once cleared the source text without `useAsyncRun().reset()`, so the "PDF
 * created" panel stayed on screen; a2333ae7 fixed it on 2026-09-27 and
 * `runner-flows.test.tsx` drives it.
 *
 * relatedGuides is empty: no guide in `src/lib/guides/catalog.ts` covers
 * Markdown to PDF (the translate guide only produces the .md this tool reads).
 */

/** "a, b and c" — the scripts list is derived, so its grammar has to be too. */
function listOf(items: readonly string[], conjunction = "and"): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} ${conjunction} ${items[items.length - 1]}`;
}

const SCRIPTS = listOf(SUPPORTED_SCRIPTS);

/**
 * What a first Unicode document's text face costs to fetch, smallest to
 * largest: the script packs only, since the monospace pack is a typeface for
 * code and is named on its own below.
 */
const PACKS_BY_SIZE = FONT_PACKS.filter((pack) => pack.role === "script").sort(
  (a, b) => a.bytes - b.bytes,
);
const SMALLEST_PACK = PACKS_BY_SIZE[0]!;
const LARGEST_PACK = PACKS_BY_SIZE[PACKS_BY_SIZE.length - 1]!;
const FONT_SIZE_RANGE = `${formatBytes(SMALLEST_PACK.bytes)} for ${SMALLEST_PACK.label} to ${formatBytes(LARGEST_PACK.bytes)} for ${LARGEST_PACK.label}`;

/** The download that keeps code monospaced beside Unicode text. */
const MONO_PACK_SIZE = formatBytes(fontPack("mono").bytes);

/**
 * What the monospace face draws whole, from MONOSPACE_CLAIMS (each member
 * checked by font-packs.test.ts), in the order `monospaceClaimSentence`
 * reads it: "Western European, ... text, box drawing and ← → ↑ ↓ ↔ ↕".
 */
const MONO_DRAWS = (() => {
  const languages = MONOSPACE_CLAIMS.filter((c) => "codePages" in c.members);
  const others = MONOSPACE_CLAIMS.filter((c) => !("codePages" in c.members));
  return `${languages.map((c) => c.label).join(", ")} text, ${others
    .map((c) => c.label)
    .join(" and ")}`;
})();

/**
 * Translate PDF target languages whose script this tool cannot draw —
 * the join of the translator's language list and the refusal table, so a new
 * font pack or a new target language moves this sentence by itself.
 */
const REFUSED_TRANSLATIONS = TRANSLATE_LANGUAGES.map(
  (code) => LANGUAGE_NAMES[code],
).filter((name) => UNSUPPORTED_SCRIPTS.some((entry) => entry.name === name));
const REFUSED_TRANSLATIONS_SENTENCE =
  REFUSED_TRANSLATIONS.length > 0
    ? ` A translation into ${listOf(REFUSED_TRANSLATIONS, "or")} comes out as empty boxes here, because this tool cannot draw ${REFUSED_TRANSLATIONS.length > 1 ? "those scripts" : "that script"}.`
    : "";

/** The runner's default source name when nothing was loaded from disk. */
const PASTED_DOWNLOAD = markdownPdfOutputName("document.md");
const README_SOURCE = "README.md";
const README_DOWNLOAD = markdownPdfOutputName(README_SOURCE);

const content: ToolContent = {
  slug: "markdown-to-pdf",

  seoTitle: "Markdown to PDF — Convert .md Files, No Upload",

  metaDescription:
    "Turn a .md file or pasted Markdown into a clean PDF with headings, lists, quotes, code, tables and web links — typeset in your browser, never uploaded.",

  intro: [
    "Paste Markdown into the editor or drop in a .md, .markdown or .mdown file, and pdf.xyz typesets it as a PDF on A4, US Letter or US Legal pages with real, selectable text. For Western European text, # headings are bold and step down in size from level 1 to level 6; list items are indented, nested ones further; > quotes are italic with an accent bar running down their left side; and fenced code is set in a monospaced face, under its language tag when it has one. The foot of each page shows its number and the total page count, and the file name without its extension appears small at the top of page one and becomes the PDF's document title.",
    `The whole conversion runs in your browser tab, so there is no upload: the Markdown never leaves your device. Sources can be up to ${MAX_SOURCE_MB} MB, counted in UTF-8 bytes, which means Chinese, Japanese or Korean text reaches the cap in fewer characters than English.`,
    "This is a clean document renderer, not a GitHub-style web page engine. For Western European text, in paragraphs, list items, quotes and table cells, bold text is set in the bold face, italics in the oblique face, text that is both bold and italic in the bold oblique face, and backtick code in the monospaced face on a light grey wash; headings keep their one bold face. Emphasis adds to the text around it: inside a quote, which is italic, italics are set upright and bold text in the bold oblique face, and italics in a table's bold header row are set in the bold oblique face too. A link prints as its label followed by the address in parentheses. A web or email address (http, https or mailto) is printed in blue and underlined and opens when the label or address is clicked, in a paragraph, list item, quote, heading or table cell. A relative link such as docs/setup.md prints in the text colour and does not open. Images are not embedded; the alt text and URL, or the URL alone when there is no alt text, stand in their place. Tables are drawn as ruled grids, a --- rule becomes a thin line, and YAML front matter at the top is kept visible as a code block.",
  ],

  useCases: [
    {
      title: "Hand a README to someone who does not read Markdown",
      body: `Drop a repository's ${README_SOURCE} and download ${README_DOWNLOAD}: install steps and fenced code samples on printable pages, ready to attach to an email or ticket. A badge prints as its alt text followed by the image and link addresses, a screenshot with no alt text as its bare address, and an HTML <img> the same way, while HTML comments stay hidden. READMEs often carry emoji: a colour emoji prints as an empty box, and the result names each one.`,
    },
    {
      title: "Typeset an AI chat answer",
      body: "Many chat assistants format replies in Markdown. Paste one into the editor and the pound signs, list markers, triple backticks and pipe tables become headings, bullets, code blocks and ruled tables instead of stray symbols. A colour emoji such as ✅ or 🚀 prints as an empty box, so delete those first if you do not want the boxes.",
    },
    {
      title: "Print notes in Bengali or Korean",
      body: "Both write with spaces between words, so lines wrap normally, and the characters are drawn with an embedded Noto font chosen for the script rather than turned into question marks or empty boxes. Chinese and Japanese draw correctly too, and a paragraph written without spaces wraps between characters.",
    },
    {
      title: "Give a translation a finished layout",
      body: `Translate PDF delivers a ZIP containing translation.md. Unzip it and drop that file here: its “Translation —” heading naming the language, quoted provenance note and whatever headings and lists the model kept come back as a PDF.${REFUSED_TRANSLATIONS_SENTENCE} A Chinese or Japanese translation converts too, and its paragraphs wrap between characters.`,
    },
  ],

  steps: [
    {
      title: "Add your Markdown",
      body: "Use the drop area at the top to load one .md, .markdown or .mdown file, or paste straight into the Markdown content box. A loaded file replaces the box's text and stays editable there.",
    },
    {
      title: "Check the size",
      body: `The figure on the Markdown content heading row reads “chars” followed by the size; the ${MAX_SOURCE_MB} MB limit is measured in bytes, not characters, and a file over it is turned away as it loads.`,
    },
    {
      title: "Pick the paper",
      body: "Page size starts on A4, or on US Letter if your browser's language is set for a country that uses it. Press another size to change it.",
    },
    {
      title: "Click Create PDF",
      body: "While the button reads “Creating PDF…” the pages are laid out in your browser, after fetching the fonts the text needs first when it goes beyond the Western European set. If the box is empty or the text is over the limit, a message says so.",
    },
    {
      title: "Download PDF",
      body: `The “PDF created” panel shows the file's size, and names any character the PDF shows as an empty box. The download is named after the loaded file, so ${README_SOURCE} saves as ${README_DOWNLOAD}; text pasted before any file was loaded saves as ${PASTED_DOWNLOAD}. Once a file has been loaded, its name stays attached even if you replace the text in the box.`,
    },
  ],

  faqs: [
    {
      q: "Is my Markdown uploaded to a server?",
      a: `No. Parsing, layout and PDF writing all happen in your browser. Besides the tool's own code, the only other thing it may fetch is font data from pdf.xyz's own server, when your text or file name goes beyond the Western European set: a Noto face for the text, from ${FONT_SIZE_RANGE}, the ${MONO_PACK_SIZE} monospace face for code and for signs such as →, and another face only where those cannot draw every character. Those requests name a font and carry none of your document.`,
    },
    {
      q: "Does it support tables, images and GitHub-flavored Markdown?",
      a: "Mostly. The converter lays out # headings and underlined (=== or ---) headings; - * + and numbered lists, with nested items indented under their parent; > quotes; ``` and ~~~ fences and four-space indented code; ---, *** or ___ rules, drawn as a thin line; and GitHub-flavored pipe tables, drawn as a ruled grid with a shaded header row and the column alignment you set. YAML front matter at the top prints as a code block, and images print as their alt text and address instead of being embedded. Strikethrough markers are removed without drawing a line, and task-list boxes print as [ ] or [x]. Raw HTML reads as a browser shows it: a <!-- comment --> is hidden, <br> starts a new line, an <img> prints its alt text and address, a link tag its text and address, a video, audio, iframe or embed tag its address, and a checkbox [ ] or [x]; a <script>, <style> or <template> is hidden with its content, other HTML tags are left out with the text between them kept, and entities such as &amp;, &eacute; or &copy; print as the character. Reference links ([text][ref]) print like any other link, footnotes ([^1]) print as numbers with their notes after a rule at the end, and two trailing spaces or a trailing backslash break the line. A quote keeps the lists, quotes and paragraphs inside it, and a GitHub [!NOTE] callout prints its title. Underscores inside words are left alone, so snake_case_name prints as typed, and backtick code keeps every character. A numbered list counts up from its first number, as GitHub does, so items typed 1. 1. 1. print as 1, 2, 3.",
    },
    {
      q: "Why does my PDF have empty boxes where I had emoji?",
      a: "Colour emoji such as ✅, ⭐ or 😀 are pictures, not letters, and no emoji font is bundled. The rest of the document is drawn, an empty box stands in place of each one, and a note on the result names them and counts them. A few symbols that also exist as plain characters, such as ✓ and ☀, are drawn in black from a Noto face instead. The letters of a script pdf.xyz has no font for, such as Thai, become boxes too, and so do right-to-left scripts such as Arabic, which it would otherwise draw backwards. Two scripts that need different fonts, such as Chinese and Bengali, can stand in one document.",
    },
    {
      q: "Which alphabets can it draw?",
      a: `The bundled fonts cover ${SCRIPTS}. Words in Western European letters use the PDF's built-in fonts, with bold, oblique and monospaced faces, and they keep those faces in a document that has other letters too. A word with a letter outside that set, even a Polish ż, prints in a regular-weight Noto face, because no bundled font has bold or italic letters for it: a heading in such letters differs by size only, a quote in them is upright, and a note on the result names the words that lost their bold or italic. Where one Noto face has all the letters of such a document, its plain text is set in that face throughout. A sign such as → does not change the words around it, and links still open when clicked. Code stays monospaced: in one bundled face where that face can draw every character in the document, which it does for ${MONO_DRAWS}, and otherwise in the PDF's built-in monospaced face, with a character that face lacks set in a Noto face.`,
    },
    {
      q: "Is the text searchable, and can a long line overflow?",
      a: "The output is real PDF text, so you can select, copy and search it. Lines break at spaces where they can. A string too long for the line, such as a URL, a minified line of code or a Chinese or Japanese paragraph written without spaces, is broken between characters and continues on the next line instead of running past the margin.",
    },
    {
      q: "Can I change the page size, fonts or margins?",
      a: "The page size, yes: press A4, US Letter or US Legal under Page size before you click Create PDF. It starts on the paper of your browser's region. The margins and type styles are fixed, and there is no title field. The title and the small header on page one come from the loaded file's name, so rename the file before loading it to change them; text pasted before any file was loaded is titled “document”.",
    },
  ],

  relatedGuides: [],
};

export default content;
