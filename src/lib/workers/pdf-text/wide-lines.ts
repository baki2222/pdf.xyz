/**
 * Text set in 1.5, double or wider line spacing (2026-12-26).
 *
 * poppler puts two lines in one block while their baselines are at most about
 * 1.5 times the letter size apart. Every line of a thesis, a court paper or a
 * draft is therefore a block of its own, and until then each came out as a
 * paragraph of its own. Here such blocks are put together again, BEFORE the
 * page is ordered: the order, the labels and the ended lines are all read
 * from whole paragraphs.
 *
 * One question is asked of every two lines that stand one under the other: did
 * the upper one end only for want of ROOM ({@link endedEarly})? Everything it
 * is measured with comes from the page:
 *
 *  - ROOM. How far lines that start here run: the furthest end of a line that
 *    starts near this one, never past the next column. A text set in from both
 *    sides (a quote) has the room of its own lines.
 *  - EVIDENCE. A line that starts in a small letter continues the one above
 *    it. Only where such lines mostly follow a FULL line is the text known to
 *    be wrapped; a poem in small letters shows the opposite, and an address or
 *    a page of verse shows nothing. Scripts without letter case are judged on
 *    all their lines. Lines of much the same length are "full" by chance, so
 *    a stretch must show that it is running text ({@link findRuns}), and one
 *    pair of lines is not enough.
 *  - THE LINES THEMSELVES. An item, a form's line, a link under a link, a
 *    speaker's name start anew however full the line above is
 *    (`./line-signs`), and so does what opens a table's row.
 *  - PITCH. The distance between the lines that are known to continue is the
 *    text's own. A wider step is a gap between paragraphs.
 *  - SHAPE. After its first line a paragraph has one left edge. A line set in
 *    from it starts a paragraph, unless the text hangs under its first line
 *    (a list's item, a list of sources).
 *
 * What cannot be known: with neither an indent nor a gap, a paragraph whose
 * last line is full is joined to the next one. A list or a quote that starts
 * in a small letter and shows no sentence's end is left as its lines.
 */
import {
  ENDS_SENTENCE,
  hasSentenceInside,
  lineSigns,
  startsAnew,
  type LineSigns,
} from "./line-signs";
import { endedEarly, isLevel, lineHeight } from "./page-order";
import type { FlowBlock, FlowLine } from "./parse";

/** Lines closer than this, in line heights, are poppler's to join. */
const MIN_PITCH = 1.1;
/** Lines further apart than this, in line heights, are no one's. */
const MAX_PITCH = 3.4;
/** Two pitches this close, in line heights, are one. */
const SAME_PITCH = 0.12;
/** Letters whose heights differ by more are not one text's. */
const SAME_HEIGHT = 1.1;
const SAME_EDGE = 0.5;
/** Lines set on one middle are on it exactly; two full lines come close. */
const SAME_MIDDLE = 0.15;
/** An indent, or a hanging line, is at most this deep, in line heights. */
const MAX_INDENT = 5;
/** A narrower line, in line heights, is a table's cell or a name. */
const MIN_WIDTH = 10;
/** Fewer lines than this in four end early where text wraps. */
const FULL_SHARE = 0.75;
/** The widest line is full by its own measure: one pair proves nothing. */
const MIN_FULL = 2;
/** So many lines in small letters, most ended early, are a poem or a list. */
const MIN_LIST = 3;
/** So many lines, each with a capital and no sentence's end, are verse. */
const MIN_VERSE = 4;
/** The last line of a paragraph, when it is shorter than this, says so. */
const SHORT_LAST = 0.7;
/** So many texts of their own width and size are told apart; a page has few. */
const MAX_TEXTS = 64;
/** Lines looked at for one line's room, and for the one under it. */
const MAX_LOOK = 400;

