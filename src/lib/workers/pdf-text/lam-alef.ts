/**
 * Lam and alef in the words of a page as they are drawn (2026-12-27).
 *
 * The two are drawn as one shape. Poppler gives the letters of a word from
 * left to right, but the letters of ONE shape as the file names them, and
 * many files name this one in the order it is read. So a drawn "\u0644\u0627" is either
 * such a shape, or two letters of which the right one, the alef, is read
 * first: "\u062e\u0644\u0627\u0644" comes with the same letters as "\u062e\u0627\u0644\u0644".
 *
 * A pair is taken for the shape only where the other reading cannot be:
 *
 *  - it would put lam before alef, which is that shape again;
 *  - or it is spelt as no word is.
 *
 * Every other pair is read as two letters, as the article is. That is wrong
 * for some words ("\u0639\u0644\u0627\u0642\u0629" and "\u0639\u0627\u0644\u0642\u0629" are both words); only the
 * glyphs of the page could tell.
 */

const LAM = "\u0644";
const ALEFS = "\u0627\u0623\u0625\u0622";
const PAIR = new RegExp(`${LAM}(?=[${ALEFS}])`, "g");
/** An alef drawn at the left of its lam: this file names the shape as drawn. */
const AS_DRAWN = new RegExp(`(?<!${LAM})[${ALEFS}]${LAM}(.?)`, "gu");
/** A pair with an alef at its right, which only the shape can have. */
const AS_READ = new RegExp(`${LAM}[${ALEFS}](?=\u0627)`, "u");
/** Words of one shape in some fonts (riyal, Allah), which come as read. */
const NO_EVIDENCE =
  /\u0631[\u064a\u06cc]\u0627\u0644|\u0627\u0644\u0644[\u0647\u06c1]/;
/** Letters that the one after them does not join. */
const ENDS_JOIN =
  /[\u0621-\u0625\u0627\u0629\u062f-\u0632\u0648\u0688\u0691\u0698\u06d2]/;
/** Letters of Persian and Urdu that Arabic does not write. */
const NOT_ARABIC =
  /[\u067e\u0686\u0698\u06a9\u06cc\u06af\u0679\u0688\u0691\u06ba\u06d2\u06c1]/;
const UYGHUR = /[\u06c7\u06c8\u06cb\u06d0]/;
const LETTERS = /[^\p{L}]/gu;

/** How a page's file names the shape. */
export interface LamAlefNames {
  /** As read, seen at least once, and never as drawn. */
  asRead: boolean;
  /** As drawn where it stands alone, and where a letter joins it. */
  drawnAlone: boolean;
  drawnJoined: boolean;
  /** No word has a letter that Arabic does not write. */
  arabic: boolean;
  /** A word has a letter of Uyghur, which writes \u0649 inside its words. */
  uyghur: boolean;
}

/** What `words`, as they are drawn, show of it. */
export function lamAlefNames(words: Iterable<string>): LamAlefNames {
  let read = false;
  let drawnAlone = false;
  let drawnJoined = false;
  let arabic = true;
  let uyghur = false;
  for (const word of words) {
    if (NOT_ARABIC.test(word)) arabic = false;
    if (UYGHUR.test(word)) uyghur = true;
    if (!word.includes(LAM)) continue;
    const letters = word.replace(LETTERS, "");
    if (NO_EVIDENCE.test(letters)) continue;
    if (AS_READ.test(letters)) read = true;
    for (const [, before = ""] of letters.matchAll(AS_DRAWN))
      if (before === "" || ENDS_JOIN.test(before)) drawnAlone = true;
      else drawnJoined = true;
  }
  const asRead = read && !drawnAlone && !drawnJoined;
  return { asRead, drawnAlone, drawnJoined, arabic, uyghur };
}

/** "and", "so", "in", "like", and the article. */
const PREFIX = /^[\u0648\u0641]?[\u0628\u0643]?(?:\u0627\u0644|\u0644\u0644)?/;

/**
 * Is a pair the one shape? `before` is what is read before it and `after` what
 * is read after it, letter by letter; `alef` is its alef.
 */
