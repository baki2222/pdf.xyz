/**
 * What a PDF from SVG to PDF holds, read from the PDF a visitor downloads and
 * never from what was asked for: page sizes, text, where each line and area
 * lies, and the pictures. Three readers: the real-Chromium test, the in-image
 * proof (`pnpm worker:svg-to-pdf-proof`) and the deployment proof
 * (`pnpm worker:prove-tools`).
 */
import { awaitPdfjsDocument } from "@/lib/pdf/pdfjs";
import { PDFJS_DOCUMENT_DEFAULTS } from "@/lib/pdf/wasm-assets";

type Matrix = readonly [number, number, number, number, number, number];
/** Left, top, right, bottom, in points from the page's top left corner. */
export type Box = readonly [number, number, number, number];

export interface DrawnPage {
  size: [number, number];
  /** Its text with all white space taken out: Chromium spaces letters itself. */
  text: string;
  /** Every stroked or filled path's own extent. */
  paths: Box[];
  /** Every picture's size in pixels. */
  pictures: [number, number][];
}

const times = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

/** Letters compared as letters: no spaces, and Arabic shapes as their letters. */
export const lettersOf = (text: string): string =>
  text.normalize("NFKC").replace(/\s+/g, "");

export async function readDrawnPdf(pdf: Uint8Array): Promise<DrawnPage[]> {
  const { OPS, getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    ...PDFJS_DOCUMENT_DEFAULTS,
    data: new Uint8Array(pdf),
  });
  try {
    const doc = await awaitPdfjsDocument(task);
    const out: DrawnPage[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const [x0, y0, x1, y1] = page.view as [number, number, number, number];
      const content = await page.getTextContent();
      const ops = await page.getOperatorList();
      const paths: Box[] = [];
      const pictures: [number, number][] = [];
      let now: Matrix = [1, 0, 0, 1, 0, 0];
      const kept: Matrix[] = [];
      ops.fnArray.forEach((fn, k) => {
        const args = ops.argsArray[k] as unknown[] | null;
        if (fn === OPS.save) kept.push(now);
        else if (fn === OPS.restore) now = kept.pop() ?? now;
        else if (fn === OPS.transform)
          now = times(now, args as unknown as Matrix);
        else if (fn === OPS.paintFormXObjectBegin) {
          kept.push(now);
          if (args?.[0]) now = times(now, args[0] as Matrix);
        } else if (fn === OPS.paintFormXObjectEnd) now = kept.pop() ?? now;
        else if (fn === OPS.constructPath) {
          const extent = args?.[2] as ArrayLike<number> | null;
          // A path that only cuts what follows it paints nothing.
          if (!extent || args?.[0] === OPS.endPath) return;
          const corners = [
            [extent[0]!, extent[1]!],
            [extent[2]!, extent[1]!],
            [extent[0]!, extent[3]!],
            [extent[2]!, extent[3]!],
          ].map(([x, y]) => [
            now[0] * x! + now[2] * y! + now[4],
            now[1] * x! + now[3] * y! + now[5],
          ]);
          const xs = corners.map((c) => c[0]!);
          const ys = corners.map((c) => c[1]!);
          paths.push([
            Math.min(...xs) - x0,
            y1 - Math.max(...ys),
            Math.max(...xs) - x0,
            y1 - Math.min(...ys),
          ]);
        } else if (
          fn === OPS.paintImageXObject ||
          fn === OPS.paintInlineImageXObject ||
          fn === OPS.paintImageXObjectRepeat
        )
          pictures.push([Number(args?.[1] ?? 0), Number(args?.[2] ?? 0)]);
      });
      out.push({
        size: [x1 - x0, y1 - y0],
        text: lettersOf(
          content.items.map((t) => ("str" in t ? t.str : "")).join(""),
        ),
        paths,
        pictures,
      });
    }
    return out;
  } finally {
    await task.destroy();
  }
}

/** The word on {@link PROOF_DRAWING}, which must stay a word. */
export const PROOF_WORD = "Quillfeather";

/**
 * The start-up proof's drawing, 120 x 40 mm: a line 100 mm long, a word, a
 * script that would add a line of its own, and a picture that is only linked.
 */
export const PROOF_DRAWING = `<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="40mm" viewBox="0 0 120 40"><path d="M10 20H110" stroke="#000" stroke-width=".25" fill="none"/><text x="10" y="12" font-size="6" font-family="sans-serif">${PROOF_WORD}</text><image href="https://example.com/linked.png" x="80" width="20" height="10"/><script>const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("d", "M0 0h9v9z"); document.documentElement.append(p);</script></svg>`;

const near = (a: number, b: number) => Math.abs(a - b) <= 0.1;
const mm = (n: number) => (n / 25.4) * 72;

/** What is wrong with the PDF of {@link PROOF_DRAWING}; empty when nothing is. */
export function proofDrawingProblems(pages: readonly DrawnPage[]): string[] {
  const [page] = pages;
  if (pages.length !== 1 || !page) return [`${pages.length} pages, not one`];
  const problems: string[] = [];
  if (!near(page.size[0], mm(120)) || !near(page.size[1], mm(40)))
    problems.push(`the page is ${page.size.join(" x ")} pt, not 120 x 40 mm`);
  if (!page.text.includes(PROOF_WORD))
    problems.push("the word is not text in the PDF");
  if (page.paths.length !== 1)
    problems.push(`${page.paths.length} lines and areas are drawn, not 1`);
  const line = page.paths[0];
  if (
    line &&
    !(
      near(line[2] - line[0], mm(100)) &&
      near(line[0], mm(10)) &&
      near(line[1], mm(20))
    )
  )
    problems.push(`the line runs from ${line.join(", ")} pt, not where it is`);
  if (page.pictures.length > 0)
    problems.push("a sign for the linked picture was drawn");
  return problems;
}
