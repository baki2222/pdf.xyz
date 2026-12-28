/**
 * Where a line of a page was ended by hand, for PDF to Markdown, HTML and EPUB
 * (sweep of 2026-12-28, reading-2). Bullets drawn as shapes leave lines with no
 * marker, and a contents page, a signature, an address and a verse have none
 * either: a paragraph took all of them for its own wrapped lines.
 *
 * A line that was WRAPPED ends where the next word did not fit. So one that
 * stops short, with room for the first word of the line under it, was ended by
 * its writer. All of it hangs on where the column ends, and nothing in a PDF
 * says so. It is read from the lines round about, never from the page: a
 * narrow column, a note beside a picture and ragged text all end well before
 * the page does. In doubt a line runs on, as every line did until then.
 */

/** What is needed of a line. `right` is missing where no width is known. */
export interface EndedLine {
  text: string;
  x: number;
  right?: number;
  y: number;
  size: number;
}

/** This many lines up and down the page say where a column ends. */
const LINES_AROUND = 12;
/** A line that starts this far in, in ems, is still in the column above it. */
const INDENT_EMS = 5;
/** Room to spare before a word counts as one that would have fitted. */
const SLACK_EMS = 0.35;
/** The width of a word space, in ems: an ordinary one is a quarter. */
const SPACE_EMS = 0.3;
/** A word is measured by its share of its line's width: it may be wider. */
const WORD_MARGIN = 1.15;
/** Three lines or more, none of them longer than this, are a list. */
const LIST_CHARS = 24;
/** This share of a verse's lines ends at a comma or another mark. */
const VERSE_SHARE = 2 / 3;

