// @vitest-environment node
/**
 * What Word, PowerPoint and Chrome do to a line from the right that is not in
 * its text (2026-12-27): signs beside their letter, spaces and brackets at the
 * wrong end of a phrase, parts of a word off the line. Each is laid down as the
 * program painted it, with a control that differs in what the rule goes by.
 */
import { describe, expect, it } from "vitest";
import {
  back,
  ELSEWHERE,
  paint,
  read,
  textOf,
  textsOf,
} from "@/tests/painted-lines";
import type { PaintedGlyph } from "./right-to-left-lines";

const only = (...lines: PaintedGlyph[][]) => textsOf(...lines, ELSEWHERE)[0];
/** `parts` from left to right, each a piece of its own; a number is room. */
function row(parts: readonly (string | number)[], x = 100): PaintedGlyph[][] {
  const out: PaintedGlyph[][] = [];
  let at = x;
  for (const part of parts) {
    if (typeof part === "number") at += part;
    else {
      const piece = paint(part, { x: at });
      out.push(piece);
      at = piece.at(-1)!.ox + piece.at(-1)!.advance;
    }
  }
  return out;
}
/** A page in English, from the left. */
const ENGLISH = [
  paint("This page is written in English words", { x: 100, y: 600 }),
  paint("and so is the second line of it all", { x: 100, y: 620 }),
  paint("with a third one that ends elsewhere", { x: 100, y: 640 }),
];
const inEnglish = (...parts: (string | number)[]) =>
  textsOf(...row(parts), ...ENGLISH)[0];

describe("vowel signs and strokes", () => {
  const STROKE = "\u0640";
  const FATHA = "\u064e";
  const none = (unicode: string, x: number) =>
    paint(unicode, { x, y: 97 }).map((g) => ({ ...g, advance: 0 }));

  it("a stroke is a part of its word", () => {
    // The room there is less than a space, but between two scripts one.
    const line = row([back("لام"), 1, back(`س${STROKE}`)]);
    expect(only(...line)).toBe(`س${STROKE}لام`);
    expect(only(...row([back("لام"), 1, "S"]))).toBe("S لام");
  });

  it("one a font puts under a sign is not written, and one that was typed is", () => {
    const word = (wide: number) => [
      ...paint("ب", { x: 100 }),
      ...paint(STROKE, { x: 105, wide }),
      ...paint("ك", { x: 105 + 10 * wide }),
    ];
    expect(only(word(0.1))).toBe("كب");
    // CONTROL: people make a word longer by more.
    expect(only(word(0.3))).toBe(`ك${STROKE}ب`);
    const two = [
      ...paint("ب", { x: 100 }),
      ...paint(STROKE + STROKE, { x: 105, wide: 0.1 }),
      ...paint("ك", { x: 107 }),
    ];
    expect(only(two)).toBe(`ك${STROKE}${STROKE}ب`);
  });

  it("a sign at the left end of its letter, or a hair before it, is that letter's", () => {
    // PowerPoint: every sign before its letter, and where the letter starts.
    const word = (x: number) => [
      ...paint("ب", { x: 100 }),
      ...none(FATHA, x),
      ...paint("ك", { x: 105 }),
      ...none(FATHA, 110),
      ...paint("ت", { x: 110 }),
    ];
    expect(only(word(104.2))).toBe(`ت${FATHA}ك${FATHA}ب`);
    // CONTROL: in the middle of the one at the left it is that one's.
    expect(only(word(102.5))).toBe(`ت${FATHA}كب${FATHA}`);
  });

  it("goes on the letter of a joined shape that it is written on", () => {
    const shape = (sign: string) => [
      ...none(sign, 103),
      ...paint("م", { x: 100, wide: 1 }).map((g) => ({
        ...g,
        unicode: "\u0644\u0627",
      })),
    ];
    // Shadda is the lam's, and two fathas are the alef's.
    expect(only(shape("\u0651"))).toBe("\u0644\u0651\u0627");
    expect(only(shape("\u064b"))).toBe("\u0644\u0627\u064b");
  });
});

