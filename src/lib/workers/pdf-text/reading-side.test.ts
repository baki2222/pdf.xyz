/**
 * A page that reads from the right, put in reading order (2026-12-27): its
 * pieces, its sides, and when it is left as it was. Real pages are in
 * `reading-recordings.test.ts`.
 */
import { describe, expect, it } from "vitest";
import type { FlowBlock, FlowLine, FlowPage, FlowWord } from "./parse";
import { flowInReadingOrder, mirrorBox } from "./reading-flow";
import { TooMuchWork } from "./reading-lines";
import { readingPage } from "./reading-side";

/** A word as the page draws it: `typed` with its letters the other way. */
const word = (
  typed: string,
  xMin: number,
  xMax: number,
  yMin = 100,
  height = 13,
): FlowWord => ({
  text: /[\u0590-\u08ff]/.test(typed) ? [...typed].reverse().join("") : typed,
  xMin,
  xMax,
  yMin,
  yMax: yMin + height,
});

function lineOf(words: FlowWord[]): FlowLine {
  return {
    xMin: Math.min(...words.map((w) => w.xMin)),
    xMax: Math.max(...words.map((w) => w.xMax)),
    yMin: Math.min(...words.map((w) => w.yMin)),
    yMax: Math.max(...words.map((w) => w.yMax)),
    words,
  } as FlowLine;
}

/** Words of `text` drawn from the right edge `x1`, or the left edge `x0`. */
function printed(text: string, x: number, y: number, fromRight = true) {
  let at = x;
  const words = text.split(" ").map((w) => {
    const width = 6 * w.length;
    const box = fromRight ? [at - width, at] : [at, at + width];
    at += (fromRight ? -1 : 1) * (width + 3);
    return word(w, box[0]!, box[1]!, y);
  });
  return lineOf(words.sort((a, b) => a.xMin - b.xMin));
}

const blockOf = (...lines: FlowLine[]) => ({ lines }) as FlowBlock;
const pageOf = (...blocks: FlowBlock[]) =>
  ({ pageNumber: 1, blocks }) as FlowPage;
const linesOf = (page: FlowPage) =>
  page.blocks.flatMap((b) =>
    b.lines.map((l) => l.words.map((w) => w.text).join(" ")),
  );

const HEBREW = "החברה מסכימה לשלם את הסכום";
const HEBREW_2 = "השוכר מתחייב לשמור על הנכס";

describe("a page of Hebrew", () => {
  it("is mirrored, and each word keeps where and how it is drawn", () => {
    const line = printed(HEBREW, 540, 100);
    const { page, mirror } = readingPage(
      pageOf(blockOf(line, printed(HEBREW_2, 540, 114))),
    );
    expect(linesOf(page)).toEqual([HEBREW, HEBREW_2]);
    const [read] = page.blocks[0]!.lines;
    const first = read!.words[0]!;
    const last = line.words.at(-1)!;
    expect(first.drawn).toEqual({
      text: last.text,
      box: [last.xMin, last.yMin, last.xMax, last.yMax],
      fromRight: true,
    });
    expect(first.xMin).toBeCloseTo(mirror! - last.xMax);
    expect(first.xMin).toBeLessThan(read!.words[1]!.xMin);
    expect(read!.ordered).toBe(true);
  });

  it("has its brackets the right way, however the file holds them", () => {
    const typed = "החברה (מסכימה) לשלם [את] הסכום";
    const mirror: Record<string, string> = {
      "(": ")",
      ")": "(",
      "[": "]",
      "]": "[",
    };
    const held = printed(typed, 540, 100);
    const drawn = {
      ...held,
      words: held.words.map((w) => ({
        ...w,
        text: [...w.text].map((c) => mirror[c] ?? c).join(""),
      })),
    };
    for (const line of [held, drawn])
      expect(linesOf(readingPage(pageOf(blockOf(line))).page)).toEqual([typed]);
  });

  it("joins a list's number that a tab cut off", () => {
    const { page } = readingPage(
      pageOf(
        blockOf(printed(HEBREW, 520, 100), printed("1.", 540, 100)),
        blockOf(printed(HEBREW_2, 520, 130)),
      ),
    );
    expect(linesOf(page)[0]).toBe(`1. ${HEBREW}`);
  });
});

describe("a line with a name in the other script", () => {
  it.each([
    ["البرنامج: Microsoft Word", true],
    ["نظام Windows Server Pro", true],
    ["Company: شركة النور للتجارة", false],
  ])("%s", (typed, fromRight) => {
    // As the page shows it: each script in its own order, on its own side.
    const words = typed.split(" ");
    const arabic = words.filter((w) => /[\u0600-\u06ff]/.test(w)).reverse();
    const latin = words.filter((w) => !/[\u0600-\u06ff]/.test(w));
    const drawn = [...latin, ...arabic].join(" ");
    const page = pageOf(
      blockOf(printed("توافق الشركة على دفع المبلغ", 540, 100)),
      blockOf(printed("يلتزم الطرف بكل ما ورد", 540, 130)),
      blockOf(printed(drawn, fromRight ? 300 : 60, 160, false)),
    );
    expect(linesOf(readingPage(page).page)[2]).toBe(typed);
  });
});

