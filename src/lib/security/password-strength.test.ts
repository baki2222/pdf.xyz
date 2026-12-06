import { describe, expect, it } from "vitest";
import {
  MIN_DISTINCT,
  PASSWORD_STRENGTH_HINT,
  STRONG_CHARS,
  STRONG_MIXED_CHARS,
  WEAK_BELOW_CHARS,
  passwordStrength,
  passwordStrengthHint,
  type PasswordStrength,
} from "./password-strength";

/**
 * A corpus in both directions (CLAUDE.md, guards rule 1): every example lands
 * on the level written beside it, and every level is reached by some example
 * — so a rule that stopped producing "fair" fails here, not silently.
 */
const CORPUS: [password: string, level: PasswordStrength][] = [
  ["a", "weak"],
  ["hunter2", "weak"],
  ["password", "weak"], // 8 characters, one kind
  ["aaaaaaaaaaaaaaaaaaaa", "weak"], // long, but one character repeated
  ["abababababababab12", "weak"], // 4 different characters
  ["Summer2026", "fair"], // 10 characters, three kinds
  ["paperclips77", "fair"], // 12 characters, two kinds
  ["Paperclips77", "strong"], // 12 characters, three kinds
  ["correct horse battery", "strong"], // a 21-character passphrase
  ["quiet river stone", "strong"], // 17 characters, lower case and spaces
  ["গোপন নথি খোলার চাবি", "strong"], // a Bengali passphrase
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
    // Weak floor: one character short of it is weak, at it (varied) is not.
    const varied = "Ab3$efgHijKlmnoPqrs";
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
    const lower = "abcdefghijklmnopqrstuvwxyz";
    expect(passwordStrength(lower.slice(0, STRONG_CHARS - 1))).toBe("fair");
    expect(passwordStrength(lower.slice(0, STRONG_CHARS))).toBe("strong");
    // Distinct-character floor.
    const few = "abcde".slice(0, MIN_DISTINCT - 1).repeat(10);
    const enough = "abcde".slice(0, MIN_DISTINCT).repeat(10);
    expect(passwordStrength(few)).toBe("weak");
    expect(passwordStrength(enough)).toBe("strong");
  });

  it("the sentences use plain words, advise a longer password and promise nothing", () => {
    for (const level of ["weak", "fair"] as const) {
      expect(PASSWORD_STRENGTH_HINT[level]).toMatch(/longer|more words/i);
    }
    for (const sentence of Object.values(PASSWORD_STRENGTH_HINT)) {
      expect(sentence).not.toMatch(
        /unbreakable|uncrackable|impossible|guarantee|secure forever|100%/i,
      );
    }
  });
});
