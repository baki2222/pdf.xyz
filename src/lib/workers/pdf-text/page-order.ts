/**
 * In which order the blocks of a page are read, and which of them stand on one
 * line with the next: a clause's number, a form's label (2026-12-26).
 *
 * Until then a page was cut at every strip of white that ran down it, left side
 * first, and only then across. On a contract that strip is the one between the
 * clause numbers and the clauses: "1.1 2.1 3.1" came first, then the title,
 * then the clauses without their numbers. And where one line crossed the
 * strip, the page was cut at every white band instead, so two columns came out
 * in slices, the headings of both before the text of either.
 *
 * Each rule rests on something measured, and without it a page is read as it
 * was before (down a strip of white, else band by band, else poppler's order):
 *
 *  - LABELS. The left side of a strip are labels when its blocks share an
 *    EDGE, each is at most {@link LABEL_LINES} lines and starts on the BASELINE
 *    of a paragraph's first line on the right, or beside nothing at all, and
 *    the side is one line a block or half as WIDE as the right one. Then label,
 *    paragraph, label, paragraph, and a label is joined to its paragraph
 *    ({@link OrderedBlock.beside}).
 *  - ABOVE AND BELOW COLUMNS. A short block that is alone at the top, above
 *    ALL the columns, is read before them when its LETTERS are well taller
 *    than those of the column under it, or it does not start at that column's
 *    left edge. A number, or a line on the middle of the page, alone under
 *    all of them is read after them.
 *  - A TABLE with rows on both sides of a strip crosses it, as a title does:
 *    the page is cut across, so what is left and right above the table stays
 *    above it.
 *  - ONE COLUMN TO ITS END. Bands one under the other are one region of
 *    columns while no block of theirs CROSSES the strip and each starts at its
 *    column's left edge, or on its middle. The region is read column by
 *    column only when two of its columns hold a block of {@link COLUMN_LINES}
 *    lines and one of them running text ({@link isRunningText}), and no line
 *    of a table; anything else (an invoice's halves, a grid of short entries)
 *    is read band by band, as before.
 */
import type { FlowBlock, FlowLine } from "./parse";

export const lineText = (line: FlowLine) =>
  line.words.map((w) => w.text).join(" ");
export const lineWidth = (line: FlowLine) => line.xMax - line.xMin;
export const lineHeight = (line: FlowLine) =>
  Math.max(1, line.yMax - line.yMin);

/** A label of more lines is a column of its own. */
const LABEL_LINES = 3;
/** Labels of several lines are at most this share of the text's width. */
const LABEL_WIDTH = 0.5;
/** Side by side, two lines of more words than this are two columns' text. */
const LABEL_WORDS = 5;
/** A title or a line at the foot has no more lines than this. */
const APART_LINES = 3;
/** A title, who wrote it and when: more bands than this are a column's. */
const MAX_TITLES = 6;
/** Letters this much taller than the text's are a title's. */
const TITLE_HEIGHT = 1.3;
/** Two edges this close, in line heights, are one edge. */
const SAME_EDGE_EMS = 0.5;
/** How far a column's bands may be set in from its edge: a list's bullets. */
const SET_IN_EMS = 2;
/** A column has a block of this many lines; a header's half does not. */
const COLUMN_LINES = 4;
/** More strips of white than this side by side are a table's. */
const MAX_COLUMNS = 8;
/** White kept free between a column's text and the next one, line heights. */
const GUTTER_EMS = 2;
/** A page cut into itself deeper than this keeps poppler's order. */
const MAX_DEPTH = 64;

