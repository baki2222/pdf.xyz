/**
 * Poppler's `-bbox-layout` answer for pages made up in a test: each printed
 * line is a list of words by their left edge. A word is given as poppler gives
 * it, its characters from left to right as they are drawn.
 */
export type BboxLine = readonly (readonly [x: number, drawn: string])[];

const EM = 10;
const escaped = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const box = (x0: number, y0: number, x1: number, y1: number) =>
  `xMin="${x0.toFixed(6)}" yMin="${y0.toFixed(6)}" xMax="${x1.toFixed(6)}" yMax="${y1.toFixed(6)}"`;

/** A letter as `-bbox-layout` draws a word of it: the last one at the left. */
export const drawnWord = (typed: string) => [...typed].reverse().join("");

export function bboxPages(...pages: readonly (readonly BboxLine[])[]): string {
  const page = (lines: readonly BboxLine[]) =>
    `<page width="595.000000" height="842.000000">\n<flow>\n${lines
      .map((words, row) => {
        const y = 60 + row * 18;
        const placed = words.map(([x, text]) => ({
          text,
          at: box(x, y, x + [...text].length * EM * 0.5, y + 13),
        }));
        // Each cell is a block of its own, as poppler has it in a table.
        return placed
          .map(
            ({ text, at }) =>
              `<block ${at}>\n<line ${at}>\n<word ${at}>${escaped(text)}</word>\n</line>\n</block>\n`,
          )
          .join("");
      })
      .join("")}</flow>\n</page>\n`;
  return `<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml">\n<body>\n<doc>\n${pages.map(page).join("")}</doc>\n</body>\n</html>\n`;
}
