/**
 * PDF to HTML's and PDF to EPUB's names, limits and sentences: plain data,
 * no DOM and no reader, so the runners, the tool pages and the guides read
 * one list (audit catalogue-missing-tools#4 and #5, 2026-12-23).
 */
import { baseName, sanitizeSegment } from "./files";

/** The resolution pictures are cut out at. */
export const PICTURE_DPI = 200;
/** Smaller than this on a side, in points, is an icon or a rule. */
export const PICTURE_MIN_POINTS = 18;
/** Pictures kept in one file, together. */
export const PICTURES_MAX_MB = 100;
/** A longer HTML file is not shown on the page, only downloaded. */
export const HTML_PREVIEW_CHARS = 4_000_000;
/** The tag for "no language is known", which readers accept. */
export const UNKNOWN_LANGUAGE = "und";

export const PICTURES_HINT = `Photos and other images on the pages, saved at ${PICTURE_DPI} DPI and placed between the paragraphs they were between. Charts and drawings made of lines are not pictures in a PDF, so they are left out.`;
export const PAGE_MARKS_HINT =
  "Puts a small “Page 2” in the margin where each page of the PDF starts, so a page number can still be found.";
export const REPEATED_PARTS_HINT =
  "Lines and logos at the same place on most pages, page numbers too. They would land in the middle of sentences.";

export const htmlOutputName = (source: string) =>
  `${sanitizeSegment(baseName(source))}.html`;
export const epubOutputName = (source: string) =>
  `${sanitizeSegment(baseName(source))}.epub`;

const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** "12 pages, 3 pictures, 2 tables and 14 links": only what there is. */
export function reflowSummary(result: {
  pageCount: number;
  pictureCount: number;
  tableCount: number;
  linkCount: number;
  removedLineCount: number;
}): string {
  const parts = [
    count(result.pageCount, "page"),
    result.pictureCount && count(result.pictureCount, "picture"),
    result.tableCount && count(result.tableCount, "table"),
    result.linkCount && count(result.linkCount, "link"),
  ].filter((part): part is string => !!part);
  const last = parts.pop()!;
  const all = parts.length ? `${parts.join(", ")} and ${last}` : last;
  return result.removedLineCount
    ? `${all}. ${count(result.removedLineCount, "header and footer line")} left out.`
    : `${all}.`;
}

/** What a reader should know is missing or may be wrong in the file. */
export interface ReflowLosses {
  /** Marks on the pages that the PDF gives no letter for. */
  unreadLetters: number;
  /** Text in a script whose letters a PDF can hold in another order. */
  orderInDoubt: boolean;
  /** Form fields with an answer: it belongs to the form, not the page. */
  formAnswers: number;
}

/** The letters that are missing, or may be in the wrong place. */
export function lettersNote({
  unreadLetters: n,
  orderInDoubt,
}: ReflowLosses): string | null {
  if (n > 0)
    return `Some letters could not be read: ${count(n, "mark has", "marks have")} no letter stored in this PDF, so ${n === 1 ? "it is" : "they are"} left out. This happens most in scripts such as Bengali and Hindi, where letters can also come out in the wrong order. Check the text against the page.`;
  return orderInDoubt
    ? "Check the text against the page. In scripts such as Arabic, Hebrew, Bengali and Hindi, a PDF can store the letters or words in another order than you read them, and they can come out in the wrong order here."
    : null;
}

/** The answers of a filled form, which are not in the file. */
export const formAnswersNote = (n: number): string | null =>
  n > 0
    ? `${count(n, "answer", "answers")} filled in on this form ${n === 1 ? "is" : "are"} not in the file. Flatten PDF makes typed answers part of the page. Convert the PDF it gives you, and look where they land: they can end up away from their question.`
    : null;

/** Why pictures are missing, when some are. */
export const picturesLeftOutNote = (n: number): string | null =>
  n > 0
    ? `${count(n, "picture was", "pictures were")} left out: a page could not be drawn, or the pictures had reached ${PICTURES_MAX_MB} MB. The text is all there.`
    : null;

/** The languages the EPUB's list offers besides the document's own. */
export const EPUB_LANGUAGES = [
  ["ar", "Arabic"],
  ["bn", "Bengali"],
  ["zh", "Chinese"],
  ["nl", "Dutch"],
  ["en", "English"],
  ["fr", "French"],
  ["de", "German"],
  ["el", "Greek"],
  ["he", "Hebrew"],
  ["hi", "Hindi"],
  ["id", "Indonesian"],
  ["it", "Italian"],
  ["ja", "Japanese"],
  ["ko", "Korean"],
  ["fa", "Persian"],
  ["pl", "Polish"],
  ["pt", "Portuguese"],
  ["ru", "Russian"],
  ["es", "Spanish"],
  ["sv", "Swedish"],
  ["tr", "Turkish"],
  ["uk", "Ukrainian"],
  ["ur", "Urdu"],
  ["vi", "Vietnamese"],
] as const;
