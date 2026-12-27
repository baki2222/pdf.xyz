import type { MarkdownTable } from "./pdf-to-markdown";
import type { TextItemLike } from "./text";
import {
  detectTableRegionsOnPage,
  type PositionedTextItem,
} from "@/lib/workers/table-extract/detect";

/**
 * PDF to Markdown's tables: Extract Tables' own detector (`detect.ts`, the
 * one the worker runs over pdftotext's words), run in the browser over
 * pdf.js's items split into words.
 *
 * The detector was tuned on WORDS — pdftotext's one box per word — and its
 * tests warn that one item per cell or per line is a shape it never sees. A
 * pdf.js item is a run of words, so each is split here, with the letters
 * placed by estimate: a word space at {@link SPACE_EMS} of the font size (a
 * Helvetica space is 0.278 em), the rest of the item's width shared evenly by
 * its other characters. An even share for the spaces too would set every word
 * space at an average letter's width, about half an em — the detector's own
 * "wider than a word space" line (`PHRASE_GAP_HEIGHTS` in `detect.ts`).
 */
export const SPACE_EMS = 0.28;

/** One pdf.js item's words, each with an estimated box. Upright text only. */
export function wordsOfItem(item: TextItemLike): PositionedTextItem[] {
  const str = item.str;
  const t = item.transform;
  if (typeof str !== "string" || !str.trim() || !Array.isArray(t)) return [];
  const [a, b, c, d, x, y] = t as unknown[];
  const num = (v: unknown): v is number =>
    typeof v === "number" && Number.isFinite(v);
  if (!num(a) || !num(d) || !num(x) || !num(y) || b !== 0 || c !== 0) {
    return [];
  }
  // Upside down: its words go to the left from `x`, and its rows go up.
  if (a < 0) return [];
  const width = num(item.width) && item.width > 0 ? item.width : 0;
  const height =
    num(item.height) && item.height > 0 ? item.height : Math.abs(d);
  if (!width || !height) return [];

  const chars = [...str];
  const spaces = chars.filter((ch) => /\s/.test(ch)).length;
  const letters = chars.length - spaces;
  if (!letters) return [];
  // Spaces never take more than half the run, however many there are.
  const space = Math.min(SPACE_EMS * height, (width * 0.5) / (spaces || 1));
  const letter = (width - space * spaces) / letters;

  const words: PositionedTextItem[] = [];
  let at = x;
  let word: PositionedTextItem | null = null;
  for (const ch of chars) {
    if (/\s/.test(ch)) {
      word = null;
      at += space;
      continue;
    }
    if (!word) {
      word = { text: "", x: at, y, width: 0, height };
      words.push(word);
    }
    word.text += ch;
    word.width += letter;
    at += letter;
  }
  return words;
}

/**
 * A letter of a script whose words may come in many pieces, and are written
 * with spaces between them: the Indian ones, Burmese and Khmer.
 */
const IN_PIECES = /[\u0900-\u0dff\u1000-\u109f\u1780-\u17ff]/u;

/**
 * A piece of a word that Chrome draws by itself, for it names the letter: "\u04d9",
 * "\u01b0\u1edd" (`./same-drawing`). Latin, Greek and Cyrillic, and not of English.
 */
const NAMED_PIECE = /^(?:[\u00c0-\u052f\u1e00-\u1fff]\p{M}*){1,3}$/u;

/** Nearer than this to the end of a piece, in ems, is at its end. */
const AT_END = 0.1;
/** A letter is no wider than this, in ems, and a gap between columns is. */
const WIDEST = 1.5;

interface Placed {
  line: number;
  from: number;
  to: number;
  em: number;
}

/** Where a level item is on its line, or null. */
function placedAt({
  transform: t,
  width,
  height,
}: TextItemLike): Placed | null {
  if (!Array.isArray(t) || t[1] !== 0 || t[2] !== 0) return null;
  const from = Number(t[4]);
  return {
    line: Number(t[5]),
    from,
    to: from + (Number(width) || 0),
    em: Number(height) || Math.abs(Number(t[3])),
  };
}

