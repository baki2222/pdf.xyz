/**
 * Texts made FROM a regular expression: for each thing in it that repeats without
 * an upper bound, a text that gets a match that far and then goes on repeating.
 *
 * A list of common pieces cannot stand in for this. `/stream\r?\n([^]*?)endstream/`
 * is slow only on a text that repeats "stream" and a line break, and a heading's
 * pattern only on "#" and many spaces: what must come first is in the pattern
 * itself, escapes, classes and groups included.
 */

export interface Sample {
  /** What gets a match as far as the repetition. */
  front: string;
  /** What is then repeated, over and over. */
  piece: string;
}

type Node =
  | { kind: "text"; one: (extra: readonly string[]) => string[] }
  | { kind: "group"; branches: Item[][] }
  /** `^`, `\b`, a look-around: takes no text. */
  | { kind: "place" }
  | { kind: "again"; group: number };
interface Item {
  node: Node;
  min: number;
  unbounded: boolean;
}

const QUANTIFIER = /^(?:[*+?]|\{(\d+)(,?)(\d*)\})\??/;
const GROUP_OPEN = /^\((?:\?(?:[:=!]|<[=!]|<\w+>))?/;
const ESCAPE =
  /^\\(?:u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[pP]\{[^}]*\}|c[A-Za-z]|k<\w+>|[1-9]\d*|[^])/;

/** What `\n` and its like stand for. */
const CONTROLS: Readonly<Record<string, string>> = {
  n: "\n",
  r: "\r",
  t: "\t",
  f: "\f",
  v: "\v",
  "0": "\0",
};

/** What a class is asked about, beside the characters the pattern itself names. */
// An Arabic letter and a vowel sign since 2026-12-27: a pattern that repeats
// signs alone got no text at all.
const ALPHABET = [
  ..."a0 \n\t<'\"=-/.#_:A",
  "\u00a0",
  "\u0995",
  "\u0628",
  "\u064e",
];

/** The characters a pattern names, with the ones its escapes stand for. */
function namedIn(source: string, flags: string): string[] {
  const named = [...source.replace(/\\[a-zA-Z]/g, "")].filter(
    (c) => !"\\[](){}?*+|^$".includes(c),
  );
  const escaped = [...source.matchAll(/\\([^\w\s])/g)].map((m) => m[1]!);
  const upper = flags.includes("i") ? [] : ["B"];
  return [...new Set([...named, ...escaped, ...upper])];
}

function parse(source: string, flags: string) {
  const groups: Node[] = [];
  const text = (atom: string): Node => {
    const whole = new RegExp(`^(?:${atom})$`, flags);
    return {
      kind: "text",
      one: (extra) =>
        [...new Set([...ALPHABET, ...extra])].filter((c) => whole.test(c)),
    };
  };
  const literal = (char: string): Node => ({ kind: "text", one: () => [char] });
  const branches = (from: number): [Item[][], number] => {
    const all: Item[][] = [[]];
    let i = from;
    while (i < source.length && source[i] !== ")") {
      const rest = source.slice(i);
      if (rest[0] === "|") {
        all.push([]);
        i += 1;
        continue;
      }
      let node: Node;
      if (rest[0] === "(") {
        const open = GROUP_OPEN.exec(rest)![0];
        const looks = /[=!]$/.test(open);
        const own: Node = { kind: "group", branches: [] };
        if (open === "(" || open.endsWith(">")) groups.push(own);
        const [inner, end] = branches(i + open.length);
        own.branches = inner;
        node = looks ? { kind: "place" } : own;
        i = end + 1;
      } else if (rest[0] === "[") {
        let end = i + 1;
        while (source[end] !== "]") end += source[end] === "\\" ? 2 : 1;
        node = text(source.slice(i, end + 1));
        i = end + 1;
      } else if (rest[0] === "\\") {
        const escape = ESCAPE.exec(rest)![0];
        const char = escape[1]!;
        if (/^\\[bB]$/.test(escape)) node = { kind: "place" };
        else if (/^\\[1-9]/.test(escape))
          node = { kind: "again", group: Number(escape.slice(1)) - 1 };
        else if (escape.length > 2) node = text(escape);
        else if (char in CONTROLS) node = literal(CONTROLS[char]!);
        else node = /\w/.test(char) ? text(escape) : literal(char);
        i += escape.length;
      } else {
        if (rest[0] === "^" || rest[0] === "$") node = { kind: "place" };
        else node = rest[0] === "." ? text(".") : literal(rest[0]!);
        i += 1;
      }
      const q = QUANTIFIER.exec(source.slice(i));
      if (q) i += q[0].length;
      all[all.length - 1]!.push({
        node,
        min: !q || q[0][0] === "+" ? 1 : Number(q[1] ?? 0),
        unbounded:
          q !== null && (/^[*+]/.test(q[0]) || (q[2] === "," && q[3] === "")),
      });
    }
    return [all, i];
  };
  return { all: branches(0)[0], groups };
}

/** A front longer than this is a text of its own, not the way into a loop. */
const MAX_FRONT = 60;

/** Every {@link Sample} of a pattern, each once. */
export function samplesOf(source: string, flags: string): Sample[] {
  const { all, groups } = parse(source, flags);
  const named = namedIn(source, flags);
  const out = new Map<string, Sample>();
  const add = (front: string, piece: string) => {
    if (piece && front.length <= MAX_FRONT)
      out.set(JSON.stringify([front, piece]), { front, piece });
  };

  /**
   * A short text the item matches; `whole` takes what it may leave out as well. A
   * group that was left out is nothing when it is named again.
   */
  const shortest = (item: Item, whole: boolean): string => {
    const { node } = item;
    const one =
      node.kind === "text"
        ? (node.one(named)[0] ?? "")
        : node.kind === "group"
          ? (node.branches[0] ?? []).map((i) => shortest(i, whole)).join("")
          : node.kind === "again" && whole && groups[node.group]
            ? shortest({ ...item, node: groups[node.group]!, min: 1 }, whole)
            : "";
    return one.repeat(Math.min(whole ? Math.max(1, item.min) : item.min, 20));
  };

  const walk = (branches: readonly Item[][], before: readonly string[]) => {
    for (const branch of branches) {
      let fronts = before;
      for (const item of branch) {
        const { node } = item;
        if (item.unbounded) {
          const pieces =
            node.kind === "text"
              ? node.one(named)
              : node.kind === "group"
                ? node.branches.flatMap((b) =>
                    [false, true].map((whole) =>
                      b.map((i) => shortest(i, whole)).join(""),
                    ),
                  )
                : [];
          for (const front of fronts) {
            // One start with a long way to go; and the way in, over and over,
            // each time a start that reads what all the others wrote.
            for (const piece of pieces) add(front, piece);
            add("", front);
            if (pieces[0]) add("", front + pieces[0]);
          }
        }
        if (node.kind === "group") walk(node.branches, fronts);
        fronts = [
          ...new Set(
            fronts.flatMap((front) =>
              [false, true].map((whole) => front + shortest(item, whole)),
            ),
          ),
        ].slice(0, 8);
      }
    }
  };
  walk(all, [""]);
  return [...out.values()];
}
