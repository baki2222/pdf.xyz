/**
 * The joins of `./whole-words` in the text of `pdftotext -layout`, which PDF
 * to Excel reads and which has no boxes (2026-12-27).
 *
 * A joined word is looked for there by its letters, in whatever order they are
 * printed, and by the words beside it on its row. Where that is not certain
 * the text stays as it is: two cells, `নতু` and `ন`, hold the letters of
 * `নতুন`. The room a join frees goes into the next wide gap of its line, so no
 * column moves.
 */
import { RIGHT_TO_LEFT } from "./reading-letters";
import { keyOf, type Beside, type PageJoins } from "./whole-words";

/** Is there one space beside a letter of an Indian script? */
const CUT = /[\u0900-\u0dff] (?! )|(?<! ) [\u0900-\u0dff]/u;
/** Could a word of an Indian script be cut in this text? */
export const mayBeCutInLayout = (text: string) => CUT.test(text);

/** How many places with a word's letters are looked at for it. */
const MANY_PLACES = 64;

interface Token {
  text: string;
  at: number;
  end: number;
}

/** Some words of the text, one space apart, with the letters of a join. */
interface Place {
  first: number;
  last: number;
  before: string | undefined;
  after: string | undefined;
}

/** Is it the same neighbour? Either may still be cut, or stand at an edge. */
const isSame = (a: string | undefined, b: string | undefined) =>
  a === undefined || b === undefined
    ? a === b
    : a.startsWith(b) || b.startsWith(a) || a.endsWith(b) || b.endsWith(a);

/** On how many of its sides the words beside a place are those of a join. */
const agrees = (place: Place, { before, after }: Beside) =>
  Number(isSame(place.before, before)) + Number(isSame(place.after, after));

/** One page of `-layout` text with the words that were joined on the page. */
export function joinLayoutPage(
  text: string,
  { joined, apart }: PageJoins,
): string {
  if (joined.length === 0) return text;
  const wanted = new Set(joined.map((j) => j.key));
  const most = Math.max(...joined.map((j) => j.parts));
  const longest = Math.max(...joined.map((j) => j.key.length));
  const tokens: Token[] = [];
  const places = new Map<string, Place[]>();

  let start = 0;
  for (const line of text.split("\n")) {
    const from = start;
    start += line.length + 1;
    if (RIGHT_TO_LEFT.test(line)) continue;
    const base = tokens.length;
    for (const m of line.matchAll(/\S+/gu))
      tokens.push({
        text: m[0],
        at: from + m.index,
        end: from + m.index + m[0].length,
      });
    for (let first = base; first < tokens.length; first++) {
      let run = tokens[first]!.text;
      for (let last = first + 1; last < tokens.length; last++) {
        const { text: next, at } = tokens[last]!;
        // `-layout` may cut a word once more than the boxes did.
        if (last - first > most || at - tokens[last - 1]!.end !== 1) break;
        run += next;
        if (run.length > longest) break;
        const key = keyOf(run);
        if (!wanted.has(key)) continue;
        const place = {
          first,
          last,
          before: first > base ? tokens[first - 1]!.text : undefined,
          after: tokens[last + 1]?.text,
        };
        const same = places.get(key);
        if (same) same.push(place);
        else places.set(key, [place]);
      }
    }
  }

  const taken = new Set<number>();
  const isFree = ({ first, last }: Place) => {
    for (let i = first; i <= last; i++) if (taken.has(i)) return false;
    return true;
  };
  const cells = new Map<string, Beside[]>();
  for (const pair of apart) {
    const same = cells.get(pair.key);
    if (same) same.push(pair);
    else cells.set(pair.key, [pair]);
  }
  const put: (Place & { text: string })[] = [];
  for (const join of joined) {
    // The free ones move to the front as those before them are used up.
    const own = places.get(join.key) ?? [];
    while (own.length > 0 && !isFree(own[0]!)) own.shift();
    const near = own.slice(0, MANY_PLACES).filter(isFree);
    const sure = (place: Place) => {
      const n = agrees(place, join);
      const others = (cells.get(join.key) ?? []).slice(0, MANY_PLACES);
      return others.some((pair) => agrees(place, pair) >= n) ? 0 : n;
    };
    const place =
      near.find((p) => sure(p) === 2) ?? near.find((p) => sure(p) === 1);
    if (!place) continue;
    for (let i = place.first; i <= place.last; i++) taken.add(i);
    put.push({ ...place, text: join.text });
  }

  let out = "";
  let from = 0;
  /** Spaces that joins have freed on this line, for its next wide gap. */
  let freed = 0;
  /** The text up to `to`, as it is but for the spaces that are owed. */
  const copy = (to: number) => {
    let rest = text.slice(from, to);
    from = to;
    if (freed > 0) {
      const line = rest.indexOf("\n");
      const gap = rest.search(/ {2}/);
      if (gap >= 0 && (line < 0 || gap < line)) {
        rest = rest.slice(0, gap) + " ".repeat(freed) + rest.slice(gap);
        freed = 0;
      } else if (line >= 0) freed = 0;
    }
    out += rest;
  };
  for (const { first, last, text: whole } of put.sort(
    (a, b) => a.first - b.first,
  )) {
    const { at } = tokens[first]!;
    const { end } = tokens[last]!;
    copy(at);
    out += whole;
    from = end;
    freed += Math.max(0, end - at - whole.length);
  }
  copy(text.length);
  return out;
}

/** `-layout`'s whole answer, a page at a time: they end in a form feed. */
export function* joinLayoutPages(
  stdout: string,
  pages: ReadonlyMap<number, PageJoins>,
): Generator<void, string> {
  const out: string[] = [];
  for (const [i, page] of stdout.split("\f").entries()) {
    const joins = pages.get(i + 1);
    out.push(joins ? joinLayoutPage(page, joins) : page);
    yield;
  }
  return out.join("\f");
}