describe("spaces that are not where they were typed", () => {
  it("one much narrower than the others inside a word is none", () => {
    const word = (wide: number) => [
      ...paint(back("كتا"), { x: 100 }),
      ...paint(" ", { x: 115, wide }),
      ...paint("م", { x: 115 + 5 * wide }),
    ];
    const usual = paint(back("هذا نص عربي"), { x: 100, y: 300 });
    expect(textsOf(word(0.15), usual)[0]).toBe("مكتا");
    // CONTROL: half as wide as the others is one.
    expect(textsOf(word(0.3), usual)[0]).toBe("م كتا");
  });

  it("one that the next letter reaches over is one, if it was painted there", () => {
    const line = (space: string) => [
      ...paint(back("نص") + space, { x: 100 }),
      ...paint(back("هذا"), { x: 110 }),
    ];
    expect(only(line(" "))).toBe("هذا نص");
    expect(only(line(""))).toBe("هذانص");
  });

  it("room for two where one is painted is two: the other was lost", () => {
    const line = (room: number) => [
      paint(back("هذا") + " ", { x: 100 }),
      paint("PDF", { x: 115 + room }),
      paint(back("نص"), { x: 130 + room }),
    ];
    expect(only(...line(5))).toBe("نص PDF هذا");
    // CONTROL: room for one, and justified text, where every space is as wide.
    expect(only(...line(2.5))).toBe("نصPDF هذا");
    const more = [paint(" ", { x: 145 }), paint(back("عربي"), { x: 150 })];
    expect(only(...line(5), ...more)).toBe("عربي نصPDF هذا");
  });

  it("one at the end of a line that starts in English is that phrase's", () => {
    // PowerPoint, for "PDF" and a word.
    const line = (end: string) => row([back("ملف"), "PDF" + end]);
    expect(only(...line(" "))).toBe("PDF ملف");
    expect(only(...line(""))).toBe("PDFملف");
  });

  it("on an English line, one before its first Arabic word goes after it", () => {
    expect(inEnglish(" " + back("مرحبا"), "means hello today")).toBe(
      "مرحبا means hello today",
    );
    expect(inEnglish(back("مرحبا"), "means hello today")).toBe(
      "مرحباmeans hello today",
    );
  });

  it("and so does one between two marks that belong around the word", () => {
    expect(inEnglish("the term «", " »", back("كتاب"), "is a book")).toBe(
      "the term «كتاب» is a book",
    );
    // CONTROL: a space after a bracket that is not closed there stays.
    expect(inEnglish("Contact: (", " ", back("فاطمة"), "sales) today")).toBe(
      "Contact: فاطمة (sales) today",
    );
  });

  it("a hyphen that joins a word to an English one has the space behind both", () => {
    expect(only(...row([back("בעבודה"), "Word ", "-", "ו"]))).toMatch(
      /^ו-Word בעבודה$/,
    );
  });

  it("a comma goes with the word before it", () => {
    expect(inEnglish("Names: ", back("علي") + ", ", back("محمد"), " two")).toBe(
      "Names: محمد, علي two",
    );
  });
});

describe("signs that are drawn at the other end of their word", () => {
  it("those of a name, a bracket with its stop, and an address", () => {
    expect(only(paint(`${back("لغة")} C++ ${back("في")}`, { x: 100 }))).toBe(
      "في C++ لغة",
    );
    expect(only(paint(`AI).( ${back("الذكاء")}`, { x: 100 }))).toBe(
      "الذكاء (AI).",
    );
    const link = "https://example.com/fa/";
    expect(only(paint(`${link} :${back("نشانی")}`, { x: 100 }))).toBe(
      `نشانی: ${link}`,
    );
    // CONTROL: a slash behind anything else is a sign of the line.
    expect(only(paint(`one/ :${back("نشانی")}`, { x: 100 }))).toBe(
      "نشانی: /one",
    );
  });

  it("on an English line a comma before a name, and both marks around it", () => {
    expect(inEnglish("Names: ,", back("علي"), " and more")).toBe(
      "Names: علي, and more",
    );
    expect(inEnglish("Client list ()", back("عملاء"))).toBe(
      "Client list (عملاء)",
    );
  });
});