const STOP = /[.!?:;,\u2013\u2014]["'\u201d\u2019)\]]*$/u;
const FULL_STOP = /[.!?:;\u3002\u0964]["'\u201d\u2019)\]]*$/u;
/** A letter that no sentence begins with; of a script without capitals, any. */
const RUNS_ON = /^["'\u201c\u2018(\[]*[\p{Ll}\p{Lo}]/u;
/** Words that ask for another one: lines that end in them mostly wrapped. */
const ASKS_FOR_MORE =
  /(?:^|[\s(])(?:an?|the|of|and|or|to|in|on|at|for|with|by|from|der|die|das|dem|den|des|eine?[mnrs]?|und|von|vom|zu[mr]?|im|am|f\u00fcr|mit|les?|la|du|de|et|un|une|au|aux|en|par|pour|el|los?|las|del|y|con|para|por|il|gli|di|della|e|per|do|da|dos|das|och|av|van|het|een|w|z|i|na|\u0438|\u0432|\u043d\u0430|\u0441)$/iu;
/**
 * A sentence that ends inside a line, with the next one after it: "at noon. The".
 * A short word with a capital ("Mrs. Berg", "Prof. Berg") is a title.
 */
const SENTENCE_INSIDE =
  /(?:^|[^\p{L}])(?:\p{Ll}{2,}|\p{Lu}\p{Ll}{4,})[.!?] +\p{Lu}|\u0964 +\p{L}/u;
const SENTENCE_END =
  /[\p{L}\p{M}"'\u201d\u2019)][.!?\u0964]["'\u201d\u2019)\]]*$/u;
/** "Introduction . . . . . 3": dots, and the page they lead to. */
const LEADERS = /(?:[.\u00b7\u2026_] ?){4,}\s*(?:\p{Nd}{1,4}|[ivxlc]{1,7})$/iu;

/** A line of a contents page, with dots from its title to its page number. */
export const endsInLeaders = (text: string) => LEADERS.test(text);

const nearly = (a: number, b: number, by: number) => Math.abs(a - b) <= by;

/** Roughly how wide a text is, to compare with another in the same letters. */
function weight(text: string): number {
  let sum = 0;
  for (const char of text)
    sum += /[iljtfr.,;:'"|!()[\] ]/.test(char)
      ? 3
      : /[mwMW@%\u2014]/.test(char)
        ? 9
        : /\p{Lu}/u.test(char)
          ? 7
          : 5.5;
  return sum;
}

/** Where `line` would end with the first word of `next` on it. */
function withNextWord(line: EndedLine, next: EndedLine): number {
  const word = next.text.split(" ", 1)[0]!;
  const width = ((next.right! - next.x) * weight(word)) / weight(next.text);
  return line.right! + line.size * SPACE_EMS + width * WORD_MARGIN;
}

/**
 * The lines as printed: a letter in another font, or a raised one, can cut a
 * line in pieces, each of which comes as a line of its own.
 */
function printedLines(pieces: readonly EndedLine[]) {
  const lines: EndedLine[] = [];
  /** The first piece of each line. */
  const starts: number[] = [];
  pieces.forEach((piece, i) => {
    const line = lines.at(-1);
    if (line && nearly(line.y, piece.y, line.size * 0.5) && piece.x > line.x) {
      line.text += ` ${piece.text}`;
      line.right =
        line.right === undefined || piece.right === undefined
          ? undefined
          : Math.max(line.right, piece.right);
    } else {
      lines.push({ ...piece });
      starts.push(i);
    }
  });
  return { lines, starts };
}

/**
 * For each line, whether the one before it was ended by hand. `isNext` says
 * that a line stands right under the one before it, one line pitch down.
 * `columnElsewhere` is how far such a line goes on the document's other pages:
 * a page of nothing but "Chapter 1", "Chapter 2" has no line that would say.
 */
export function endedByHand(
  pieces: readonly EndedLine[],
  isNext: (index: number) => boolean,
  columnElsewhere: (line: EndedLine) => number = () => -Infinity,
): boolean[] {
  const { lines, starts } = printedLines(pieces);
  const ended = lines.map(() => false);
  const isIn = (a: EndedLine, b: EndedLine) =>
    a.right !== undefined &&
    b.right !== undefined &&
    nearly(a.size, b.size, b.size * 0.15);
  const isUnder = (i: number) => {
    const line = lines[i];
    const above = lines[i - 1];
    return (
      line !== undefined &&
      above !== undefined &&
      isIn(above, line) &&
      nearly(above.x, line.x, line.size * 0.15) &&
      isNext(starts[i]!)
    );
  };
  /** Would the first word of line `i` have fitted on the line over it? */
  const fits = (i: number, right: number) =>
    withNextWord(lines[i - 1]!, lines[i]!) < right - lines[i]!.size * SLACK_EMS;
  const rightOf = (from: number, to: number) =>
    Math.max(...lines.slice(from, to + 1).map((line) => line.right!));

  // The runs: lines under one another at one left edge.
  const runs: [from: number, to: number][] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]!.right === undefined) continue;
    if (isUnder(i) && runs.at(-1)?.[1] === i - 1) runs.at(-1)![1] = i;
    else runs.push([i, i]);
  }
  /**
   * Line `i` goes on in the middle of the sentence of the one over it. A long
   * line all in capitals may, too: how it starts says nothing.
   */
  const goesOn = (i: number) =>
    (RUNS_ON.test(lines[i]!.text) ||
      (lines[i - 1]!.text.length > LIST_CHARS &&
        !/\p{Ll}/u.test(lines[i - 1]!.text + lines[i]!.text))) &&
    !FULL_STOP.test(lines[i - 1]!.text);

  /** How far right the text of a column goes, from the lines next to a run. */
  const columnOf = ([from, to]: readonly [number, number]): number => {
    const own = lines[from]!;
    const side = (indices: number[]) => {
      const beside = indices.filter((i) => {
        const line = lines[i];
        if (!line || !isIn(line, own)) return false;
        const indent = own.x - line.x;
        return (
          nearly(indent, 0, own.size * 0.15) ||
          // Only the line that the list stands under, not another column's.
          (indent > 0 && indent <= own.size * INDENT_EMS && line.right! > own.x)
        );
      });
      // A box further left with text of its own width is no edge of a list.
      const wraps = beside.some(
        (i) =>
          nearly(own.x, lines[i]!.x, own.size * 0.15) &&
          isUnder(i) &&
          goesOn(i) &&
          !fits(i, rightOf(i - 1, i)),
      );
      return {
        wraps,
        right: Math.max(-Infinity, ...beside.map((i) => lines[i]!.right!)),
      };
    };
    const around = Array.from({ length: LINES_AROUND }, (_, n) => n + 1);
    const sides = [
      side(around.map((n) => from - n)),
      side(around.map((n) => to + n)),
    ];
    // Text over two columns stands above the first of them: the nearer edge.
    const wrapped = sides.filter((s) => s.wraps).map((s) => s.right);
    return Math.max(
      rightOf(from, to),
      wrapped.length > 0
        ? Math.min(...wrapped)
        : Math.max(...sides.map((s) => s.right)),
    );
  };

  /** Most of a verse's lines end at a mark, which few wrapped lines do. */
  const hasStops = ([from, to]: readonly [number, number]) => {
    let stops = 0;
    for (let i = from; i < to; i += 1)
      if (STOP.test(lines[i]!.text)) stops += 1;
    return stops >= 2 && stops >= (to - from) * VERSE_SHARE;
  };
  /** And one of them ended early in the middle of its sentence. */
  const isVerse = (run: readonly [number, number]) => {
    const [from, to] = run;
    const right = rightOf(from, to);
    for (let i = from + 1; i <= to; i += 1)
      if (goesOn(i) && fits(i, right)) return hasStops(run);
    return false;
  };

  /**
   * Sentences set over these lines, whatever letters the lines start with: a
   * German noun has a capital. One ends inside a line, or only the last does,
   * or a line that starts in the middle of one.
   */
  const isSentences = (from: number, to: number) => {
    let end = to;
    while (isUnder(end + 1) && goesOn(end + 1)) end += 1;
    const texts = lines.slice(from, end + 1).map((line) => line.text);
    return (
      texts.some((text) => SENTENCE_INSIDE.test(text)) ||
      // Not the end of a verse, whose sentence began further up; and four lines
      // that all start with a capital are a list.
      ((texts.length <= 3 || texts.some((_, n) => n > 0 && goesOn(from + n))) &&
        (!isUnder(from) || FULL_STOP.test(lines[from - 1]!.text)) &&
        SENTENCE_END.test(texts.at(-1)!) &&
        !STOP.test(texts.at(-2)!)) ||
      texts.some(
        (text, n) => n > 0 && goesOn(from + n) && SENTENCE_END.test(text),
      )
    );
  };

  /** Lines `from`..`to`, all but the last short of the column's edge. */
  const judge = (from: number, to: number) => {
    if (to <= from) return;
    // The last may be a full line: text beside a picture, and then under it.
    const right = rightOf(from, to - 1);
    const at = Array.from({ length: to - from }, (_, n) => from + n + 1);
    const longest = Math.max(
      ...lines.slice(from, to).map((line) => line.text.length),
    );
    // "Name", "Reason", "Send this slip to us.": one more line, not theirs.
    if (
      longest <= LIST_CHARS &&
      !goesOn(to) &&
      !ASKS_FOR_MORE.test(lines[to - 1]!.text) &&
      fits(to, rightOf(from, to))
    ) {
      ended[to] = true;
      judge(from, to - 1);
      return;
    }
    const isProse = isSentences(from, to);
    // One letter to a line is a word set from the top down.
    const isList =
      at.length > 1 && longest <= LIST_CHARS && longest > 2 && !isProse;
    const roomy = at.filter((i) => fits(i, right));
    // Two paragraphs can be of two widths. Among sentences the ends of them
    // come first, and what is between is then held to its own width.
    const atStops = roomy.filter((i) => FULL_STOP.test(lines[i - 1]!.text));
    const cuts = !isProse
      ? roomy
      : atStops.length > 0
        ? atStops
        : roomy.filter((i) => !goesOn(i));
    for (const i of cuts) ended[i] = true;
    if (cuts.length > 0 && !isList) {
      [...cuts, to + 1].forEach((i, n) => judge(cuts[n - 1] ?? from, i - 1));
      return;
    }
    // Every line is as full as this block's own width allows.
    const asking = at.filter((i) =>
      ASKS_FOR_MORE.test(lines[i - 1]!.text),
    ).length;
    if ((isList || !at.some(goesOn)) && asking * 2 < at.length)
      for (const i of at)
        ended[i] =
          !isProse ||
          FULL_STOP.test(lines[i - 1]!.text) ||
          fits(i, rightOf(from, to));
  };

  const verses = runs.map(isVerse);
  const isBeside = (r: number, other: number) =>
    verses[other] === true &&
    nearly(
      lines[runs[other]![0]]!.x,
      lines[runs[r]![0]]!.x,
      lines[runs[r]![0]]!.size * 0.15,
    );
  runs.forEach((run, r) => {
    const [from, to] = run;
    if (
      verses[r] ||
      (hasStops(run) && (isBeside(r, r - 1) || isBeside(r, r + 1)))
    ) {
      for (let i = from + 1; i <= to; i += 1) ended[i] = true;
      return;
    }
    // Text beside a picture is narrow and then wide in one paragraph, so the
    // short lines are judged among themselves, stretch by stretch.
    const longest = Math.max(
      ...lines.slice(from, to + 1).map((line) => line.text.length),
    );
    const right = Math.max(
      columnOf(run),
      longest <= LIST_CHARS ? columnElsewhere(lines[from]!) : -Infinity,
    );
    let start = from;
    for (let i = from + 1; i <= to + 1; i += 1) {
      if (i <= to && fits(i, right)) continue;
      judge(start, i - 1);
      start = i;
    }
  });
  const out = pieces.map(() => false);
  starts.forEach((start, i) => (out[start] = ended[i]!));
  return out;
}

/** {@link endedByHand}'s `columnElsewhere`, from every line of a document. */
export function columnsOf(
  lines: Iterable<EndedLine>,
): (line: EndedLine) => number {
  const rights = new Map<string, number>();
  const key = (line: EndedLine) =>
    `${Math.round(line.x)} ${Math.round(line.size)}`;
  for (const line of lines)
    if (line.right !== undefined)
      rights.set(
        key(line),
        Math.max(rights.get(key(line)) ?? -Infinity, line.right),
      );
  return (line) => rights.get(key(line)) ?? -Infinity;
}
