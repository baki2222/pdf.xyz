import type { ToolContent } from "./types";
import {
  TEXT_HEADING_LABEL,
  TEXT_SHOW_HEADING_LABEL,
} from "@/components/tools/runner/text-heading-copy";
import { MAX_SOURCE_MB } from "@/lib/tools/limits";
import { MAX_TEXT_PAGES } from "@/lib/pdf/text-page-ceiling";
import {
  FONT_PACKS,
  monospaceClaimSentence,
  SUPPORTED_SCRIPTS,
  UNSUPPORTED_SCRIPTS,
} from "@/lib/pdf/font-packs";
import { TEXT_BATCH_TOOLS, batchLimitsSentence } from "@/lib/batch/tools";
import {
  TEXT_PAGE_SETUP_SENTENCE,
  TEXT_TAB_PHRASE,
} from "@/lib/tools/tool-facts";

/**
 * Facts this copy leans on, each read from the code that makes it true:
 *
 *  - MAX_SOURCE_MB (owned by `@/lib/tools/limits`, re-exported through
 *    `tool-facts` to the runner) is enforced twice: the runner compares the
 *    picked file's size on disk (`file.size`) against MAX_SOURCE_BYTES before
 *    reading it, and `validatePlainTextInput` compares the text's UTF-8 byte
 *    length when Create PDF is pressed. The copy names both checks rather than
 *    claiming "UTF-8 bytes" for a gate that reads raw file bytes.
 *  - The scripts named are SUPPORTED_SCRIPTS, the list `embedDrawingFont`
 *    quotes in its own refusal, and the Noto face count and labels are the
 *    FONT_PACKS whose role is "script", so adding or dropping a font pack
 *    updates this page. The "monospace" pack is Geist Mono, not Noto, and its
 *    label is a typeface style, not a script: counting it among the "Noto
 *    faces" printed "6 bundled Noto faces (Bengali; monospace; …)" until
 *    2026-10-07.
 *  - What the body's monospace face draws is `monospaceClaimSentence()`,
 *    built from MONOSPACE_CLAIMS, the same sentence the runner's tile shows.
 *  - The right-to-left scripts are the UNSUPPORTED_SCRIPTS rows whose stated
 *    reason is right-to-left layout, and the emoji sentence exists only while
 *    an "emoji" row does, so the day either capability lands and its rows go,
 *    the sentence naming it goes with them (see `rtlSentence`, `emojiSentence`).
 *  - Output name: `textPdfOutputName` -> `outputName(name, "pdf", "pdf")`, and
 *    the runner's source name defaults to "text.txt", so notes.txt saves as
 *    notes-pdf.pdf and pasted text as text-pdf.pdf.
 *  - Font bytes are cached in the module-level `packBytes` map of
 *    `unicode-font.ts`: once per loaded tab (a client-side navigation away and
 *    back keeps it; a reload does not), and a failed fetch is not cached.
 *
 * Layout facts (Courier for WinAnsi text, the Heading box (the file name
 * unless edited) as a running heading that can be switched off and as the
 * PDF Title either way, audit text-to-pdf#6, "page / total" footer, tabs to the next tab stop,
 * over-long words broken, whitespace-led wrapping) are from
 * `src/lib/pdf/text-to-pdf.ts`. The page setup (sizes, orientation, text
 * size, and the regional paper it starts on) is TEXT_PAGE_SETUP_SENTENCE,
 * read from `src/lib/pdf/text-page-options.ts`; until 2026-11-16 the page
 * was fixed US Letter and this page said so (audit backlog #5).
 *
 * Behaviours checked by running `textToPdf` against the shipped Noto TTFs in
 * `public/fonts` (re-run 2026-09-27 by the reviewer, not only read):
 *  - a SHOWN heading is part of the body font's corpus (`[text, title]`), so
 *    a Chinese file name moved an English body off Courier onto Noto Sans SC;
 *    a hidden one is left out (`text-to-pdf-heading.test.ts`);
 *  - Chinese + Bengali is refused ("This text mixes Chinese and Bengali");
 *    English + Bengali and Polish + Bengali both convert (Bengali face);
 *  - Arabic, Hebrew, Thai and an emoji are each refused with the characters
 *    shown and the UNSUPPORTED_SCRIPTS reason;
 *  - SUPERSEDED, history kept: "bytes of a Windows-1252 file decoded by
 *    `Blob.text()` become U+FFFD … no warning; a UTF-16LE file with BOM
 *    likewise converts, garbled", and "the mono face collapses to proportional
 *    Noto Sans". The runner now reads a file through `decodeTextFile` (a
 *    byte-order mark, then a UTF-16 NUL sniff, then strict UTF-8, then
 *    Windows-1252, with a note under the box when the encoding was assumed),
 *    and the body asks for "mono", which puts the Geist Mono pack first
 *    whenever it can draw the text (Polish, Cyrillic, box drawing). Only text
 *    it cannot draw (Greek, CJK, Bengali, ⇒) reaches a proportional Noto face.
 *
 * Not mentioned: the result panel's "Start over" link. HISTORY: its `onReset`
 * once cleared the source text without `useAsyncRun().reset()`, so the result
 * panel stayed on screen and the editor did not come back; a2333ae7 fixed it
 * on 2026-09-27 and `runner-flows.test.tsx` drives it. Until batch plan P2
 * (2026-11-08) the FAQ on several files told the reader to reload the page
 * between them; two or more files now open the batch
 * (`runner/batch/text-to-pdf-batch.tsx`), one PDF per file; since audit
 * text-to-pdf#4 (2026-11-29) "One combined PDF" makes one PDF of them all
 * (`runner/batch/text-combine.tsx`), and the FAQ no longer sends the reader
 * to Merge PDF.
 *
 * relatedGuides is empty because no guide in `src/lib/guides/catalog.ts`
 * covers plain text.
 */
