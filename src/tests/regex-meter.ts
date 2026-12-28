/**
 * Does a regular expression take time in proportion to its input?
 *
 * Asked by COUNTING, never by the clock: V8 can compile a pattern with a limit on
 * how often it may backtrack, and answers `null` for a run that passes it. So
 * "this start gave up within N/2 steps on N characters" is a yes or a no that
 * reads the same on a busy CI machine as on an idle one.
 *
 * It did not read the same in a busy PROCESS. Once an isolate has made enough
 * code for regular expressions, V8 stops optimising the next ones, and the same
 * pattern then takes up to 20 times the steps: on 2026-12-28 two patterns that are
 * not slow went red in CI, the last two asked, because the test files that had run
 * before in that thread, and this meter itself, had used the allowance up. So V8 is
 * told not to optimise any pattern asked about here ({@link unoptimised}), and the
 * numbers below are for that.
 *
 * Two shapes are superlinear, and both have held the worker's one thread:
 *
 *  - every START is retried and each reads on through what follows (`<a…[^>]*>`
 *    on `<a<a<a…`, the fault of 2026-12-23): most starts pass a limit of half the
 *    text, and find nothing that takes in what they read;
 *  - ONE start can split the same run in many ways: a single start passes a
 *    limit of many times the text.
 *
 * V8 does not count a plain greedy loop over one class as backtracking, so
 * {@link instrumented} first gives every unbounded repetition a second, dead way
 * to match, which makes each turn of it one counted step and changes no answer.
 */
import { createRequire } from "node:module";
import { setFlagsFromString } from "node:v8";
import type * as TS from "typescript";
import { PIECES } from "./hostile-pieces";
import { samplesOf, type Sample } from "./regex-samples";

// Through `createRequire`, as `./spawn-sites` does: the bundler otherwise
// transforms TypeScript's own multi-megabyte bundle.
const ts = createRequire(import.meta.url)("typescript") as typeof TS;

type LimitedRegExp = (source: string, flags: string, limit: number) => RegExp;

/** V8's own constructor. The flag is on only while this one function is compiled. */
function limitedRegExp(): LimitedRegExp {
  setFlagsFromString("--allow-natives-syntax");
  try {
    const make = new Function(
      "source",
      "flags",
      "limit",
      "return %NewRegExpWithBacktrackLimit(source, flags, limit)",
    ) as LimitedRegExp;
    // Functions are compiled at the first call: that must be while the flag is on.
    make("a", "", 1);
    return make;
  } finally {
    setFlagsFromString("--no-allow-natives-syntax");
  }
}
const limited = limitedRegExp();

/**
 * What `ask` answers while V8 optimises no pattern: the one state that no other
 * code in the process can change. V8 compiles a pattern when it is first run, so
 * the patterns must be made AND run inside.
 */
function unoptimised<T>(ask: () => T): T {
  setFlagsFromString("--no-regexp-optimization");
  try {
    return ask();
  } finally {
    setFlagsFromString("--regexp-optimization");
  }
}

/** Characters of hostile text per reading. */
const LENGTH = 1_200;
/** Where in the text a match is started: six places in its first half. */
const STARTS = [0, 1, 2, 3, 4, 5].map((k) => (k * LENGTH) / 12);
/** A start that reads all that follows passes this; a constant one is far below. */
const PER_START = LENGTH / 2;
/** A match this long took in what its start read: the next start is behind it. */
const TAKES_IN = LENGTH / 4;
/**
 * A linear start stays under this. Measured 2026-12-28 on the worker's 475 patterns,
 * in steps for each character, the same on Node 22 and 24: 57 at most for one that
 * is linear, 237 for one that goes over 80 characters again from each, and 1,800
 * or more for one that is quadratic.
 */
const ONE_START = 120 * LENGTH;

const QUANTIFIER = /^(?:[*+?]|\{\d+(?:,\d*)?\})\??/;
const GROUP_OPEN = /^\((?:\?(?:[:=!]|<[=!]|<\w+>))?/;
const ESCAPE =
  /^\\(?:u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[pP]\{[^}]*\}|c[A-Za-z]|k<\w+>|\d+|[^])/;

