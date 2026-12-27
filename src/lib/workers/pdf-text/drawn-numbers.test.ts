import { describe, expect, it } from "vitest";
import { rightToLeftPages } from "@/tests/right-to-left-pages";
import { drawnNumber } from "./drawn-numbers";

const parts = (word: string, drawn: string) =>
  drawnNumber(word, drawn)?.parts.map((p) => p.text);

describe("drawnNumber", () => {
  it.each([
    ["2027-01-15", "2027-01-15", ["2027-01-15"]],
    // "-01-" reads the same from both ends, and is no part of its own.
    ["2027-01-15", "15-01-2027", ["2027", "-", "01", "-", "15"]],
    ["0501-234-567", "567-234-0501", ["0501", "-", "234", "-", "567"]],
    ["-500", "500-", ["-", "500"]],
    ["-₪1,250.00", "₪1,250.00-", ["-", "₪1,250.00"]],
    ["-$1,250.00", "1,250.00$-", ["-", "$", "1,250.00"]],
    ["10%", "%10", ["10", "%"]],
    ["10:30-12:00", "12:00-10:30", ["10:30", "-", "12:00"]],
    ["۱۴۰۵-۱۰-۲۵", "۲۵-۱۰-۱۴۰۵", ["۱۴۰۵", "-", "۱۰", "-", "۲۵"]],
  ])("%s drawn as %s", (word, drawn, expected) => {
    expect(parts(word, drawn)).toEqual(expected);
  });

  it("leaves a bracket and a full stop out of it", () => {
    expect(drawnNumber("(2027-01-15).", ".(15-01-2027)")).toMatchObject({
      from: 1,
      to: 11,
    });
  });

  it("is null for anything but a number with a sign", () => {
    for (const word of ["1,250.00", "12:30", "INV-204", "-", "عقد", ""])
      expect(drawnNumber(word, word), word).toBeNull();
    // Other letters than the word has, and a word of thousands of signs.
    expect(drawnNumber("2027-01", "02-2027")).toBeNull();
    expect(drawnNumber("-5", "5-5")).toBeNull();
    const long = "1-".repeat(5_000);
    expect(drawnNumber(long, long)).toBeNull();
  });

  it("makes the page's own drawing again, for each number of the recordings", () => {
    let seen = 0;
    for (const { xhtml } of rightToLeftPages())
      for (const [, drawn] of xhtml.matchAll(/>([^<>]+)<\/word>/g)) {
        const back = [...drawn!].reverse().join("");
        for (const word of [drawn!, back]) {
          const found = drawnNumber(word, drawn!);
          if (!found) continue;
          seen += 1;
          const texts = found.parts.map((p) => p.text);
          expect(texts.join("")).toBe(word.slice(found.from, found.to));
          expect(drawn).toContain([...texts].reverse().join(""));
        }
      }
    expect(seen).toBeGreaterThan(100);
  });
});