/** Scripts written without spaces: a line can end after any letter. */
const NO_SPACES =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const RTL = /[\p{Script=Arabic}\p{Script=Hebrew}]/u;
interface Line {
  line: FlowLine;
  signs: LineSigns;
  /** Where it starts and ends in its own direction of reading. */
  start: number;
  end: number;
  height: number;
  /** Which block it is in, and whether it opens or closes it. */
  block: number;
  opens: boolean;
  closes: boolean;
  /** The line under it, and over it. */
  under: Line | null;
  over: Line | null;
  /** Where the next column starts. */
  cap: number;
  room: number;
  /** The lines on its own baseline. */
  beside: Line[];
  /** With no line near it, but others set at its edge beside the text. */
  lone: boolean;
}

const pitch = (a: Line, b: Line) => b.line.yMin - a.line.yMin;
const alike = (a: Line, b: Line) =>
  Math.max(a.height, b.height) <= SAME_HEIGHT * Math.min(a.height, b.height);
const sameEdge = (a: Line, b: Line) =>
  Math.abs(a.start - b.start) <= SAME_EDGE * a.height;
const samePitch = (a: number, b: number, height: number) =>
  Math.abs(a - b) <= SAME_PITCH * height;
/** Did `a` end where it did because the next word had no room? */
function isFull(a: Line, b: Line, room: number): boolean {
  const word = b.line.words[0];
  if (!word) return false;
  if (NO_SPACES.test(word.text)) {
    const letter = (word.xMax - word.xMin) / [...word.text].length;
    return a.end + 2 * letter > room;
  }
  return !endedEarly(a.line, b.line, room - a.start);
}

/** The first line of the paragraph `a` is in, as far as its block shows it. */
function firstLine(a: Line): Line {
  const { over } = a;
  if (!over || over.block !== a.block) return a;
  const opens = a.signs.marker || (over.start < a.start && !sameEdge(over, a));
  return opens ? a : over;
}

function placedLines(blocks: readonly FlowBlock[]): Line[] {
  const signs = lineSigns(blocks.flatMap((b) => b.lines));
  return blocks.flatMap(({ lines }, block) =>
    lines.map((line, i): Line => {
      const own = signs.get(line)!;
      const rtl = RTL.test(own.text);
      return {
        line,
        signs: own,
        start: rtl ? -line.xMax : line.xMin,
        end: rtl ? -line.xMin : line.xMax,
        height: lineHeight(line),
        block,
        opens: i === 0,
        closes: i === lines.length - 1,
        under: null,
        over: null,
        cap: Infinity,
        room: 0,
        beside: [],
        lone: false,
      };
    }),
  );
}

/** Link every line to the one it stands on, and find the next column. */
function link(lines: readonly Line[], free: (line: FlowLine) => boolean): void {
  const down = [...lines].sort((a, b) => a.line.yMin - b.line.yMin);
  down.forEach((a, i) => {
    if (!free(a.line)) return;
    const middle = (a.line.yMin + a.line.yMax) / 2;
    const looked = Math.min(down.length, i + MAX_LOOK);
    for (let k = i + 1; k < looked; k++) {
      const b = down[k]!;
      if (pitch(a, b) > MAX_PITCH * a.height) return;
      if (b.line.yMin < middle) continue;
      if (b.line.xMin >= a.line.xMax || b.line.xMax <= a.line.xMin) continue;
      if (
        b.over === null &&
        free(b.line) &&
        alike(a, b) &&
        Math.abs(a.start - b.start) <= MAX_INDENT * a.height
      ) {
        a.under = b;
        b.over = a;
      }
      return;
    }
  });
  down.forEach((a, i) => {
    const to = a.under?.line.yMax ?? a.line.yMax;
    const see = (b: Line | undefined) => {
      if (b && b.line.yMax > a.line.yMin && b.start >= a.end)
        a.cap = Math.min(a.cap, b.start);
    };
    for (let k = i + 1; k < Math.min(down.length, i + MAX_LOOK); k++) {
      if (down[k]!.line.yMin >= to) break;
      see(down[k]);
    }
    for (let k = i - 1; k >= Math.max(0, i - MAX_LOOK); k--) {
      if (down[k]!.line.yMin < a.line.yMin - 2 * a.height) break;
      see(down[k]);
    }
  });
  // A column's last lines may have nothing beside them.
  for (const a of down)
    if (a.under && a.under.end <= a.cap)
      a.under.cap = Math.min(a.under.cap, a.cap);
  for (const a of down.reverse())
    if (a.over && a.over.end <= a.cap) a.over.cap = Math.min(a.over.cap, a.cap);
}

