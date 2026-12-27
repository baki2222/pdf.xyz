/**
 * Two cells of a table whose text overlaps on the page (2026-12-27): one of
 * them is too long for its column. Read by place, letter by letter, the two
 * are mixed ("2,N00o0o.r0 0Trading"). What was drawn in one go tells them
 * apart.
 */

/** What is needed of a piece: where it is, and when it was drawn. */
export interface Stretch {
  nth: number;
  x0: number;
  x1: number;
  em: number;
  text: string;
}

/** Pieces that share more than this, in ems, do not stand side by side. */
const SHARED = 0.3;
/** A piece this near to the end of the one before it goes on from there. */
const NEXT = 0.6;
/** More pieces than this are not looked at: each is held against the others. */
const MOST = 500;
/** And of so many letters: each text is read again for each other piece. */
const MOST_LETTERS = 20_000;
const ONLY_SIGNS = /^[\p{M}\p{P}\p{S}\s]*$/u;

/** Does `a` leave a gap that `b` may stand in? */
const holds = (a: Stretch, b: Stretch) =>
  a.x0 <= b.x0 && b.x1 <= a.x1 && /\S\s+\S/u.test(a.text);
/**
 * Two words of Latin letters or digits that touch, the left one drawn last: on
 * a line from the right the pen went on to the next cell.
 */
const touch = (a: Stretch, b: Stretch) => {
  const [left, right] = a.x0 < b.x0 ? [a, b] : [b, a];
  return (
    left.nth > right.nth &&
    /[A-Za-z0-9]{2}$/.test(left.text) &&
    /^[A-Za-z0-9]{2}/.test(right.text)
  );
};

/**
 * Are the two of different cells? A sign may be drawn on a word, and a piece in
 * the gap that another one left for it.
 */
function collide(a: Stretch, b: Stretch): boolean {
  const over = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  if (over <= 0) return false;
  return (
    (over > SHARED * Math.max(a.em, b.em) || touch(a, b)) &&
    !ONLY_SIGNS.test(a.text) &&
    !ONLY_SIGNS.test(b.text) &&
    !holds(a, b) &&
    !holds(b, a)
  );
}

/** The pieces of a line, from left to right, in lines that do not overlap. */
export function lanesOf<T extends Stretch>(pieces: readonly T[]): T[][] {
  let letters = 0;
  for (const { text } of pieces) letters += text.length;
  if (pieces.length > MOST || letters > MOST_LETTERS) return [[...pieces]];
  let far: T | undefined;
  const some = pieces.some((piece) => {
    const hit = far !== undefined && collide(far, piece);
    if (!far || piece.x1 > far.x1) far = piece;
    return hit;
  });
  if (!some) return [[...pieces]];

  /** What was drawn in one go: each piece at the end of the one before. */
  const runs: T[][] = [];
  let last: T | undefined;
  for (const piece of [...pieces].sort((a, b) => a.nth - b.nth)) {
    const isSign = ONLY_SIGNS.test(piece.text);
    const gap = last && Math.max(piece.x0 - last.x1, last.x0 - piece.x1);
    const goesOn =
      gap !== undefined &&
      gap <= NEXT * piece.em &&
      (isSign || gap >= -SHARED * piece.em) &&
      !collide(last!, piece);
    if (goesOn) runs.at(-1)!.push(piece);
    else runs.push([piece]);
    if (!isSign || !goesOn) last = piece;
  }
  const lanes: T[][] = [];
  for (const run of runs) {
    const free = lanes.find(
      (lane) => !lane.some((a) => run.some((b) => collide(a, b))),
    );
    if (free) free.push(...run);
    else lanes.push([...run]);
  }
  return lanes.map((lane) => lane.sort((a, b) => a.x0 - b.x0));
}
