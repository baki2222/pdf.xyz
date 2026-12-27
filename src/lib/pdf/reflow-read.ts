/**
 * What PDF to HTML and PDF to EPUB read of a document: PDF to Markdown's own
 * reading (`readPdfForMarkdown`), and beside it, from the same open pages,
 * the links to places inside the document, the bookmarks, the title, author
 * and language, and the pictures.
 */
import { awaitPdfjsDocument, loadPdfjs } from "./pdfjs";
import type { LinkWords, PdfToMarkdownInput } from "./pdf-to-markdown";
import { linkWords, readPdfForMarkdown } from "./pdf-to-markdown-read";
import type { DestinationPlace } from "./pdf-outline";
import {
  cutPictures,
  cutWithoutRunning,
  picturesOfPage,
  type Picture,
  type PictureOps,
  type PicturePlace,
} from "./reflow-pictures";
import type { ReflowLosses } from "./reflow-options";
import type { OpenPdfjsDocument, PdfTextReader } from "./text";
import { walkOutline } from "./viewer-links";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";

/** A link to a place inside the document. */
export interface PlaceLink extends LinkWords {
  to: DestinationPlace;
}

/** A bookmark that opens a place, and how deep it sits. */
export interface ReflowBookmark {
  title: string;
  depth: number;
  to: DestinationPlace;
}

/** What the document says of itself; null where it says nothing. */
export interface DocumentFacts {
  title: string | null;
  author: string | null;
  /** A language tag, as the PDF states it, checked to be one. */
  language: string | null;
}

export interface ReflowInput {
  text: PdfToMarkdownInput;
  /** One list a page. */
  placeLinks: PlaceLink[][];
  bookmarks: ReflowBookmark[];
  facts: DocumentFacts;
  pictures: Picture[];
  /** Pictures that are in the PDF and could not be kept. */
  picturesLeftOut: number;
  losses: ReflowLosses;
}

export type ReflowStep = "reading" | "pictures";

export interface ReflowReadOptions {
  pictures: boolean;
  /** Also leave out a picture repeated on most pages, as a header line is. */
  removeRepeated: boolean;
  signal?: AbortSignal;
  onProgress?: (step: ReflowStep, done: number, total: number) => void;
}

/** Links to places looked up in one document; a guard on a hostile file. */
const MAX_PLACE_LINKS = 20_000;

/** U+0000 is what pdf.js gives for a glyph with no letter (`./text-unmapped`). */
const NO_LETTER = /\u0000/g;
/**
 * Scripts whose letters a PDF often stores in another order than they are
 * read. Chromium says what its letters are, and Bengali and Hindi from it come
 * out right since 2026-12-26 (`./named-letters`). A PDF from another program
 * may say nothing, and most of those have no unread letter to warn by. So the
 * note is for all of them.
 *
 * The words of an Arabic or Hebrew line are in order since 2026-12-27
 * (`./right-to-left`). What can still be wrong is two joined letters of an
 * Arabic word, in some fonts, and vowel signs: Hebrew is here with those alone.
 */
const REORDERED =
  /[\p{Script=Arabic}\p{Script=Syriac}\u0591-\u05c7\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}]/gu;
/** Fewer letters than this is a name or a sign, not text in that script. */
const REORDERED_MIN = 20;

type Loader = () => Promise<
  Awaited<ReturnType<PdfTextReader>> & { OPS?: unknown }
>;

const textOr = (value: unknown): string | null =>
  typeof value === "string" && value.trim()
    ? value.replace(/\s+/g, " ").trim().slice(0, 500)
    : null;

/** A title somebody gave: not the one a program puts there by itself. */
function titleOr(value: unknown): string | null {
  const title = textOr(value)?.replace(/^Microsoft \w+ - /, "");
  return title && !/^(untitled|document)\s?\d*$/i.test(title) ? title : null;
}

/** `tag` as a well-formed language tag in its usual case, or null. */
export function languageTag(tag: unknown): string | null {
  if (typeof tag !== "string") return null;
  try {
    return Intl.getCanonicalLocales(tag.trim().replace(/_/g, "-"))[0] ?? null;
  } catch {
    return null;
  }
}

async function factsOf(doc: OpenPdfjsDocument): Promise<DocumentFacts> {
  try {
    const { info, metadata } = await doc.getMetadata();
    const field = (name: string) => (info as Record<string, unknown>)[name];
    const xmp = (name: string) => {
      const value: unknown = metadata?.get(name);
      return Array.isArray(value) ? value.join(", ") : value;
    };
    return {
      title: titleOr(field("Title")) ?? titleOr(xmp("dc:title")),
      author: textOr(field("Author")) ?? textOr(xmp("dc:creator")),
      language: languageTag(field("Language")),
    };
  } catch {
    return { title: null, author: null, language: null };
  }
}

