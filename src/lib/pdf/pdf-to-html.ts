/**
 * PDF to HTML (audit catalogue-missing-tools#4, search-demand#9): one file
 * with the document's text in reading order and its pictures inside, written
 * from the reading PDF to Markdown makes.
 *
 * Nothing in the file can run or load. Its Content-Security-Policy allows a
 * style and pictures held in the file, and no script, frame or request, so a
 * mistake in the escaping (`./reflow-markup`) would still run nothing.
 */
import { baseName } from "./files";
import { HTML_PREVIEW_CHARS, type ReflowLosses } from "./reflow-options";
import { languageShown } from "./reflow-direction";
import { buildReflow } from "./reflow-document";
import { escapeText, markupOf } from "./reflow-markup";
import {
  readForReflow,
  type ReflowInput,
  type ReflowStep,
} from "./reflow-read";

export const HTML_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'";

/** One column, the reader's own light or dark, and room for wide tables. */
const STYLE = `:root{color-scheme:light dark}
body{max-width:42rem;margin:0 auto;padding:2rem 1.25rem;font:1.0625rem/1.6 system-ui,sans-serif;overflow-wrap:break-word}
h1,h2,h3,h4,h5,h6{line-height:1.25;margin:2em 0 .5em}
main>:first-child{margin-top:0}
h1{font-size:1.9rem}h2{font-size:1.5rem}h3{font-size:1.25rem}h4,h5,h6{font-size:1.0625rem}
p,ul,ol,figure,.table{margin:1em 0}
img{max-width:100%;height:auto}
.table{overflow-x:auto}
table{border-collapse:collapse}
th,td{border:1px solid GrayText;padding:.35rem .6rem;text-align:start;vertical-align:top}
.page{float:inline-end;margin-inline-start:.75em;font-size:.75rem;font-weight:400;color:GrayText}
@media print{body{max-width:none;padding:0}}`;

export interface PdfToHtmlOptions {
  sourceName: string;
  pictures: boolean;
  /** Say where each page of the PDF starts. */
  pageMarks: boolean;
  removeRepeatedLines: boolean;
  signal?: AbortSignal;
  onProgress?: (step: ReflowStep, done: number, total: number) => void;
}

export interface PdfToHtmlResult {
  /** The file, or null when the PDF has no text to write. */
  file: Blob | null;
  /** The file as a string, when it is short enough to show on the page. */
  preview: string | null;
  pageCount: number;
  linkCount: number;
  tableCount: number;
  pictureCount: number;
  picturesLeftOut: number;
  losses: ReflowLosses;
  removedLineCount: number;
}

async function dataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${blob.type};base64,${btoa(binary)}`;
}

export async function writeHtml(
  input: ReflowInput,
  {
    sourceName,
    pageMarks,
    removeRepeatedLines,
  }: Pick<PdfToHtmlOptions, "sourceName" | "pageMarks" | "removeRepeatedLines">,
): Promise<PdfToHtmlResult> {
  const document = buildReflow(input, { removeRepeatedLines });
  const { title } = input.facts;
  // The letters say more than a program's setting: Word's is often English.
  const language = languageShown(input.text.text) ?? input.facts.language;
  const lang = language ? ` lang="${escapeText(language)}"` : "";
  const parts = [
    `<!DOCTYPE html>
<html${lang}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="${HTML_CSP}" />
<title>${escapeText(title ?? baseName(sourceName))}</title>
<style>
${STYLE}
</style>
</head>
<body>
<main>
`,
  ];
  const urls = new Map<string, string>();
  for (const { key, data } of input.pictures)
    if (!urls.has(key)) urls.set(key, await dataUrl(data));
  markupOf(
    document,
    document.blocks,
    {
      hrefOf: (place) => `#${place}`,
      pageStart: (page, id) =>
        pageMarks
          ? `<span class="page" id="${id}">Page ${page}</span>`
          : document.anchors.has(id)
            ? `<span id="${id}"></span>`
            : "",
      sourceOf: (block) => urls.get(block.picture.key)!,
    },
    (markup) => parts.push(markup),
  );
  parts.push("</main>\n</body>\n</html>\n");
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  return {
    file: new Blob(parts, { type: "text/html;charset=utf-8" }),
    preview: length <= HTML_PREVIEW_CHARS ? parts.join("") : null,
    pageCount: input.text.pageCount,
    linkCount: document.linkCount,
    tableCount: document.tableCount,
    pictureCount: document.pictureCount,
    picturesLeftOut: input.picturesLeftOut,
    losses: input.losses,
    removedLineCount: document.removedLineCount,
  };
}

/** The runner's whole chain: read the PDF, then write the file. */
export async function pdfToHtml(
  bytes: Uint8Array,
  options: PdfToHtmlOptions,
  loadReader?: Parameters<typeof readForReflow>[2],
): Promise<PdfToHtmlResult> {
  const input = await readForReflow(
    bytes,
    { ...options, removeRepeated: options.removeRepeatedLines },
    loadReader,
  );
  if (!input.text.hasText)
    return {
      file: null,
      preview: null,
      pageCount: input.text.pageCount,
      linkCount: 0,
      tableCount: 0,
      pictureCount: 0,
      picturesLeftOut: 0,
      losses: input.losses,
      removedLineCount: 0,
    };
  return writeHtml(input, options);
}
