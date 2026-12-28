/**
 * What a form field is called in a list a person reads (finding forms-3,
 * 2026-12-28): the words the form's author gave it (`/TU`, the field's
 * tooltip), else the words printed beside its box on the page, else the last
 * part of the name stored in the file. Pure: positions in, words out.
 *
 * A wrong label is worse than none, because a person then types into the
 * wrong box. So a printed label is taken only when it is near, on the side
 * labels are printed on, and nearer to this box than to any other; anything
 * else leaves the name.
 */

/** One run of upright text, in points from the page's bottom-left. */
export interface PrintedText {
  str: string;
  x: number;
  /** The baseline. */
  y: number;
  width: number;
  size: number;
}

/** One box on a page, in the same points. */
export interface LabelBox {
  name: string;
  kind: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How far to the left of a text box its label may end. */
const LEFT_MAX = 120;
/** How far from a tick box its label may be. */
const TICK_MAX = 24;
/** How far over the top of a box the baseline of its label may be. */
const ABOVE_MAX = 14;
/** How far the left edge of a label above may be from the box's own. */
const ABOVE_SHIFT = 15;
/** Words this close behind a text box may be its unit ("kg"), not a label. */
const UNIT_MAX = 8;
/** How much of its size a letter stands over its baseline. */
const CAP = 0.7;
/** A label longer than this is cut at a word. */
const LABEL_MAX = 120;

/** The words of a label: one line of spaces, no colon or star at its end. */
function clean(str: string): string | null {
  const s = str
    .replace(/\s+/g, " ")
    .replace(/[_.\u2026]{3,}/g, " ")
    .trim()
    .replace(/[\s:*]+$/, "")
    .trim();
  if (!/\p{L}/u.test(s)) return null;
  if (s.length <= LABEL_MAX) return s;
  return `${s.slice(0, LABEL_MAX).replace(/\s+\S*$/, "")}\u2026`;
}

/** Runs of text on one line with no more than a space between them, joined. */
export function joinRuns(items: readonly PrintedText[]): PrintedText[] {
  const out: PrintedText[] = [];
  const sorted = items
    .filter((t) => t.str.trim() !== "")
    .sort((a, b) => b.y - a.y || a.x - b.x);
  // One pass per line: a run belongs to the line of the run before it when
  // their baselines agree.
  const lines: PrintedText[][] = [];
  for (const t of sorted) {
    const line = lines.at(-1);
    if (line && Math.abs(line[0]!.y - t.y) <= 0.2 * t.size) line.push(t);
    else lines.push([t]);
  }
  for (const line of lines) {
    line.sort((a, b) => a.x - b.x);
    let last: PrintedText | null = null;
    for (const t of line) {
      const gap = last ? t.x - (last.x + last.width) : Infinity;
      if (last && gap <= 0.6 * t.size) {
        last.str += (gap > 0.15 * t.size ? " " : "") + t.str;
        last.width = Math.max(last.width, t.x + t.width - last.x);
      } else {
        last = { ...t };
        out.push(last);
      }
    }
  }
  return out;
}

interface Match {
  box: number;
  text: number;
  gap: number;
  rank: number;
  label: string;
}

/** What a box under the words gives away to one on their line, in points. */
const UNDER = 10;

const match = (
  box: number,
  text: number,
  gap: number,
  label: string,
  behind = 0,
): Match => {
  const g = Math.max(gap, 0);
  return { box, text, gap: g, rank: g + behind, label };
};

/** The label printed beside each box of one page, where there is one. */
export function labelsNear(
  boxes: readonly LabelBox[],
  items: readonly PrintedText[],
): Record<string, string> {
  const texts = joinRuns(items);
  const matches: Match[] = [];
  boxes.forEach((b, bi) => {
    const right = b.x + b.width;
    const top = b.y + b.height;
    let left: Match | null = null;
    let after: Match | null = null;
    let above: Match | null = null;
    texts.forEach((t, ti) => {
      const label = clean(t.str);
      if (!label) return;
      const middle = t.y + 0.35 * t.size;
      const end = t.x + t.width;
      if (middle >= b.y - 2 && middle <= top + 2) {
        const before = b.x - end;
        const past = t.x - right;
        // Nothing between the words and the box: no other box stands there.
        const clear = (from: number, to: number) =>
          !boxes.some(
            (o) =>
              o !== b &&
              o.x < to - 1 &&
              o.x + o.width > from + 1 &&
              middle >= o.y - 2 &&
              middle <= o.y + o.height + 2,
          );
        // Close behind another text box, and far from this one: that box's
        // unit. A colon says the words are for what follows them.
        const unit = () =>
          b.kind !== "checkbox" &&
          !/:\s*$/.test(t.str) &&
          boxes.some((o) => {
            const behind = t.x - (o.x + o.width);
            return (
              o !== b &&
              o.kind !== "checkbox" &&
              behind >= -2 &&
              behind <= UNIT_MAX &&
              behind * 2 <= before &&
              middle >= o.y - 2 &&
              middle <= o.y + o.height + 2
            );
          });
        if (
          before >= -2 &&
          before < (left?.gap ?? Infinity) &&
          clear(end, b.x) &&
          !unit()
        )
          left = match(bi, ti, before, label);
        if (past >= -2 && past < (after?.gap ?? Infinity) && clear(right, t.x))
          after = match(bi, ti, past, label);
      } else if (
        t.y >= top - 3 &&
        t.y - top <= ABOVE_MAX &&
        Math.abs(t.x - b.x) <= ABOVE_SHIFT &&
        t.y - top < (above?.gap ?? Infinity)
      )
        above = withLinesAbove(
          texts,
          match(bi, ti, t.y - top, label, UNDER),
          b,
          boxes,
        );
    });
    const found = pick(b, left, after, above);
    if (found) matches.push(found);
  });
  // One label, one box: the nearest keeps it, and a box on the words' own
  // line is nearer than one under them.
  matches.sort((a, b) => a.rank - b.rank);
  const taken = new Set<number>();
  const out: Record<string, string> = {};
  for (const m of matches) {
    if (taken.has(m.text)) continue;
    taken.add(m.text);
    out[boxes[m.box]!.name] ??= m.label;
  }
  return out;
}

/** The one of the three candidates that is this box's label, if it is clear. */
function pick(
  b: LabelBox,
  left: Match | null,
  after: Match | null,
  above: Match | null,
): Match | null {
  if (b.kind === "checkbox") {
    const l = left && left.gap <= TICK_MAX ? left : null;
    const r = after && after.gap <= TICK_MAX ? after : null;
    if (!l || !r) return r ?? l;
    // Words on both sides: the box belongs to the side that is clearly nearer.
    if (r.gap * 2 <= l.gap) return r;
    if (l.gap * 2 <= r.gap) return l;
    return null;
  }
  const l = left && left.gap <= LEFT_MAX ? left : null;
  if (!l || !above) return l ?? above;
  return l.gap <= TICK_MAX ? l : above;
}

/**
 * A label of up to three lines over its box, read from its first line; null
 * when it is the caption of a box over it. Many official forms print the
 * words under the line, and each row was then called what the line before it
 * is for (attacker finding, 2026-12-28).
 */
function withLinesAbove(
  texts: readonly PrintedText[],
  match: Match,
  b: LabelBox,
  boxes: readonly LabelBox[],
): Match | null {
  let at = texts[match.text]!;
  const lines = [at.str];
  while (lines.length < 3) {
    const next = texts.find(
      (t) =>
        t.y > at.y + 0.5 * at.size &&
        t.y - at.y <= 1.35 * at.size &&
        Math.abs(t.x - at.x) <= 2 &&
        Math.abs(t.size - at.size) <= 0.5 &&
        t.x < b.x + b.width,
    );
    if (!next) break;
    lines.unshift(next.str);
    at = next;
  }
  const head = at.y + CAP * at.size;
  const caption = boxes.some(
    (o) =>
      o !== b &&
      o.y >= head - 3 &&
      o.y - head < match.gap &&
      at.x >= o.x - ABOVE_SHIFT &&
      at.x < o.x + o.width,
  );
  if (caption) return null;
  return { ...match, label: clean(lines.join(" ")) ?? match.label };
}

/** The last part of a stored name: "top[0].Page1[0].f1_01[0]" is "f1_01". */
export function lastPart(name: string): string {
  const last = name.slice(name.lastIndexOf(".") + 1).replace(/\[\d+\]$/, "");
  return last.trim() || name;
}

/** What each field's row is called. No two rows are called the same. */
export function rowLabels(
  fields: readonly { name: string; label?: string }[],
  printed: Readonly<Record<string, string>>,
): Record<string, string> {
  const base = fields.map((f) => f.label ?? printed[f.name] ?? null);
  const named = fields.map((f, i) => base[i] ?? lastPart(f.name));
  const count = (list: readonly string[]) => {
    const n = new Map<string, number>();
    for (const s of list) n.set(s, (n.get(s) ?? 0) + 1);
    return n;
  };
  const first = count(named);
  const second = fields.map((f, i) => {
    if (first.get(named[i]!) === 1) return named[i]!;
    return base[i] === null ? f.name : `${base[i]} (${lastPart(f.name)})`;
  });
  const again = count(second);
  return Object.fromEntries(
    fields.map((f, i) => [
      f.name,
      again.get(second[i]!) === 1
        ? second[i]!
        : base[i] === null
          ? f.name
          : `${base[i]} (${f.name})`,
    ]),
  );
}