function listOf(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

const scripts = listOf(SUPPORTED_SCRIPTS);

const scriptPacks = FONT_PACKS.filter((pack) => pack.role === "script");

const faceLabels = scriptPacks.map((pack) => pack.label).join("; ");

const rtlScripts = UNSUPPORTED_SCRIPTS.filter((entry) =>
  /right to left/i.test(entry.reason),
).map((entry) => entry.name);

const rtlSentence =
  rtlScripts.length > 0
    ? ` ${listOf(rtlScripts)} ${rtlScripts.length > 1 ? "stop" : "stops"} the conversion with an explanation: this tool places each line from the left margin rightward, so a right-to-left line would read in reverse.`
    : "";

const emojiSentence = UNSUPPORTED_SCRIPTS.some(
  (entry) => entry.name === "emoji",
)
  ? " Emoji stop it too, because colour emoji are not embedded, so delete them before converting."
  : "";

const content: ToolContent = {
  slug: "text-to-pdf",

  seoTitle: "Text to PDF Converter: TXT to PDF in Your Browser",

  metaDescription: `Turn a .txt file or pasted text into a paginated PDF with page numbers. Converted in your browser, nothing uploaded, sources up to ${MAX_SOURCE_MB} MB.`,

  intro: [
    `Paste text into the box or drop in a .txt file, press Create PDF, and you get a PDF with a page-of-total counter in the footer and a small heading on every page: the loaded file's name minus the extension, or "text" for pasted text. Converting one file, you can type another heading in the ${TEXT_HEADING_LABEL} box, or clear it or turn off ${TEXT_SHOW_HEADING_LABEL} for pages with no heading. ${TEXT_PAGE_SETUP_SENTENCE} Long lines wrap at spaces, a word too long for one line is broken, ${TEXT_TAB_PHRASE}, Windows and old Mac line endings are normalised, and blank lines and leading indentation are kept.`,
    `Everything happens inside this browser tab, and your text is not uploaded anywhere. The cap is ${MAX_SOURCE_MB} MB: a file is checked by its size when you load it, and the text is checked again, in UTF-8 bytes, when you convert. A file that starts with a byte-order mark is read in the UTF-8 or UTF-16 encoding it declares; otherwise its bytes are inspected and it is read as UTF-16, UTF-8 or Windows-1252 (ANSI), and a note under the box names the encoding whenever it had to be assumed.`,
    `Western European text is set in Courier, one of the standard fonts PDF readers supply themselves, so no font is downloaded or embedded. ${monospaceClaimSentence()} Where Courier cannot draw a character but that face can, as with Polish or Russian letters (even one in a shown heading), the monospace face (Geist Mono) is fetched from pdf.xyz's own server and embedded with only the characters you used, so columns aligned with spaces stay aligned as long as each line fits the page width. Any other character, such as Greek, Chinese or Bengali, in the text or a shown heading, switches the whole body to a proportional Noto face, and space-aligned columns then stop lining up.`,
  ],

  useCases: [
    {
      title: "Keep a log or terminal session as a document",
      body: `Server logs, build output and command transcripts in Western European characters keep their space-aligned columns in Courier, ready to attach to a ticket, and ${TEXT_TAB_PHRASE}, so tab-separated columns line up too. A line wider than the page still breaks its column: it wraps onto the next line.`,
    },
    {
      title: "Print or share notes from a plain-text app",
      body: "Notes exported from a phone app, a Notepad file or a text-only journal become numbered pages, each headed with the note's file name or a heading you type.",
    },
    {
      title: "Submit text where only PDF is accepted",
      body: `When a form or portal takes PDF and nothing else, convert the text first. Every page is headed with the file's name unless you change it: converting one file, type the title reviewers should see in the ${TEXT_HEADING_LABEL} box, or turn off ${TEXT_SHOW_HEADING_LABEL} for bare pages. Either way, the heading is saved as the PDF's Title.`,
    },
    {
      title: "Convert a folder of text files at once",
      body: `Add two or more text files and they open as a batch list. Press Convert with the number of files: each becomes its own PDF, laid out as above, in turn, in your browser, and nothing is uploaded. A file that is not plain text, or is over ${MAX_SOURCE_MB} MB, is listed with the reason. Download a PDF from its row, or press “Download all” for ${TEXT_BATCH_TOOLS["text-to-pdf"].zipName}. To get one PDF of them all instead, choose One combined PDF. ${batchLimitsSentence("text-to-pdf")}`,
    },
    {
      title: "Typeset text beyond the Western European alphabet",
      body: `Characters Courier cannot draw are set in the bundled monospace face (Geist Mono) when it can draw every one of them, and otherwise in one of ${scriptPacks.length} bundled Noto faces (${faceLabels}), picked to match the script; the conversion halts with an explanation naming any character none of them can draw.`,
    },
  ],

  steps: [
    {
      title: "Add your text",
      body: 'Drop a text file, such as a .txt, .log, .csv or .md file, on the area marked "Drop text files here, or browse", click browse to pick one, or paste straight into the Text content box. Loading a file replaces whatever is in the box; two or more files open a batch list instead, one PDF per file or one combined PDF.',
    },
    {
      title: "Check and edit it",
      body: `Edit in the box if needed; the figure beside the Text content heading shows the character count and size as you type. Below it, for one file, the ${TEXT_HEADING_LABEL} box starts as the loaded file's name, or "text" if you only pasted: type over it to change the heading, or clear it or turn off ${TEXT_SHOW_HEADING_LABEL} to leave it off the pages. The heading is saved as the PDF's Title, or the file's name if you cleared the box. Below that, set the Page size, Orientation, Text size and Margins if you want to change them.`,
    },
    {
      title: "Convert the text",
      body: 'Click Create PDF. Its label switches to "Creating PDF…" until the document is ready; when the text or a shown heading needs a bundled font (the Geist Mono monospace face, a Noto face, or both), those font files are fetched first, and they are reused for later conversions until you reload or close the tab.',
    },
    {
      title: "Download the paginated file",
      body: 'The "PDF created" panel lists the PDF\'s size and how many characters went in; press Download PDF. A file called notes.txt is saved as notes-pdf.pdf, and pasted text as text-pdf.pdf.',
    },
  ],

  faqs: [
    {
      q: "Is my text uploaded to a server?",
      a: "It is not: this tab assembles the PDF and the text stays on your device. Apart from the page's own code, the only thing it may request from pdf.xyz is font files, the Geist Mono monospace face, a Noto face, or both, when your text or a shown heading needs characters beyond Western European. Each request asks for a face by its file name, so it reveals which kind of face was needed, but none of your words.",
    },
    {
      q: "How large a text file can I convert?",
      a: `Up to ${MAX_SOURCE_MB} MB, whether you pick a file or paste. A file larger than that on disk is turned away when you load it, and the text is measured again in UTF-8 bytes when you press Create PDF; anything over is refused with a message rather than half-converted. A Chinese or Bengali character takes several bytes in UTF-8, so such text reaches the cap at far fewer characters than English. Empty or whitespace-only text is refused too, and so is text that would make more than ${MAX_TEXT_PAGES.toLocaleString("en-US")} pages, which takes text whose lines are nearly all blank or a few characters long, or one full of page breaks.`,
    },
    {
      q: "Which languages and scripts come out correctly?",
      a: `Beyond Western European characters, text in ${scripts} gets a bundled face embedded in the file: the Geist Mono monospace face where it can draw every character, as for Polish or Russian, and otherwise a Noto face.${rtlSentence}${emojiSentence} Any other script without a bundled font is refused with the offending characters shown; the converter never swaps a character it cannot draw for a placeholder. One document cannot mix scripts that need different fonts, and a shown heading counts as part of the document here, so put, say, Chinese and Bengali passages in separate files.`,
    },
    {
      q: "Can I choose A4, landscape, a bigger text size, narrower margins or another font?",
      a: `Yes for the paper size, the orientation, the text size and the margins, but not the font. ${TEXT_PAGE_SETUP_SENTENCE} The font is fixed. The heading, which starts as the file's name, is drawn at the top of each page unless, converting one file, you turn off ${TEXT_SHOW_HEADING_LABEL}, and is saved as the document's Title property either way. For headings, lists or code blocks, write Markdown and use Markdown to PDF.`,
    },
    {
      q: "Which files open, and what if mine is in another encoding?",
      a: "Plain-text files with a text extension open: .txt, .log, .csv, .md, .json, .xml, .yaml, .ini and source code such as .py or .js, and so does a file with no extension at all, such as a README; a file with any other extension is refused. The first few kilobytes are checked first, so a picture, a PDF or a Word file is refused with a message even when it has been renamed to .txt or .log. A .csv or .md file is printed exactly as written, with its commas and Markdown symbols; for a table or formatted page, use Excel to PDF or Markdown to PDF. Text in UTF-8 or UTF-16, with or without a byte-order mark, and older ANSI (Windows-1252) or Latin-1 text files are read with their accented letters intact, and a note under the box names the encoding when it was assumed rather than declared. Other legacy encodings, such as Cyrillic Windows-1251 or Shift-JIS, are not detected: they are read as Windows-1252 and come out with the wrong letters, so re-save those as UTF-8 first. Any character that still could not be read is counted in a warning under the box, because the PDF would print a replacement mark (�) in its place. Control characters, such as the colour codes in copied terminal output or a bell, are left out of the PDF whether the text was loaded or pasted, and a note under the box counts them; a form feed, the page break in RFCs and man pages, starts a new page.",
    },
    {
      q: "Can I turn several text files into one PDF?",
      a: "Yes. Drop two or more text files together, choose One combined PDF under Output, and press Combine into one PDF. The files go into one PDF in the order listed, each starting on a new page with its own name as the heading, which cannot be changed or hidden there, and the page count in the footer runs through the whole document. Leave One PDF per file chosen to get a PDF for each file instead; two or more of them also come as one ZIP.",
    },
  ],

  relatedGuides: [],
};

export default content;
