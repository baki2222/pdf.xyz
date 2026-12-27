// @vitest-environment node
/**
 * The lines of a slide in reading order (2026-12-27).
 *
 * First whole pages as Word, PowerPoint, LibreOffice and Chrome paint them
 * (`fixtures/right-to-left-slides`), with every paragraph as it was typed; then
 * each rule on a line made for it, with a control that differs from it in the
 * one thing the rule goes by.
 */
import { describe, expect, it } from "vitest";
import {
  paintedPages,
  STYLE,
  type PaintedStyle,
} from "@/tests/painted-right-to-left";
import { rightToLeftLines, type PaintedGlyph } from "./right-to-left-lines";

const keyOf = (s: PaintedStyle) =>
  [s.family, s.size, s.bold, s.color, s.href].join("|");
const textOf = (runs: readonly { text: string }[]) =>
  runs.map((r) => r.text).join("");

interface SlideLine {
  text: string;
  y: number;
  right: number;
}

/** What a slide has of `lines`, from the top. */
function slideLines(lines: readonly PaintedGlyph[][]): SlideLine[] {
  const read = rightToLeftLines(lines, keyOf);
  const out: SlideLine[] = [];
  const put = (glyphs: readonly PaintedGlyph[], text: string) =>
    out.push({
      // A list's own sign is no part of the paragraph.
      text: text.replace(/^(?:\d+\.|•) /, ""),
      y: glyphs[0]!.oy,
      right: Math.max(...glyphs.map((g) => g.ox + g.advance)),
    });
  for (const { painted, runs } of read?.lines ?? []) put(painted, textOf(runs));
  for (const other of read?.others ?? lines.keys()) {
    const glyphs = typeof other === "number" ? lines[other]! : other;
    const text = glyphs.map((g) => g.unicode).join("");
    if (text.trim()) put(glyphs, text);
  }
  return out.sort((a, b) => a.y - b.y);
}

/** Which of `typed` are no line, nor some with one right edge from it down. */
function missingFrom(typed: readonly string[], lines: readonly SlideLine[]) {
  const left = new Set(lines);
  return typed.filter((paragraph) => {
    for (const first of left) {
      if (!paragraph.startsWith(first.text)) continue;
      const own: SlideLine[] = [];
      let text = "";
      for (const line of left) {
        if (line.y < first.y || Math.abs(line.right - first.right) > 3)
          continue;
        own.push(line);
        text = own.map((l) => l.text).join(" ");
        if (text.length >= paragraph.length) break;
      }
      if (text !== paragraph) continue;
      for (const line of own) left.delete(line);
      return false;
    }
    return true;
  });
}

const PAGES = paintedPages();

describe("pages as four programs paint them", () => {
  it("are of all of them, in all four languages", () => {
    expect(PAGES.map((p) => p.name).join(" ")).toMatch(
      /^chrome-.*libreoffice-.*powerpoint-.*word-/,
    );
    for (const language of ["arabic", "hebrew", "persian", "urdu"])
      expect(PAGES.some((p) => p.name.endsWith(language))).toBe(true);
  });

  it.each(PAGES)(
    "$name: every paragraph is as it was typed",
    ({ typed, lines }) => {
      expect(missingFrom(typed, slideLines(lines))).toEqual([]);
      // CONTROL: as the reader has the lines, few are there.
      const drawn = lines.map((glyphs) => ({
        text: glyphs
          .map((g) => g.unicode)
          .join("")
          .trim(),
        y: glyphs[0]!.oy,
        right: Math.max(...glyphs.map((g) => g.ox + g.advance)),
      }));
      const words = typed.filter((t) => /[\u0590-\u06ff]/.test(t));
      expect(words.length).toBeGreaterThan(3);
      expect(missingFrom(words, drawn).length).toBeGreaterThan(
        0.8 * words.length,
      );
    },
  );
});

