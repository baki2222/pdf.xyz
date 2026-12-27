/**
 * One drawn line of Arabic or Hebrew in the order it is read (2026-12-27).
 * Each line is typed here as it is read; `drawnAs` says what the page shows
 * from left to right, which is what poppler gives.
 */
import { describe, expect, it } from "vitest";
import { lamAlefNames } from "./lam-alef";
import {
  type DrawnLetter,
  drawnParts,
  facingBrackets,
  kindOf,
  piecesFromLeft,
  piecesFromRight,
  plainLetters,
} from "./reading-letters";

/** The signs from left to right, one after the other. */
const line = (drawn: string): DrawnLetter[] =>
  [...drawn].map((text, i) => ({ text, x0: i, x1: i + 1, kind: kindOf(text) }));
const turned = (text: string) => [...text].reverse().join("");
const readFromRight = (drawn: string, arabic: boolean) =>
  facingBrackets(piecesFromRight(line(drawn), arabic).flatMap((p) => p.letters))
    .map((l) => l.text)
    .join("");
const readFromLeft = (drawn: string, arabic = true) =>
  piecesFromLeft(line(drawn), arabic)
    .flatMap((p) => p.letters)
    .map((l) => l.text)
    .join("");

/** Two Hebrew words, and two Arabic ones, with something between them. */
const [HE1, HE2] = ["שלום", "עולם"];
const [AR1, AR2] = ["مبلغ", "شهر"];
const around = (a: string, b: string, inside: string) =>
  `${turned(b)} ${inside} ${turned(a)}`;

describe("piecesFromRight", () => {
  it.each([
    ["an amount", "1,250.50", "1,250.50"],
    ["a date", "15/01/2027", "15/01/2027"],
    ["a time", "12:30", "12:30"],
    ["a share", "17%", "17%"],
    ["an amount of dollars", "$500", "$500"],
    ["an amount with its currency", "500 USD", "500 USD"],
    ["a range", "5-7", "5-7"],
    ["a phone number", "03-1234567", "03-1234567"],
    ["an email", "info@example.com", "info@example.com"],
    ["a phrase that ends in a year", "Smart City 2030", "Smart City 2030"],
    ["a code", "INV-204", "INV-204"],
    ["a number in brackets", "(204)", "(204)"],
  ])("Hebrew around %s", (_, drawn, typed) => {
    expect(readFromRight(around(HE1, HE2, drawn), false)).toBe(
      `${HE1} ${typed} ${HE2}`,
    );
  });

  it.each([
    ["a date", "15/01/2027", "15/01/2027"],
    ["an amount", "1,250.50", "1,250.50"],
    ["an amount with its currency", "500 SAR", "500 SAR"],
    // The digits count as Arabic's own there, so its measure is drawn after it.
    ["an amount with its currency on the left", "SAR 500", "500 SAR"],
    ["a phrase that starts as a currency does", "SAR 500 Plus", "SAR 500 Plus"],
    ["a name with a number in it", "SARA 500", "SARA 500"],
    ["an email", "info@example.com", "info@example.com"],
    ["a share, whose sign is drawn on the left", "%15", "15%"],
    // Between digits in Arabic text a hyphen parts two numbers.
    ["a range, which is drawn from the right", "7-5", "5-7"],
  ])("Arabic around %s", (_, drawn, typed) => {
    expect(readFromRight(around(AR1, AR2, drawn), true)).toBe(
      `${AR1} ${typed} ${AR2}`,
    );
  });

  /**
   * "2024, Google" in a Hebrew line is drawn "Google ,2024" (Chrome, Word), and
   * was read so: the year, the comma and the name stood the wrong way round.
   * The sign shows it: it touches the number, and its space is on the far side.
   */
  it.each([
    ["a year and a name", "Google ,2024", "2024, Google"],
    ["a date and a code", "INV-2047 ,15/01/2027", "15/01/2027, INV-2047"],
    ["a clause and a kind", "PDF :4", "4: PDF"],
    ["a room and a name", "Hilton .7", "7. Hilton"],
    ["a list", "A, B ,7 ,6 ,5", "5, 6, 7, A, B"],
    ["a name with its own number", "Office 365 ,2024", "2024, Office 365"],
    ["a share and a name", "VAT ,50%", "50%, VAT"],
    ["an amount and a name", "VAT ,$50", "$50, VAT"],
    ["a number in brackets", "Google ,(2024)", "(2024), Google"],
    // Typed as they are drawn: the sign touches what is at its left.
    [
      "two names with numbers",
      "Windows 11, Office 365",
      "Windows 11, Office 365",
    ],
    ["a code and its date", "INV-2047, 15/01/2027", "INV-2047, 15/01/2027"],
    ["a name that starts with a sign", "C# .NET 8", "C# .NET 8"],
    [
      "a comma typed after its space",
      "Google ,2024 Apple",
      "Google ,2024 Apple",
    ],
    ["a sign by itself", "Google , 2024", "Google , 2024"],
  ])("Hebrew around %s", (_, drawn, typed) => {
    expect(readFromRight(around(HE1, HE2, drawn), false)).toBe(
      `${HE1} ${typed} ${HE2}`,
    );
  });

  it.each([
    ["a year and a name", "Google ,2024", "2024, Google"],
    ["its own comma", "Google \u060c2024", "2024\u060c Google"],
    ["years and a name", "Microsoft ,2024-2019", "2019-2024, Microsoft"],
    ["a share and a name", "VAT ,%50", "50%, VAT"],
  ])("Arabic around %s", (_, drawn, typed) => {
    expect(readFromRight(around(AR1, AR2, drawn), true)).toBe(
      `${AR1} ${typed} ${AR2}`,
    );
  });

  it.each(["(ב)", "[ב]", "«ב»", '"ב"', "(מתחיל [ב])"])(
    "a phrase in %s keeps its signs the right way",
    (typed) => {
      const mirror: Record<string, string> = {
        "(": ")",
        ")": "(",
        "[": "]",
        "]": "[",
        "«": "»",
        "»": "«",
      };
      const asTyped = turned(`${HE1} ${typed} ${HE2}`);
      // A file holds a bracket as it is typed or as it is drawn.
      const asDrawn = [...asTyped].map((c) => mirror[c] ?? c).join("");
      expect(readFromRight(asTyped, false)).toBe(`${HE1} ${typed} ${HE2}`);
      expect(readFromRight(asDrawn, false)).toBe(`${HE1} ${typed} ${HE2}`);
    },
  );

  it("a hyphen at the end of the line stays with its code", () => {
    expect(readFromRight(`INV- ${turned(HE1)}`, false)).toBe(`${HE1} INV-`);
    expect(readFromRight(`204- ${turned(HE1)}`, false)).toBe(`${HE1} 204-`);
  });

  it("loses and makes no letter, whatever the line", () => {
    const signs = [..."אבمش1٣aB.,:/-+%$()[]«» "];
    let next = 7;
    for (let round = 0; round < 2_000; round++) {
      let drawn = "";
      for (let i = 0; i < 14; i++) {
        next = (next * 48_271) % 2_147_483_647;
        drawn += signs[next % signs.length]!;
      }
      const read = piecesFromRight(line(drawn), round % 2 === 0);
      const texts = read.flatMap((p) => p.letters.map((l) => l.text));
      expect([...texts].sort().join("")).toBe([...drawn].sort().join(""));
    }
  });
});

