/**
 * The recorded pages in Indian scripts whose words poppler cuts
 * (`fixtures/cut-words`, whose README says how they were made): found by
 * walking the folder, so a page added there is in every test of them.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openNodePdf } from "@/lib/workers/pdf-office-export/pdfjs-node";
import {
  readDrawnGlyphs,
  type PageOfWords,
} from "@/lib/workers/pdf-text/drawn-glyphs";
import type { DrawnGlyph } from "@/lib/workers/pdf-text/drawn-stretches";
import { decodeXmlEntities } from "@/lib/workers/pdf-text/parse";

const FOLDER = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "cut-words",
);
const RECORDING = ".bbox.txt";

export interface CutWordsPage {
  name: string;
  madeBy: string;
  language: string;
  holds: string;
  /** Where the PDF is. */
  file: string;
  /** Every line as it was typed; " | " between two cells. */
  typed?: string[];
  /** Each typed word with the place it was put at, where that is the point. */
  boxes?: TypedBox[];
  bytes: Uint8Array;
  /** The answer of poppler 22.12 to `-bbox-layout`, and to `-layout`. */
  xhtml: string;
  layout: string;
}

/** A typed word, its left, top, right and bottom. */
export type TypedBox = [string, number, number, number, number];

const file = (name: string) => readFileSync(path.join(FOLDER, name));

export function cutWordsPages(): CutWordsPage[] {
  const about = JSON.parse(file("pages.json").toString("utf8")) as Record<
    string,
    Omit<
      CutWordsPage,
      "name" | "file" | "bytes" | "xhtml" | "layout" | "boxes"
    > & {
      /** Where the PDF is, when another test had it first. */
      pdf?: string;
      /** How often `typed` is on the page, and how many lines it starts without. */
      times?: number;
      without?: number;
    }
  >;
  return Object.entries(about).map(([name, about]) => {
    const { pdf, typed, times = 1, without = 0, ...rest } = about;
    return {
      name,
      ...rest,
      ...(typed
        ? { typed: Array(times).fill(typed).flat().slice(without) }
        : {}),
      ...(existsSync(path.join(FOLDER, `${name}.boxes.json`))
        ? { boxes: JSON.parse(file(`${name}.boxes.json`).toString("utf8")) }
        : {}),
      file: path.join(FOLDER, pdf ?? `${name}.pdf`),
      bytes: new Uint8Array(file(pdf ?? `${name}.pdf`)),
      xhtml: file(name + RECORDING).toString("utf8"),
      layout: file(`${name}.layout.txt`).toString("utf8"),
    };
  });
}

export function cutWordsPage(name: string): CutWordsPage {
  const page = cutWordsPages().find((p) => p.name === name);
  if (!page) throw new Error(`no recording named ${name}`);
  return page;
}

/** Poppler's answers there to pages without a word of an Indian script. */
export function otherRecordings(): { name: string; xhtml: string }[] {
  const ours = new Set(cutWordsPages().map((p) => p.name));
  return readdirSync(FOLDER)
    .filter((name) => name.endsWith(RECORDING))
    .map((name) => name.slice(0, -RECORDING.length))
    .filter((name) => !ours.has(name))
    .map((name) => ({
      name,
      xhtml: file(name + RECORDING).toString("utf8"),
    }));
}

/** The typed words that still do not come out as typed, and why. */
export const STILL_CUT: Record<string, string[]> = {
  // A bracket Word draws in another font ends before the letter begins.
  "word-bengali": Array(4).fill("(বারো"),
  // Chrome leaves 0.27 em in this word: as wide as a space elsewhere.
  "chrome-kannada": Array(4).fill("ವಿದ್ಯಾರ್ಥಿಗಳು"),
};

/**
 * How many do not in `-layout`'s text. Poppler prints some signs elsewhere
 * there, and those words stay cut.
 */
export const STILL_CUT_IN_LAYOUT: Record<string, number> = {
  "word-bengali": 12,
  "chrome-kannada": 4,
  "word-invoice": 3,
  "excel-sheet": 3,
  // Poppler prints this word over two lines.
  "chrome-noto-bengali": 1,
};