describe("where a line in two scripts starts", () => {
  /** Lines from the right that end at 300. */
  const above = (n: number) =>
    Array.from({ length: n }, (_, i) => {
      const text = back("هذا نص".concat(" عربي".repeat(i + 1)));
      const wide = paint(text, { x: 0 }).at(-1)!;
      return paint(text, { x: 300 - wide.ox - wide.advance, y: 200 + 20 * i });
    });
  const mixed = (end: number, more = "App") => {
    const text = `Word ${back("و")} Excel ${more}`;
    const last = paint(text, { x: 0 }).at(-1)!;
    return paint(text, { x: end - last.ox - last.advance });
  };

  it("at the right, where others end there and none starts where it does", () => {
    const side = (end: number, n = 3) =>
      read(mixed(end), ...above(n), ...ENGLISH).lines.find((l) =>
        textOf(l.runs).includes("Excel"),
      )!.fromRight;
    expect(side(300)).toBe(true);
    // CONTROL: it ends elsewhere, or with one other line alone.
    expect(side(330)).toBe(false);
    expect(side(300, 1)).toBe(false);
  });

  it("at the left, where all that end there are such lines", () => {
    // A CV in English with its places at the right, in both scripts.
    const lines = [0, 1, 2].map((i) =>
      mixed(300, "A".repeat(4 * i + 1)).map((g) => ({
        ...g,
        oy: 100 + 20 * i,
      })),
    );
    const sides = read(...lines, ...ENGLISH).lines.map((l) => l.fromRight);
    expect(sides).toEqual([false, false, false]);
  });

  it("counts two words where two scripts touch", () => {
    const text = `Excel${back("و")} Word${back("في")} App`;
    expect(read(paint(text, { x: 100 }), ELSEWHERE).lines[0]!.fromRight).toBe(
      false,
    );
  });

  it("at the left, on an English page whose lines all start there", () => {
    const names = `Names: ${back("محمد علي حسن سعيد")}`;
    const side = (x: number) =>
      read(paint(names, { x }), ...ENGLISH).lines[0]!.fromRight;
    expect(side(100)).toBe(false);
    expect(side(140)).toBe(true);
    // CONTROL: on a page from the right a signature stands at the left too.
    const arabic = paint(back("هذا نص عربي ".repeat(12).trim()), { x: 130 });
    const page = arabic.map((g) => ({ ...g, oy: 400 }));
    const [line] = read(paint(names, { x: 100 }), page, ...ENGLISH).lines;
    expect(line!.fromRight).toBe(true);
  });

  it("where its brackets fit", () => {
    // Seven words to two: but from the right one bracket would open nothing.
    const name = "فاطمة الزهراء بنت محمد علي حسن سعيد";
    expect(only(...row(["Contact: (", " ", back(name), "sales)"]))).toBe(
      `Contact: ${name} (sales)`,
    );
  });
});

describe("parts of a line at other heights", () => {
  /** Steps of a word in Nastaliq, from its left end up to the right. */
  const step = (letters: string, x: number, y: number, more = {}) =>
    paint(letters, { x, y, style: { family: "Nastaliq", ...more } });

  it("a word that comes down a slope is one, though its start is high", () => {
    const word = [
      step("ںی", 100, 100),
      step("قق", 110, 93),
      step("حم", 120, 92.5),
    ];
    expect(only(...word)).toBe("محققیں");
    // CONTROL: with room between them it is another line's.
    expect(
      textsOf(step("ںی", 100, 100), step("حم", 112, 92.5), ELSEWHERE),
    ).toHaveLength(3);
  });

  it("room inside such a word is no space, where the font paints its spaces", () => {
    const line = (y: number) => [
      ...step("لن", 100, y),
      ...step(" ", 110, 100),
      ...step("لنم", 112.5, 100).map((g, i) => ({ ...g, oy: 100 - 1.5 * i })),
      ...step("ا", 130, 100),
    ];
    expect(textsOf(line(100))[0]).toBe("امنل نل");
    // CONTROL: in a font whose letters stand on the line it is one.
    const flat = line(100).map((g) => ({ ...g, oy: 100 }));
    expect(textsOf(flat)[0]).toBe("ا منل نل");
  });

  it("two lines printed over each other stay two", () => {
    const [a, b] = [
      paint(back("من تاريخ هذا"), { x: 100 }),
      paint(back("وتفضلوا بقبول كله"), { x: 97.5, y: 100.5 }),
    ];
    expect(textsOf(a, b).sort()).toEqual(["من تاريخ هذا", "وتفضلوا بقبول كله"]);
  });

  it("and so does a line painted letter by letter on its shadow", () => {
    const text = back("שלום, לכולם");
    const letters = (x: number, y: number) => {
      let at = x;
      return [...text].map((sign) => {
        const wide = /[ו,]/.test(sign) ? 0.25 : 0.6;
        const own = paint(sign, { x: at, y, wide });
        at += own[0]!.advance;
        return own;
      });
    };
    expect(textsOf(...letters(100.4, 100.4), ...letters(100, 100))).toEqual([
      "שלום, לכולם",
      "שלום, לכולם",
    ]);
  });

  it("a small raised number is on the line", () => {
    const raised = (size: number) => [
      paint(back("מ"), { x: 110 }),
      paint("2", { x: 110 - size / 2, y: 96, size }),
      paint(back("בלבד"), { x: 87.5 - size / 2 }),
      paint(" ", { x: 107.5 - size / 2 }),
    ];
    expect(textsOf(...raised(8), ELSEWHERE)[0]).toBe("מ2 בלבד");
    // CONTROL: of the line's own size it is on another.
    expect(textsOf(...raised(10), ELSEWHERE).length).toBeGreaterThan(2);
  });
});
