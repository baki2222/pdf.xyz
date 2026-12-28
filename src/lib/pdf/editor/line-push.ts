import type { StandardFace } from "../font-packs";
import type { ExportFrame } from "./geometry";
import type {
  LineMate,
  RestOfLine,
  TextSetting,
  TextEditObject,
} from "./model";
import type { Box } from "./page-content";
import type { RunStyle, TextRun } from "./runs";
import { ownFontCovers } from "./runs";
import { needsUnicodeFace, standardFontKey } from "./text";

/**
 * New words that are longer than the old ones move the rest of their line along
 * (2026-12-28, editing-4). Until then a longer name in bold was printed over the
 * words after it, and nothing said so.
 *
 * What stands after the words on their line is read when the edit is made
 * ({@link restOfLine}) and kept with it. How far it moves follows from the words
 * as they are now ({@link pushLine}): the editor asks that with the widths it
 * draws in, and the export with the widths it writes. So nothing about it has
 * to be kept in step, and an undo needs nothing.
 *
 * Only words of the same piece of text move, those with no more than a wide
 * space before them. The next column or cell of a table stays, and is where the
 * room ends. (A cell that stands near a full one is known by the row over or
 * under it; in a table of one row it is not.) When there is not room for all of it nothing moves, and the edit is
 * said to run over (`over`) before Apply is pressed.
 *
 * All of it is measured along the baseline, in points of the page.
 */

/** A space wider than this, in ems, is a gap between two columns. */
const COLUMN_GAP_EM = 1.2;
/**
 * A gap wider than this, in ems, is one too when what comes after it is in line
 * with the words over or under it. Between two cells of a table in Word it is
 * 10.8 points, which a full cell leaves alone.
 */
const CELL_GAP_EM = 0.6;
/** How far off those lines may be, in ems, and how nearly in line, points. */
const NEAR_LINES_EM = 3.5;
const IN_LINE = 0.6;
/** Of a space in a justified line this much is kept, in ems. */
const KEPT_GAP_EM = 0.6;
/** Nearer than this to the next column is too near, in ems. */
const CLEAR_EM = 0.2;
/** Words that are moved stay this far from the edge of the page, points. */
export const PAGE_MARGIN = 18;
/** Baselines this near, in ems, are one line: an exponent is on it. */
const SAME_LINE_EM = 0.5;
/** Longer by less than this is not longer, points. */
const HAIR = 0.5;

const FROM_RIGHT =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

type Placed = Pick<TextRun, "transform">;

/** Along the baseline of `run`, and across it, from where it begins. */
function frameOf({ transform: [a, b, , , e, f] }: Placed) {
  const size = Math.hypot(a, b) || 1;
  const [dx, dy] = [a / size, b / size];
  return {
    dx,
    dy,
    along: (x: number, y: number) => (x - e) * dx + (y - f) * dy,
    across: (x: number, y: number) => (y - f) * dx - (x - e) * dy,
  };
}

const blank = (
  s: string,
  setting: TextSetting | null | undefined,
  em: number,
) => s.length * (setting?.space ?? 0.25 * em);

/** Where the letters of a run begin and end, without the spaces round them. */
function letters(
  { str, width }: Pick<TextRun, "str" | "width">,
  { span, setting }: Pick<RunStyle, "span" | "setting">,
  em: number,
): [number, number] {
  const [from, to] = span ?? [0, width];
  return [
    from + blank(/^\s*/.exec(str)![0], setting, em),
    to - blank(/\s*$/.exec(str)![0], setting, em),
  ];
}

/** How far the page goes from where `run` begins, along its baseline. */
function edgeOf(
  { baseX, baseY, angle }: Pick<TextRun, "baseX" | "baseY" | "angle">,
  { width, height }: Pick<ExportFrame, "width" | "height">,
): number {
  const turn = (angle * Math.PI) / 180;
  const [dx, dy] = [Math.cos(turn), Math.sin(turn)];
  return Math.min(
    dx > 1e-6 ? (width - baseX) / dx : dx < -1e-6 ? -baseX / dx : Infinity,
    dy > 1e-6 ? (height - baseY) / dy : dy < -1e-6 ? -baseY / dy : Infinity,
  );
}

