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
 *    all their lines.
 *  - PITCH. The distance between the lines that are known to continue is the
 *    text's own. A wider step is a gap between paragraphs.
 *  - SHAPE. After its first line a paragraph has one left edge. A line set in
 *    from it starts a paragraph, unless the text hangs under its first line
 *    (a list's item, a list of sources).
 *
 * What cannot be known: with neither an indent nor a gap, a paragraph whose
 * last line is full is joined to the next one.
 */
import { endedEarly, lineHeight, lineText } from "./page-order";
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
/** So many texts of their own width and size are told apart; a page has few. */
const MAX_TEXTS = 64;
/** Lines looked at for one line's room, and for the one under it. */
const MAX_LOOK = 400;

const STARTS_LOWER = /^["'“‘«(]*\p{Ll}/u;
const HAS_LETTER = /\p{L}/u;
const HAS_LOWER = /\p{Ll}/u;
const ENDS_SENTENCE = /[.!?:।॥。؟]["'”’»)\]]*$/u;
/** Scripts written without spaces: a line can end after any letter. */
const NO_SPACES =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const RTL = /[\p{Script=Arabic}\p{Script=Hebrew}]/u;
/** A list's item, or a clause: "2. The", "(b) a", "• Fast"; "2.1 The". */
const ITEM =
  /^(?:[•◦▪▫‣⁃∙·●○■□*–—-]|[([]?(?:\p{N}{1,3}|\p{L}|[ivx]{1,4})[.)\]])\s+\S/u;
const CLAUSE = /^\p{N}{1,3}(?:\.\p{N}{1,3})+[.)]?\s+\p{Lu}/u;
const MARKER =
  /^(?:[•◦▪▫‣⁃∙·●○■□*–—-]|[([]?(?:\p{N}{1,3}|\p{L}|[ivx]{1,4})[.)\]]|\p{N}{1,3}(?:\.\p{N}{1,3})+[.)]?)$/u;

interface Line {
  line: FlowLine;
  text: string;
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
}

const pitch = (a: Line, b: Line) => b.line.yMin - a.line.yMin;
const alike = (a: Line, b: Line) =>
  Math.max(a.height, b.height) <= SAME_HEIGHT * Math.min(a.height, b.height);
const sameEdge = (a: Line, b: Line) =>
  Math.abs(a.start - b.start) <= SAME_EDGE * a.height;
const samePitch = (a: number, b: number, height: number) =>
  Math.abs(a - b) <= SAME_PITCH * height;
/** Letters that cannot tell a new sentence from the next word. */
const isCaseless = (text: string) =>
  HAS_LETTER.test(text) && !HAS_LOWER.test(text);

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
  const opens =
    MARKER.test(a.line.words[0]!.text) ||
    (over.start < a.start && !sameEdge(over, a));
  return opens ? a : over;
}

function placedLines(blocks: readonly FlowBlock[]): Line[] {
  return blocks.flatMap(({ lines }, block) =>
    lines.map((line, i): Line => {
      const text = lineText(line);
      const rtl = RTL.test(text);
      return {
        line,
        text,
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
  pitches: number[];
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
  for (const top of [...lines].sort((p, q) => p.line.yMin - q.line.yMin)) {
    if (box.has(top)) continue;
    const run = [top];
    for (let l = beneath(top); l; l = beneath(l)) run.push(l);
    let room = -Infinity;
    for (const l of run) room = Math.max(room, l.end);
    let small = 0;
    let full = 0;
    run.slice(1).forEach((b, i) => {
      if (!STARTS_LOWER.test(b.text)) return;
      small += 1;
      if (isFull(run[i]!, b, room)) full += 1;
    });
    const known = { room, running: small > 1 && full === small };
    for (const l of run) box.set(l, known);
  }

  const texts: Evidence[] = [];
  const of = (a: Line): Evidence => {
    const { room, height } = a;
    let e = texts.find(
      (t) =>
        Math.abs(t.room - room) <= height &&
        Math.max(t.height, height) <= SAME_HEIGHT * Math.min(t.height, height),
    );
    if (!e) {
      e = { room, height, full: 0, early: 0, pitches: [] };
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
    if (
      a.end - a.start < MIN_WIDTH * a.height ||
      ITEM.test(b.text) ||
      MARKER.test(b.text)
    )
      continue;
    const caseless = isCaseless(b.text);
    if (!STARTS_LOWER.test(b.text) && !caseless) {
      if (setIn && !isFull(a, b, a.room)) indents += 1;
      continue;
    }
    const full = isFull(a, b, a.room) || isFull(a, b, box.get(a)!.room);
    if (caseless && ENDS_SENTENCE.test(a.text)) continue;
    const e = of(a);
    if (!full) {
      e.early += 1;
      continue;
    }
    e.full += 1;
    e.pitches.push(pitch(a, b));
    if (setIn && !MARKER.test(a.line.words[0]!.text)) hangs += 1;
  }

  const continues = (first: Line, a: Line, b: Line): boolean => {
    const e = of(a);
    if (e.full < FULL_SHARE * (e.full + e.early) || e.full === 0) return false;
    const step = pitch(a, b);
    if (!e.pitches.some((p) => samePitch(p, step, a.height))) return false;
    if (first !== a && !samePitch(pitch(a.over!, a), step, a.height))
      return false;
    const small = STARTS_LOWER.test(b.text);
    if (ITEM.test(b.text) || MARKER.test(b.text)) return false;
    if (
      ENDS_SENTENCE.test(a.text) &&
      (CLAUSE.test(b.text) || !HAS_LETTER.test(b.text))
    )
      return false;
    // Shape.
    const by = SAME_EDGE * a.height;
    const centred =
      Math.abs(a.start + a.end - b.start - b.end) / 2 <= SAME_MIDDLE * a.height;
    if (first !== a) {
      if (!sameEdge(a, b) && !centred) return false;
    } else if (b.start - a.start > by && !centred && !small) {
      const words = a.line.words;
      const hanging =
        MARKER.test(words[0]!.text) &&
        words[1] !== undefined &&
        Math.abs(words[1].xMin - b.line.xMin) <= by;
      if (!hanging && hangs <= indents) return false;
    }
    // Room.
    if (a.end - a.start < MIN_WIDTH * a.height) return false;
    if (isFull(a, b, a.room)) return true;
    const own = box.get(a)!;
    return (small || own.running) && isFull(a, b, own.room);
  };

  // A block's lines, and after them those of the blocks that continue it.
  const next = new Map<number, number>();
  const taken = new Set<number>();
  const firstOf = new Map<Line, Line>();
  for (const a of [...lines].sort((p, q) => p.line.yMin - q.line.yMin)) {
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