const SIZE = 10;
interface Hand extends Partial<Omit<PaintedGlyph, "run">> {
  /** Where the first sign starts. */
  x: number;
  y?: number;
  style?: Partial<PaintedStyle>;
  /** The width of each sign, in ems; a space is half as wide. */
  wide?: number;
}

/** `signs` painted from left to right, 5 points each and a space 2.5. */
function paint(signs: string, hand: Hand): PaintedGlyph[] {
  const { x, y = 100, style, wide = 0.5, ...more } = hand;
  const run = { ...STYLE, ...style, size: more.size ?? SIZE };
  let ox = x;
  return [...signs].map((unicode) => {
    const isSpace = unicode === " ";
    const advance = run.size * (isSpace ? wide / 2 : wide);
    ox += advance;
    return {
      op: 1,
      ox: ox - advance,
      oy: y,
      dx: 1,
      dy: 0,
      advance,
      size: run.size,
      unicode,
      isSpace,
      run,
      ...more,
    };
  });
}
/** Words of one script from the right, as they are painted from the left. */
const back = (text: string) => [...text].reverse().join("");

const read = (...lines: PaintedGlyph[][]) => {
  const got = rightToLeftLines(lines, keyOf);
  if (!got) throw new Error("the page was not read");
  return got;
};
const textsOf = (...lines: PaintedGlyph[][]) =>
  read(...lines).lines.map((l) => textOf(l.runs));
/** A line that makes the page one that starts at the right. */
const ELSEWHERE = paint(back("هذا نص عربي طويل في الصفحة"), { x: 100, y: 700 });

describe("which pages are read", () => {
  it("one without such a letter is not touched", () => {
    expect(rightToLeftLines([paint("Total 15%", { x: 10 })], keyOf)).toBeNull();
    expect(
      rightToLeftLines([paint(back("نص 15%"), { x: 10 })], keyOf),
    ).not.toBeNull();
  });

  it("one that takes too much looking stays as it is", () => {
    const lines = Array.from({ length: 300 }, (_, i) =>
      paint(back("نص"), { x: (i * 37) % 500, y: 100 + (i % 7) * 0.5 }),
    );
    expect(rightToLeftLines(lines, keyOf, 200)).toBeNull();
    expect(rightToLeftLines(lines, keyOf)).not.toBeNull();
  });

  it("looks no more at a page of many pieces than a few times each", () => {
    // Two in one place, over the page: what a map with labels has.
    const pieces = Array.from({ length: 6_000 }, (_, i) =>
      paint(back("نص"), { x: (i % 60) * 20, y: 10 + Math.floor(i / 60) * 7 }),
    );
    expect(rightToLeftLines(pieces, keyOf, 60 * pieces.length)).not.toBeNull();
    // CONTROL: the count is taken.
    expect(rightToLeftLines(pieces, keyOf, pieces.length / 10)).toBeNull();
  });

  it("gives back the lines it has nothing to say of, by number", () => {
    const got = read(
      paint("Invoice", { x: 10 }),
      paint(back("نص"), { x: 200, y: 300 }),
      paint("Total", { x: 10, y: 500 }),
    );
    expect(got.others).toEqual([0, 2]);
    expect(got.lines).toHaveLength(1);
  });
});