/** The title, author and language alone, to fill in the form before a run. */
export async function readDocumentFacts(
  bytes: Uint8Array,
): Promise<DocumentFacts> {
  const { preflightPdfjsOpen } = await import("./pdfjs-guard");
  await preflightPdfjsOpen(bytes);
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    ...PDFJS_DOCUMENT_DEFAULTS,
  });
  try {
    return await factsOf(await awaitPdfjsDocument(task));
  } finally {
    await task.destroy().catch(() => {});
  }
}

/** Read `bytes` once for its text and places, then cut its pictures out. */
export async function readForReflow(
  bytes: Uint8Array,
  { pictures: wanted, removeRepeated, signal, onProgress }: ReflowReadOptions,
  /** See {@link PdfTextReader}; tests pass pdfjs's legacy build. */
  loadReader: Loader = loadPdfjs,
): Promise<ReflowInput> {
  const { placeOfDestination } = await import("./pdf-outline");
  const OPS = (await loadReader()).OPS as PictureOps | undefined;
  const found: (LinkWords & { page: number; dest: unknown })[] = [];
  const places: PicturePlace[] = [];
  const placeLinks: PlaceLink[][] = [];
  const bookmarks: ReflowBookmark[] = [];
  const answered = new Set<unknown>();
  let facts: DocumentFacts = { title: null, author: null, language: null };

  const read = await readPdfForMarkdown(bytes, loadReader, {
    page: async (page, items, pageNumber, annotations) => {
      placeLinks[pageNumber - 1] = [];
      for (const annotation of annotations) {
        const { fieldName, fieldValue } = annotation as {
          fieldName?: unknown;
          fieldValue?: unknown;
        };
        // An unticked box's value is "Off"; a list's is an array.
        if (
          annotation.subtype === "Widget" &&
          fieldValue &&
          !["", "Off"].includes(String(fieldValue).trim())
        )
          answered.add(fieldName);
        const { dest } = annotation as { dest?: unknown };
        if (annotation.subtype !== "Link" || !dest) continue;
        if (found.length >= MAX_PLACE_LINKS) break;
        const words = linkWords(items, annotation);
        if (words) found.push({ ...words, page: pageNumber - 1, dest });
      }
      if (!wanted || !OPS) return;
      const characters = items.reduce(
        (sum, item) =>
          sum + (typeof item.str === "string" ? item.str.trim().length : 0),
        0,
      );
      places.push(
        ...(await picturesOfPage(page, pageNumber - 1, characters, OPS)),
      );
    },
    control: {
      signal,
      pictures: wanted,
      onPage: (done, total) => onProgress?.("reading", done, total),
      // Lookups run one at a time: see `readPdfOutline` (`./pdf-outline`).
      afterPages: async (doc, pageCount) => {
        facts = await factsOf(doc);
        const known = new Map<unknown, DestinationPlace | null>();
        const placeOf = async (dest: unknown) => {
          const key = typeof dest === "string" ? dest : JSON.stringify(dest);
          if (!known.has(key))
            known.set(key, await placeOfDestination(doc, dest, pageCount));
          return known.get(key)!;
        };
        for (const { page, dest, ...words } of found) {
          const to = await placeOf(dest);
          if (to) placeLinks[page]!.push({ ...words, to });
        }
        const outline = await doc.getOutline().catch(() => null);
        for (const { title, depth, dest } of walkOutline(outline).entries) {
          const to = dest === null ? null : await placeOf(dest);
          if (to) bookmarks.push({ title, depth, to });
        }
      },
    },
  });

  const text = {
    ...read,
    hasText: read.text.replace(NO_LETTER, "").trim().length > 0,
  };
  const losses: ReflowLosses = {
    unreadLetters: text.text.match(NO_LETTER)?.length ?? 0,
    orderInDoubt: (text.text.match(REORDERED)?.length ?? 0) >= REORDERED_MIN,
    formAnswers: answered.size,
  };
  const base = { text, placeLinks, bookmarks, facts, losses };
  if (!wanted || !text.hasText)
    return { ...base, pictures: [], picturesLeftOut: 0 };
  const cutThem = (these: readonly PicturePlace[]) =>
    cutPictures(bytes, these, {
      signal,
      onProgress: (done, total) => onProgress?.("pictures", done, total),
    });
  const { pictures, leftOut } = removeRepeated
    ? await cutWithoutRunning(places, text.pageCount, cutThem)
    : await cutThem(places);
  signal?.throwIfAborted();
  return { ...base, pictures, picturesLeftOut: leftOut };
}