const ENDS_SENTENCE = /[.!?:]["'”’»)\]]*$/u;
const STARTS_LOWER = /^\p{Ll}/u;
const NUMBER = /^\p{N}{1,4}$/u;

/**
 * Would the first word of `next` have fitted after `line`, in lines that may
 * run to `measure` points wide? Then the line did not wrap: it ended.
 */
export function endedEarly(
  line: FlowLine,
  next: FlowLine,
  measure: number,
): boolean {
  const word = next.words[0];
  if (!word) return false;
  return (
    lineWidth(line) + 0.25 * lineHeight(line) + (word.xMax - word.xMin) <=
    measure
  );
}

/**
 * Running text: three lines or more, of three words or more on average, and
 * at most one line in four that ended before the block's own right edge.
 */
export function isRunningText(lines: readonly FlowLine[]): boolean {
  if (lines.length < 3) return false;
  let words = 0;
  let widest = 0;
  for (const l of lines) {
    words += l.words.length;
    widest = Math.max(widest, lineWidth(l));
  }
  if (words < 3 * lines.length) return false;
  let ended = 0;
  for (let i = 1; i < lines.length; i++)
    if (endedEarly(lines[i - 1]!, lines[i]!, widest)) ended += 1;
  return ended * 4 <= lines.length - 1;
}

export interface OrderedBlock {
  block: FlowBlock;
  /** poppler's position for this block: the order of last resort. */
  index: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  /** Where the white before the next column starts; Infinity without one. */
  limit: number;
  /** The next block in the order starts on this one's line: it is its label. */
  beside: boolean;
}

/** What a page's blocks are ordered with. */
interface Page {
  /** The table a line is read in, whatever the order; undefined for none. */
  tableOf: (line: FlowLine) => unknown;
  /** Does line `i` of a block start a paragraph? */
  startsParagraph: (lines: readonly FlowLine[], i: number) => boolean;
}

export function placedBlock(block: FlowBlock, index: number): OrderedBlock {
  let xMin = Infinity;
  let yMin = Infinity;
  let xMax = -Infinity;
  let yMax = -Infinity;
  for (const l of block.lines) {
    if (l.xMin < xMin) xMin = l.xMin;
    if (l.yMin < yMin) yMin = l.yMin;
    if (l.xMax > xMax) xMax = l.xMax;
    if (l.yMax > yMax) yMax = l.yMax;
  }
  const limit = Infinity;
  return { block, index, xMin, xMax, yMin, yMax, limit, beside: false };
}

/** Blocks with no white between them along one axis, and their extent on it. */
interface Group {
  lo: number;
  hi: number;
  blocks: OrderedBlock[];
}

/**
 * Split `blocks` wherever nothing spans the white between two of them along
 * one axis, in order along it.
 */
function cut(
  blocks: readonly OrderedBlock[],
  from: "xMin" | "yMin",
  to: "xMax" | "yMax",
): Group[] {
  const sorted = [...blocks].sort((a, b) => a[from] - b[from]);
  const groups: Group[] = [];
  for (const block of sorted) {
    const last = groups[groups.length - 1];
    if (last && block[from] < last.hi) {
      last.blocks.push(block);
      last.hi = Math.max(last.hi, block[to]);
    } else groups.push({ lo: block[from], hi: block[to], blocks: [block] });
  }
  return groups;
}

const strips = (blocks: readonly OrderedBlock[]) => cut(blocks, "xMin", "xMax");
const bandsOf = (blocks: readonly OrderedBlock[]) =>
  cut(blocks, "yMin", "yMax");

const first = (b: OrderedBlock) => b.block.lines[0]!;
const centre = (l: FlowLine) => (l.yMin + l.yMax) / 2;
/**
 * On one baseline, as `flow`'s bands are, and in letters of one kind: a stamp
 * turned up the margin is a line as high as it is long.
 */
export function isLevel(a: FlowLine, b: FlowLine): boolean {
  const small = Math.min(lineHeight(a), lineHeight(b));
  return (
    Math.abs(centre(a) - centre(b)) <= 0.5 * small &&
    Math.max(lineHeight(a), lineHeight(b)) <= 2 * small
  );
}

/** Every line of a label but its last was full: it wrapped, it is no list. */
function isWrapped(b: OrderedBlock): boolean {
  const { lines } = b.block;
  const widest = b.xMax - b.xMin;
  return lines.every(
    (l, i) => i === 0 || !endedEarly(lines[i - 1]!, l, widest),
  );
}

interface LabelRow {
  label: OrderedBlock;
  /** The text on the label's line, first, and what follows down to the next. */
  text: OrderedBlock[];
}

/** The page's rows when `left` are the labels of `right`, or null. */
function labelRows(
  left: readonly OrderedBlock[],
  right: readonly OrderedBlock[],
  page: Page,
): { before: OrderedBlock[]; rows: LabelRow[] } | null {
  let lines = 1;
  const wide = [Infinity, -Infinity, Infinity, -Infinity];
  for (const b of left) {
    if (b.block.lines.length > LABEL_LINES || !isWrapped(b)) return null;
    lines = Math.max(lines, b.block.lines.length);
    wide[0] = Math.min(wide[0]!, b.xMin);
    wide[1] = Math.max(wide[1]!, b.xMax);
  }
  for (const b of right) {
    wide[2] = Math.min(wide[2]!, b.xMin);
    wide[3] = Math.max(wide[3]!, b.xMax);
  }
  const narrow = wide[1]! - wide[0]! <= LABEL_WIDTH * (wide[3]! - wide[2]!);
  if (lines > 1 && !narrow) return null;
  // One under the other, not scattered over a drawing.
  const by = SAME_EDGE_EMS * lineHeight(first(left[0]!));
  if (
    left.some((b) => b.xMin - wide[0]! > by) &&
    left.some((b) => wide[1]! - b.xMax > by)
  )
    return null;
  const labels = [...left].sort((a, b) => a.yMin - b.yMin);
  // Every line on the right, down the page, with the block it is in.
  const all = right
    .flatMap((b) => b.block.lines.map((line, i) => ({ b, i, line })))
    .sort(
      (a, b) => centre(a.line) - centre(b.line) || a.line.xMin - b.line.xMin,
    );
  /** Where each block is cut: a label stands beside a later paragraph of it. */
  const cuts = new Map<OrderedBlock, number[]>();
  const starts: (FlowLine | null)[] = [];
  let k = 0;
  let paired = 0;
  for (const label of labels) {
    const own = first(label);
    while (k < all.length && centre(all[k]!.line) < centre(own)) {
      if (isLevel(all[k]!.line, own)) break;
      k += 1;
    }
    const at = all[k];
    if (at && isLevel(at.line, own)) {
      if (
        !narrow &&
        Math.min(own.words.length, at.line.words.length) > LABEL_WORDS
      )
        return null;
      if (at.i > 0) {
        const { lines: ls } = at.b.block;
        const starting =
          page.startsParagraph(ls, at.i) ||
          (ENDS_SENTENCE.test(lineText(ls[at.i - 1]!)) &&
            !STARTS_LOWER.test(lineText(at.line)));
        if (!starting) return null;
        const known = cuts.get(at.b);
        if (known) known.push(at.i);
        else cuts.set(at.b, [at.i]);
      }
      starts.push(at.line);
      paired += 1;
      continue;
    }
    // An answer left open: white beside all of the label.
    const before = all[k - 1]?.line;
    if (
      (before && before.yMax > label.yMin + 1) ||
      (at && at.line.yMin < label.yMax - 1)
    )
      return null;
    starts.push(null);
  }
  if (paired === 0 || paired * 2 < labels.length) return null;
  const atoms = right.flatMap((b) => {
    const at = cuts.get(b);
    if (!at) return [b];
    const edges = [0, ...at, b.block.lines.length];
    return edges.slice(1).flatMap((to, i) => {
      const part = b.block.lines.slice(edges[i]!, to);
      if (part.length === 0) return [];
      return [
        {
          ...placedBlock({ ...b.block, lines: part }, b.index),
          limit: b.limit,
        },
      ];
    });
  });
  atoms.sort((a, b) => centre(first(a)) - centre(first(b)));
  const before: OrderedBlock[] = [];
  const rows: LabelRow[] = labels.map((label) => ({ label, text: [] }));
  let row = -1;
  for (const atom of atoms) {
    while (
      row + 1 < rows.length &&
      (centre(first(atom)) >= centre(first(labels[row + 1]!)) ||
        isLevel(first(atom), first(labels[row + 1]!)))
    )
      row += 1;
    // Text that runs on beside the next label is not this one's.
    const next = rows[row + 1]?.label;
    if (row >= 0 && next && atom.yMax > centre(first(next))) return null;
    (row < 0 ? before : rows[row]!.text).push(atom);
  }
  rows.forEach((r, i) => {
    r.label.beside = starts[i] !== null;
  });
  return { before, rows };
}

const middle = (b: { lo: number; hi: number }) => (b.lo + b.hi) / 2;

/** The usual height of these blocks' lines. */
function usualHeight(blocks: readonly OrderedBlock[]): number {
  const all = blocks.flatMap((b) => b.block.lines.map(lineHeight));
  all.sort((a, b) => a - b);
  return all[Math.floor((all.length - 1) / 2)] ?? 1;
}

/** How many bands at the top, and at the foot, belong to no column. */
function apart(
  columns: readonly Group[],
  bands: readonly Group[],
): { top: number; foot: number } {
  const columnOf = new Map<OrderedBlock, number>();
  columns.forEach((c, i) => c.blocks.forEach((b) => columnOf.set(b, i)));
  const seen = new Set<number>();
  /** The one column a band is in, or -1. */
  const only = (band: Group): number => {
    const c = columnOf.get(band.blocks[0]!)!;
    return band.blocks.every(
      (b) => columnOf.get(b) === c && b.block.lines.length <= APART_LINES,
    )
      ? c
      : -1;
  };
  let top = 0;
  for (let i = 0; i < Math.min(bands.length - 1, MAX_TITLES); i++) {
    const c = only(bands[i]!);
    if (c < 0) break;
    // Under it, in its column: what it would be the heading of.
    const under = columns[c]!.blocks.filter((b) => b.yMin >= bands[i]!.hi);
    if (under.length === 0) break;
    const usual = usualHeight(under);
    const left = under.reduce((x, b) => Math.min(x, b.xMin), Infinity);
    const title = bands[i]!.blocks.every(
      (b) =>
        lineHeight(first(b)) >= TITLE_HEIGHT * usual ||
        Math.abs(b.xMin - left) > SAME_EDGE_EMS * usual,
    );
    if (!title) break;
    seen.add(c);
    top = i + 1;
  }
  // In the first column it is read first wherever it is counted.
  if ([...seen].every((c) => c === 0)) top = 0;
  let foot = 0;
  const whole = { lo: columns[0]!.lo, hi: columns[columns.length - 1]!.hi };
  for (let i = bands.length - 1; i > top; i--) {
    const c = only(bands[i]!);
    if (c < 0 || c === columns.length - 1) break;
    const b = bands[i]!.blocks[0]!;
    if (bands[i]!.blocks.length > 1 || b.block.lines.length > 1) break;
    const height = lineHeight(first(b));
    const central =
      Math.abs((b.xMin + b.xMax) / 2 - middle(whole)) <= SAME_EDGE_EMS * height;
    if (!central && !NUMBER.test(lineText(first(b)))) break;
    foot += 1;
  }
  return { top, foot };
}

/** A region of columns as its bands are gathered. */
interface Region {
  bands: Group[];
  columns: { lo: number; hi: number }[];
  /** The bands up to the last one that holds two columns. */
  shared: number;
}

/** `band` joined to the region, or null when it is not of its columns. */
function joined(region: Region, band: Group, page: Page): Region | null {
  const own = strips(band.blocks);
  if (own.length > MAX_COLUMNS || region.columns.length > MAX_COLUMNS)
    return null;
  if (band.blocks.some((b) => b.block.lines.some(page.tableOf))) return null;
  const height = lineHeight(first(band.blocks[0]!));
  const columns = region.columns.map((c) => ({ ...c }));
  const taken = new Set<number>();
  const added: { lo: number; hi: number }[] = [];
  for (const { lo, hi } of own) {
    const over = columns.flatMap((c, i) =>
      region.columns[i]!.lo < hi && lo < region.columns[i]!.hi ? [i] : [],
    );
    if (over.length === 0) {
      added.push({ lo, hi });
      continue;
    }
    const i = over[0]!;
    // Two of the band's in one column.
    if (taken.has(i)) return null;
    taken.add(i);
    const c = columns[i]!;
    const aligned =
      Math.abs(lo - c.lo) <= SET_IN_EMS * height ||
      Math.abs(middle({ lo, hi }) - middle(c)) <= height;
    if (!aligned) return null;
    c.lo = Math.min(c.lo, lo);
    c.hi = Math.max(c.hi, hi);
  }
  // What stands beside the first column makes the region one of columns.
  if (added.length > 0 && columns.length > 1) return null;
  columns.push(...added);
  columns.sort((a, b) => a.lo - b.lo);
  // Something of the band crosses from one column to the next.
  if (columns.some((c, i) => i > 0 && c.lo < columns[i - 1]!.hi)) return null;
  // In place: a copy a band would be the square of a page's bands.
  const { bands } = region;
  bands.push(band);
  return {
    bands,
    columns,
    shared: own.length > 1 ? bands.length : region.shared,
  };
}

/**
 * Are these columns of text: two of some length, one of them running? A
 * column whose lines poppler gave one by one is taken as they stand.
 */
function isColumnsOfText(region: Region): boolean {
  if (region.columns.length < 2 || region.bands.length < 2) return false;
  const long = new Set<number>();
  const stacks = region.columns.map((): FlowLine[] => []);
  let running = false;
  for (const { block, xMin } of blocksOf(region.bands)) {
    const c = region.columns.findIndex(({ hi }) => xMin < hi);
    for (const l of block.lines) stacks[c]!.push(l);
    if (block.lines.length < COLUMN_LINES) continue;
    long.add(c);
    running ||= isRunningText(block.lines);
  }
  stacks.forEach((lines, c) => {
    if (lines.length < COLUMN_LINES || !isRunningText(lines)) return;
    long.add(c);
    running = true;
  });
  return running && long.size >= 2;
}

/**
 * Two short lines side by side with text of several lines under each: the
 * headings of what is under them, not a label and its text.
 */
function areHeadings(band: Group, next: Group | undefined): boolean {
  if (!next || band.blocks.length !== 2 || next.blocks.length !== 2)
    return false;
  if (band.blocks.some((b) => b.block.lines.length > 1)) return false;
  const [a, b] = strips(next.blocks);
  return (
    b !== undefined &&
    next.blocks.every((n) => n.block.lines.length > 1) &&
    [a!, b].every((under) =>
      band.blocks.some((h) => h.xMin < under.hi && under.lo < h.xMax),
    )
  );
}

const blocksOf = (groups: readonly Group[]) => groups.flatMap((g) => g.blocks);

/** The bands of a page no strip of white runs down, in regions. */
function regions(bands: readonly Group[], page: Page): Group[][] {
  const out: Group[][] = [];
  const start = (band: Group): Region => {
    const own = strips(band.blocks);
    return {
      bands: [band],
      columns: own.map(({ lo, hi }) => ({ lo, hi })),
      shared: own.length > 1 ? 1 : 0,
    };
  };
  const close = (region: Region) => {
    // Under the columns, one block a band: the longer column's rest when it is
    // running text, else what follows the columns.
    let end = region.shared;
    for (let i = region.bands.length; i > region.shared; i--) {
      const blocks = region.bands[i - 1]!.blocks;
      const last = region.columns[region.columns.length - 1]!;
      if (
        blocks.every((b) => b.xMin >= last.lo || isRunningText(b.block.lines))
      ) {
        end = i;
        break;
      }
    }
    const kept = { ...region, bands: region.bands.slice(0, end) };
    if (isColumnsOfText(kept)) {
      out.push(kept.bands);
      for (const band of region.bands.slice(end)) out.push([band]);
    } else for (const band of region.bands) out.push([band]);
  };
  let region: Region | null = null;
  for (const band of bands) {
    const next: Region | null = region && joined(region, band, page);
    if (next) {
      region = next;
      continue;
    }
    if (region) close(region);
    region = start(band);
    if (band.blocks.some((b) => b.block.lines.some(page.tableOf))) {
      out.push([band]);
      region = null;
    }
  }
  if (region) close(region);
  return out;
}

/** Does a table have rows on both sides of a strip? Then it crosses it. */
function isCrossedByTable(columns: readonly Group[], page: Page): boolean {
  const seen = new Map<unknown, number>();
  return columns.some(({ blocks }, i) =>
    blocks.some((b) =>
      b.block.lines.some((l) => {
        const table = page.tableOf(l);
        if (table === undefined) return false;
        if (!seen.has(table)) seen.set(table, i);
        return seen.get(table) !== i;
      }),
    ),
  );
}

function order(
  blocks: readonly OrderedBlock[],
  page: Page,
  depth: number,
  /** May its left side be labels? Not that of two headings. */
  labels = true,
): OrderedBlock[] {
  if (blocks.length <= 1) return [...blocks];
  const popplers = () => [...blocks].sort((a, b) => a.index - b.index);
  if (depth > MAX_DEPTH) return popplers();
  const within = (part: readonly OrderedBlock[]) =>
    order(part, page, depth + 1);
  const bandByBand = (bands: readonly Group[]) => {
    let at = 0;
    return regions(bands, page).flatMap((r) => {
      at += r.length;
      const next = bands[at];
      const heads = r.length === 1 && areHeadings(r[0]!, next);
      return order(blocksOf(r), page, depth + 1, !heads);
    });
  };
  const columns = strips(blocks);
  if (columns.length > 1) {
    const rest = columns.slice(1).flatMap((c) => c.blocks);
    const labelled = labels && labelRows(columns[0]!.blocks, rest, page);
    if (labelled) {
      const out = within(labelled.before);
      for (const { label, text } of labelled.rows) {
        const read = within(text);
        // Its line must be what comes next, or the label stands alone.
        const next = read[0];
        label.beside &&=
          next !== undefined && isLevel(first(label), first(next));
        out.push(label);
        for (const b of read) out.push(b);
      }
      return out;
    }
    const bands = bandsOf(blocks);
    if (bands.length > 1 && isCrossedByTable(columns, page))
      return bandByBand(bands);
    const { top, foot } = apart(columns, bands);
    if (top + foot > 0)
      return [
        ...bands.slice(0, top).flatMap((b) => within(b.blocks)),
        ...within(blocksOf(bands.slice(top, bands.length - foot))),
        ...bands.slice(bands.length - foot).flatMap((b) => within(b.blocks)),
      ];
    columns.forEach((c, i) => {
      const next = columns[i + 1];
      if (!next) return;
      for (const b of c.blocks)
        b.limit = Math.min(
          b.limit,
          next.lo - GUTTER_EMS * lineHeight(first(b)),
        );
    });
    return columns.flatMap((c) => within(c.blocks));
  }
  const bands = bandsOf(blocks);
  return bands.length > 1 ? bandByBand(bands) : popplers();
}

/** The page's blocks in reading order. A label may cut a block in two. */
export function orderBlocks(
  blocks: readonly FlowBlock[],
  page: Page,
): OrderedBlock[] {
  return order(
    blocks.filter((b) => b.lines.length > 0).map(placedBlock),
    page,
    0,
  );
}