/** `source` with every unbounded `X*` written `(?:X|(?!))*`: same matches, each turn counted. */
export function instrumented(source: string): string {
  const alternatives = (from: number): [text: string, end: number] => {
    let out = "";
    let atom = "";
    let i = from;
    while (i < source.length && source[i] !== ")") {
      const rest = source.slice(i);
      const quantifier = atom ? QUANTIFIER.exec(rest)?.[0] : undefined;
      if (quantifier) {
        const unbounded = /^(?:[*+]|\{\d+,\})/.test(quantifier);
        out += (unbounded ? `(?:${atom}|(?!))` : atom) + quantifier;
        atom = "";
        i += quantifier.length;
        continue;
      }
      out += atom;
      atom = "";
      if (rest[0] === "|") {
        out += "|";
        i += 1;
      } else if (rest[0] === "(") {
        const open = GROUP_OPEN.exec(rest)![0];
        const [inner, end] = alternatives(i + open.length);
        atom = `${open}${inner})`;
        i = end + 1;
      } else if (rest[0] === "[") {
        let end = i + 1;
        while (source[end] !== "]") end += source[end] === "\\" ? 2 : 1;
        atom = source.slice(i, end + 1);
        i = end + 1;
      } else {
        atom = rest[0] === "\\" ? ESCAPE.exec(rest)![0] : rest[0]!;
        i += atom.length;
      }
    }
    return [out + atom, i];
  };
  return alternatives(0)[0];
}

export interface FoundRegExp {
  line: number;
  source: string;
  flags: string;
  /** Sticky: tried at the one place its caller names, never along the text. */
  sticky: boolean;
}