/** What stands after `run` on its line of a page of `frame`. */
export function restOfLine(
  run: TextRun,
  runs: readonly TextRun[],
  styleOf: (run: TextRun) => RunStyle,
  frame: Pick<ExportFrame, "width" | "height">,
): RestOfLine {
  const edge = edgeOf(run, frame);
  const { dx, dy, along, across } = frameOf(run);
  const style = styleOf(run);
  const own = letters(run, style, run.size);
  const first = style.span?.[0] ?? 0;
  const next = runs
    .flatMap((r) => {
      if (r === run || r.page !== run.page) return [];
      const [a, b, , , e, f] = r.transform;
      if ((a * dx + b * dy) / (Math.hypot(a, b) || 1) < 0.999) return [];
      const near = SAME_LINE_EM * Math.max(run.size, r.size);
      if (Math.abs(across(e, f)) > near) return [];
      const at = along(e, f);
      // Nothing that begins before the middle of the run comes after it.
      if (at < (own[0] + own[1]) / 2) return [];
      const style = styleOf(r);
      if (style.invisible) return [];
      const [from, to] = letters(r, style, r.size);
      return [{ r, style, from: at + from, to: at + to }];
    })
    .sort((p, q) => p.from - q.from);
  /** Does a line near this one begin or end a run where `r` does? */
  const inColumn = (r: TextRun) => {
    const from = along(r.transform[4], r.transform[5]);
    return runs.some(({ page, transform: t, width, str }) => {
      if (page !== run.page || !str.trim()) return false;
      if ((t[0] * dx + t[1] * dy) / (Math.hypot(t[0], t[1]) || 1) < 0.999)
        return false;
      const off = Math.abs(across(t[4], t[5]));
      if (off <= SAME_LINE_EM * r.size || off > NEAR_LINES_EM * r.size)
        return false;
      const at = along(t[4], t[5]);
      return (
        Math.abs(at - from) < IN_LINE ||
        Math.abs(at + width - from - r.width) < IN_LINE
      );
    });
  };
  const after: LineMate[] = [];
  let end = own[1];
  for (const { r, style, from, to } of next) {
    const em = Math.max(run.size, r.size);
    const apart =
      from - end > COLUMN_GAP_EM * em ||
      (from - end > CELL_GAP_EM * em && inColumn(r));
    const stays =
      apart ||
      style.refusal !== null ||
      FROM_RIGHT.test(run.str) ||
      FROM_RIGHT.test(r.str);
    if (stays)
      return {
        own,
        first,
        after,
        room: from - CLEAR_EM * run.size,
        edge,
        words: true,
      };
    after.push({
      transform: r.transform,
      width: r.width,
      str: r.str,
      from,
      to,
      size: r.size,
      font: style.font,
      bold: style.bold,
      italic: style.italic,
      color: style.color ?? "#000000",
      opacity: style.opacity,
    });
    end = Math.max(end, to);
  }
  // A line that is nearer to the edge than that already may stay as near.
  return {
    own,
    first,
    after,
    room: Math.max(end, edge - PAGE_MARGIN),
    edge,
    words: false,
  };
}

/** From where `run` begins to where `mate` does: along the line, and up. */
export function fromStart(run: Placed, mate: Placed): [number, number] {
  const { along, across } = frameOf(run);
  const [, , , , e, f] = mate.transform;
  return [along(e, f), across(e, f)];
}

/** Width of `text` in a face, as its glyphs are written one after another. */
export type FaceWidth = (
  face: StandardFace,
  text: string,
  size: number,
) => number;

/**
 * How wide `text` is written in place of a run: with its own font's widths when
 * that has every letter, else in the face that stands in for it. What
 * `applyContentEdits` writes, which adds no kerning.
 */
export function writtenWidth(
  {
    ownChars,
    setting,
    font,
    bold,
    italic,
  }: Pick<TextEditObject, "ownChars" | "setting" | "font" | "bold" | "italic">,
  text: string,
  faceWidth: FaceWidth,
): number {
  if (!setting) return 0;
  const chars = [...text];
  if (ownFontCovers(ownChars, text)) {
    const own = new Map([...ownChars].map((ch, i) => [ch, setting.widths[i]!]));
    return chars.reduce((sum, ch) => sum + own.get(ch)!, 0);
  }
  const { size, letter, word } = setting;
  // An embedded face joins letters, so there the whole line counts.
  if (needsUnicodeFace(text))
    return faceWidth("sans", text, size) + letter * chars.length;
  const face = standardFontKey(font, bold, italic);
  return chars.reduce(
    (sum, ch) =>
      sum + faceWidth(face, ch, size) + letter + (ch === " " ? word : 0),
    0,
  );
}

/** An edit of a run, as much of it as its line needs. */
export type LineEdit = Pick<
  TextEditObject,
  "id" | "text" | "size" | "run" | "line"
