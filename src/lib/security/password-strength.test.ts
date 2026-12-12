import { describe, expect, it } from "vitest";
import {
  COMMON_PASSWORD_WORDS,
  MIN_DISTINCT,
  PASSWORD_STRENGTH_HINT,
  STRONG_CHARS,
  STRONG_MIXED_CHARS,
  WEAK_BELOW_CHARS,
  guessableLength,
  passwordStrength,
  passwordStrengthHint,
  type PasswordStrength,
} from "./password-strength";

/**
 * A corpus in both directions (CLAUDE.md, guards rule 1): every example lands
 * on the level written beside it, and every level is reached by some example
 * — so a rule that stopped producing "fair" fails here, not silently.
 *
 * HISTORY (review 2026-12-06, inverted not deleted): the first rule read
 * only length and kinds of character, and the corpus had no guessable
 * negatives, so "Password123!", "Qwerty123456", "P@ssw0rd2024",
 * "1234567890123456", "qwertyuiopasdfgh" and "abcdeabcdeabcdea" were all
 * rated Strong under "long passwords like this are much harder to guess".
 * They are in the corpus now as Weak. Two rows moved with the fix:
 * "Summer2026" (fair → weak: a common word and a year) and "Paperclips77"
 * (strong → fair: "77" is a repeat, so it counts as 11).
 */
/** Eight different emoji, each outside the basic plane (two UTF-16 units). */
const EIGHT_EMOJI = String.fromCodePoint(
  0x1f436,
  0x1f431,
  0x1f42d,
  0x1f439,
  0x1f430,
  0x1f98a,
  0x1f43b,
  0x1f43c,
);

const CORPUS: [password: string, level: PasswordStrength][] = [
  ["a", "weak"],
  ["hunter2", "weak"],
  ["password", "weak"], // 8 characters, one kind
  ["aaaaaaaaaaaaaaaaaaaa", "weak"], // long, but one character repeated
  ["abababababababab12", "weak"], // 4 different characters
  // The guessable class the review found rated Strong:
  ["Password123!", "weak"], // common word, digit run, one symbol
  ["Password1", "weak"],
  ["Qwerty123456", "weak"], // a key row and a digit run
  ["P@ssw0rd2024", "weak"], // leet spelling of a common word, and a year
  ["1234567890123456", "weak"], // one digit run
  ["qwertyuiopasdfgh", "weak"], // two key rows
  ["abcdeabcdeabcdea", "weak"], // a run, repeated
  ["Summer2026", "weak"], // common word and a year
  ["iloveyou2025!!", "weak"],
  ["Gh7#kQ2w", "fair"], // 8 characters, four kinds, no pattern
  ["paperclips77", "fair"], // 12 characters, a repeat: counts as 11
  ["Paperclips77", "fair"],
  ["Paperclips7x!", "strong"], // 13, four kinds, no pattern
  ["Tq8#vLm2xR9!pWk4", "strong"],
  ["correct horse battery", "strong"], // a 21-character passphrase
  ["quiet river stone", "strong"], // 17 characters, lower case and spaces
  ["গোপন নথি খোলার চাবি", "strong"], // a Bengali passphrase
  // Verify 2026-12-06: characters outside the basic plane (emoji) take two
  // UTF-16 units, and the word, year, key-row and repeat checks counted in
  // those units while the length counted code points, so every piece after
  // an emoji was marked too far right. The first two were rated Strong, the
  // third Fair.
  [`${EIGHT_EMOJI}password`, "fair"], // 8 emoji and a common word: 9
  [`${EIGHT_EMOJI}summer2024`, "fair"], // 8 emoji, a word and a year: 10
  [`${[...EIGHT_EMOJI].slice(0, 5).join("")}2024`, "weak"], // 5 emoji, a year: 6
];

