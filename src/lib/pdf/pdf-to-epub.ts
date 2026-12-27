/**
 * PDF to EPUB (audit catalogue-missing-tools#5, search-demand#9): an EPUB 3
 * written from the reading PDF to Markdown makes. Chapters are the PDF's
 * top bookmarks, or its largest headings where it has none.
 *
 * What the format asks for, and `reflow.test.ts` reads back with a ZIP
 * reader and an XML parser that are not the ones used here: `mimetype` first
 * and stored, a container that names the package, every file in the manifest
 * once and nothing else in the ZIP, a spine, and a navigation document.
 */
import JSZip from "jszip";
import { baseName } from "./files";
import {
  buildReflow,
  isPageStart,
  type ContentsEntry,
  type ReflowBlock,
  type ReflowDocument,
} from "./reflow-document";
import { languageShown, readsFromTheRight } from "./reflow-direction";
import { escapeText, markupOf } from "./reflow-markup";
import { UNKNOWN_LANGUAGE, type ReflowLosses } from "./reflow-options";
import {
  languageTag,
  readForReflow,
  type ReflowInput,
  type ReflowStep,
} from "./reflow-read";

/**
 * A chapter longer than this many characters goes on in another file: an
 * e-reader lays a whole file out at once. The contents do not change.
 */
export const EPUB_FILE_CHARS = 250_000;

const STYLE = `body{line-height:1.5}
h1,h2,h3,h4,h5,h6{line-height:1.25;margin:1.5em 0 .5em;page-break-after:avoid;break-after:avoid}
p,ul,ol,figure,.table{margin:.8em 0}
figure{text-align:center}
img{max-width:100%;height:auto}
table{border-collapse:collapse}
th,td{border:1px solid;padding:.25em .5em;text-align:start;vertical-align:top}
`;

export interface EpubFacts {
  title: string;
  author: string;
  /**
   * A language tag. An empty or malformed one is written as the language the
   * letters show (`languageShown`), or as "und".
   */
  language: string;
}

export interface PdfToEpubOptions extends EpubFacts {
  sourceName: string;
  pictures: boolean;
  removeRepeatedLines: boolean;
  signal?: AbortSignal;
  onProgress?: (step: ReflowStep, done: number, total: number) => void;
}

export interface PdfToEpubResult {
  /** The file, or null when the PDF has no text to write. */
  file: Blob | null;
  title: string;
  pageCount: number;
  /** The table of contents, as the book has it. */
  contents: ContentsEntry[];
  contentsFrom: ReflowDocument["contentsFrom"];
  chapterCount: number;
  linkCount: number;
  tableCount: number;
  pictureCount: number;
  picturesLeftOut: number;
  losses: ReflowLosses;
  removedLineCount: number;
}

interface Chapter {
  title: string;
  blocks: ReflowBlock[];
}

/**
 * The places that start a chapter: the top of the contents, or the level
 * under it when the top is one entry over the whole book, as a title is.
 */
export function chapterEntries(
  contents: readonly ContentsEntry[],
): readonly ContentsEntry[] {
  let top = contents;
  const above: ContentsEntry[] = [];
  while (top.length === 1 && top[0]!.children.length) {
    above.push(top[0]!);
    top = top[0]!.children;
  }
  return above.length ? [above[0]!, ...top] : top;
}

const lengthOf = (block: ReflowBlock): number => {
  if ("inline" in block)
    return block.inline.reduce(
      (sum, run) => sum + (isPageStart(run) ? 0 : run.text.length),
      20,
    );
  if (block.kind === "table")
    return block.rows
      .flat(2)
      .reduce((sum, run) => sum + run.text.length + 10, 40);
  return 100;
};