function isShape(
  before: string,
  alef: string,
  after: string,
  { asRead, drawnJoined, arabic }: LamAlefNames,
): boolean {
  // "\u0627\u0644\u0623\u0648\u0644": an alef before the pair is that of the article.
  if (/[\u0627\u0623\u0625\u0622]$/.test(before) && before !== "\u0625")
    return true;
  if (before === "" && after === "") return true;
  // "\u0625\u0644\u0627".
  if (before === "\u0625" && alef === "\u0627") return true;
  if (drawnJoined) return false;
  // "\u0644\u0644\u0627\u0633\u062a\u0641\u0633\u0627\u0631". "\u0644\u0627\u0644\u062a\u0632\u0627\u0645" is a word too, on a page that names it so.
  if (before.endsWith(LAM))
    return (
      asRead ||
      (arabic &&
        /^[\u0648\u0641]?\u0644$/.test(before) &&
        /^[^\u062a].{2}/u.test(after)) ||
      THE_LA.test(`${before}-${after}`)
    );
  // "\u0644\u0623\u0646", "\u0644\u0623\u0646\u0647".
  if (before === "" && alef === "\u0623") return after.startsWith("\u0646");
  if (alef !== "\u0627") return false;
  // "\u0625\u062e\u0644\u0627\u0621", "\u062f\u0644\u0627\u0626\u0644", "\u0648\u0644\u0627\u0624\u0647": no word has an alef, a lam and such a hamza.
  if (/^[\u0621\u0624]/.test(after)) return true;
  if (/^\u0626(?!\u0629?$)/.test(after)) return true;
  const stem = before.replace(PREFIX, "");
  // "\u062e\u0644\u0627\u0644", "\u0627\u0644\u0627\u0633\u062a\u0642\u0644\u0627\u0644": the article is only after a prefix, or a name ("\u0639\u0628\u062f\u0627\u0644\u0644\u0647").
  if (after === LAM && before !== "") return true;
  // "\u062b\u0644\u0627\u062b\u064a\u0646", "\u0627\u0644\u062b\u0644\u0627\u062b\u0627\u0621": thirty and Tuesday, but not "\u062b\u0627\u0644\u062b\u0629", which is a third.
  if (
    stem === "\u062b" &&
    /^\u062b(?:\u064a\u0646|\u0648\u0646|\u0627\u0621|\u0645)/.test(after)
  )
    return true;
  if ([before, stem].some((own) => SPELT.test(`${own}-${after}`))) return true;
  if (after.startsWith(LAM)) return stem.length === 1 && stem !== "\u062a";
  // "\u0645\u0639\u0627\u0645\u0644\u0627\u062a": in Arabic no word but a short verb ends so ("\u0642\u0627\u0644\u062a").
  return (
    arabic &&
    after === "\u062a" &&
    /^[^\u0627\u0623\u062a\u0646].{1,8}$/u.test(stem)
  );
}

/**
 * Words that have the shape, as what is before the pair, without its prefix,
 * and what is after it. The other reading of each is no word.
 */
