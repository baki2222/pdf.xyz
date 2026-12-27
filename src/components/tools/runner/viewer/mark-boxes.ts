/**
 * What is drawn for the marks of a page (2026-12-28): one box round each run
 * of marked words on a line, and one ring round what the reader is at.
 *
 * Until then each mark drew itself. Many programs place each letter by itself,
 * so each letter was a mark with a ring 3 px thick, and the changed line of
 * Compare PDF was a blue block over its own words. The marks are still in the
 * text layer, where a move scrolls to them and a search counts them, and they
 * draw nothing.
 *
 * The boxes lie on the page's picture and only darken it (`multiply`, in
 * `text-layer-css.ts`), so black ink under one stays black.
 */

/** One mark as it stands on its page, in px. */
export interface MarkRect {
  /** Which match it is of. */
  match: number;
  /** Is that the match the reader is at? */
  on: boolean;
  /** Compare PDF's kinds; a search has none. */
  kind: string | undefined;
  text: string;
  /** How far its text is turned, clockwise, in degrees. */
  angle: number;
  /** The upright box round it, however it is turned. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** The height of its line of text, when it is turned by no quarter. */
  line?: number;
}

/**
 * A box to draw. `width` is along its text and `height` across it, round the
 * box's own middle, and then it is turned by `angle`.
 */
export interface MarkBox {
  kind: string | undefined;
  on: boolean;
  angle: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** The height of its lowest line of text. */
  line: number;
}

/** A mark or a run in the frame of its own text: `u` along it, `v` across. */
interface Flat {
  match: number;
  on: boolean;
  kind: string | undefined;
  blank: boolean;
  angle: number;
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  line: number;
}

/** Marks this far apart, in heights of their line, are still one run. */
const RUN_GAP = 1.5;
/**
 * How far from its words a ring reaches, in px: a quarter of their height, 1.5
 * to 3, and 1 of space (its drawing is in `text-layer-css.ts` and
 * `compare-viewer.tsx`). On a phone, where a page's letters are 5 px high, a
 * ring of 3 px lay over the line above.
 */
const ringReach = (line: number) => Math.min(3, Math.max(1.5, line / 4)) + 1;

const turned = (angle: number) => {
  const t = (angle * Math.PI) / 180;
  return [Math.cos(t), Math.sin(t)] as const;
};

/** The mark along its own text. Its middle is the middle of its upright box. */
function flat(m: MarkRect): Flat {
  const [cos, sin] = turned(m.angle);
  const [c, s] = [Math.abs(cos), Math.abs(sin)];
  let [along, across] = c >= s ? [m.width, m.height] : [m.height, m.width];
  if (Math.min(c, s) > 0.01) {
    across = Math.min(m.line ?? across, across);
    along = c >= s ? (m.width - across * s) / c : (m.height - across * c) / s;
  }
  const x = m.x + m.width / 2;
  const y = m.y + m.height / 2;
  const u = x * cos + y * sin;
  const v = y * cos - x * sin;
  return {
    match: m.match,
    on: m.on,
    kind: m.kind,
    blank: m.text.trim() === "",
    angle: m.angle,
    u0: u - Math.max(0, along) / 2,
    u1: u + Math.max(0, along) / 2,
    v0: v - across / 2,
    v1: v + across / 2,
    line: across,
  };
}

function box(f: Flat): MarkBox {
  const [cos, sin] = turned(f.angle);
  const u = (f.u0 + f.u1) / 2;
  const v = (f.v0 + f.v1) / 2;
  const width = f.u1 - f.u0;
  const height = f.v1 - f.v0;
  return {
    kind: f.kind,
    on: f.on,
    angle: f.angle,
    x: u * cos - v * sin - width / 2,
    y: u * sin + v * cos - height / 2,
    width,
    height,
    line: f.line,
  };
}

const over = (a: Flat, b: Flat): Flat => ({
  ...a,
  blank: a.blank && b.blank,
  u0: Math.min(a.u0, b.u0),
  u1: Math.max(a.u1, b.u1),
  v0: Math.min(a.v0, b.v0),
  v1: Math.max(a.v1, b.v1),
  line: Math.min(a.line, b.line),
});

/** The marks of one match that stand on one line, each line from its start. */
function linesOf(marks: Flat[]): Flat[][] {
  const out: Flat[][] = [];
  const middle = (f: Flat) => (f.v0 + f.v1) / 2;
  for (const f of [...marks].sort((a, b) => middle(a) - middle(b))) {
    const line = out.at(-1);
    const first = line?.[0];
    const near =
      first !== undefined &&
      middle(f) - middle(first) <
        Math.min(f.v1 - f.v0, first.v1 - first.v0) / 2;
    if (near) line!.push(f);
    else out.push([f]);
  }
  return out.map((line) => line.sort((a, b) => a.u0 - b.u0));
}

/** Neighbours of one line as one, where `same` says so and no gap is wide. */
function runsOf(line: readonly Flat[], same: (a: Flat, b: Flat) => boolean) {
  const out: Flat[] = [];
  for (const f of line) {
    const last = out.at(-1);
    if (
      last &&
      same(last, f) &&
      f.u0 - last.u1 <= RUN_GAP * Math.max(f.v1 - f.v0, last.v1 - last.v0)
    )
      out[out.length - 1] = over(last, f);
    else out.push(f);
  }
  return out;
}

