import { SHAPED } from "./shaped-text";

/**
 * How Redact PDF looks for a text: on a page, and in every other string of the
 * file (`redact-find.ts`, `redact-remove.ts`).
 *
 * As it is written first, white space matching any run of it. Then again with
 * what a reader cannot see taken out of both sides, because the same word can
 * be written in more than one way (2026-12-26: each of these was "No matches"
 * for a word that stands on the page):
 *
 *  - joiners and soft hyphens (`\p{Cf}`) are left out: "র‍্যাব" is typed with
 *    one or without it, and looks the same;
 *  - "য়" is one character or two, and so is "ো": both are brought to one form;
 *  - a space that the page does not draw (`guessed`) can be inside a word of a
 *    script that joins its letters: "వ్య క్తి" is "వ్యక్తి";
 *  - where the file does not say how its letters are read (`drawnOrder`), a
 *    vowel sign that is drawn before its letter is also looked for there.
 *
 * The first look finds everything it found before there was a second: "Jose" is
 * in a "José" that is written with its accent apart, and not in the one form.
 */

export interface SearchOptions {
  matchCase: boolean;
  wholeWord: boolean;
}

/** A text to look in. */
export interface Reading {
  text: string;
  /** Where in it a space stands that nobody drew. */
  guessed?: ReadonlySet<number>;
  /** Its letters stand in the order they are drawn. */
  drawnOrder?: boolean;
}

/** Characters [at, to) of a reading, and the text they were found for. */
export interface Span {
  at: number;
  to: number;
  text: string;
}

export type Look = (reading: Reading) => Span[];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The five characters XML escapes, and every form it may write each in. */
const XML_FORMS: Record<string, string> = {
  "&": "&|&amp;|&#0*38;|&#[xX]0*26;",
  "<": "<|&lt;|&#0*60;|&#[xX]0*3[cC];",
  ">": ">|&gt;|&#0*62;|&#[xX]0*3[eE];",
  "'": "'|&apos;|&#0*39;|&#[xX]0*27;",
  '"': '"|&quot;|&#0*34;|&#[xX]0*22;',
};

/**
 * Stands for a guessed space in a folded text. An invisible character itself,
 * so no folded text has one of its own.
 */
const GUESS = "\u2063";