describe("the pieces of a line", () => {
  // "دفع المبلغ", the first word painted first, and the space by itself.
  const FIRST = paint(back("دفع"), { x: 152.5 });
  const SPACE = paint(" ", { x: 150 });
  const SECOND = paint(back("المبلغ"), { x: 120 });

  it("are one line, whichever is painted first", () => {
    expect(textsOf(FIRST, SPACE, SECOND)).toEqual(["دفع المبلغ"]);
    expect(textsOf(SECOND, FIRST, SPACE)).toEqual(["دفع المبلغ"]);
    // In one line of the reader's, which goes back to the left in it.
    expect(textsOf([...FIRST, ...SPACE, ...SECOND])).toEqual(["دفع المبلغ"]);
  });

  it("are found by where they stand: a word with a space on both sides", () => {
    const LATIN = paint("PDF", { x: 120 });
    const [a, b] = [
      paint(back("ملف"), { x: 137.5 }),
      paint(back("جديد"), { x: 97.5 }),
    ];
    // The reader has the two Arabic words as one line, with room between them.
    expect(
      textsOf(
        [...b, ...paint(" ", { x: 117.5 }), ...paint(" ", { x: 135 }), ...a],
        LATIN,
      ),
    ).toEqual(["ملف PDF جديد"]);
  });

  it("are two lines where a table's cells stand apart", () => {
    const cell = (x: number) => paint(back("سعر"), { x });
    expect(textsOf(cell(100), cell(119))).toEqual(["سعر", "سعر"]);
    // CONTROL: nearer, they are the words of one.
    expect(textsOf(cell(100), cell(118))).toEqual(["سعر سعر"]);
    // A cell's own space at its end does not join it to the next one.
    expect(textsOf(cell(100), paint(" ", { x: 121.5 }), cell(124))).toEqual([
      "سعر",
      "سعر",
    ]);
  });

  it("are one line with more room between two scripts", () => {
    const near = (x: number) =>
      textsOf(
        paint("PDF", { x: 100 }),
        paint(back("ملف"), { x }),
        ELSEWHERE,
      )[0];
    expect(near(120)).toBe("ملف PDF");
    expect(near(122)).not.toMatch(/PDF/);
  });

  it("are one line in justified text, whose spaces are all wide", () => {
    const wide = (x: number) => [
      ...paint(back("نص"), { x }),
      ...paint(" ", { x: x + 14 }),
      ...paint(back("نص"), { x: x + 20 }),
    ];
    const space = paint(" ", { x: 134 });
    expect(textsOf(wide(100), space, wide(140))).toEqual(["نص نص نص نص"]);
    // CONTROL: the same room with narrow spaces beside it.
    const narrow = (x: number) => paint(back("نص نص"), { x });
    expect(textsOf(narrow(107.5), space, narrow(140))).toHaveLength(2);
  });

  it("are not seen words with ones over a scan, nor lines that run elsewhere", () => {
    const over = paint(back("المبلغ"), { x: 120, style: { invisible: true } });
    expect(textsOf(FIRST, SPACE, over)).toEqual(["دفع", "المبلغ"]);
    // Up the page: along the line a letter stands higher than the one before.
    const up = paint(back("نص عربي"), { x: 0 }).map((g) => ({
      ...g,
      ox: 300,
      oy: 400 - g.ox,
      dx: 0,
      dy: -1,
    }));
    expect(textsOf(FIRST, SPACE, SECOND, up)).toEqual([
      "دفع المبلغ",
      "نص عربي",
    ]);
  });

  it("are two lines where one is printed over the other", () => {
    const stamp = paint(back("مسودة"), { x: 110, size: 12 });
    expect(textsOf(paint(back("دفع المبلغ كله"), { x: 100 }), stamp)).toEqual([
      "دفع المبلغ كله",
      "مسودة",
    ]);
  });

  it("are two lines at two heights", () => {
    expect(
      textsOf(FIRST, paint(back("المبلغ"), { x: 120, y: 104 })),
    ).toHaveLength(2);
    expect(
      textsOf(FIRST, paint(back("المبلغ"), { x: 120, y: 103 })),
    ).toHaveLength(1);
  });
});

