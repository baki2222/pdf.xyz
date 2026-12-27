/**
 * The words of a .docx that nobody can see: written in a colour too close to
 * what is behind them in Word, which is the shading of their run, else of
 * their paragraph, else of their cell, else the white page (2026-12-27).
 *
 * The contrast is worked out here from the definition (WCAG 2.2, "relative
 * luminance"), not with the writer's own function.
 */
import type {
  DocxBodyBlock,
  DocxStructure,
} from "@/lib/workers/pdf-office-export/docx-structure";

const luminance = (color: string) =>
  [0.2126, 0.7152, 0.0722].reduce((sum, share, k) => {
    const v = parseInt(color.slice(2 * k, 2 * k + 2), 16) / 255;
    return (
      sum + share * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    );
  }, 0);

export function contrastOf(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export interface WordOnGround {
  text: string;
  /** RRGGBB; absent for Word's own, which it picks to be seen. */
  color?: string;
  ground: string;
}

/** Every run with letters, and what Word paints behind it. */
export function wordsOnGrounds({ blocks }: DocxStructure): WordOnGround[] {
  const of = (list: readonly DocxBodyBlock[], under: string): WordOnGround[] =>
    list.flatMap((block) => {
      if (block.kind === "tbl")
        return block.rows.flatMap((row) =>
          row.cells.flatMap((c) => of(c.blocks, c.fill ?? "FFFFFF")),
        );
      return block.runs
        .filter((run) => run.text.trim() !== "")
        .map(({ text, color, shade }) => ({
          text: text.trim(),
          ...(color ? { color } : {}),
          ground: shade ?? block.shade ?? under,
        }));
    });
  return of(blocks, "FFFFFF");
}

/** Below this, letters and what is behind them look the same. */
const LEAST = 1.24;

export const unseenWords = (structure: DocxStructure): WordOnGround[] =>
  wordsOnGrounds(structure).filter(
    ({ color, ground }) => color && contrastOf(color, ground) < LEAST,
  );
