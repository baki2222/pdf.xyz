import { describe, expect, it } from "vitest";
import { distinct, lookFor, without, type Reading } from "./redact-match";

/** How Redact compares two texts. */
const ANY = { matchCase: false, wholeWord: false };
const found = (query: string, reading: string | Reading, options = ANY) =>
  lookFor(query, options)!(
    typeof reading === "string" ? { text: reading } : reading,
  );

const ZWJ = "\u200d";
const ZWNJ = "\u200c";
// One character, and the same letter as two.
const YA = ["\u09df", "\u09af\u09bc"] as const;
const O = ["\u09cb", "\u09c7\u09be"] as const;

describe("one word that is written in two ways", () => {
  it.each([
    ["with a joiner and without", `র${ZWJ}্যাব`, "র্যাব"],
    ["and with the other joiner", `می${ZWNJ}خواهم`, "میخواهم"],
    ["a letter as one character or two", `জ${YA[0]}`, `জ${YA[1]}`],
    ["a vowel sign as one or two", `ম${O[0]}ট`, `ম${O[1]}ট`],
  ])("%s", (_, one, other) => {
    expect(one).not.toBe(other);
    for (const [query, text] of [
      [one, other],
      [other, one],
    ]) {
      const spans = found(query!, `ক ${text} খ`);
      // All of it, in the text as it stands there.
      expect(spans).toEqual([{ at: 2, to: 2 + text!.length, text }]);
      expect(without(`ক ${text} খ`, [lookFor(query!, ANY)!], "-")).toBe(
        "ক - খ",
      );
    }
  });

  it("in the raw text of XML as well", () => {
    const look = lookFor(`জ${YA[0]} & Co`, ANY, { xml: true })!;
    expect(look({ text: `<b>জ${YA[1]} &amp; Co</b>` })).toHaveLength(1);
  });

  it("keeps what is found letter by letter", () => {
    // The accent stands apart, so "Jose" is in it, as before.
    expect(found("Jose", "Jose\u0301")).toEqual([
      { at: 0, to: 4, text: "Jose" },
    ]);
    expect(found("José", "Jose\u0301")).toHaveLength(1);
  });

  it("does not find another word", () => {
    expect(found("জয়", "জয")).toEqual([]);
    expect(found("বই", "বইয়ের", { matchCase: true, wholeWord: true })).toEqual(
      [],
    );
  });
});

describe("a space that nobody drew", () => {
  const text = "ఒక వ్య క్తి ఇక్కడ";
  const at = text.indexOf(" క్తి");

  it("may stand inside a word, and is not in what is said to be found", () => {
    expect(found("వ్యక్తి", text)).toEqual([]);
    const spans = found("వ్యక్తి", { text, guessed: new Set([at]) });
    expect(spans).toEqual([{ at: 3, to: 11, text: "వ్యక్తి" }]);
  });

  it("may also be the space of the query", () => {
    const reading = { text, guessed: new Set([at]) };
    expect(found("వ్య క్తి", reading).map((s) => s.text)).toEqual(["వ్య క్తి"]);
  });

  it("does not join words of a script that sets its letters apart", () => {
    expect(
      found("therapist", { text: "the rapist", guessed: new Set([3]) }),
    ).toEqual([]);
  });
});

describe("letters in the order they are drawn", () => {
  it.each([
    ["কবির", "কিবর"],
    ["किताब", "िकताब"],
    // "ো" is drawn on both sides of its letter.
    ["মোট", "েমাট"],
    ["স্ত্রী কিন্তু", "স্ত্রী িকন্তু"],
  ])("%s", (query, drawn) => {
    expect(found(query, { text: drawn, drawnOrder: true })).toEqual([
      { at: 0, to: drawn.length, text: query },
    ]);
    // Where the file says how its letters are read, that is another word.
    expect(found(query, drawn)).toEqual([]);
  });
});

it("of two spans, one inside the other is left out", () => {
  const spans = [
    { at: 2, to: 4 },
    { at: 0, to: 4 },
    { at: 3, to: 6 },
    { at: 0, to: 4 },
  ];
  expect(distinct(spans)).toEqual([
    { at: 0, to: 4 },
    { at: 3, to: 6 },
  ]);
});