/** A space between two changed words is of their run, not of the rest. */
function withSpaces(line: readonly Flat[]): Flat[] {
  const after: (string | undefined)[] = [];
  let kind: string | undefined;
  for (let i = line.length - 1; i >= 0; i -= 1) {
    after[i] = kind;
    if (!line[i]!.blank) kind = line[i]!.kind;
  }
  let before: string | undefined;
  return line.map((f, i) => {
    if (!f.blank) before = f.kind;
    else if (f.kind === "line" && before && before === after[i])
      return { ...f, kind: before };
    return f;
  });
}

/** Rings that would touch are one, until none does. */
function apart(rings: readonly Flat[]): Flat[] {
  let left = [...rings];
  for (;;) {
    const out: Flat[] = [];
    for (const ring of left) {
      const at = out.findIndex((o) => {
        const reach = ringReach(ring.line) + ringReach(o.line);
        return (
          ring.u0 < o.u1 + reach &&
          o.u0 < ring.u1 + reach &&
          ring.v0 < o.v1 + reach &&
          o.v0 < ring.v1 + reach
        );
      });
      if (at < 0) out.push(ring);
      else out[at] = over(out[at]!, ring);
    }
    if (out.length === left.length) return out;
    left = out;
  }
}

/** The boxes and the rings of a page's marks. Pure. */
export function boxesOf(marks: readonly MarkRect[]): {
  boxes: MarkBox[];
  rings: MarkBox[];
} {
  const groups = new Map<string, Flat[]>();
  for (const m of marks) {
    if (m.width <= 0 || m.height <= 0) continue;
    const key = `${m.match} ${m.angle}`;
    const list = groups.get(key);
    if (list) list.push(flat(m));
    else groups.set(key, [flat(m)]);
  }
  const boxes: MarkBox[] = [];
  const active = new Map<number, Flat[]>();
  for (const group of groups.values())
    for (const line of linesOf(group)) {
      const runs = runsOf(withSpaces(line), (a, b) => a.kind === b.kind);
      boxes.push(...runs.map(box));
      const { angle, on } = line[0]!;
      if (!on) continue;
      const rings = active.get(angle) ?? [];
      rings.push(...runsOf(line, () => true));
      active.set(angle, rings);
    }
  return {
    boxes,
    rings: [...active.values()].flatMap((rings) => apart(rings).map(box)),
  };
}

/** A mark of the text layer, and what it is of. */
export interface PlacedMark {
  el: HTMLElement;
  match: number;
  on: boolean;
  kind: string | undefined;
}

const degrees = (text: string | undefined) =>
  Number.parseFloat(text ?? "") || 0;

/**
 * Draw the boxes of `marks` into `host`, which lies over the page's picture
 * and under its text. In shares of the page, so they stay on their words while
 * a zoom stretches it.
 */
export function drawMarks(host: HTMLElement, marks: readonly PlacedMark[]) {
  const page = host.getBoundingClientRect();
  if (page.width === 0 || page.height === 0) return host.replaceChildren();
  const { boxes, rings } = boxesOf(
    marks.map(({ el, match, on, kind }) => {
      const r = el.getBoundingClientRect();
      const text = el.parentElement!;
      // A browser rounds the height of an inline element to whole pixels, so
      // that of its text item is read: with letters 5 px high the round one
      // put the line of an added word through it.
      const whole = text.getBoundingClientRect();
      const layer = text.closest<HTMLElement>("[data-main-rotation]");
      const angle =
        ((degrees(layer?.dataset.mainRotation) +
          degrees(text.style.getPropertyValue("--rotate"))) %
          360) +
        360;
      return {
        match,
        on,
        kind,
        text: el.textContent ?? "",
        angle: angle % 360,
        x: (angle % 180 === 90 ? whole : r).left - page.left,
        y: (angle % 180 === 0 ? whole : r).top - page.top,
        width: (angle % 180 === 90 ? whole : r).width,
        height: (angle % 180 === 0 ? whole : r).height,
        line: angle % 90 === 0 ? undefined : el.offsetHeight,
      };
    }),
  );
  const nodes = [
    ...boxes.map((b) => ["markBox", b] as const),
    ...rings.map((b) => ["markRing", b] as const),
  ].map(([name, b]) => {
    const el = document.createElement("i");
    el.dataset[name] = b.kind ?? "";
    if (b.on) el.dataset.on = "";
    el.style.left = `${(b.x / page.width) * 100}%`;
    el.style.top = `${(b.y / page.height) * 100}%`;
    el.style.width = `${(b.width / page.width) * 100}%`;
    el.style.height = `${(b.height / page.height) * 100}%`;
    // What the thickness of a ring goes by.
    el.style.fontSize = `${b.line}px`;
    if (b.angle) el.style.transform = `rotate(${b.angle}deg)`;
    return el;
  });
  host.replaceChildren(...nodes);
}