describe("Hebrew in an English page", () => {
  const english = blockOf(
    printed("The tenant agrees to it", 60, 100, false),
    printed("and pays on the first day", 60, 114, false),
  );

  it("two cells of a row stay where they are, each read by itself", () => {
    const row = lineOf([
      word("Item", 60, 84, 140),
      word("שולחן", 160, 190, 140),
      word("כיסא", 260, 284, 140),
    ]);
    const { page, mirror } = readingPage(pageOf(english, blockOf(row)));
    expect(mirror).toBeNull();
    expect(linesOf(page)[2]).toBe("Item שולחן כיסא");
  });

  it("a word cut in two there is one word", () => {
    const row = lineOf([
      word("Signed", 60, 96, 140),
      word("לום", 100, 118, 140),
      word("ש", 118.3, 124, 140),
      word("here", 128, 152, 140),
    ]);
    const { page } = readingPage(pageOf(english, blockOf(row)));
    expect(linesOf(page)[2]).toBe("Signed שלום here");
  });
});

describe("a contract in English and Arabic", () => {
  const ENGLISH = "The company agrees to pay the amount";
  const ARABIC = "توافق الشركة على دفع المبلغ";

  it("side by side: each column in its own order", async () => {
    const rows = [100, 114, 128];
    const page = pageOf(
      blockOf(...rows.map((y) => printed(ENGLISH, 40, y, false))),
      blockOf(...rows.map((y) => printed(ARABIC, 560, y))),
    );
    const { page: read, mirror } = readingPage(page);
    // More English words than Arabic ones.
    expect(mirror).toBeNull();
    expect(linesOf(read)).toEqual([
      ...rows.map(() => ENGLISH),
      ...rows.map(() => ARABIC),
    ]);
    const flow = await flowInReadingOrder({ pageCount: 1, pages: [page] });
    const text = flow.pages[0]!.paragraphs.flat().join("\n");
    expect(text).toContain(ENGLISH);
    expect(text).toContain(ARABIC);
    // Neither language is in the middle of the other's line.
    for (const cell of flow.pages[0]!.paragraphs.flat())
      expect(/[A-Za-z]/.test(cell) && /[\u0600-\u06ff]/.test(cell)).toBe(false);
  });

  it("as rows of a table: the English cell stays apart from the Arabic one", () => {
    const row = (y: number) =>
      lineOf([
        ...printed("Total amount", 40, y, false).words,
        ...printed("المبلغ الإجمالي", 560, y).words,
      ]);
    const { page } = readingPage(pageOf(blockOf(row(100), row(130))));
    for (const line of page.blocks[0]!.lines)
      expect(line.words.map((w) => w.text)).toEqual([
        "Total",
        "amount",
        "المبلغ",
        "الإجمالي",
      ]);
  });
});

describe("pieces that poppler cuts off", () => {
  it("a raised end of a word goes to the line that has room for it", () => {
    // Two lines of Urdu; the end of a word of the LOWER one stands between
    // them, nearer to the upper one, which has a word in that place.
    const upper = printed("کمپنی رقم ادا کرنے پر متفق", 540, 100);
    const lower = lineOf([
      word("کرایہ", 500, 540, 116),
      word("جائید", 462, 492, 116),
      word("حفاظت", 400, 440, 116),
    ]);
    const end = lineOf([word("اد", 443, 460, 107.7)]);
    const { page } = readingPage(
      pageOf(blockOf(upper), blockOf(end), blockOf(lower)),
    );
    const lines = linesOf(page);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("کمپنی رقم ادا کرنے پر متفق");
    expect(lines[1]!.replaceAll("\u200c", "")).toMatch(
      /^کرایہ جائید ?اد حفاظت$/,
    );
  });

  it("a letter drawn with no width goes into the word it stands in", () => {
    const line = printed(HEBREW, 540, 100);
    const home = line.words[2]!;
    const loose = word("ף", home.xMin + 5, home.xMin + 5.01, 100);
    const { page } = readingPage(
      pageOf(blockOf(line), blockOf(lineOf([loose]))),
    );
    expect(linesOf(page)).toHaveLength(1);
    expect(linesOf(page)[0]).toContain("ף");
    expect(linesOf(page)[0]!.split(" ")).toHaveLength(5);
  });
});

