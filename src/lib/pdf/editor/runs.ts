import { contentToViewer, type ExportFrame } from "./geometry";
import type {
  EditorFont,
  Rect,
  RetypedParagraph,
  TextEditObject,
} from "./model";
import { needsUnicodeFace } from "./text";

/**
 * Text runs as the editor offers them: pdf.js's text items (what a viewer
 * selects and searches), each placed on the page in viewer points, plus the
 * pure helpers Edit text and Find & replace share — turning a run into a
 * `TextEditObject`, and finding a string across runs.
 */

/** A pdf.js text item, reduced to what the editor reads. */
export interface PdfjsTextItem {
  str: string;
  /** Text space → user space (pdf.js `transform`), font size included. */
  transform: number[];
  /** Advance along the baseline, user units. */
  width: number;
}

/** How a run looks, from the content-stream reading (`describeRun`). */
export interface RunStyle {
  color: string | null;
  font: EditorFont;
  bold: boolean;
  italic: boolean;
  ownChars: string;
  fontName: string;
  /** Where its glyphs begin and end on the baseline (`describeRun`). */
  span?: [number, number] | null;
  /** Why it cannot be edited, or null. */
  refusal: string | null;
  /** An invisible text layer (OCR): not offered for editing. */
  invisible: boolean;
}

export interface TextRun {
  /** Stable within a page: `p<page>r<index>`. */
  key: string;
  page: number;
  index: number;
  str: string;
  transform: [number, number, number, number, number, number];
  width: number;
  /** Viewer box. */
  rect: Rect;
  baseX: number;
  baseY: number;
  size: number;
  angle: number;
}

const DESCENT = -0.22;
const ASCENT = 0.92;

/** Place pdf.js's items on a page (viewer points). Blank items are dropped. */
export function placeRuns(
  page: number,
  items: readonly PdfjsTextItem[],
  frame: ExportFrame,
): TextRun[] {
  const out: TextRun[] = [];
  items.forEach((item, index) => {
    if (item.str.trim().length === 0) return;
    const t = item.transform;
    if (t.length < 6 || !t.every(Number.isFinite)) return;
    const [a, b, c, d, e, f] = t as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const along = Math.hypot(a, b);
    if (!(along > 0) || !(item.width > 0)) return;
    const s = item.width / along;
    const at = (u: number, v: number) =>
      contentToViewer(e + u * a + v * c, f + u * b + v * d, frame);
    const corners = [
      at(0, DESCENT),
      at(s, DESCENT),
      at(0, ASCENT),
      at(s, ASCENT),
    ];
    const xs = corners.map((p) => p.x);
    const ys = corners.map((p) => p.y);
    const base = at(0, 0);
    const ahead = at(1, 0);
    out.push({
      key: `p${page}r${index}`,
      page,
      index,
      str: item.str,
      transform: [a, b, c, d, e, f],
      width: item.width,
      rect: {
        x: Math.min(...xs),
        y: Math.min(...ys),
        width: Math.max(...xs) - Math.min(...xs),
        height: Math.max(...ys) - Math.min(...ys),
      },
      baseX: base.x,
      baseY: base.y,
      size: Math.hypot(c, d),
      angle: (Math.atan2(ahead.y - base.y, ahead.x - base.x) * 180) / Math.PI,
    });
  });
  return out;
}

/**
 * `run` with its box round the glyphs the page draws. `placeRuns` has only
 * pdf.js's width, which is a third short on a line of Bengali: the old end of
 * the line stayed in sight beside the new words. What names the run (its
 * matrix and that width) is left alone.
 */
export function runAsDrawn(run: TextRun, { span }: RunStyle): TextRun {
  if (!span) return run;
  const [from, to] = span;
  if (Math.abs(from) < 1 && Math.abs(to - run.width) < 1) return run;
  const turn = (run.angle * Math.PI) / 180;
  const [dx, dy] = [Math.cos(turn), Math.sin(turn)];
  const at = (u: number, v: number) => ({
    x: run.baseX + u * dx + v * run.size * dy,
    y: run.baseY + u * dy - v * run.size * dx,
  });
  const corners = [from, to].flatMap((u) => [at(u, DESCENT), at(u, ASCENT)]);
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return {
    ...run,
    rect: { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y },
  };
}