/**
 * The items of a page with each word in one piece. Where `./named-letters`
 * takes out a "space" that is a letter, an item without text but with a width
 * stands between two parts of a word: to the detector that was a wide gap, and
 * two lines of Bengali from Word were a table with half a word in each column.
 *
 * pdf.js gives the gap between two columns in the same way, and may give it
 * after the first letter of the next cell: "ज्ञ", the gap, "ान". So such an item
 * joins two parts only from the end of the one to the start of the other. And a
 * letter that pdf.js counts no width for goes with the piece beside it, or gets
 * a width by estimate: the detector leaves out what has none.
 *
 * Chrome draws each cluster of a word by itself, with its width. Parts that
 * touch are one piece, or "श्री शर्मा" is four words and a table of prose.
 */
function inOnePiece(
  items: readonly TextItemLike[],
  hidden: number,
): TextItemLike[] {
  interface Piece extends Placed {
    item: TextItemLike;
    str: string;
    /** Its last part has no width of its own: nothing says where that ends. */
    open: boolean;
    /** Was it put together, or has it such a part? */
    changed: boolean;
  }
  const out: (TextItemLike | Piece)[] = [];
  let last: Piece | null = null;
  /** Is there an item without text after the last piece, and from its end? */
  let letter: "from its end" | "elsewhere" | null = null;
  for (const item of items) {
    const at = placedAt(item);
    const str = typeof item.str === "string" ? item.str : "";
    if (!at) {
      out.push(item);
      last = letter = null;
      continue;
    }
    const near = (x: number) => Math.abs(at.from - x) < AT_END * at.em;
    const wide = at.to - at.from;
    if (str === "") {
      if (last?.line === at.line && wide > 0)
        letter = near(last.to) ? "from its end" : (letter ?? "elsewhere");
      continue;
    }
    const isSame: boolean =
      last?.line === at.line &&
      !/\s$/u.test(last.str) &&
      !/^\s/u.test(str) &&
      at.from > last.from - WIDEST * at.em &&
      (letter === "from its end" ||
        (letter !== null && last.open) ||
        (last.open && at.from < last.to + WIDEST * at.em) ||
        near(last.to));
    if (last && isSame) {
      // A space before a letter without a width is not in its place.
      last.str = `${last.from === last.to ? last.str.trimStart() : last.str}${str}`;
      last.to = Math.max(last.to, at.to);
      last.open = wide === 0;
      last.changed = true;
    } else {
      last = { ...at, item, str, open: wide === 0, changed: wide === 0 };
      out.push(last);
    }
    letter = null;
  }
  const pieces = out.map((piece) =>
    "item" in piece ? (piece as Piece) : undefined,
  );
  return out.map((piece, i) => {
    const own = pieces[i];
    if (!own) return piece;
    const { item, str, from, to, em, changed, line } = own;
    const wide = to > from ? to - from : [...str.trim()].length * em * 0.5;
    const next = pieces.slice(i + 1, i + 3).find((is) => is?.str.trim());
    const room =
      next?.line === line ? next.from - from - wide - SPACE_EMS * em : 0;
    const more = Math.max(0, Math.min(room, uncounted(str) * hidden * em));
    return changed || more ? { ...item, str, width: wide + more } : item;
  });
}

/**
 * How much wider than pdf.js says a piece may be, in ems. It counts no width for
 * a shape with a sign over it or under it, and what it says for "स्वतंत्रता" is 1.6
 * em short: before the space after it was a gap as wide as one of a table.
 */
const uncounted = (text: string) => text.match(/\p{Mn}/gu)?.length ?? 0;
const HIDDEN = 0.5;

/** The words of some lines of a page, as PDF to Text has them. */
interface LineWords {
  all: ReadonlySet<string>;
  /** Each by its letters in any order: a word may be drawn in another one. */
  byLetters: ReadonlyMap<string, string>;
  /** Its letters without the punctuation around them and between them. */
  bare: ReadonlySet<string>;
}

const lettersOf = (text: string) => [...text].sort().join("");
const bareWords = (text: string) => text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/** The words on the lines from `top` down to `bottom`. */
function wordsBetween(
  items: readonly TextItemLike[],
  top: number,
  bottom: number,
): LineWords {
  let text = "";
  let line = "";
  let isIn = false;
  const endLine = () => {
    if (isIn) text += `${line}\n`;
    line = "";
    isIn = false;
  };
  for (const { str, transform, height, hasEOL } of items) {
    if (typeof str === "string") line += str;
    // The end of a line may stand where the next one begins.
    if (typeof str === "string" && str.trim() && Array.isArray(transform)) {
      const y = Number(transform[5]);
      const near = (Number(height) || 0) / 4;
      isIn ||= y <= top + near && y >= bottom - near;
    }
    if (hasEOL === true) endLine();
  }
  endLine();
  const words = text.split(/\s+/u);
  return {
    all: new Set(words),
    byLetters: new Map(words.map((word) => [lettersOf(word), word])),
    bare: new Set(bareWords(text)),
  };
}