/** Find the lines that stand side by side. */
function level(lines: readonly Line[]): void {
  const down = [...lines].sort((a, b) => a.line.yMin - b.line.yMin);
  down.forEach((a, i) => {
    for (let k = i + 1; k < Math.min(down.length, i + MAX_LOOK); k++) {
      const b = down[k]!;
      if (b.line.yMin >= a.line.yMax) return;
      if (!isLevel(a.line, b.line)) continue;
      a.beside.push(b);
      b.beside.push(a);
    }
  });
  // The names of a table whose cells wrap stand far apart.
  const edges = new Map<number, Line[]>();
  for (const a of lines) {
    if (a.over || a.under || a.beside.length === 0 || !isNarrow(a)) continue;
    const edge = Math.round(a.start);
    const group = edges.get(edge);
    if (group) group.push(a);
    else edges.set(edge, [a]);
  }
  for (const group of edges.values())
    if (group.length > 1) for (const a of group) a.lone = true;
}

const isNarrow = (a: Pick<Line, "start" | "end" | "height">) =>
  a.end - a.start < MIN_WIDTH * a.height;
/**
 * A table's cell, a label or a line's number: narrow, in a column of such
 * lines; alone, only with a colon or with others at its edge. A paragraph's last line stands under a wide one, and a
 * heading over one.
 */
function isCell({ over, under, ...a }: Line): boolean {
  if (!isNarrow(a)) return false;
  if (over === null && under === null)
    return a.lone || a.signs.text.endsWith(":");
  if (over === null) return under !== null && isNarrow(under);
  return isNarrow(over) || (under !== null && isNarrow(under));
}
/** Starts as a sentence or a name does, in letters that would show it. */
const startsBig = (a: Line) =>
  !a.signs.small &&
  (a.signs.letters === "cased" || a.signs.letters === "capitals");
/** How far a line that starts where `a` does may run. */
function measureRoom(lines: readonly Line[]): void {
  const far = [...lines].sort((a, b) => b.end - a.end);
  const known = new Map<string, number>();
  for (const a of lines) {
    const key = [a.start, a.cap, a.height].map((x) => Math.round(x)).join(" ");
    let room = known.get(key);
    if (room === undefined) {
      room =
        far
          .slice(0, MAX_LOOK)
          .find(
            (m) =>
              m.end <= a.cap &&
              alike(m, a) &&
              Math.abs(m.start - a.start) <= MAX_INDENT * a.height,
          )?.end ?? Infinity;
      known.set(key, room);
    }
    a.room = Math.max(room, a.end);
  }
}

/** What the page shows of the texts that share a right edge. */
interface Evidence {
  room: number;
  height: number;
  full: number;
  early: number;
  /** One of them stands in text that shows a sentence's end. */
  said: boolean;
  pitches: number[];
}

/** Does nothing stand over `a`? `down` is the page's lines from the top. */
function opensPage(a: Line, down: readonly Line[]): boolean {
  for (let i = 0; i < down.length; i++) {
    const { line } = down[i]!;
    if (line.yMax > a.line.yMin + 0.5 * a.height) return true;
    if (i >= MAX_LOOK) return false;
    if (line.xMin < a.line.xMax && line.xMax > a.line.xMin) return false;
  }
  return true;
}

/** Does a column of text run on past the cells beside these lines? */
function goesOn(lines: readonly Line[]): boolean {
  let a = lines[lines.length - 1]!;
  if (a.over === null) return false;
  const step = pitch(a.over, a);
  let looked = 0;
  for (let b = a.under; b && looked < MAX_LOOK; a = b, b = b.under) {
    looked += 1;
    if (!sameEdge(a, b) || !samePitch(pitch(a, b), step, a.height)) break;
    if (!besideCell(b)) return !isNarrow(b);
  }
  return false;
}