describe("signs and shapes", () => {
  const sign = (unicode: string, x: number, y = 97): PaintedGlyph[] =>
    paint(unicode, { x, y }).map((g) => ({ ...g, advance: 0 }));

  it("a vowel sign goes with the letter it is painted on", () => {
    const [b, a] = [paint("ب", { x: 100 }), paint("ك", { x: 105 })];
    const word = "كَبِ";
    // Chrome paints the sign first, others after its letter.
    expect(textsOf([...sign("ِ", 102), ...b, ...sign("َ", 107), ...a])).toEqual(
      [word],
    );
    expect(textsOf([...b, ...sign("ِ", 102), ...a, ...sign("َ", 107)])).toEqual(
      [word],
    );
  });

  it("... whatever the page's other signs do", () => {
    const [b, a] = [paint("ب", { x: 100 }), paint("ك", { x: 105 })];
    // Nothing here shows which comes first, and then the sign does.
    expect(textsOf([...b, ...sign("ِ", 102), ...a])).toEqual(["كبِ"]);
  });

  it("... and with the one the page's other signs show, at a letter's edge", () => {
    const [b, a] = [paint("ب", { x: 100 }), paint("ك", { x: 105 })];
    expect(textsOf([...sign("ِ", 100), ...b, ...sign("َ", 105), ...a])).toEqual(
      ["كَبِ"],
    );
    expect(textsOf([...b, ...sign("ِ", 105), ...a, ...sign("َ", 110)])).toEqual(
      ["كَبِ"],
    );
  });

  it("... or, a hair past the edge, with the letter it is painted after", () => {
    const [b, a] = [paint("ب", { x: 100 }), paint("ك", { x: 105 })];
    expect(
      textsOf([...b, ...sign("ِ", 105.3), ...a, ...sign("َ", 110.3)]),
    ).toEqual(["كَبِ"]);
    // CONTROL: well inside the next one it is that one's.
    expect(textsOf([...b, ...sign("ِ", 107), ...a])).toEqual(["كِب"]);
  });

  it("over a scan each follows its letter, and takes room of its own", () => {
    const word = [
      ...paint("ك", { x: 110, mirrored: true }),
      ...paint("َ", { x: 105, mirrored: true }),
      ...paint("ب", { x: 100, mirrored: true }),
    ];
    expect(textsOf(word)).toEqual(["كَب"]);
  });

  it("a letter painted inside a wider one is read after it", () => {
    // "شر" as one shape: the second letter has no room of its own, or little.
    const none = paint("ر", { x: 103 }).map((g) => ({ ...g, advance: 0 }));
    const little = paint("ر", { x: 103, wide: 0.3 });
    const wide = paint("ش", { x: 100, wide: 1 });
    expect(textsOf([...none, ...wide])).toEqual(["شر"]);
    expect(textsOf([...little, ...wide])).toEqual(["شر"]);
    expect(textsOf([...wide, ...none])).toEqual(["شر"]);
    // Two of them, from the left.
    const two = [...sign("ه", 101, 100), ...sign("ل", 104, 100)];
    expect(textsOf([...two, ...paint("ل", { x: 100, wide: 1 })])).toEqual([
      "لله",
    ]);
  });

  it("a shape of two letters is written as plain letters", () => {
    expect(textsOf(paint("\ufefb\ufeeb", { x: 100 }))).toEqual(["هلا"]);
    // Some files name it in the order it is painted.
    expect(
      textsOf(
        paint("م", { x: 100 }).concat({
          ...paint("م", { x: 105 })[0]!,
          unicode: "أل",
        }),
      ),
    ).toEqual(["لأم"]);
  });
});