>;

export interface PushedLine {
  /** How far each edit's new words are moved, by the edit's id. */
  edits: Map<string, number>;
  /** The page's own words that move, and how far. */
  mates: { head: LineEdit; mate: LineMate; by: number }[];
  /** The edits that are longer than the room they have. */
  over: Map<string, RunsOver>;
}

/** Over the next words, off the page, or under a redaction box. */
export type RunsOver = "words" | "page" | "box";

const sameRun = (
  { transform: [, , , , e, f] }: Placed,
  { transform: [, , , , x, y] }: Placed,
) => Math.abs(e - x) < 0.01 && Math.abs(f - y) < 0.01;

/**
 * Where everything on the edited lines of ONE page goes. `kept` are places
 * nothing may be moved under (redaction boxes, in the page's own space): a word
 * under one would be hidden and still be in the file. `slack` is for the export,
 * whose widths differ from the editor's by a hair: what the editor said has room
 * has it there too.
 */
export function pushLines(
  all: readonly LineEdit[],
  widthOf: (edit: LineEdit) => number,
  kept: readonly Box[] = [],
  slack = 0,
): PushedLine {
  const out: PushedLine = { edits: new Map(), mates: [], over: new Map() };
  const edits = all.filter((e) => e.line);
  const editOf = (mate: LineMate) => edits.find((e) => sameRun(e.run, mate));
  const inOther = (e: LineEdit) =>
    edits.some((o) => o !== e && o.line!.after.some((m) => sameRun(e.run, m)));
  for (const head of edits.filter((e) => !inOther(e))) {
    const { own, after, words } = head.line!;
    const room = head.line!.room + slack;
    const edge = head.line!.edge + slack;
    const { along, across } = frameOf(head.run);
    const items = [
      {
        edit: head as LineEdit | undefined,
        mate: null as LineMate | null,
        from: own[0],
        to: own[1],
      },
      ...after.map((mate) => ({
        edit: editOf(mate),
        mate,
        from: mate.from,
        to: mate.to,
      })),
    ].map((item) => {
      const { edit, from, to } = item;
      if (!edit) return { ...item, now: to };
      const start = along(edit.run.transform[4], edit.run.transform[5]);
      const text = edit.text.trimEnd();
      // The new words are drawn from where the run's first glyph was.
      return {
        ...item,
        now: text
          ? start + edit.line!.first + widthOf({ ...edit, text })
          : from,
      };
    });
    // One after another: each keeps the space it had before it.
    let by = 0;
    let end = items[0]!.now;
    const moved = [0];
    for (const [i, item] of items.entries()) {
      if (i === 0) continue;
      const size = item.mate!.size;
      const gap = Math.min(item.from - items[i - 1]!.to, KEPT_GAP_EM * size);
      by = Math.max(0, end + gap - item.from);
      if (by < HAIR) by = 0;
      moved.push(by);
      end = Math.max(end, item.now + by);
    }
    const last = items[items.length - 1]!;
    const grown = end > last.to + HAIR;
    /** Is there a kept place between `from` and `to` on this line? */
    const covered = (from: number, to: number) =>
      kept.some(({ x0, y0, x1, y1 }) => {
        const u = [along(x0, y0), along(x1, y1), along(x0, y1), along(x1, y0)];
        const v = [
          across(x0, y0),
          across(x1, y1),
          across(x0, y1),
          across(x1, y0),
        ];
        return (
          Math.min(...u) < to &&
          Math.max(...u) > from &&
          Math.min(...v) < head.size &&
          Math.max(...v) > -0.3 * head.size
        );
      });
    const pushes = moved.some((n) => n > 0);
    // Alone on its line it may go on to the edge of the page itself.
    const limit = words || pushes ? room : edge;
    const fits = !(grown && end > limit) && !(pushes && covered(own[0], end));
    items.forEach(({ edit, mate, from, to, now }, i) => {
      const by = fits ? moved[i]! : 0;
      if (by > 0) {
        if (edit) out.edits.set(edit.id, by);
        else out.mates.push({ head, mate: mate!, by });
      }
      if (!edit || now <= to + HAIR) return;
      const next = items[i + 1];
      if (covered(from + by, now + by)) out.over.set(edit.id, "box");
      else if (fits) return;
      else if (next ? now > next.from - 0.1 * head.size : words && now > room)
        out.over.set(edit.id, "words");
      else if (!next && now > edge) out.over.set(edit.id, "page");
    });
  }
  return out;
}
