/** The pages of `fixtures/right-to-left-slides`: see its README. */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { PaintedGlyph } from "@/lib/workers/pdf-office-export/right-to-left-lines";

const DIR = path.join(process.cwd(), "src/tests/fixtures/right-to-left-slides");
const SUFFIX = ".glyphs.txt";

export type PaintedStyle = PaintedGlyph["run"];
export interface PaintedPage {
  name: string;
  typed: string[];
  /** It is from a program that draws numbers as Unicode has them. */
  byUnicode: boolean;
  lines: PaintedGlyph[][];
}

export const STYLE: PaintedStyle = {
  family: "Arial",
  fontClass: "sans",
  bold: false,
  italic: false,
  size: 10,
  color: "000000",
  alpha: 1,
  invisible: false,
  spacing: 0,
};

export function paintedPages(): PaintedPage[] {
  return readdirSync(DIR)
    .filter((file) => file.endsWith(SUFFIX))
    .map((file) => {
      const { typed, styles, lines, byUnicode } = JSON.parse(
        readFileSync(path.join(DIR, file), "utf8"),
      ) as {
        typed: string[];
        byUnicode?: boolean;
        styles: Partial<PaintedStyle>[];
        lines: [number, number, number, ...(string | number)[]][][];
      };
      let op = 0;
      return {
        name: file.slice(0, -SUFFIX.length),
        typed,
        byUnicode: byUnicode === true,
        lines: lines.map((parts) =>
          parts.flatMap(([oy, size, style, ...letters]) => {
            op += 1;
            const run = { ...STYLE, ...styles[style], size };
            const out: PaintedGlyph[] = [];
            for (let i = 0; i < letters.length; i += 3) {
              const unicode = letters[i] as string;
              out.push({
                op,
                ox: letters[i + 1] as number,
                oy,
                dx: 1,
                dy: 0,
                advance: letters[i + 2] as number,
                size,
                unicode,
                isSpace: unicode.trim() === "",
                run,
              });
            }
            return out;
          }),
        ),
      };
    });
}