describe("spaces", () => {
  const PLAIN = paint(back("نص نص نص"), { x: 100, y: 300 });
  const gap = (room: number, ...more: PaintedGlyph[]) =>
    textsOf(
      [
        ...paint(back("نص"), { x: 100 }),
        ...more,
        ...paint(back("هذا"), { x: 110 + room }),
      ],
      PLAIN,
    )[0];

  it("a narrow one that is painted is one, and wide room without it", () => {
    expect(gap(1, ...paint(" ", { x: 110, wide: 0.2 }))).toBe("هذا نص");
    expect(gap(2)).toBe("هذا نص");
    // CONTROL: the same narrow room, and nothing painted in it.
    expect(gap(1)).toBe("هذانص");
  });

  it("one that is a part of a shape is none: as wide as its letter, and wider than others", () => {
    const shape = (space: number) => [
      ...paint("ي", { x: 100, wide: 0.7 }),
      ...paint(" ", { x: 107, wide: space * 2 }),
      ...paint(back("ماض"), { x: 107 + 10 * space }),
    ];
    expect(textsOf(shape(0.7), PLAIN)[0]).toBe("ماضي");
    // CONTROL: any other width is a space.
    expect(textsOf(shape(0.5), PLAIN)[0]).toBe("ماض ي");
    // CONTROL: so is one of the usual width, beside a letter as narrow.
    const usual = [
      ...paint("ا", { x: 100, wide: 0.25 }),
      ...paint(" ", { x: 102.5 }),
      ...paint(back("هذ"), { x: 105 }),
    ];
    expect(textsOf(usual, PLAIN)[0]).toBe("هذ ا");
  });

  it("beside a number or a comma, less room is one", () => {
    const beside = (before: string, after: string, room = 1) =>
      textsOf(
        [
          ...paint(back(after), { x: 100 }),
          ...paint(before, { x: 100 + 5 * [...after].length + room }),
        ],
        PLAIN,
      )[0];
    expect(beside("25", "نص")).toBe("25 نص");
    expect(beside(back("قبل،"), "نص")).toBe("قبل، نص");
    expect(beside("25", "نص", 0.5)).toBe("25نص");
    expect(beside("م", "نص")).toBe("منص");
  });

  it("where both stand on one side of a phrase, one is the other side's", () => {
    // PowerPoint: "نص PDF نص" with nothing between the last two.
    const line = (spaces: string) => {
      const start = 112.5 + 2.5 * spaces.length;
      return [
        ...paint(back("هذا"), { x: 97.5 }),
        ...paint(spaces, { x: 112.5 }),
        ...paint("PDF", { x: start }),
        ...paint(back("نص"), { x: start + 15 }),
      ];
    };
    expect(textsOf(line("  "), PLAIN)[0]).toMatch(/^نص PDF +هذا$/);
    // CONTROL: with one there, nothing says that one is lost.
    expect(textsOf(line(" "), PLAIN)[0]).toBe("نصPDF هذا");
  });
});

describe("the sign that parts two Persian letters", () => {
  /** "می" and "شود" touch; a yeh ends a word where it is 8 points wide. */
  const YEH = { end: 0.8, joined: 0.3 };
  const page = (yeh: number, other: string) => {
    const word = (y: number) => [
      ...paint(back("شود"), { x: 100, y }),
      ...paint("ی", { x: 115, y, wide: yeh }),
      ...paint("م", { x: 115 + 10 * yeh, y }),
    ];
    // Elsewhere the same letter ends a word, and joins in another.
    const ends = (y: number) => [
      ...paint("ی", { x: 100, y, wide: YEH.end }),
      ...paint(back("بز"), { x: 108, y }),
    ];
    const joins = (y: number) => [
      ...paint("ک", { x: 100, y }),
      ...paint("ی", { x: 105, y, wide: YEH.joined }),
      ...paint("ن", { x: 108, y }),
    ];
    return [
      word(100),
      ends(200),
      ends(300),
      joins(400),
      joins(500),
      joins(600),
      paint(back(other), { x: 100, y: 700 }),
    ];
  };

  it("is written where a letter is drawn as a word's end and touches the next", () => {
    expect(textsOf(...page(YEH.end, "گچ پژو"))[0]).toBe("می\u200cشود");
    expect(textsOf(...page(YEH.joined, "گچ پژو"))[0]).toBe("میشود");
  });

  it("is not written after a letter that is as wide where it joins", () => {
    const [joined] = [YEH.joined];
    YEH.joined = 0.7;
    try {
      expect(textsOf(...page(YEH.end, "گچ پژو"))[0]).toBe("میشود");
    } finally {
      YEH.joined = joined;
    }
  });

  it("is not written in Arabic or Urdu, which do not use it so", () => {
    expect(textsOf(...page(YEH.end, "ہے ٹھیک"))[0]).toBe("میشود");
    expect(textsOf(...page(YEH.end, "مكتبة عربي"))[0]).toBe("میشود");
  });

  it("is written where Word parts a word that nothing else on the page shows", () => {
    const parted = [
      paint(back("شود"), { x: 100 }),
      paint(back("می"), { x: 115 }),
    ];
    const prose = paint(back("گزارش سالانه فروش شرکت ما در آن سال"), {
      x: 100,
      y: 300,
    });
    expect(textsOf(...parted, prose)[0]).toBe("می\u200cشود");
    // CONTROL: on a page where many words are in pieces that says nothing.
    const many = Array.from({ length: 20 }, (_, i) => [
      paint(back("گچ"), { x: 100, y: 200 + 20 * i }),
      paint("ت", { x: 110, y: 200 + 20 * i }),
    ]).flat();
    expect(textsOf(...parted, ...many)[0]).toBe("میشود");
  });
});