describe("piecesFromLeft", () => {
  it("turns only the words from the right in an English line", () => {
    expect(readFromLeft(`The tenant (${turned(`${AR1} ${AR2}`)}) pays 5`)).toBe(
      `The tenant (${AR1} ${AR2}) pays 5`,
    );
    expect(readFromLeft("Plain (English) 5-7")).toBe("Plain (English) 5-7");
  });
});

describe("facingBrackets", () => {
  it("leaves a list's own bracket as it is", () => {
    for (const label of ["1) ", "א) "])
      expect(
        facingBrackets(line(label + HE1))
          .map((l) => l.text)
          .join(""),
      ).toBe(label + HE1);
    // Also where a pair of brackets comes after it.
    const typed = `1) ${HE1} (${HE2})`;
    expect(
      facingBrackets(line(typed))
        .map((l) => l.text)
        .join(""),
    ).toBe(typed);
  });
});

const named = (signsFirst: boolean) => ({
  signsFirst,
  lamAlef: lamAlefNames([]),
});

describe("drawnParts", () => {
  it("keeps a vowel sign with its letter, named before or after it", () => {
    const [bet, patah] = ["\u05d1", "\u05b7"];
    expect(drawnParts(bet + patah + "\u05d0", named(false))).toEqual([
      bet + patah,
      "\u05d0",
    ]);
    expect(drawnParts(patah + bet + "\u05d0", named(true))).toEqual([
      bet + patah,
      "\u05d0",
    ]);
  });

  it("keeps lam and alef, one shape on the page, in the order they are read", () => {
    // "\u0627\u0644\u0623\u062d\u062f": the shape's two letters come as they are read, the rest turned.
    const drawn = "\u062f\u062d\u0644\u0623\u0627";
    expect(drawnParts(drawn, named(false)).reverse().join("")).toBe(
      "\u0627\u0644\u0623\u062d\u062f",
    );
  });

  it("writes an old font's shapes as plain letters", () => {
    expect(plainLetters("\ufe8e\ufee0\u200f")).toBe("\u0627\u0644");
    expect(plainLetters("fi 5")).toBe("fi 5");
  });
});