/** A word is in no more parts than this. */
const MOST_PARTS = 12;

/**
 * A cell with its words as the lines of the page have them, or null when it has
 * a part of a word. The gaps of a table are told from estimated widths, and may
 * be inside a word: "ಮತ್ತ" and "ು". The parts in one cell are put together again.
 * When the other part is in the next cell, it is no table.
 */
function wholeWords(cell: string, words: LineWords): string | null {
  const parts = cell.split(/\s+/u).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    let word = !IN_PIECES.test(part) || words.all.has(part) ? part : undefined;
    for (let n = 1; !word && n <= MOST_PARTS && i + n <= parts.length; n++) {
      word = words.byLetters.get(lettersOf(parts.slice(i, i + n).join("")));
      if (word) i += n - 1;
    }
    if (!word && bareWords(part).every((bare) => words.bare.has(bare)))
      word = part;
    if (!word) return null;
    out.push(word);
  }
  return out.join(" ");
}

/**
 * Does the page count its x from the right (`./right-to-left`)? Then an item
 * that reads from the right is no exception on it, and has no start of its own.
 */
const isMirrored = (items: readonly TextItemLike[]): true | undefined =>
  items.some(
    ({ place, dir }) =>
      place && (dir === "rtl") === (place.start === undefined),
  ) || undefined;

/** The tables the detector finds on one page, with where they sit. */
export function tablesOfPage(
  items: readonly TextItemLike[],
  pageNumber: number,
): MarkdownTable[] {
  const rightToLeft = isMirrored(items);
  const inPieces = items.some(
    ({ str }) => typeof str === "string" && IN_PIECES.test(str),
  );
  const regions = (from: readonly TextItemLike[]) =>
    detectTableRegionsOnPage({
      pageNumber,
      // The detector reads only the words' boxes, never the page's size.
      width: 0,
      height: 0,
      items: from.flatMap(wordsOfItem),
      rightToLeft,
    });
  const wider = inPieces ? regions(inOnePiece(items, HIDDEN)) : [];
  // A word from the right may be in two fonts, with its bracket in the other.
  const isCut = items.some(
    ({ place, str }) =>
      place || (typeof str === "string" && NAMED_PIECE.test(str)),
  );
  return regions(inPieces || isCut ? inOnePiece(items, 0) : items)
    .filter(
      ({ top, bottom }) =>
        !inPieces || wider.some((is) => is.top >= bottom && is.bottom <= top),
    )
    .flatMap(({ rows, top, bottom }) => {
      if (!inPieces) return [{ rows, top, bottom }];
      const words = wordsBetween(items, top, bottom);
      const whole = rows.map((row) => row.map((c) => wholeWords(c, words)));
      return whole.every((row): row is string[] => !row.includes(null))
        ? [{ rows: whole, top, bottom }]
        : [];
    })
    .filter((table) => !isMarkerList(table))
    .map((table) => (rightToLeft ? { ...table, rightToLeft } : table));
}

/**
 * A bullet or numbered list's marker: what sits alone in the first column
 * of a list the detector reads as two columns.
 */
const LIST_MARKER =
  /^(?:[•◦▪▫‣⁃∙·●○■□►▸–—*+-]|\(?(?:\d{1,3}|[a-z]|[ivx]{1,4})[.)])$/i;

/**
 * True when a "table" is really a list: its first column holds nothing but
 * list markers (or nothing, on a wrapped item's hanging line), and at least
 * one of them. The detector sees a marker and its text as two columns with a
 * gap between, which a hanging indent makes look like a grid. PR #287's CI
 * (run 42431179321) caught it: the e2e proof's two bullet items came out as
 * a two-column GFM table, the wrapped line as a third row, and the list was
 * gone. Kept to Markdown: Extract Tables' own detector is unchanged.
 */
export function isMarkerList(table: Pick<MarkdownTable, "rows">): boolean {
  const first = table.rows.map((row) => (row[0] ?? "").trim());
  return (
    first.some((cell) => cell !== "") &&
    first.every((cell) => cell === "" || LIST_MARKER.test(cell))
  );
}