/** The pattern for `text`; `loose` for a folded one, where a guess may stand. */
function patternFor(
  text: string,
  { matchCase, wholeWord }: SearchOptions,
  xml: boolean,
  loose: boolean,
): RegExp | null {
  const words = text.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return null;
  const letter = (ch: string) => {
    const forms = xml ? XML_FORMS[ch] : undefined;
    return forms ? `(?:${forms})` : escapeRegExp(ch);
  };
  const body = words
    .map((word) => {
      const letters = [...word];
      return letters
        .map((ch, i) =>
          loose && i > 0 && SHAPED.test(ch) && SHAPED.test(letters[i - 1]!)
            ? `${GUESS}?${letter(ch)}`
            : letter(ch),
        )
        .join("");
    })
    .join(loose ? `[\\s${GUESS}]+` : "\\s+");
  const source = wholeWord
    ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`
    : body;
  return new RegExp(source, matchCase ? "gu" : "giu");
}

/** A text in its one form, and which characters each of its own stands for. */
interface Folded {
  text: string;
  at: number[];
  to: number[];
}

/** Up to here nothing is composed, and only the soft hyphen is left out. */
const AS_IT_IS = /^[\u0000-\u00ac\u00ae-\u02ff]*$/;

function fold({ text, guessed }: Reading): Folded | null {
  if (!guessed?.size && AS_IT_IS.test(text)) return null;
  const out: Folded = { text: "", at: [], to: [] };
  /** A letter with its marks, and where each unit of it is. */
  let letter = "";
  let units: number[] = [];
  const flush = () => {
    if (letter === "") return;
    const one = letter.normalize("NFC");
    const last = units[units.length - 1]! + 1;
    for (let u = 0; u < one.length; u++) {
      out.at.push(one === letter ? units[u]! : units[0]!);
      out.to.push(one === letter ? units[u]! + 1 : last);
    }
    out.text += one;
    letter = "";
    units = [];
  };
  let i = 0;
  for (const raw of text) {
    const ch = guessed?.has(i) ? GUESS : raw;
    if (ch === GUESS || !/\p{Cf}/u.test(ch)) {
      if (!/\p{M}/u.test(ch)) flush();
      for (let u = 0; u < ch.length; u++) units.push(i + u);
      letter += ch;
    }
    i += raw.length;
  }
  flush();
  return out;
}

const folds = new WeakMap<Reading, Folded | null>();
function foldOf(reading: Reading): Folded | null {
  let folded = folds.get(reading);
  if (folded === undefined) {
    folded = fold(reading);
    folds.set(reading, folded);
  }
  return folded;
}

/**
 * A vowel sign that is drawn to the left of the letters it is read after, or
 * has a part that is.
 */
const LEFT =
  "\\u093f\\u09bf\\u09c7\\u09c8\\u0a3f\\u0abf\\u0b47\\u0bc6-\\u0bc8\\u0d46-\\u0d48\\u0dd9-\\u0ddb\\u1031\\u17c1-\\u17c3";
const LETTERS =
  "\\p{L}[\\u093c\\u09bc\\u0a3c\\u0abc\\u0b3c]?(?:[\\u094d\\u09cd\\u0a4d\\u0acd\\u0b4d\\u0bcd\\u0d4d\\u0dca\\u17d2]\\p{L}[\\u093c\\u09bc\\u0a3c\\u0abc\\u0b3c]?)*[\\u103b-\\u103e]*";
const LEFT_SIGN = new RegExp(`(${LETTERS})([${LEFT}])`, "gu");

/** `text` with each such sign where it is drawn. */
const asDrawn = (text: string) =>
  text.normalize("NFD").replace(LEFT_SIGN, "$2$1");

/** Those of `spans` that are not a part of another, in order. */
export function distinct<T extends { at: number; to: number }>(
  spans: T[],
): T[] {
  spans.sort((a, b) => a.at - b.at || b.to - a.to);
  let end = -1;
  return spans.filter(({ to }) => {
    if (to <= end) return false;
    end = to;
    return true;
  });
}

/**
 * How `query` is looked for, or null when there is nothing to look for. With
 * `xml`, each character XML escapes also matches its escaped forms, for
 * searching the raw text of an XMP packet.
 */
export function lookFor(
  query: string,
  options: SearchOptions,
  { xml = false }: { xml?: boolean } = {},
): Look | null {
  const plain = patternFor(query, options, xml, false);
  if (!plain) return null;
  const own = foldOf({ text: query })?.text ?? query;
  const loose = patternFor(own, options, xml, true);
  const swapped = fold({ text: asDrawn(own) })?.text ?? own;
  const drawn =
    swapped === own ? null : patternFor(swapped, options, xml, true);
  /** After how many letters of the query a space stands. */
  const spaces = new Set<number>();
  let letters = 0;
  for (const ch of own.trim())
    if (/\s/u.test(ch)) spaces.add(letters);
    else letters++;

  return (reading) => {
    const { text } = reading;
    const spans: Span[] = Array.from(text.matchAll(plain), (m) => ({
      at: m.index,
      to: m.index + m[0].length,
      text: m[0],
    }));
    const folded = foldOf(reading);
    if (!folded && own === query) return spans;
    const { text: form, at, to } = folded ?? { text, at: null, to: null };
    const add = (pattern: RegExp, said?: string) => {
      for (const m of form.matchAll(pattern)) {
        const end = m.index + m[0].length;
        const from = at ? at[m.index]! : m.index;
        const until = to ? to[end - 1]! : end;
        // Without the guessed spaces that the query has none for.
        const inside = new Set<number>();
        let seen = 0;
        let j = m.index;
        for (const ch of m[0]) {
          if (ch === GUESS && !spaces.has(seen)) inside.add(at![j]!);
          else if (!/\s/u.test(ch) && ch !== GUESS) seen++;
          j += ch.length;
        }
        let own = "";
        for (let i = from; i < until; i++) if (!inside.has(i)) own += text[i];
        spans.push({ at: from, to: until, text: said ?? own });
      }
    };
    if (loose) add(loose);
    if (drawn && reading.drawnOrder) add(drawn, query.trim());
    return distinct(spans);
  };
}

/** `text` with everything that `looks` find in it replaced. */
export function without(
  text: string,
  looks: readonly Look[],
  instead: string,
): string {
  return looks.reduce((left, look) => {
    let out = "";
    let done = 0;
    for (const { at, to } of look({ text: left })) {
      if (at >= done) out += left.slice(done, at) + instead;
      done = Math.max(done, to);
    }
    return out + left.slice(done);
  }, text);
}