describe("vowel signs in words of their own", () => {
  const FATHA = "\u064e";

  it("a sign alone goes on the letter it stands over, however wide it is", () => {
    const line = printed("توافق الشركة على دفع المبلغ", 540, 100);
    const home = line.words[2]!;
    // The word's second letter from the right, with a sign of its own width.
    const x = home.xMax - 9;
    const sign = word(FATHA, x - 2, x + 2, 97);
    const { page } = readingPage(
      pageOf(blockOf(line), blockOf(lineOf([sign]))),
    );
    expect(linesOf(page)).toEqual([`توافق الشركة عل${FATHA}ى دفع المبلغ`]);
  });

  it("a word cut at a letter with a sign is one, and plain words stay two", () => {
    const cut = (sign: string, gap: number, up = 0) => {
      const line = printed("توافق الشركة على دفع المبلغ", 540, 100);
      const at = line.words[0]!.xMin;
      line.words.unshift(word("هما", at - gap - 18, at - gap));
      line.words[1]!.text = sign + line.words[1]!.text;
      line.words[1]!.yMin -= up;
      return linesOf(
        readingPage(pageOf(blockOf(lineOf(line.words)))).page,
      )[0]!.split(" ").length;
    };
    // The letters are 10 high: a tenth of that is a gap inside a word only
    // beside a sign.
    expect(cut(FATHA, 1)).toBe(5);
    expect(cut("", 1)).toBe(6);
    expect(cut(FATHA, 3)).toBe(6);
    // A sign makes its word's box higher, not the gap inside a word wider.
    expect(cut(FATHA, 2, 13)).toBe(6);
  });
});

describe("a page that is left as it was", () => {
  const page = pageOf(
    blockOf(printed(HEBREW, 540, 100), printed(HEBREW_2, 540, 114)),
  );

  it("because all its Arabic or Hebrew is turned on the page", () => {
    const up = lineOf([
      word("הסכם", 20, 33, 400, 40),
      word("שכירות", 20, 33, 340, 50),
    ]);
    const turned = pageOf(
      blockOf(up),
      blockOf(printed("An upright line", 60, 100, false)),
    );
    expect(readingPage(turned).page).toBe(turned);
    // The control: the same words upright are read.
    expect(readingPage(page).page).not.toBe(page);
  });

  it("because it has only digits or a currency sign of Arabic, no letter", () => {
    const english = (last: string) =>
      pageOf(
        blockOf(printed("The tenant pays each month", 60, 100, false)),
        blockOf(printed(last, 60, 130, false)),
      );
    for (const last of [
      "Room ١٢٣ costs ٤٥٦",
      "Page ۵",
      "It is 350 \ufdfc each",
    ]) {
      const own = english(last);
      expect(readingPage(own).page).toBe(own);
    }
    // The control: one letter is enough.
    const lettered = english("Section ב of the law");
    expect(readingPage(lettered).page).not.toBe(lettered);
  });

  it("because a letter would be lost: neither way of reading keeps them all", () => {
    const ways: boolean[] = [];
    const loses = (own: FlowPage, mend: boolean) => {
      ways.push(mend);
      return {
        page: { ...own, blocks: [blockOf(own.blocks[0]!.lines[0]!)] },
        mirror: 600,
      };
    };
    expect(readingPage(page, undefined, loses)).toEqual({ page, mirror: null });
    expect(ways).toEqual([true, false]);
  });

  it("but the second way is taken where only the first one loses a letter", () => {
    const real = readingPage(page);
    const read = readingPage(page, undefined, (own, mend) =>
      mend ? { page: { ...own, blocks: [] }, mirror: 600 } : real,
    );
    expect(read).toBe(real);
  });

  it("because it takes more work than a page does", () => {
    expect(readingPage(page, 3)).toEqual({ page, mirror: null });
    expect(readingPage(page, 3).page).toBe(page);
    const breaks = () => {
      throw new Error("not a limit");
    };
    expect(() => readingPage(page, undefined, breaks)).toThrow("not a limit");
    expect(new TooMuchWork()).toBeInstanceOf(Error);
  });

  it.each([
    ["words in one place", () => [150, 100] as const],
    ["words far off the page", (i: number) => [i * 1e300, -i * 1e300] as const],
  ])("a small crafted page of thousands of %s ends", (_, at) => {
    const many = Array.from({ length: 6_000 }, (_, i) => {
      const [x, y] = at(i);
      return blockOf(lineOf([word("אב", x, x + 12, y)]));
    });
    const crafted = pageOf(...many);
    const read = readingPage(crafted);
    expect(read.page.blocks.length).toBeGreaterThan(0);
  });
});

describe("mirrorBox", () => {
  it("turned twice is the same box", () => {
    const box = [10, 20, 60, 30] as const;
    expect(mirrorBox(box, 600)).toEqual([540, 20, 590, 30]);
    expect(mirrorBox(mirrorBox(box, 600), 600)).toEqual([...box]);
  });
});
