import type { PdfToSvgResultMeta } from "@/lib/jobs/pdf-to-svg-results";
import {
  MAX_LEFT_OUT_LISTED,
  MAX_SVG_PAGES,
} from "@/lib/jobs/pdf-to-svg-results";
import { pagesIn, pagesPhrase, pageSpans } from "@/lib/pdf/page-spans";

/*
 * What PDF to SVG says on its result card, from `job.results.svg` and nothing
 * else. Without the block it says nothing but that the file is ready.
 */

export function svgReadySentence(found: PdfToSvgResultMeta | undefined) {
  const n = found?.made.length ?? 0;
  return n > 1
    ? `${n} SVG files are ready, in one ZIP.`
    : "Your SVG is ready to download.";
}

/** The most runs of pages a sentence lists. */
const MOST_RUNS = 12;

/** "Page 4", "Pages 3–5 and 9", "Pages 1, 3 and 5 and 20 more". */
function pagesNamed(pages: readonly number[]): string {
  const shown = pageSpans(pages).slice(0, MOST_RUNS);
  const rest = pages.length - pagesIn(shown);
  const text = pagesPhrase(shown) + (rest > 0 ? ` and ${rest} more` : "");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function svgResultLines(
  found: PdfToSvgResultMeta | undefined,
): string[] {
  if (!found) return [];
  const lines: string[] = [];
  const { pictureOnly, empty = [], compare = [] } = found;
  const { leftOut, made, pageCount } = found;
  const named = (pages: readonly number[]) =>
    made.length === 1 && pageCount === 1 ? "This page" : pagesNamed(pages);
  if (pictureOnly.length > 0) {
    const one = pictureOnly.length === 1;
    lines.push(
      // Not "in the PDF": a coloured fade is a drawing there and a picture here.
      `${named(pictureOnly)} ${one ? "is only a picture in its SVG file" : "are only pictures in their SVG files"}, as a scan is. There are no lines or letters to change.`,
    );
  }
  if (empty.length > 0)
    lines.push(
      `${named(empty)} ${empty.length === 1 ? "is blank in its SVG file. Our server found nothing on it" : "are blank in their SVG files. Our server found nothing on them"} that can be seen.`,
    );
  if (compare.length > 0)
    lines.push(
      `${named(compare)} may look different from the PDF where a pattern repeats, where letters have an outline or where there is a picture. Compare ${compare.length === 1 ? "it" : "them"} with your PDF.`,
    );
  // Without Ghostscript's profiles mutool adds the inks up by plain sums.
  if (found.printColours === "kept")
    lines.push(
      "This PDF has colours made for print, and our server could not turn them into screen colours. They may look brighter in the SVG than in the PDF.",
    );
  if (found.printColours === "unchecked")
    lines.push(
      "Our server could not check this PDF for colours made for print. If it has any, they may look brighter in the SVG than in the PDF.",
    );
  const missing = (pages: readonly number[], why: string) => {
    if (pages.length === 0) return;
    const more = pages.length >= MAX_LEFT_OUT_LISTED ? ", and more," : "";
    lines.push(
      `${pagesNamed(pages)}${more} ${pages.length === 1 ? "is" : "are"} not in the download. ${why}`,
    );
  };
  missing(
    leftOut.tooLarge,
    `The drawing on ${leftOut.tooLarge.length === 1 ? "it" : "each"} is too large for an SVG. PDF to PNG can make a picture of it.`,
  );
  missing(
    leftOut.unreadable,
    `Our server could not draw ${leftOut.unreadable.length === 1 ? "it" : "them"} in full. Repair PDF may help.`,
  );
  missing(
    leftOut.notReached,
    `One run stops at ${MAX_SVG_PAGES} pages, or earlier when the files get large or take long. Type these pages in the Pages field and run it again.`,
  );
  return lines;
}