/** Lines that would be one paragraph if each but the last were full. */
interface Run {
  lines: Line[];
  /** It shows that it is running text, so that its line ends are evidence. */
  proves: boolean;
  /** A sentence ends inside one of its lines, or on its last one alone. */
  said: boolean;
  /** Most of its lines ended early: a poem in small letters, a list. */
  list: boolean;
  /** Its lines are a table's cells, each in a row of its own. */
  rows: boolean;
}

/** Next to a table's cell; a list's marker belongs to what is right of it. */
function besideCell(a: Line): boolean {
  let left: Line | null = null;
  let right: Line | null = null;
  for (const b of a.beside)
    if (b.start >= a.end) {
      if (right === null || b.start < right.start) right = b;
    } else if (left === null || b.end > left.end) left = b;
  return (
    (left !== null && isCell(left)) ||
    (right !== null && !right.signs.marker && isCell(right))
  );
}

/**
 * Every line's run: a first line, and those under it that start in a small
 * letter, or in a script that has none. Room alone would make running text of
 * any list whose items are much of a length, so a run is believed only when
 * its first line starts as a sentence does, or when a sentence ends inside
 * one of its lines, or on a short last one and on no other.
 */
function findRuns(
  down: readonly Line[],
  full: (a: Line, b: Line) => boolean,
): ReadonlyMap<Line, Run> {
  const runs = new Map<Line, Run>();
  const all: Run[] = [];
  for (const b of down) {
    const a = b.over;
    const { small, letters } = b.signs;
    const next =
      a !== null &&
      (small || letters === "caseless") &&
      !startsAnew(a.signs, a.line, b.signs, b.line) &&
      (full(a, b) || !ENDS_SENTENCE.test(a.signs.text));
    let run = next ? runs.get(a) : undefined;
    if (!run) {
      run = { lines: [], proves: false, said: false, list: false, rows: false };
      all.push(run);
    }
    run.lines.push(b);
    runs.set(b, run);
  }
  for (const run of all) {
    const { lines } = run;
    const said = (run.said = lines.some((l) =>
      hasSentenceInside(l.signs.text),
    ));
    // Names beside a column of text are met once, and it runs on under them;
    // a table's cells open row after row.
    const under = lines.slice(1);
    const opened = under.filter(
      (l, i) => besideCell(l) && !besideCell(lines[i]!),
    ).length;
    run.rows =
      opened > 1 || (!said && under.every(besideCell) && !goesOn(lines));
    const pairs = lines.length - 1;
    if (run.rows || pairs === 0) continue;
    let filled = 0;
    for (let i = 1; i <= pairs; i++)
      if (full(lines[i - 1]!, lines[i]!)) filled += 1;
    run.list = pairs >= MIN_LIST && filled < FULL_SHARE * pairs;
    if (run.list) continue;
    const { signs } = lines[0]!;
    // One sentence, from its capital to its end on the last line.
    if (
      startsBig(lines[0]!) &&
      lines.every((l, i) => ENDS_SENTENCE.test(l.signs.text) === (i === pairs))
    )
      run.said = true;
    if (said) run.proves = true;
    else if (signs.small || signs.letters === "caseless") {
      const last = lines[pairs]!;
      run.proves =
        filled >= MIN_FULL &&
        ENDS_SENTENCE.test(last.signs.text) &&
        // "rope, / nails; and / a net."
        !lines.slice(0, -1).every((l) => /[,;]$/u.test(l.signs.text)) &&
        lines
          .slice(0, -1)
          .every(
            (l) =>
              !ENDS_SENTENCE.test(l.signs.text) &&
              last.end - last.start < SHORT_LAST * (l.end - l.start),
          );
    } else
      run.proves =
        signs.letters !== "capitals" &&
        (filled === pairs || !under.some(besideCell)) &&
        // "We sell:" over a list in small letters.
        !signs.text.endsWith(":");
  }
  return runs;
}

/**
 * Does `b` open a row of a table? A cell stands beside it, and `a` is no
 * line of text that such cells stand beside by chance.
 */
function opensRow(a: Line, b: Line, runs: ReadonlyMap<Line, Run>): boolean {
  if (!besideCell(b)) return false;
  const run = runs.get(a)!;
  return run.rows || (run !== runs.get(b) && !besideCell(a));
}

