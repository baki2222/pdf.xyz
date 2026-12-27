import type { PDFDict, PDFObject } from "pdf-lib";
import type { Glyph } from "./drawn-spaces";
import {
  isName,
  isStr,
  type ContentOp,
  type PdfValue,
} from "./editor/content-stream";
import type { StreamAnalysis } from "./editor/page-content";
import type { PdfLibModule } from "./pdf-lib";
import { nameOf } from "./pdf-names";

/** The glyphs of a page between its marks, and what a mark says they are. */

/** One mark of our own reading, and the glyphs from it to the next one. */
export interface Stretch {
  /** Empty for the glyphs before the first mark. */
  mark: "" | "begin" | "beginProps" | "end";
  tag: string | null;
  /** The text it is said to have, for this many glyphs. */
  says: ((glyphs: number) => string | null) | null;
  glyphs: Glyph[];
}

const DRAWS = new Set(["Tj", "TJ", "'", '"']);

/**
 * No shape stands for more letters than this: the longest are whole phrases in
 * Arabic, of 18. A longer name is not read at all, so one long text that many
 * marks share costs nothing.
 */
const MOST_LETTERS = 32;

function decoded(
  lib: PdfLibModule,
  value: PDFObject | undefined,
  most: number,
): string | null {
  if (!(value instanceof lib.PDFString || value instanceof lib.PDFHexString))
    return null;
  // A letter is written with at most two code units of two bytes, and a byte
  // with at most four characters ("\012").
  if (value.asString().length > (most + 1) * 16) return null;
  const bytes = value.asBytes();
  const text =
    bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      ? new TextDecoder().decode(bytes)
      : value.decodeText();
  return [...text].length > most ? null : text;
}

/** The /ActualText of a BDC's property list, in place or named. */
function actualText(
  lib: PdfLibModule,
  list: PdfValue | undefined,
  resources: PDFDict | undefined,
): Stretch["says"] {
  const { PDFDict, PDFHexString, PDFName } = lib;
  if (isName(list)) {
    const lists = resources?.lookup(PDFName.of("Properties"));
    const dict =
      lists instanceof PDFDict ? lists.lookup(nameOf(lib, list.v)) : undefined;
    if (!(dict instanceof PDFDict)) return null;
    const said = dict.lookup(PDFName.of("ActualText"));
    return (glyphs) => decoded(lib, said, glyphs * MOST_LETTERS);
  }
  if (!list || typeof list !== "object" || Array.isArray(list)) return null;
  const said = list.t === "dict" ? list.v.get("ActualText") : undefined;
  if (!isStr(said)) return null;
  return (glyphs) => {
    let hex = "";
    for (const b of said.bytes) hex += b.toString(16).padStart(2, "0");
    return decoded(lib, PDFHexString.of(hex), glyphs * MOST_LETTERS);
  };
}

/** The page's marks and glyphs in the order they are drawn, forms included. */
export function stretchesOf(
  lib: PdfLibModule,
  page: StreamAnalysis,
): Stretch[] {
  const out: Stretch[] = [{ mark: "", tag: null, says: null, glyphs: [] }];
  // As pdf.js counts: over the page and its forms together.
  let level = 0;
  const walk = (stream: StreamAnalysis) => {
    const shows = new Map(stream.shows.map((s) => [s.opIndex, s]));
    const forms = new Map(stream.forms.map((f) => [f.opIndex, f]));
    stream.ops.forEach(({ op, args }: ContentOp, i) => {
      if (op === "BMC" || op === "BDC") {
        const props = op === "BDC";
        // With an operand missing pdf.js skips the operator.
        if (args.length < (props ? 2 : 1)) return;
        level++;
        const [tag, list] = args.slice(props ? -2 : -1);
        out.push({
          mark: props ? "beginProps" : "begin",
          tag: isName(tag) ? tag.v : null,
          says: props ? actualText(lib, list, stream.resources) : null,
          glyphs: [],
        });
      } else if (op === "EMC") {
        if (level === 0) return;
        level--;
        out.push({ mark: "end", tag: null, says: null, glyphs: [] });
      } else if (DRAWS.has(op)) {
        const show = shows.get(i);
        for (const glyph of show?.glyphs ?? [])
          out[out.length - 1]!.glyphs.push({ show: show!, glyph });
      } else if (op === "Do") {
        const form = forms.get(i)?.analysis;
        if (form) walk(form);
      }
    });
  };
  walk(page);
  return out;
}

/** What a span may say in place of its shapes, or null when that is nothing. */
export function usable(says: string | null): string | null {
  const text = (says ?? "").replace(/\s+/gu, " ");
  // A name without a letter in it is no name: the shapes stay as unread.
  return /[\p{L}\p{M}\p{N}]/u.test(text) && !/[\p{Cc}\ufffd]/u.test(text)
    ? text
    : null;
}