/** Every pattern `file`'s text writes: the literals, and `new RegExp` on a string or template. */
export function regExpsIn(file: string, text: string): FoundRegExp[] {
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const out: FoundRegExp[] = [];
  const add = (node: TS.Node, source: string, flags: string) =>
    out.push({
      line: tree.getLineAndCharacterOfPosition(node.getStart()).line + 1,
      source,
      flags: flags.replace(/[gy]/g, ""),
      sticky: flags.includes("y"),
    });
  const visit = (node: TS.Node): void => {
    if (ts.isRegularExpressionLiteral(node)) {
      const end = node.text.lastIndexOf("/");
      add(node, node.text.slice(1, end), node.text.slice(end + 1));
    } else if (
      (ts.isNewExpression(node) || ts.isCallExpression(node)) &&
      node.expression.getText() === "RegExp" &&
      node.arguments?.[0]
    ) {
      const [pattern, flags] = node.arguments;
      const flagText = flags && ts.isStringLiteralLike(flags) ? flags.text : "";
      if (ts.isStringLiteralLike(pattern!)) add(node, pattern.text, flagText);
      // A value put into a pattern is a name here: any letter stands for it.
      else if (ts.isTemplateExpression(pattern!))
        add(
          node,
          pattern.head.text +
            pattern.templateSpans.map((s) => `x${s.literal.text}`).join(""),
          flagText,
        );
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return out;
}

/** Does the pattern repeat anything without an upper bound? Nothing else can be slow. */
export const hasUnbounded = (source: string): boolean =>
  instrumented(source) !== source;

/** How many steps the first try of a pattern takes on `text`, as they are counted here. */
export function stepsOn(source: string, flags: string, text: string): number {
  return unoptimised(() => {
    let [low, high] = [1, 1_000 * LENGTH];
    while (low < high) {
      const limit = Math.floor((low + high) / 2);
      const stopped =
        limited(`(?:${instrumented(source)})|([^]?)`, `${flags}y`, limit).exec(
          text,
        ) === null;
      if (stopped) low = limit + 1;
      else high = limit;
    }
    return low;
  });
}

/** The length of {@link explodesOn}'s texts. */
const SHORT = 240;

/** Ends every text, so that what must reach the end of a run finds something else there. */
const LAST = "\u0001";

/** The literal runs of the pattern itself, alone and as the start of a tag. */
function ownPieces(source: string): string[] {
  const out = new Set<string>();
  for (const [run] of source.matchAll(
    /(?:\\[^\w\s]|[A-Za-z0-9<>@/&!:;="' -])+/g,
  )) {
    const text = run.replace(/\\(.)/g, "$1");
    if (text.length > 30) continue;
    for (const piece of [text, `${text} `, `${text}a`, `<${text} `])
      out.add(piece);
  }
  return [...out];
}

/** Every text a pattern is asked about, as a front and a piece that repeats. */
function textsFor(source: string, flags: string): Sample[] {
  const own = ownPieces(source);
  return [
    ...samplesOf(source, flags),
    ...[...own, ...PIECES].flatMap((piece) =>
      (piece.length <= 2 ? ["", ...own] : [""]).map((front) => ({
        front,
        piece,
      })),
    ),
  ];
}

/**
 * A text on which the pattern takes more than its share, or null. The text is a
 * short piece over and over, with what must come first in front of it: made from
 * the pattern itself (`./regex-samples`), and from common pieces. A sticky pattern is
 * asked only about one start: how often it is tried is its caller's loop, which
 * `src/tests/hostile/parse-cost.test.ts` counts.
 */
export function slowOn(
  asked: Pick<FoundRegExp, "source" | "flags" | "sticky">,
): string | null {
  return unoptimised(() => slowText(asked));
}

function slowText({
  source,
  flags,
  sticky,
}: Pick<FoundRegExp, "source" | "flags" | "sticky">): string | null {
  const counted = `(?:${instrumented(source)})|([^]?)`;
  const matched = limited(source, `${flags}y`, ONE_START);
  const perStart = limited(counted, `${flags}y`, PER_START);
  const oneStart = limited(counted, `${flags}y`, ONE_START);
  const passes = (pattern: RegExp, text: string, at: number) => {
    pattern.lastIndex = at;
    return pattern.exec(text) === null;
  };
  /** Read far from here, and leaves it all to be read again from the next place. */
  const readsForNothing = (text: string, at: number) => {
    if (!passes(perStart, text, at)) return false;
    matched.lastIndex = at;
    return (matched.exec(text)?.[0].length ?? 0) < TAKES_IN;
  };
  for (const { front, piece } of textsFor(source, flags)) {
    const text = front + piece.repeat(Math.ceil(LENGTH / piece.length)) + LAST;
    const starts = STARTS.map(
      (at) => front.length + Math.floor(at / piece.length) * piece.length,
    );
    const slow =
      (!sticky &&
        starts.filter((at) => readsForNothing(text, at)).length >= 5) ||
      passes(oneStart, text, 0) ||
      passes(oneStart, text, starts[1]!);
    if (slow) return `${front}|${piece}`;
  }
  return null;
}

/** A pattern that reads the text once for each of its characters stays under this. */
const EXPLODES = 20 * SHORT * SHORT;

/**
 * A SHORT text, a few words long, on which one try of the pattern takes many more
 * steps than reading the text once for each of its characters would: two readings
 * of every word, so that each further word doubles the work, or one run shared out
 * between three repetitions. No limit on the size of a file, and no process with a
 * time limit, makes that a pattern to keep.
 */
export function explodesOn(
  asked: Pick<FoundRegExp, "source" | "flags">,
): string | null {
  return unoptimised(() => explodingText(asked));
}

function explodingText({
  source,
  flags,
}: Pick<FoundRegExp, "source" | "flags">): string | null {
  const one = limited(
    `(?:${instrumented(source)})|([^]?)`,
    `${flags}y`,
    EXPLODES,
  );
  for (const { front, piece } of textsFor(source, flags)) {
    const text = front + piece.repeat(Math.ceil(SHORT / piece.length)) + LAST;
    one.lastIndex = 0;
    if (one.exec(text) === null) return `${front}|${piece}`;
  }
  return null;
}
