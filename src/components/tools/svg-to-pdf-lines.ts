import type {
  DrawingReport,
  LinkKind,
  SvgToPdfResultMeta,
} from "@/lib/jobs/svg-to-pdf-results";
import { PIXELS_LABEL } from "@/lib/jobs/svg-to-pdf-options";
import { LINK_KINDS } from "@/lib/jobs/svg-to-pdf-results";

/*
 * What SVG to PDF says on its result card, from `job.results.drawings` and
 * nothing else. Without the block it says nothing but that the file is ready.
 */

export function pdfReadySentence(found: SvgToPdfResultMeta | undefined) {
  const n = found?.drawings.length ?? 0;
  return n > 1
    ? `Your PDF is ready, with ${n} pages.`
    : "Your PDF is ready to download.";
}

const MM = 25.4 / 72;
const one = (n: number) =>
  n.toLocaleString("en-US", { maximumFractionDigits: 1 });

const LINK_WORDS: Readonly<Record<LinkKind, readonly [string, string]>> = {
  pictures: ["picture", "pictures"],
  drawings: ["other SVG file", "other SVG files"],
  stylesheets: ["style sheet", "style sheets"],
  pages: ["web page inside it", "web pages inside it"],
};

/** "a, b and 3 more". */
function named(names: readonly string[], count: number): string {
  const rest = count - names.length;
  const all = rest > 0 ? [...names, `${rest} more`] : [...names];
  return all.length < 2
    ? (all[0] ?? "")
    : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
}

function drawingLines(d: DrawingReport, only: boolean, page: number): string[] {
  const it = only ? "the drawing" : `the drawing on page ${page}`;
  const It = only ? "The drawing" : `Page ${page}`;
  const lines: string[] = [];
  if (d.shrunkTo)
    lines.push(
      `${It} is at ${one(d.shrunkTo)}% of its own size, because at full size it does not fit on the page.`,
    );
  if (d.density) {
    const full = d.density === 72 ? 96 / 72 : 96 / 90;
    lines.push(
      `Check the size. ${It} was probably made with ${d.density} pixels to an inch, and it was printed with 96. If it should be ${one(d.width * MM * full)} × ${one(d.height * MM * full)} mm, choose ${d.density} under ${PIXELS_LABEL} and convert again.`,
    );
  }
  for (const kind of LINK_KINDS) {
    const missing = d.links?.[kind];
    if (!missing) continue;
    const { count, names } = missing;
    lines.push(
      `${count} ${LINK_WORDS[kind][count === 1 ? 0 : 1]} that ${it} only links to ${count === 1 ? "is" : "are"} missing${names.length > 0 ? `: ${named(names, count)}` : ""}. We don't fetch links. Save the SVG with everything embedded to include ${count === 1 ? "it" : "them"}.`,
    );
  }
  if (d.fonts)
    lines.push(
      `Our server doesn't have every font that ${it} asks for: ${d.fonts.map((f) => `${f.wanted} was replaced by ${f.used}`).join(", ")}${d.moreFonts ? `, and ${d.moreFonts} more` : ""}. The letters look different and lines of text may be longer or shorter. Turn the text into paths before you save the SVG to keep its look.`,
    );
  if (d.textInEffects)
    lines.push(
      `Text under a shadow, a blur or another effect in ${it} was printed as a picture, at 300 dots per inch. You can't select or search it.`,
    );
  if (d.joinedLetters)
    lines.push(
      `Some of the writing in ${it}, such as Bengali or Hindi, looks right but gives wrong letters when you copy or search it.`,
    );
  if (d.patterns)
    lines.push(
      `A repeated pattern in ${it} was printed as a picture, so its edges are not as sharp as the lines.`,
    );
  if (d.animated)
    lines.push(`${It} shows the start of an animation. A PDF page can't move.`);
  if (d.scripted)
    lines.push(
      `The script in ${it} was not run. Anything it would draw is missing.`,
    );
  return lines;
}

/** One entry for each drawing: its size, and what is not as in the file. */
export function pdfResultLines(
  found: SvgToPdfResultMeta | undefined,
): { size: string; lines: string[] }[] {
  const drawings = found?.drawings ?? [];
  const only = drawings.length === 1;
  return drawings.map((d, i) => ({
    size: `${only ? "Page size" : `Page ${i + 1}`}: ${one(d.width * MM)} × ${one(d.height * MM)} mm (${one(d.width)} × ${one(d.height)} pt)`,
    lines: drawingLines(d, only, i + 1),
  }));
}
