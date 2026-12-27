import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { TextItemLike } from "@/lib/pdf/text";

type Recorded = [string, string, number[], number, number, string, 0 | 1];

const DIR = "src/tests/fixtures/right-to-left-items";

/** The recorded pages of a folder: see its README. */
export const recordedPages = (folder = "") =>
  readdirSync(path.join(DIR, folder))
    .filter((file) => file.endsWith(".jsonl"))
    .map((file) => {
      const [page, ...items] = readFileSync(
        path.join(DIR, folder, file),
        "utf8",
      )
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as unknown);
      const { from, named, typed } = page as {
        from: string;
        named: boolean;
        typed: string[];
      };
      return {
        file,
        from,
        named,
        typed: typed.map(flat),
        items: (items as Recorded[]).map(
          ([
            str,
            dir,
            transform,
            width,
            height,
            fontName,
            end,
          ]): TextItemLike => ({
            str,
            dir,
            transform,
            width,
            height,
            fontName,
            hasEOL: end === 1,
          }),
        ),
      };
    });

/** Text as it is compared: one form of each letter, one space at a gap. */
export const flat = (text: string) =>
  text.normalize("NFC").replace(/\s+/g, " ");

/**
 * A piece of a line as pdf.js gives it: its text, its left edge and its width,
 * in letters of 12 points. One without text ends the line.
 */
export type Piece = [str: string, x: number, width: number, y?: number];

export const itemsOfPieces = (pieces: readonly Piece[]): TextItemLike[] =>
  pieces.map(([str, x, width, y = 700]) => ({
    str,
    dir: /(?![\u0660-\u0669\u06f0-\u06f9])[\u0590-\u08ff]/.test(str)
      ? "rtl"
      : "ltr",
    transform: [12, 0, 0, 12, x, y],
    width,
    height: 12,
    fontName: "F",
    hasEOL: str === "",
  }));
