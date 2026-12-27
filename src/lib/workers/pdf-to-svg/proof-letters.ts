/**
 * The page in print colours whose letters Ghostscript would spoil, for the
 * image proof (`./image-proof`).
 *
 * The five pages are those of the `lettersKept` start-up proof
 * (`../text-layer/letters-probe`), each with a box painted first. The verdict
 * compares two files of the same tool: the pages in screen colours, which
 * Ghostscript never touches, say which words mutool can write at all; the
 * pages in print colours must have every one of them.
 */
import JSZip from "jszip";
import { PDFArray, PDFDocument, PDFName } from "pdf-lib";
import {
  LETTERS_PROBE_WORDS,
  lettersProbePdf,
  PAGES_GHOSTSCRIPT_BREAKS,
} from "../text-layer/letters-capability";
import { hasCyan } from "./proof-print";

/** `inks` paints the boxes in print colours; the letters are the same. */
export async function lettersPdf(inks: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.load(lettersProbePdf(), {
    updateMetadata: false,
  });
  const { context } = doc;
  const box = context.register(
    context.stream(
      `q ${inks ? "1 0 0 0 k" : "0 0.68 0.94 rg"} 4 4 20 20 re f Q\n`,
    ),
  );
  for (const { node } of doc.getPages()) {
    const own = node.get(PDFName.of("Contents"))!;
    const parts = context.lookup(own);
    node.set(
      PDFName.of("Contents"),
      context.obj([
        box,
        ...(parts instanceof PDFArray ? parts.asArray() : [own]),
      ]),
    );
  }
  return doc.save();
}

/**
 * The words of {@link LETTERS_PROBE_WORDS} each page of the ZIP has. Throws
 * when a box is not in screen colours: the page did not take the way that is
 * asked about.
 */
export async function wordsInZip(bytes: Uint8Array): Promise<string[][]> {
  const zip = await JSZip.loadAsync(bytes);
  const pages = await Promise.all(
    Object.keys(zip.files)
      .sort()
      .map((name) => zip.file(name)!.async("string")),
  );
  const plain = pages.findIndex((page) => !hasCyan(page));
  if (plain !== -1) throw new Error(`page ${plain + 1} has no cyan box`);
  return LETTERS_PROBE_WORDS.map((words, n) => {
    const text = [...(pages[n] ?? "").matchAll(/<text\b[\s\S]*?<\/text>/g)]
      .join("")
      .replace(/<[^>]*>|\s/g, "");
    return words.filter((word) => text.includes(word));
  });
}

/**
 * Can the pages in screen colours be measured against? Each page Ghostscript
 * spoils needs a word that mutool writes. Why not, or null.
 */
export const measureProblem = (words: string[][]): string | null => {
  const bare = PAGES_GHOSTSCRIPT_BREAKS.filter((n) => !words[n - 1]!.length);
  return bare.length > 0 ? `no word on page ${bare.join(" and ")}` : null;
};

/** The first word of `want` that `got` has lost, or null. */
export function lostWord(want: string[][], got: string[][]): string | null {
  for (const [n, words] of want.entries())
    for (const word of words)
      if (!got[n]!.includes(word)) return `${word} is lost on page ${n + 1}`;
  return null;
}

/**
 * The control: without the step, each page Ghostscript spoils has lost a word
 * that mutool could write. A page with none to lose fails it. Why it does not
 * hold, or null.
 */
export function controlProblem(
  want: string[][],
  got: string[][],
): string | null {
  const whole = PAGES_GHOSTSCRIPT_BREAKS.filter((n) =>
    want[n - 1]!.every((word) => got[n - 1]!.includes(word)),
  );
  return whole.length > 0
    ? `Ghostscript spoiled no word on page ${whole.join(" and ")}`
    : null;
}