describe("where a line starts", () => {
  const sideOf = (...lines: PaintedGlyph[][]) =>
    read(...lines, ELSEWHERE).lines[0]!.fromRight;

  it("at the right, but for one with its stop at the right", () => {
    expect(sideOf(paint("." + back("نص عربي"), { x: 100 }))).toBe(true);
    expect(sideOf(paint(back("نص عربي") + ".", { x: 100 }))).toBe(false);
  });

  it("at the left, for an English one with a name in it on an English page", () => {
    const line = paint(`The word ${back("كتاب")} means book`, { x: 100 });
    const got = read(line).lines[0]!;
    expect([textOf(got.runs), got.fromRight]).toEqual([
      "The word كتاب means book",
      false,
    ]);
  });

  it("a number with its stop at the left is read, on a page from the right", () => {
    const number = (signs: string) => paint(signs, { x: 100 });
    expect(textsOf(number(".2027"), ELSEWHERE)[0]).toBe("2027.");
    expect(textsOf(number("(12"), ELSEWHERE)[0]).toBe("12)");
    // CONTROL: on a page in English it is no more than what it is.
    const english = paint(`The word ${back("كتاب")} means book`, {
      x: 100,
      y: 300,
    });
    expect(textsOf(number(".2027"), english)).toHaveLength(1);
  });

  it("a paragraph's last line goes on from the one above", () => {
    const above = paint(back("هذا نص عربي طويل يمتد في السطر"), { x: 100 });
    const right = above.at(-1)!.ox + 5;
    const signs = `today only ISO 9001 as PDF ${back("في")}`;
    const last = (end: number) =>
      paint(signs, {
        x:
          end -
          paint(signs, { x: 0, wide: 0.3 }).reduce((w, g) => w + g.advance, 0),
        y: 114,
        wide: 0.3,
      });
    const sides = (...lines: PaintedGlyph[][]) =>
      read(...lines).lines.map((l) => l.fromRight);
    const english = paint("one two three four five six seven eight nine ten", {
      x: 100,
      y: 500,
    });
    expect(sides(above, last(right), english)).toEqual([true, true]);
    // CONTROL: with another right edge it is a line of its own.
    expect(sides(above, last(right - 20), english)).toEqual([true, false]);
  });
});