/** The blocks cut into the files of the book. */
export function chaptersOf(
  { blocks, contents, anchors }: ReflowDocument,
  bookTitle: string,
  maxChars = EPUB_FILE_CHARS,
): Chapter[] {
  const starts = new Map<number, string>();
  for (const { place, title } of chapterEntries(contents)) {
    const at = anchors.get(place)!;
    if (!starts.has(at)) starts.set(at, title);
  }
  const chapters: Chapter[] = [];
  let size = 0;
  blocks.forEach((block, i) => {
    const title = starts.get(i);
    const current = chapters.at(-1);
    const length = lengthOf(block);
    if (!current || title !== undefined) {
      chapters.push({ title: title ?? bookTitle, blocks: [] });
      size = 0;
    } else if (size + length > maxChars && size > 0) {
      chapters.push({ title: current.title, blocks: [] });
      size = 0;
    }
    chapters.at(-1)!.blocks.push(block);
    size += length;
  });
  return chapters;
}

const xhtml = (language: string, title: string, head: string, body: string) =>
  `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${language}" xml:lang="${language}">
<head>
<title>${escapeText(title)}</title>
${head}</head>
<body>
${body}</body>
</html>
`;

/** A version 4 UUID; `crypto.randomUUID` is missing outside HTTPS. */
function uuid(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = [...b].map((n) => n.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

export async function writeEpub(
  input: ReflowInput,
  options: EpubFacts & { sourceName: string; removeRepeatedLines: boolean },
  { now = new Date(), id = uuid() }: { now?: Date; id?: string } = {},
): Promise<PdfToEpubResult> {
  const document = buildReflow(input, {
    removeRepeatedLines: options.removeRepeatedLines,
  });
  const title = options.title.trim() || baseName(options.sourceName);
  const author = options.author.trim();
  const language = escapeText(
    languageTag(options.language) ??
      languageShown(input.text.text) ??
      UNKNOWN_LANGUAGE,
  );
  const chapters = chaptersOf(document, title);
  const digits = Math.max(3, String(chapters.length).length);
  const fileOf = chapters.map(
    (_, i) => `chapter-${String(i + 1).padStart(digits, "0")}.xhtml`,
  );
  const fileOfBlock = new Map(
    chapters.flatMap(({ blocks }, i) =>
      blocks.map((block) => [block, fileOf[i]!] as const),
    ),
  );
  const hrefOf = (place: string) =>
    `${fileOfBlock.get(document.blocks[document.anchors.get(place)!]!)}#${place}`;

  const zip = new JSZip();
  // First and stored, as the format asks, so a reader knows the file by its
  // first bytes.
  // No folder entries anywhere: a book holds the files its manifest names.
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file(
    "META-INF/container.xml",
    `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles>
<rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/>
</rootfiles>
</container>
`,
    { createFolders: false },
  );
  const manifest: string[] = [];
  const add = (
    path: string,
    type: string,
    content: string | Promise<Uint8Array>,
    properties = "",
  ) => {
    zip.file(`EPUB/${path}`, content, {
      compression: type.startsWith("image/") ? "STORE" : "DEFLATE",
      createFolders: false,
    });
    const name = path.replace(/^.*\//, "").replace(/\.[^.]*$/, "");
    manifest.push(
      `<item id="${name}" href="${path}" media-type="${type}"${properties}/>`,
    );
  };

  const pictureFiles = new Map<string, string>();
  for (const { key, data, type } of input.pictures) {
    if (pictureFiles.has(key)) continue;
    const path = `images/picture-${pictureFiles.size + 1}.${type === "image/png" ? "png" : "jpg"}`;
    pictureFiles.set(key, path);
    add(
      path,
      type,
      data.arrayBuffer().then((buffer) => new Uint8Array(buffer)),
    );
  }

  const pageList: string[] = [];
  chapters.forEach((chapter, i) => {
    const parts: string[] = [];
    markupOf(
      document,
      chapter.blocks,
      {
        hrefOf,
        // Where a page of the PDF started, for readers that show page
        // numbers: nothing is seen in the text.
        pageStart: (page, anchor) => {
          pageList.push(
            `<li><a href="${fileOf[i]}#${anchor}">${page}</a></li>`,
          );
          return `<span epub:type="pagebreak" role="doc-pagebreak" id="${anchor}" aria-label="${page}"></span>`;
        },
        sourceOf: (block) => pictureFiles.get(block.picture.key)!,
      },
      (markup) => parts.push(markup),
    );
    add(
      fileOf[i]!,
      "application/xhtml+xml",
      xhtml(
        language,
        chapter.title,
        `<link rel="stylesheet" type="text/css" href="style.css"/>\n`,
        `<section epub:type="chapter">\n${parts.join("")}</section>\n`,
      ),
    );
  });
  add("style.css", "text/css", STYLE);

  const dirOf = (text: string) =>
    readsFromTheRight(text, false) ? ' dir="rtl"' : "";
  // A list's numbers stand at the side its first entry starts at.
  const list = (entries: readonly ContentsEntry[]): string =>
    `<ol${dirOf(entries[0]!.title)}>\n${entries
      .map(
        (entry) =>
          `<li><a href="${hrefOf(entry.place)}">${escapeText(entry.title).trim() || "Untitled"}</a>${
            entry.children.length ? `\n${list(entry.children)}` : ""
          }</li>\n`,
      )
      .join("")}</ol>\n`;
  const toc = document.contents.length
    ? list(document.contents)
    : `<ol${dirOf(title)}>\n<li><a href="${fileOf[0]}">${escapeText(title)}</a></li>\n</ol>\n`;
  add(
    "nav.xhtml",
    "application/xhtml+xml",
    xhtml(
      language,
      title,
      "",
      `<nav epub:type="toc" id="toc">
<h1>Contents</h1>
${toc}</nav>
<nav epub:type="page-list" id="pages" hidden="hidden">
<h2>Pages of the PDF</h2>
<ol>
${pageList.join("\n")}
</ol>
</nav>
`,
    ),
    ` properties="nav"`,
  );

  zip.file(
    "EPUB/package.opf",
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${language}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="book-id">urn:uuid:${id}</dc:identifier>
<dc:title>${escapeText(title)}</dc:title>
<dc:language>${language}</dc:language>
${author ? `<dc:creator>${escapeText(author)}</dc:creator>\n` : ""}<meta property="dcterms:modified">${now.toISOString().slice(0, 19)}Z</meta>
</metadata>
<manifest>
${manifest.join("\n")}
</manifest>
<spine${document.fromTheRight ? ' page-progression-direction="rtl"' : ""}>
${fileOf.map((file) => `<itemref idref="${file.slice(0, -6)}"/>`).join("\n")}
</spine>
</package>
`,
    { compression: "DEFLATE", createFolders: false },
  );

  return {
    file: await zip.generateAsync({
      type: "blob",
      mimeType: "application/epub+zip",
      compressionOptions: { level: 6 },
    }),
    title,
    pageCount: input.text.pageCount,
    contents: document.contents,
    contentsFrom: document.contentsFrom,
    chapterCount: chapters.length,
    linkCount: document.linkCount,
    tableCount: document.tableCount,
    pictureCount: document.pictureCount,
    picturesLeftOut: input.picturesLeftOut,
    losses: input.losses,
    removedLineCount: document.removedLineCount,
  };
}

/** The runner's whole chain: read the PDF, then write the book. */
export async function pdfToEpub(
  bytes: Uint8Array,
  options: PdfToEpubOptions,
  loadReader?: Parameters<typeof readForReflow>[2],
): Promise<PdfToEpubResult> {
  const input = await readForReflow(
    bytes,
    { ...options, removeRepeated: options.removeRepeatedLines },
    loadReader,
  );
  if (!input.text.hasText)
    return {
      file: null,
      title: options.title,
      pageCount: input.text.pageCount,
      contents: [],
      contentsFrom: null,
      chapterCount: 0,
      linkCount: 0,
      tableCount: 0,
      pictureCount: 0,
      picturesLeftOut: 0,
      losses: input.losses,
      removedLineCount: 0,
    };
  return writeEpub(input, options);
}