const SPELT = new RegExp(
  `^(?:${[
    // \u0625\u0639\u0644\u0627\u0646 \u0625\u0637\u0644\u0627\u0642 \u0625\u0628\u0644\u0627\u063a \u0625\u0633\u0644\u0627\u0645\u064a\u0629, not \u0625\u0642\u0627\u0644\u0629
    "\u0625.-[^\u0629\u062a\u0647\u0644\u0648\u064a](?:\u0627\u062a|\u064a\u0629?|\u0647\u0627?|\u0643\u0645|\u0646\u0627)?",
    // \u0623\u0645\u0644\u0627\u0643 \u0623\u0641\u0644\u0627\u0645, not \u0623\u062d\u0627\u0644\u062a
    "[\u0627\u0623].-[^\u0629\u062a\u0647\u0644\u0648\u064a\u0646](?:\u0627\u062a|\u0647\u0627?|\u0643\u0645|\u0646\u0627)?",
    // \u0623\u0639\u0644\u0627\u0647
    "\u0623\u0639-\u0647",
    // \u0627\u062e\u062a\u0644\u0627\u0641 \u0627\u0645\u062a\u0644\u0627\u0643, not \u0627\u062d\u062a\u0627\u0644\u062a
    "\u0627[^\u0644\u0633]\u062a-[^\u0629\u062a\u0647\u0644\u0648\u064a\u0646](?:\u0627\u062a|\u0647\u0627?)?",
    // \u0627\u0646\u0637\u0644\u0627\u0642
    "\u0627\u0646.-[^\u0629\u062a\u0647\u0644\u0648\u064a\u0646](?:\u0627\u062a|\u0647\u0627?)?",
    // \u0627\u0633\u062a\u0644\u0627\u0645 \u0627\u0633\u062a\u0647\u0644\u0627\u0643, not \u0627\u0633\u062a\u0642\u0627\u0644\u0629
    "\u0627\u0633\u062a.?-[^\u0629\u062a\u0647\u0644\u0648\u064a\u0646](?:\u0627\u062a|\u0647\u0627?)?",
    // \u0639\u0644\u0627\u0642\u0629
    "\u0639-\u0642.*",
    // \u0645\u0644\u0627\u062d\u0638\u0629
    "\u0645-\u062d\u0638.*",
    // \u0633\u0644\u0627\u0645\u0629; \u0633\u0627\u0644\u0645 is a name
    "\u0633-\u0645(?:\u0629|\u062a\u0647|\u062a\u0647\u0627|\u062a\u0643|\u062a\u0643\u0645)",
    // \u0643\u0644\u0627\u0645 \u0628\u0644\u0627\u062f
    "[\u0643\u0628]-[\u0645\u062f]",
    // \u062e\u0644\u0627\u0641\u0627\u062a
    "\u062e-\u0641\u0627\u062a",
    // \u0648\u0644\u0627\u064a\u0629
    "\u0648-\u064a(?:\u0629|\u0627\u062a)",
    // \u0635\u0644\u0627\u062d\u064a\u0629
    "\u0635-\u062d\u064a(?:\u0629|\u0627\u062a)",
    // \u062a\u0644\u0627\u0645\u064a\u0630
    "\u062a-\u0645\u064a\u0630",
  ].join("|")})$`,
  "u",
);

/** "\u0627\u0644\u0644\u0627\u062d\u0642", "\u0627\u0644\u0644\u0627\u0632\u0645", "\u0627\u0644\u0644\u0627\u0639\u0628", "\u0627\u0644\u0644\u0627\u062c\u0626": the article before the shape. */
const THE_LA =
  /^[\u0648\u0641]?[\u0628\u0643]?\u0627\u0644-(?:\u062d\u0642|\u0632\u0645|\u0639\u0628|\u062c\u0626)/;

/** Alef maksura ends a word, so read before a lam it is a shape's second. */
const YEH_FIRST = `${LAM}\u0649`;
const STRETCH = "\u0640";
/** No word has more letters, and each pair looks at the whole word. */
const LONGEST = 40;

/**
 * Which letters of a word, each given as it is drawn, start such a shape: the
 * one after it is read after it too. What is no letter is given as a space.
 */
export function lamAlefShapes(
  letters: readonly string[],
  names: LamAlefNames,
): Set<number> {
  const out = new Set<number>();
  let own: number[] = [];
  const read = () => {
    if (own.length > LONGEST) return void (own = []);
    const drawn = own.map((i) => letters[i]).join("");
    const turned = [...drawn].reverse();
    // From the word's start, with each shape found so far in its own order.
    for (const { index } of [...drawn.matchAll(PAIR)].reverse()) {
      const at = drawn.length - index - 2;
      const before = turned.slice(0, at).join("");
      const after = turned.slice(at + 2).join("");
      // A stretch between the two shows that they are not one shape.
      if (own[index + 1] !== own[index]! + 1) continue;
      if (!isShape(before, turned[at]!, after, names)) continue;
      out.add(own[index]!);
      [turned[at], turned[at + 1]] = [turned[at + 1]!, turned[at]!];
    }
    for (let i = names.uyghur ? -1 : drawn.indexOf(YEH_FIRST); i >= 0;) {
      out.add(own[i]!);
      i = drawn.indexOf(YEH_FIRST, i + 1);
    }
    own = [];
  };
  letters.forEach((letter, i) => {
    if (letter === " ") read();
    else if (letter !== STRETCH) own.push(i);
  });
  read();
  return out;
}
