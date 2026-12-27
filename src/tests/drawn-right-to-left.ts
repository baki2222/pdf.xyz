/**
 * The words of the right-to-left probe's page (`docxRightToLeftProbePdf`) as
 * poppler gives them: made from the signs as the page draws them, from left to
 * right. pdf.js's own text will not do, for it is in pdf.js's order.
 * PDF to Word's scan has it so; PowerPoint's reads it (`right-to-left-lines`).
 */
import {
  type ScannedTextLine,
  scanPdfPages,
} from "@/lib/workers/pdf-office-export/page-scan";
import type { FlowLine, PdfFlowLayout } from "@/lib/workers/pdf-text/parse";

/** The page's own font: a sign is 6 points wide at its size, a space 3. */
const wide = (sign: string) => (sign === " " ? 3 : 6);

/** The words of each line as the page draws them, from left to right. */
export async function drawnLayout(pdf: Uint8Array): Promise<PdfFlowLayout> {
  const scan = await scanPdfPages(pdf, { picturesOnly: true });
  return {
    pageCount: scan.pageCount,
    pages: scan.pages.map(({ pageNumber, items }) => ({
      pageNumber,
      blocks: items
        .filter((i): i is ScannedTextLine => i.kind === "text")
        .map((line) => {
          const [yMin, yMax] = [line.y, line.y + line.height];
          let x = line.x;
          const words = line.runs
            .map((r) => r.text)
            .join("")
            .split(/( )/)
            .flatMap((text) => {
              const xMin = x;
              for (const sign of text) x += wide(sign);
              return text === " " || text === ""
                ? []
                : [{ text, xMin, xMax: x, yMin, yMax }];
            });
          const xMax = x;
          return {
            lines: [{ xMin: line.x, xMax, yMin, yMax, words } as FlowLine],
          };
        }),
    })),
  } as PdfFlowLayout;
}

/** The same as the two answers of `pdftotext`, one line of a table a row. */
export async function drawnAnswers(
  pdf: Uint8Array,
): Promise<{ bbox: string; layout: string }> {
  const { pages } = await drawnLayout(pdf);
  const box = (b: { xMin: number; yMin: number; xMax: number; yMax: number }) =>
    `xMin="${b.xMin}" yMin="${b.yMin}" xMax="${b.xMax}" yMax="${b.yMax}"`;
  const each = (lines: string[]) => lines.join("\n");
  const bbox = pages.map(
    ({ blocks }) =>
      `<page width="612" height="792">\n<flow>\n${each(
        blocks.map(({ lines }) =>
          each(
            lines.map(
              (line) =>
                `<block ${box(line)}>\n<line ${box(line)}>\n${each(
                  line.words.map((w) => `<word ${box(w)}>${w.text}</word>`),
                )}\n</line>\n</block>`,
            ),
          ),
        ),
      )}\n</flow>\n</page>`,
  );
  const layout = pages.map(({ blocks }) =>
    each(
      blocks.map(({ lines }) =>
        each(
          lines.map(
            (l) => `\u202b${l.words.map((w) => w.text).join(" ")}\u202c`,
          ),
        ),
      ),
    ),
  );
  return {
    bbox: `<doc>\n${each(bbox)}\n</doc>`,
    layout: layout.map((text) => `${text}\n\f`).join(""),
  };
}