export interface BoxedWord {
  text: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** The words of a `-bbox-layout` answer, in its order. */
export const wordsOf = (xhtml: string): BoxedWord[] =>
  [
    ...xhtml.matchAll(
      /<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)">([^<]*)<\/word>/g,
    ),
  ].map(([, x0, y0, x1, y1, text]) => ({
    text: decodeXmlEntities(text!),
    x0: Number(x0),
    x1: Number(x1),
    y0: Number(y0),
    y1: Number(y1),
  }));

/** One spelling: some letters have two, and a joiner has no shape. */
export const spelled = (text: string) =>
  text.normalize("NFC").replace(/[\u200b-\u200f]/g, "");

/** The words of some typed lines or cells. */
export const typedWords = (lines: readonly string[]) =>
  lines.flatMap((line) =>
    spelled(line)
      .split(/\s+(?:\|\s+)?/u)
      .filter(Boolean),
  );

/** Which of `typed` are not among `found`, each as often as it is missing. */
export function missingFrom(
  typed: readonly string[],
  found: readonly string[],
): string[] {
  const left = new Map<string, number>();
  for (const word of found)
    left.set(spelled(word), (left.get(spelled(word)) ?? 0) + 1);
  return typed.filter((word) => {
    const n = left.get(word) ?? 0;
    left.set(word, n - 1);
    return n <= 0;
  });
}

const escaped = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Where poppler cuts words, from pdf.js's glyphs, for a PDF nobody recorded:
 * a tenth of the letter's height after the LAST glyph drawn, or before the
 * word's first. It has nothing of poppler's lines, each word is one, and its
 * letters are pdf.js's. `whole-words.repo.test.ts` compares its cuts with the
 * recorded ones. Pages past `mostPages` are left out.
 */
export async function popplerCuts(
  bytes: Uint8Array,
  mostPages = 5,
): Promise<string> {
  const asked: PageOfWords[] = [];
  const { doc, close } = await openNodePdf(bytes, { maxImageSize: 1 });
  try {
    for (let n = 1; n <= Math.min(mostPages, doc.numPages); n++) {
      const { width, height } = (await doc.getPage(n)).getViewport({
        scale: 1,
      });
      asked.push({ pageNumber: n, width, height });
    }
  } finally {
    await close();
  }
  const pages: string[] = [];
  await readDrawnGlyphs(
    bytes,
    asked,
    Date.now() + 600_000,
    async (n, glyphs) => {
      const { width, height } = asked[n - 1]!;
      pages.push(
        `  <page width="${width}" height="${height}">\n${cutWords(glyphs ?? []).join("\n")}\n  </page>\n`,
      );
    },
  );
  return pages.join("");
}

function cutWords(glyphs: readonly (DrawnGlyph | null)[]): string[] {
  const words: { text: string; x0: number; x1: number; g: DrawnGlyph }[] = [];
  let last: DrawnGlyph | null = null;
  for (const g of glyphs) {
    if (!g || /^\s*$/u.test(g.text)) {
      last = null;
      continue;
    }
    const near = 0.1 * g.size;
    const word = words.at(-1);
    if (
      last &&
      word &&
      Math.abs(g.y - last.y) <= 0.5 &&
      Math.abs(g.size - last.size) < 0.05 &&
      g.font === last.font &&
      g.x - last.end <= near &&
      g.x >= word.x0
    ) {
      word.text += g.text;
      word.x0 = Math.min(word.x0, g.x);
      word.x1 = Math.max(word.x1, g.end);
    } else words.push({ text: g.text, x0: g.x, x1: g.end, g });
    last = g;
  }
  return words.map(
    ({ text, x0, x1, g }) =>
      `<line><word xMin="${x0.toFixed(6)}" yMin="${(g.y - 0.9 * g.size).toFixed(6)}" xMax="${x1.toFixed(6)}" yMax="${(g.y + 0.3 * g.size).toFixed(6)}">${escaped(text)}</word></line>`,
  );
}