/** A new edit of `run`, showing `text`. */
export function textEditFromRun(
  id: string,
  run: TextRun,
  style: RunStyle,
  text: string = run.str,
): TextEditObject {
  return {
    id,
    kind: "textedit",
    page: run.page,
    ...runAsDrawn(run, style).rect,
    run: { transform: run.transform, width: run.width },
    original: run.str,
    text,
    size: run.size,
    color: style.color ?? "#000000",
    font: style.font,
    bold: style.bold,
    italic: style.italic,
    ownChars: style.ownChars,
    fontName: style.fontName,
    baseX: run.baseX,
    baseY: run.baseY,
    angle: run.angle,
  };
}

/**
 * Is this edit about this run? Same page and the same baseline origin. An
 * edited paragraph is about each of its runs.
 */
export function editIsForRun(edit: TextEditObject, run: TextRun): boolean {
  const runs = edit.paragraph?.runs ?? [{ ...edit.run, str: edit.original }];
  return (
    edit.page === run.page &&
    runs.some(
      ({ transform: [, , , , e, f], str }) =>
        Math.abs(e - run.transform[4]) < 0.01 &&
        Math.abs(f - run.transform[5]) < 0.01 &&
        str === run.str,
    )
  );
}

export interface FindMatch {
  page: number;
  /** The run's key. */
  run: string;
  start: number;
  end: number;
}

/** Every occurrence of `query` in `texts` (run key → current text). */
export function findMatches(
  runs: readonly { key: string; page: number; text: string }[],
  query: string,
  matchCase: boolean,
): FindMatch[] {
  if (query.length === 0) return [];
  const q = matchCase ? query : query.toLocaleLowerCase();
  const out: FindMatch[] = [];
  for (const r of runs) {
    const hay = matchCase ? r.text : r.text.toLocaleLowerCase();
    let from = 0;
    for (;;) {
      const at = hay.indexOf(q, from);
      if (at < 0) break;
      out.push({ page: r.page, run: r.key, start: at, end: at + query.length });
      from = at + Math.max(1, query.length);
    }
  }
  return out;
}

/** `text` with the matches at `starts` (each `length` long) replaced. */
export function replaceAt(
  text: string,
  starts: readonly number[],
  length: number,
  replacement: string,
): string {
  let out = "";
  let at = 0;
  for (const s of [...starts].sort((a, b) => a - b)) {
    if (s < at) continue;
    out += text.slice(at, s) + replacement;
    at = s + length;
  }
  return out + text.slice(at);
}

/** Does the run's own font have every character of `text`? */
export function ownFontCovers(ownChars: string, text: string): boolean {
  if (ownChars.length === 0) return false;
  const have = new Set([...ownChars]);
  return [...text].every((ch) => have.has(ch));
}

/** The face a substituted run is drawn in, by name (for the note). */
export function substituteLabel(
  style: Pick<RunStyle, "font" | "bold" | "italic">,
  text: string,
): string {
  if (needsUnicodeFace(text)) return "Noto Sans";
  const base =
    style.font === "times"
      ? "Times"
      : style.font === "courier"
        ? "Courier"
        : "Helvetica";
  const variant = [style.bold ? "Bold" : "", style.italic ? "Italic" : ""]
    .filter(Boolean)
    .join(" ");
  return variant ? `${base} ${variant}` : base;
}

/**
 * The boxes round `start` to `end` of an edited paragraph's text, one for each
 * line they are on, in viewer points. Within a line, letters count alike.
 */
export function boxesInParagraph(
  edit: Pick<TextEditObject, "text" | "size" | "baseX" | "baseY" | "angle"> & {
    paragraph: Pick<RetypedParagraph, "lines">;
  },
  { start, end }: Pick<FindMatch, "start" | "end">,
): Rect[] {
  const { text, size, baseX, baseY, angle } = edit;
  const turn = (angle * Math.PI) / 180;
  const [dx, dy] = [Math.cos(turn), Math.sin(turn)];
  const out: Rect[] = [];
  let from = 0;
  for (const line of edit.paragraph.lines) {
    const at = text.indexOf(line.text, from);
    if (at < 0) continue;
    from = at + line.text.length;
    const a = Math.max(start, at) - at;
    const b = Math.min(end, from) - at;
    if (b <= a) continue;
    const each = line.width / line.text.length;
    const corners = [a * each, b * each].flatMap((u) =>
      [line.down - ASCENT * size, line.down - DESCENT * size].map((v) => ({
        x: baseX + u * dx - v * dy,
        y: baseY + u * dy + v * dx,
      })),
    );
    const xs = corners.map((p) => p.x);
    const ys = corners.map((p) => p.y);
    const [x, y] = [Math.min(...xs), Math.min(...ys)];
    out.push({
      x,
      y,
      width: Math.max(...xs) - x,
      height: Math.max(...ys) - y,
    });
  }
  return out;
}