describe("passwordStrength", () => {
  it("nothing typed has no level, so the page says nothing", () => {
    expect(passwordStrength("")).toBeNull();
    expect(passwordStrengthHint("")).toBe("");
  });

  it.each(CORPUS)("%j is %s", (password, level) => {
    expect(passwordStrength(password)).toBe(level);
    expect(passwordStrengthHint(password)).toBe(PASSWORD_STRENGTH_HINT[level]);
  });

  it("the corpus reaches every level (no level is decoration)", () => {
    const reached = new Set(CORPUS.map(([, level]) => level));
    expect([...reached].sort()).toEqual(
      Object.keys(PASSWORD_STRENGTH_HINT).sort(),
    );
  });

  it("each threshold is exercised from both sides", () => {
    // A string with no word, run, key row or repeat in it.
    const varied = "Tq8#vLm2xR9!pWk4zN7";
    expect(guessableLength(varied)).toBe([...varied].length);
    // Weak floor: one character short of it is weak, at it (varied) is not.
    expect(passwordStrength(varied.slice(0, WEAK_BELOW_CHARS - 1))).toBe(
      "weak",
    );
    expect(passwordStrength(varied.slice(0, WEAK_BELOW_CHARS))).toBe("fair");
    // Mixed-strong threshold.
    expect(passwordStrength(varied.slice(0, STRONG_MIXED_CHARS - 1))).toBe(
      "fair",
    );
    expect(passwordStrength(varied.slice(0, STRONG_MIXED_CHARS))).toBe(
      "strong",
    );
    // Length-alone threshold, one kind of character but many different ones.
    const lower = "qmzvtxkbnrwljpfhgdcs";
    expect(guessableLength(lower)).toBe(lower.length);
    expect(passwordStrength(lower.slice(0, STRONG_CHARS - 1))).toBe("fair");
    expect(passwordStrength(lower.slice(0, STRONG_CHARS))).toBe("strong");
    // Distinct-character floor, on strings whose length counts in full.
    const few = "qmzvqzmvzqvmqzvmvq"; // 4 different characters, no repeat
    expect(new Set(few).size).toBe(MIN_DISTINCT - 1);
    // The floor, not the length, is what makes it weak.
    expect(guessableLength(few)).toBeGreaterThanOrEqual(STRONG_CHARS);
    expect(passwordStrength(few)).toBe("weak");
    const enough = "qmzvtxkbnrwljpfh";
    expect(new Set(enough).size).toBeGreaterThanOrEqual(MIN_DISTINCT);
    expect(passwordStrength(enough)).toBe("strong");
  });

  it("guessableLength counts each predictable piece as one, and leaves plain text whole", () => {
    expect(guessableLength("Password123!")).toBe(3);
    expect(guessableLength("1234567890123456")).toBe(1);
    expect(guessableLength("P@ssw0rd2024")).toBe(2);
    expect(guessableLength("correct horse battery")).toBe(21 - 2); // "rr", "tt"
    // POSITIVE CONTROL for each detector, alone in a plain string.
    const plain = "Tq8#vLm2";
    expect(guessableLength(plain)).toBe(8);
    for (const piece of [
      "monkey",
      "m0nk3y",
      "1999",
      "xyz",
      "987",
      "asdf",
      "lkjh",
      "abab",
    ])
      expect(guessableLength(plain + piece), piece).toBe(9);
    // The same controls after two emoji (two UTF-16 units each): every
    // detector must count in the same unit as the length.
    const emoji = String.fromCodePoint(0x1f436, 0x1f431);
    expect(emoji.length).toBe(4); // health: really outside the basic plane
    expect(guessableLength(emoji + plain)).toBe(10);
    for (const piece of [
      "monkey",
      "m0nk3y",
      "1999",
      "xyz",
      "987",
      "asdf",
      "lkjh",
      "abab",
    ])
      expect(guessableLength(emoji + plain + piece), piece).toBe(11);
    // The counted length is never more than the password itself.
    for (const [password] of CORPUS)
      expect(guessableLength(password), password).toBeLessThanOrEqual(
        [...password].length,
      );
  });

  it("health: the word list is real, lower case, and four letters or more", () => {
    expect(COMMON_PASSWORD_WORDS.length).toBeGreaterThan(20);
    for (const word of COMMON_PASSWORD_WORDS) {
      expect(word).toMatch(/^[a-z]{4,}$/);
      // Every listed word is caught on its own (no word is decoration).
      expect(guessableLength(word), word).toBe(1);
    }
  });

  it("the sentences use plain words, advise a longer password and promise nothing", () => {
    for (const level of ["weak", "fair"] as const) {
      expect(PASSWORD_STRENGTH_HINT[level]).toMatch(/longer|more words/i);
    }
    for (const sentence of Object.values(PASSWORD_STRENGTH_HINT)) {
      expect(sentence).not.toMatch(
        /unbreakable|uncrackable|impossible|guarantee|secure forever|100%|much harder to guess/i,
      );
    }
    // Strong claims only what this page checked.
    expect(PASSWORD_STRENGTH_HINT.strong).toMatch(/this page checks/);
  });
});