/**
 * Lines of verse: four or more, one under the other, that all start with a
 * capital though none but the last ends a sentence, and one had room for
 * more. Running text breaks before a name now and then, not line after line.
 */
function findVerse(down: readonly Line[]): ReadonlySet<Line> {
  const verse = new Set<Line>();
  const seen = new Set<Line>();
  for (const top of down) {
    if (seen.has(top)) continue;
    const run = [top];
    let early = false;
    for (let a = top, b = a.under; b; a = b, b = a.under) {
      if (
        !startsBig(a) ||
        !startsBig(b) ||
        isNarrow(a) ||
        isNarrow(b) ||
        ENDS_SENTENCE.test(a.signs.text) ||
        !sameEdge(a, b)
      )
        break;
      early ||= !isFull(a, b, a.room);
      run.push(b);
    }
    for (const l of run) {
      seen.add(l);
      if (early && run.length >= MIN_VERSE) verse.add(l);
    }
  }
  return verse;
}

/**
 * The page's blocks with the lines of each paragraph in one, and every line
 * that was put under another one here: none of them starts a paragraph.
 * `free` is false for a line that is a table's or holds more than one cell.
 */
export function joinWideLines(
  blocks: readonly FlowBlock[],
  free: (line: FlowLine) => boolean,
): { blocks: FlowBlock[]; continued: ReadonlySet<FlowLine> } {
  const continued = new Set<FlowLine>();
  const lines = placedLines(blocks);
  link(lines, free);
  /** Do these two, of one block, stand closer than `step`? */
  const closer = (a: Line | null, b: Line | null, step: number) =>
    a !== null &&
    b !== null &&
    a.block === b.block &&
    pitch(a, b) < step - SAME_PITCH * a.height;
  /**
   * Two lines poppler left apart, at a distance that text is set in: no wider
   * than the lines of either one's block.
   */
  const isPair = (a: Line, b: Line | null): b is Line =>
    b !== null &&
    a.block !== b.block &&
    a.closes &&
    b.opens &&
    pitch(a, b) >= MIN_PITCH * a.height &&
    !closer(a.over, a, pitch(a, b)) &&
    !closer(b, b.under, pitch(a, b));
  if (!lines.some((a) => isPair(a, a.under)))
    return { blocks: [...blocks], continued };
  measureRoom(lines);
  level(lines);

  /** Does the page itself say that `b` is not `a`'s next line? */
  const apart = (a: Line, b: Line) =>
    startsAnew(a.signs, a.line, b.signs, b.line) || opensRow(a, b, runs);

  // The room of a text set in from both sides: its own lines'.
  const box = new Map<Line, { room: number; running: boolean }>();
  /** The line under `a`, when neither stands closer to a third one. */
  const beneath = (a: Line): Line | null => {
    const b = a.under;
    if (!b || !sameEdge(a, b)) return null;
    const most = pitch(a, b) - SAME_PITCH * a.height;
    const { over } = a;
    const { under } = b;
    if (over && sameEdge(over, a) && pitch(over, a) < most) return null;
    if (under && sameEdge(b, under) && pitch(b, under) < most) return null;
    return b;
  };
  const down = [...lines].sort((p, q) => p.line.yMin - q.line.yMin);
  const stretches: Line[][] = [];
  for (const top of down) {
    if (box.has(top)) continue;
    const run = [top];
    for (let l = beneath(top); l; l = beneath(l)) run.push(l);
    let room = -Infinity;
    for (const l of run) room = Math.max(room, l.end);
    const known = { room, running: false };
    for (const l of run) box.set(l, known);
    stretches.push(run);
  }
  const full = (a: Line, b: Line) =>
    isFull(a, b, a.room) || isFull(a, b, box.get(a)!.room);

  const runs = findRuns(down, full);
  for (const run of stretches) {
    const known = box.get(run[0]!)!;
    let small = 0;
    known.running = run.slice(1).every((b, i) => {
      if (!b.signs.small) return true;
      small += 1;
      return runs.get(b)!.proves && isFull(run[i]!, b, known.room);
    });
    known.running &&= small >= MIN_FULL;
  }
  const verse = findVerse(down);

  const texts: Evidence[] = [];
  const of = (a: Line): Evidence => {
    const { room, height } = a;
    let e = texts.find(
      (t) =>
        Math.abs(t.room - room) <= height &&
        Math.max(t.height, height) <= SAME_HEIGHT * Math.min(t.height, height),
    );
    if (!e) {
      e = {
        room,
        height,
        full: 0,
        early: 0,
        said: false,
        pitches: [],
      };
      if (texts.length < MAX_TEXTS) texts.push(e);
    }
    return e;
  };
  let hangs = 0;
  let indents = 0;
  for (const a of lines) {
    const b = a.under;
    if (!isPair(a, b)) continue;
    const setIn = b.start - a.start > SAME_EDGE * a.height;
    if (isNarrow(a) || apart(a, b)) continue;
    const caseless = b.signs.letters === "caseless";
    if (!b.signs.small && !caseless) {
      if (setIn && startsBig(b) && !isFull(a, b, a.room)) indents += 1;
      continue;
    }
    const run = runs.get(b)!;
    if (run.list) continue;
    if (run !== runs.get(a) && ENDS_SENTENCE.test(a.signs.text)) continue;
    const e = of(a);
    if (!full(a, b)) {
      e.early += 1;
      continue;
    }
    if (!run.proves || run !== runs.get(a)) continue;
    e.said ||= run.said;
    e.full += 1;
    e.pitches.push(pitch(a, b));
    if (setIn && !a.signs.marker) hangs += 1;
  }

  const continues = (first: Line, a: Line, b: Line): boolean => {
    if (isNarrow(a) || apart(a, b)) return false;
    const e = of(a);
    if (
      (e.full < MIN_FULL && !e.said) ||
      e.full === 0 ||
      e.full < FULL_SHARE * (e.full + e.early)
    )
      return false;
    const run = runs.get(b)!;
    if (run.list || (verse.has(a) && verse.has(b))) return false;
    // Text goes on from the page before in a small letter; anywhere else what
    // starts in one, and shows nothing more, is a list.
    if (b.signs.small && !run.proves && !opensPage(run.lines[0]!, down))
      return false;
    const step = pitch(a, b);
    if (!e.pitches.some((p) => samePitch(p, step, a.height))) return false;
    if (first !== a && !samePitch(pitch(a.over!, a), step, a.height))
      return false;
    const { small } = b.signs;
    // Shape.
    const by = SAME_EDGE * a.height;
    const centred =
      Math.abs(a.start + a.end - b.start - b.end) / 2 <= SAME_MIDDLE * a.height;
    if (first !== a) {
      if (!sameEdge(a, b) && !centred) return false;
    } else if (b.start - a.start > by && !centred && !small) {
      const words = a.line.words;
      const hanging =
        a.signs.marker &&
        words[1] !== undefined &&
        Math.abs(words[1].xMin - b.line.xMin) <= by;
      if (!hanging && hangs <= indents) return false;
    }
    // Room.
    if (isFull(a, b, a.room)) return true;
    const own = box.get(a)!;
    return (own.running || (small && run.proves)) && isFull(a, b, own.room);
  };

  // A block's lines, and after them those of the blocks that continue it.
  const next = new Map<number, number>();
  const taken = new Set<number>();
  const firstOf = new Map<Line, Line>();
  for (const a of down) {
    const first = firstOf.get(a) ?? firstLine(a);
    const b = a.under;
    if (!isPair(a, b) || taken.has(b.block) || !continues(first, a, b))
      continue;
    next.set(a.block, b.block);
    taken.add(b.block);
    continued.add(b.line);
    firstOf.set(b, first);
  }
  const out: FlowBlock[] = [];
  blocks.forEach((block, i) => {
    if (taken.has(i)) return;
    if (!next.has(i)) return void out.push(block);
    const all = [...block.lines];
    for (let k = next.get(i); k !== undefined; k = next.get(k))
      for (const l of blocks[k]!.lines) all.push(l);
    out.push({ ...block, lines: all });
  });
  return { blocks: out, continued };
}
