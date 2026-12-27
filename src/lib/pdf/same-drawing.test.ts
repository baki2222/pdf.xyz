import { describe, expect, it } from "vitest";
import { oneSpelling, spellingsOf, twinOf } from "./alike-letters";
import { bareLetters, cyrillicSchwas, sameDrawing } from "./same-drawing";

/**
 * When a letter that the file names is the letter that is drawn. The file is a
 * stranger's: the name is believed where a reader of the page would read it.
 */
describe("sameDrawing", () => {
  it.each([
    // An accent that is drawn apart.
    ["\u0439", "\u0438\u0306"],
    ["\u1ebf", "\u00ea\u0301"],
    ["\u0130", "I\u0307"],
    ["\u0390", "\u03b9\u0308\u0301"],
    // An i with an accent has no dot, so the dotless one is under it.
    ["\u00ed", "\u0131\u0301"],
    ["\u0457", "\u0131\u0308"],
    // One drawing for two letters.
    ["\u04d9", "\u0259"],
    ["\u04d8", "\u018f"],
    ["\u0259", "\u04d9"],
    ["\u03bc", "\u00b5"],
    ["\u021b", "\u0163"],
    // A ligature is its letters.
    ["ffi", "\ufb03"],
    // A shape that has no letter: what is beside it is there.
    ["\u0439", "\u0438\0"],
    ["\u1ec7", "\u1eb9\0"],
    ["\u0456\u0301", "\0\u0301"],
    ["due", "d\0e"],
    ["\u1ec7", "e\0\0"],
    // An accent of another block, as over a vector or in Church Slavonic.
    ["v\u20d7", "v\0"],
    ["\u0434\u2ded\u0487", "\u0434\0\u0487"],
    // A small capital that the font calls by its small letter.
    ["\u00c9", "e\0"],
    ["\u0130", "I\0"],
    // Javanese: signs stand before, under and round their letter.
    ["\ua9a5\ua9bf\ua9b6", "\ua9a5\0\ua9b6"],
    ["\ua98f\ua9bf\ua9ba", "\ua9ba\ua98f\0"],
    // The sign of the second letter is drawn right after the first.
    ["\ua9a4\ua98f\ua9ba", "\ua9a4\ua9ba\ua98f\0"],
    // Two dots take the dot of the i.
    ["\u0457", "\u0456\0"],
  ])("%j is what %j looks like", (says, drawn) => {
    expect(sameDrawing(says, drawn)).toBe(true);
  });

  it.each([
    ["Due", "Paid"],
    ["\u041d\u0435\u0442", "\u0414\u0430"],
    // An accent that is not drawn, and one that is and is not said.
    ["\u0389", "\u0397"],
    ["\u0438", "\u0439"],
    ["e", "\u00e9"],
    ["\u00e9", "\u00e8"],
    // The Latin i and the Cyrillic one, that a search would lose.
    ["i", "\u0456"],
    // A dot is seen.
    ["i", "\u0131"],
    ["\u0131", "i"],
    ["\u1ecb", "\u0131\u0323"],
    // Others that only look a little like each other.
    ["2", "\u00b2"],
    ["o", "\u00f8"],
    // More than the drawing has.
    ["\u04d9\u04d9", "\u0259"],
    ["\u04d9 \u04d9", "\u0259\u0259"],
    // One name for two words, whose places would be lost.
    ["\u04d9 \u04d9", "\u0259 \u0259"],
    // Beside a shape without a letter.
    ["Paid", "D\0e"],
    ["Paid", "\u0414\0"],
    ["ed", "d\0e"],
    ["e", "e\0e"],
    ["\u0435", "\u0451\0"],
    ["v", "v\u20d7\0"],
    ["PAI", "pa\0"],
    ["i\u0430", "\u0456\0"],
    ["2x", "\u00b2\0"],
    ["e", "E\0"],
    ["I", "i\0"],
    ["\u00c9", "\0e"],
    // Of a script whose signs change places, but not what is drawn.
    ["\ua98f", "D\0"],
    ["Paid", "\ua98f\0"],
    ["\ua98f", "\ua9a5"],
  ])("%j is not what %j looks like", (says, drawn) => {
    expect(sameDrawing(says, drawn)).toBe(false);
  });
});

it("a long text with a shape that has no letter is not compared", () => {
  const isSame = (letters: number) =>
    sameDrawing(`i${"a".repeat(letters)}`, `\0${"a".repeat(letters)}`);
  expect(isSame(300)).toBe(true);
  expect(isSame(3_000_000)).toBe(false);
});

describe("cyrillicSchwas", () => {
  it("takes the Cyrillic one in a word of Cyrillic letters, of the same length", () => {
    const drawn =
      "\u018f\u0431\u0434\u0456 \u0436\u0259\u043d\u0435 \u0259\u0440";
    const said = cyrillicSchwas(drawn);
    expect(said).toBe(
      "\u04d8\u0431\u0434\u0456 \u0436\u04d9\u043d\u0435 \u04d9\u0440",
    );
    expect(said).toHaveLength(drawn.length);
  });

  it("leaves it in every other word", () => {
    // Azerbaijani, a phonetic sign, one by itself, and a word of two scripts.
    for (const text of [
      "Bak\u0131 m\u0259n",
      "[\u0259]",
      "\u0259 \u0436",
      "a\u0259\u0436",
    ])
      expect(cyrillicSchwas(text)).toBe(text);
  });
});

it("bareLetters keeps what a page has in two scripts apart by more than an accent", () => {
  expect(bareLetters("\u0439")).toBe(bareLetters("\u0438\u0306"));
  expect(bareLetters("\u0439")).not.toBe(bareLetters("\u0435"));
});

it("every letter that a search takes for another one looks like it", () => {
  const letters = Array.from({ length: 0x2ff0 }, (_, i) =>
    String.fromCharCode(i),
  );
  const pairs = letters.flatMap((letter) => {
    const others = [...(spellingsOf(letter)?.slice(1, -1) ?? "")];
    if (others.length > 0) expect(others).toContain(letter);
    return others.filter((o) => o !== letter).map((o) => [letter, o] as const);
  });
  expect(pairs).toHaveLength(10);
  for (const [a, b] of pairs) {
    expect(sameDrawing(a, b)).toBe(true);
    expect(oneSpelling(a)).toBe(oneSpelling(b));
  }
  for (const letter of letters) {
    const twin = twinOf(letter);
    if (twin) expect(spellingsOf(letter)).toContain(twin);
  }
});