describe("the language of a run, by which PowerPoint draws it", () => {
  /** The parts of a line said to be in Arabic, and the others. */
  const parts = (signs: string) =>
    read(paint(signs, { x: 100 }), ELSEWHERE).lines[0]!.runs.map((r) => [
      r.text,
      r.language,
    ]);

  it("a code or a date is drawn from the left, a number goes with its words", () => {
    expect(parts(`INV-204 ${back("رقم")}`)).toEqual([
      ["رقم ", "ar-SA"],
      ["INV-204", undefined],
    ]);
    expect(parts(`15/01/2027 ${back("قبل")}`)).toEqual([
      ["قبل ", "ar-SA"],
      ["15/01/2027", undefined],
    ]);
    expect(parts(`1,250.50 ${back("مبلغ")}`)).toEqual([
      ["مبلغ 1,250.50", "ar-SA"],
    ]);
  });

  it("a date in Arabic digits goes with its words too", () => {
    expect(parts(`٢٠٢٦/١١ ${back("قبل")}`)).toEqual([["قبل ٢٠٢٦/١١", "ar-SA"]]);
  });

  it("a percent sign left of its number is parted from it, one right of it is not", () => {
    expect(parts(`%18 ${back("قدره")}`)).toEqual([
      ["قدره ", "ar-SA"],
      ["18", undefined],
      ["%", "ar-SA"],
    ]);
    expect(parts(`18% ${back("قدره")}`)).toEqual([
      ["قدره ", "ar-SA"],
      ["18%", undefined],
    ]);
    expect(parts(`۱۸٪ ${back("قدره")}`)).toEqual([["قدره ۱۸٪", "ar-SA"]]);
  });

  it("is the one the letters show", () => {
    const of = (text: string) =>
      read(paint(back(text), { x: 100 })).lines[0]!.runs[0]!.language;
    expect(of("گچ پژو می")).toBe("fa-IR");
    expect(of("ہے ٹھیک")).toBe("ur-PK");
    expect(of("שלום")).toBe("he-IL");
    expect(of("نص")).toBe("ar-SA");
  });
});

describe("the runs of a line", () => {
  it("one for each style, on the right words", () => {
    const line = [
      ...paint(back("تومان"), { x: 100 }),
      ...paint(" ", { x: 125 }),
      ...paint(back("هزار"), {
        x: 127.5,
        style: { color: "C00000", bold: true },
      }),
      ...paint(" ", { x: 147.5 }),
      ...paint(back("سه"), { x: 150 }),
    ];
    expect(
      read(line).lines[0]!.runs.map((r) => [r.text, r.color, r.bold]),
    ).toEqual([
      ["سه ", "000000", false],
      ["هزار ", "C00000", true],
      ["تومان", "000000", false],
    ]);
  });

  it("a space beside a link is no part of it, and one inside it is", () => {
    const href = "https://example.com/";
    const line = [
      ...paint(back("الآن"), { x: 100 }),
      ...paint(" ", { x: 120 }),
      ...paint(back("هذا موقعنا"), { x: 122.5, style: { href } }),
    ];
    expect(read(line).lines[0]!.runs.map((r) => [r.text, r.href])).toEqual([
      ["هذا موقعنا", href],
      [" الآن", undefined],
    ]);
  });

  it("a space between two links is of neither", () => {
    const [a, b] = ["https://example.com/a", "https://example.com/b"];
    const line = [
      ...paint(back("هنا"), { x: 100, style: { href: b } }),
      ...paint(" ", { x: 115 }),
      ...paint(back("موقع"), { x: 117.5, style: { href: a } }),
    ];
    expect(
      read(line).lines[0]!.runs.map((run) => [run.text, run.href]),
    ).toEqual([
      ["موقع", a],
      [" ", undefined],
      ["هنا", b],
    ]);
  });

  it("a space is in the style of the word that runs the same way", () => {
    const line = [
      ...paint(back("جديد"), { x: 100 }),
      ...paint(" ", { x: 120 }),
      ...paint("PDF", { x: 122.5, style: { color: "C00000" } }),
      ...paint(" ", { x: 137.5 }),
      ...paint(back("ملف"), { x: 140 }),
    ];
    expect(
      read(line, ELSEWHERE).lines[0]!.runs.map((run) => [run.text, run.color]),
    ).toEqual([
      ["ملف ", "000000"],
      ["PDF", "C00000"],
      [" جديد", "000000"],
    ]);
  });

  it("room between letters is kept, but not where letters join", () => {
    const spaced = (text: string) =>
      read([...back(text)].flatMap((c, i) => paint(c, { x: 100 + 6 * i })))
        .lines[0]!.runs[0]!.spacing;
    expect(spaced("שלום")).toBeGreaterThan(0.5);
    expect(spaced("كتاب")).toBe(0);
  });

  it("brackets face the way they are read", () => {
    expect(
      textsOf(paint(`(${back("أ")}) ${back("القسم")}`, { x: 100 })),
    ).toEqual(["القسم (أ)"]);
  });
});
