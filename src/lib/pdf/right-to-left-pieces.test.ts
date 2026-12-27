// @vitest-environment node
import { describe, expect, it } from "vitest";
import { itemsOfPieces, type Piece } from "@/tests/right-to-left-items";
import { tablesOfPage } from "./pdf-to-markdown-tables";
import { readingItems } from "./right-to-left";
import { lanesOf } from "./right-to-left-lanes";
import { textItemsToPlainText } from "./text";

/**
 * Lines from the right that came out wrong, or worse than before, when the
 * reader met files it was not made with (2026-12-27). Each is cut out of a page
 * of Chrome, Word or pdf-lib. Pieces are in the order the file draws them.
 */
const readAs = (pieces: readonly Piece[], named = false) =>
  textItemsToPlainText(readingItems(itemsOfPieces(pieces), named)).trim();
/** A line that makes the page one that is read from the right. */
const RIGHT_PAGE = [820, 800, 780, 760].flatMap((y): Piece[] => [
  ["هذا النص مكتوب من اليمين", 100, 440, y],
  ["", 100, 0, y],
]);
/** Lines of an English page, from its left edge. */
const LEFT_PAGE: Piece[] = [
  ["Minutes of the meeting on Monday", 60, 170, 760],
  ["", 60, 0, 760],
  ["The next one is in Room 4", 60, 140, 740],
  ["", 60, 0, 740],
];
const lastLine = (page: readonly Piece[], line: readonly Piece[]) =>
  readAs([...page, ...line])
    .split("\n")
    .at(-1);

describe("a file that names its letters", () => {
  // Chrome draws a word in parts where its letters do not join. "ال" at the
  // end of "أموال" was taken for the one shape that is lam and alef.
  it.each([
    [
      "جوال",
      [
        ["ج", 545, 8],
        ["و", 540, 5],
        ["ال", 529, 11],
      ],
    ],
    [
      "سؤال",
      [
        ["س", 545, 12],
        ["ؤ", 540, 5],
        ["ال", 529, 11],
      ],
    ],
    [
      "مثلا",
      [
        ["م", 547, 6],
        ["ث", 543, 4],
        ["لا", 534, 9],
      ],
    ],
    [
      "ولا",
      [
        ["و", 507, 5],
        ["لا", 499, 8],
      ],
    ],
    ["ريال", [["ريال", 500, 14]]],
  ] as [string, Piece[]][])("%s", (word, pieces) => {
    expect(readAs(pieces, true)).toBe(word);
  });

  it("has no space before a letter with a sign, nor under one", () => {
    const pointed: Piece[] = [
      ["ה\u05b8", 111, 9],
      // A sign's own width is not in the letter's: 3 points of no gap.
      ["א\u05b8", 99, 9],
      ["רץ", 86, 13],
    ];
    expect(readAs(pointed, true).normalize("NFC")).toBe("ה\u05b8א\u05b8רץ");
    // Here there is something without a letter in the gap: the page's space.
    const blank = { ...itemsOfPieces([[".", 108, 3]])[0]!, str: "" };
    const items = itemsOfPieces(pointed);
    items.splice(1, 0, blank);
    expect(
      textItemsToPlainText(readingItems(items, true)).normalize("NFC"),
    ).toBe("ה\u05b8 א\u05b8רץ");
    // pdf.js puts a space where a sign moved the pen: it lies on the letter.
    const comma: Piece[] = [
      ["اللَّهُ", 103, 11],
      [" ", 103.2, 4.5],
      ["،", 99, 4.2],
    ];
    expect(readAs(comma, true)).toBe("اللَّهُ،");
    // One of the page lies on the letter after it, which is given too wide.
    expect(readAs([comma[0]!, [" ", 99.4, 5], ["و", 93, 9.3]], true)).toBe(
      "اللَّهُ و",
    );
  });
});

describe("a space of the file's own", () => {
  it("counts in a line that is drawn from the left as well", () => {
    // Word stretches the letters of a line and leaves its spaces narrow.
    expect(
      readAs([
        ["من كل", 100, 17],
        [" ", 117, 0.6],
        ["السفن", 117.6, 23],
        [" ", 140.6, 0.5],
        ["وتستقبل", 141.1, 40],
      ]),
    ).toBe("وتستقبل السفن من كل");
  });
});

describe("two cells whose text overlaps", () => {
  // The text is too long for its column. The letters of the two were mixed:
  // "2,N00o0o.r0 0Trading".
  const row: Piece[] = [
    ["17/03/2026", 485, 60],
    ["حوالة", 420, 25],
    ["إلى", 400, 16],
    ["Noor Trading LLC", 302, 94],
    ["2,000.00", 297, 48],
    ["18,215.25", 90, 55],
  ];
  it.each([
    ["from the right", row],
    ["from the left", [...row].sort((a, b) => a[1] - b[1])],
  ])("are each in one piece, drawn %s", (_, pieces) => {
    const text = lastLine(RIGHT_PAGE, pieces);
    expect(text).toBe(
      "17/03/2026 حوالة إلى Noor Trading LLC 2,000.00 18,215.25",
    );
  });

  it("also when they do no more than touch", () => {
    // "500.00ATM": the amount is the next cell, and was drawn after it.
    const touching: Piece[] = [
      ["سحب نقدي", 384, 60],
      ["ATM 0231", 344, 36],
      ["500.00", 308, 36.7],
    ];
    expect(lastLine(RIGHT_PAGE, touching)).toBe("سحب نقدي ATM 0231 500.00");
  });

  it("and stand side by side for a table", () => {
    const boxes = readingItems(itemsOfPieces([...RIGHT_PAGE, ...row]))
      .filter(({ str, transform }) => {
        return String(str).trim() && (transform as number[])[5] === 700;
      })
      .map(({ transform, width }) => {
        const x = (transform as number[])[4]!;
        return [x, x + Number(width)] as const;
      });
    expect(boxes.length).toBeGreaterThanOrEqual(4);
    boxes.slice(1).forEach(([x], i) => {
      expect(x).toBeGreaterThanOrEqual(boxes[i]![1] - 0.01);
    });
  });

  it("also when each letter is a piece of its own", () => {
    const letters = (text: string, x: number): Piece[] =>
      [...text].flatMap((ch, i): Piece[] => [[ch, x + i * 6, 6]]);
    expect(
      lastLine(RIGHT_PAGE, [
        ["حوالة", 420, 25],
        ...letters("Noor Trading LLC", 316),
        ...letters("2,000.00", 290),
      ]),
    ).toBe("حوالة Noor Trading LLC 2,000.00");
  });
});

describe("numbers", () => {
  it("one whose digits are drawn from the right is no date in parts", () => {
    const digits = [..."12,450.00"].reverse();
    const drawn = digits.map((ch, i): Piece => [ch, 480 - i * 6, 6]);
    expect(lastLine(RIGHT_PAGE, [["الرصيد", 500, 40], ...drawn])).toBe(
      "الرصيد 12,450.00",
    );
  });

  it("a phone number by itself is read from the right with its line", () => {
    const line = (str: string): Piece[] => [[str, 470, 75]];
    expect(lastLine(RIGHT_PAGE, line("1234 555 3 972+"))).toBe(
      "+972 3 555 1234",
    );
    expect(lastLine(RIGHT_PAGE, line("120.50-"))).toBe("-120.50");
  });

  it("a sign that was drawn before its number stands before it", () => {
    // Word: the "$" first, at the right.
    const sign: Piece = ["$", 540, 6];
    const number: Piece = ["199.00", 510, 30];
    expect(lastLine(RIGHT_PAGE, [sign, number])).toBe("$199.00");
    expect(lastLine(RIGHT_PAGE, [number, sign])).toBe("199.00$");
    expect(lastLine(RIGHT_PAGE, [["-", 546, 4], sign, number])).toBe(
      "-$199.00",
    );
  });

  it("the dots of a contents page stand between a title and its page", () => {
    expect(
      readAs([
        ["المقدمة", 509, 26],
        ["....................", 123, 384],
        ["1", 116, 6],
      ]),
    ).toBe("المقدمة ....................1");
    // Nor do they go to a number that the title ends in.
    expect(
      readAs([
        ["الفصل", 509, 26],
        [" ", 506, 3],
        ["3", 500, 6],
        ["....................", 123, 377],
        ["12", 110, 12],
      ]),
    ).toBe("الفصل 3....................12");
    // Those that end a sentence are still the number's.
    expect(
      readAs([
        ["2026", 130, 24],
        [".", 126, 3],
        ["سنة", 160, 20],
      ]),
    ).toBe("سنة 2026.");
  });
});

describe("a line in Latin letters on a page from the right", () => {
  it.each([
    [
      "3. Smith, J. (2020), Ports of the Gulf, p. 12.",
      [
        [".Smith, J. (2020), Ports of the Gulf, p. 12", 425, 121],
        [" ", 546, 2],
        [".", 547.6, 2],
        ["3", 549.5, 4],
      ],
    ],
    [
      "This page is confidential and may not be copied.",
      [[".This page is confidential and may not be copied", 300, 245]],
    ],
    // The last lines of two sentences, and what does start with a full stop.
    ["15 days of signature.", [[".15 days of signature", 440, 105]]],
    ["and may not be copied.", [[".and may not be copied", 440, 105]]],
    [".docx or .pdf", [[".docx or .pdf", 480, 65]]],
    [
      "A name of .local is fine here",
      [["A name of .local is fine here", 400, 145]],
    ],
    [".15 USD", [[".15 USD", 500, 45]]],
    [".NET Framework 4.8", [[".NET Framework 4.8", 450, 95]]],
    [
      "IBAN: SA44 2000 0001 2345",
      [
        ["IBAN", 507, 28],
        [":", 504, 3],
        ["SA44 2000 0001 2345", 380, 120],
      ],
    ],
    [
      "1) Annual report",
      [
        ["Annual report", 450, 80],
        [" ", 530, 5],
        ["(1", 535, 10],
      ],
    ],
    // These are as they were typed.
    [".NET Framework 4.8", [[".NET Framework 4.8", 440, 105]]],
    ["Use version 3.5", [["Use version 3.5", 440, 105]]],
    ["See page 12.", [["See page 12.", 440, 105]]],
  ] as [string, Piece[]][])("%s", (typed, pieces) => {
    expect(lastLine(RIGHT_PAGE, pieces)).toBe(typed);
  });
});

describe("a line with an Arabic name on an English page", () => {
  it("starts at the left with the lines round it, whatever its signs show", () => {
    // Word put the signs with the names, and drew them on their other side.
    expect(
      lastLine(LEFT_PAGE, [
        ["Present", 60, 42],
        [" ", 102, 3],
        [": أحمد سالم,", 105, 46],
        ["Maria Lopez", 151, 66],
        [" ", 217, 3],
        [",", 220, 3],
        ["and", 224, 20],
        ["سارة علي.", 244, 41],
      ]),
    ).toMatch(/^Present .*أحمد سالم.*Maria Lopez.*and.*سارة علي/);
  });

  it.each([
    [
      "Word",
      [
        ["Total due to", 60, 63],
        [" ", 123, 3],
        ["مؤسسة النور:", 176, 53],
        ["1,250.00", 126, 47],
        [" ", 173, 3],
        ["USD", 232, 25],
      ],
    ],
    [
      "Chrome",
      [
        ["Total due to 1,250.00", 60, 112],
        [" ", 172, 3],
        ["مؤسسة النور:", 176, 53],
        [" ", 229, 3],
        ["USD", 232, 25],
      ],
    ],
  ] as [string, Piece[]][])(
    "has the amount after the name, as typed (%s)",
    (_, pieces) => {
      expect(lastLine(LEFT_PAGE, pieces)).toBe(
        "Total due to مؤسسة النور: 1,250.00 USD",
      );
    },
  );

  it("or by the order they are drawn in, where no colon shows it", () => {
    expect(
      lastLine(LEFT_PAGE, [
        ["We paid", 60, 38],
        [" ", 98, 3],
        ["مؤسسة النور", 160, 53],
        [" ", 157, 3],
        ["1,250.00", 104, 50],
        [" ", 213, 3],
        ["on Monday", 216, 52],
      ]),
    ).toBe("We paid مؤسسة النور 1,250.00 on Monday");
  });

  it("and one that was typed before it stays before it", () => {
    expect(
      lastLine(LEFT_PAGE, [
        ["We paid 1,250.00", 60, 112],
        [" ", 172, 3],
        ["مؤسسة النور", 176, 53],
      ]),
    ).toBe("We paid 1,250.00 مؤسسة النور");
  });
});

describe("signs and lines", () => {
  it("< and > open and close as they were typed", () => {
    expect(
      readAs([
        [">", 145, 7],
        ["المصدر", 117, 28],
        ["<", 110, 7],
      ]),
    ).toBe("<المصدر>");
  });

  it("lines without an end between them are not mixed", () => {
    // pdf.js gave none for a page that is drawn letter by letter.
    const line = (y: number): Piece[] => [
      ["ש", 537, 7, y],
      ["ל", 532, 5, y],
      ["ו", 529, 3, y],
      ["ם", 523, 6, y],
    ];
    expect(readAs([...line(700), ...line(676)]).split("\n")).toEqual([
      "שלום",
      "שלום",
    ]);
  });

  it("nor are lines from the left on such a page", () => {
    const text = readAs([
      ["Notes of the meeting", 60, 100, 700],
      ["Next Monday at ten", 60, 95, 676],
      ["سلام", 60, 20, 652],
    ]);
    expect(text.split("\n").slice(0, 2)).toEqual([
      "Notes of the meeting",
      "Next Monday at ten",
    ]);
  });

  it("the word riyal, one shape that is given in two pieces, is a word", () => {
    expect(
      readAs([
        ["الخصم", 500, 30],
        ["ل ", 444.7, 3.3],
        ["اير", 444.6, 14.7],
      ]),
    ).toBe("الخصم ريال");
  });
});

describe("a cell of a table in two fonts", () => {
  it("has no space that is not on the page", () => {
    const row = (y: number, name: string, amount: string): Piece[] => [
      [name, 470, 60, y],
      ["السعر (", 330, 30, y],
      ["USD", 311, 19, y],
      [")", 308, 3, y],
      [amount, 150, 35, y],
      ["", 150, 0, y],
    ];
    const items = itemsOfPieces([
      ...row(700, "طابعة", "746.25"),
      ...row(680, "حبر", "93.71"),
      ...row(660, "ورق", "12.50"),
    ]).map((item) => (item.str === "USD" ? { ...item, fontName: "G" } : item));
    const [table] = tablesOfPage(readingItems(items), 1);
    expect(table?.rows[0]).toEqual(["طابعة", "السعر (USD)", "746.25"]);
  });
});

describe("pages with as many words of each direction", () => {
  const line = (y: number, ...pieces: [string, number, number][]): Piece[] => [
    ...pieces.map(([text, x, width]): Piece => [text, x, width, y]),
    ["", pieces[0]![1], 0, y],
  ];

  it("starts at the left where its lines do, whichever has more words", () => {
    // "Invoice / فاتورة" was "فاتورة / Invoice".
    const text = readAs([
      ...line(780, ["Invoice /", 43, 36], [" ", 79, 4], ["فاتورة", 83, 18]),
      ...line(755, ["Customer:", 43, 45], [" ", 88, 4], ["شركة الأفق", 92, 36]),
      ...line(730, ["Address:", 43, 40], [" ", 83, 4], ["شارع الملك", 87, 48]),
    ]);
    expect(text.split("\n")).toEqual([
      "Invoice / فاتورة",
      "Customer: شركة الأفق",
      "Address: شارع الملك",
    ]);
  });

  it("and so does a line whose signs show the other side", () => {
    const text = readAs([
      ...line(780, ["Invoice /", 43, 36], [" ", 79, 4], ["فاتورة", 83, 18]),
      ...line(755, ["Customer:", 43, 45], [" ", 88, 4], ["شركة الأفق", 92, 36]),
      ...line(730, ["Address:", 43, 40], [" ", 83, 4], ["شارع الملك", 87, 48]),
      ...line(
        700,
        ["Present", 43, 42],
        [" ", 85, 3],
        [": أحمد سالم,", 88, 46],
        ["Maria Lopez", 134, 66],
      ),
    ]);
    expect(text.split("\n").at(-1)).toMatch(/^Present .*أحمد سالم.*Maria/);
  });

  // Two cells of a row after `lines`: which is the first shows the side.
  const firstOf = (lines: Piece[]) => {
    const row = line(600, ["12", 60, 12], [" ", 72, 328], ["34", 400, 12]);
    return readAs([...lines, ...row])
      .split("\n")
      .at(-1);
  };

  it("starts at the right where the other words are few", () => {
    // Lines of Arabic that a program put at the left edge.
    const lines = [780, 760, 740, 720].flatMap((y, i) =>
      line(y, ["هذا النص مكتوب من اليمين", 60, 100 + 20 * i]),
    );
    const few = line(700, ["Dubai", 60, 30]);
    expect(firstOf([...lines, ...few])).toBe("34 12");
  });

  it("goes by its words where the lines are full", () => {
    const full = [780, 760, 740].flatMap((y) =>
      line(
        y,
        ["The word is", 60, 250],
        ["سلام مرحبا", 313, 90],
        ["today", 406, 6],
      ),
    );
    expect(firstOf(full)).toBe("12 34");
  });

  it("starts at the right where its lines do", () => {
    const text = readAs([
      ...line(780, ["هذه نسخة من الاتفاقية", 443, 110]),
      ...line(755, [".This agreement is made in two copies", 353, 200]),
      ...line(730, ["?Is it signed", 480, 73]),
      ...line(705, ["يحتفظ كل طرف بنسخة", 453, 100]),
    ]);
    expect(text.split("\n").slice(1, 3)).toEqual([
      "This agreement is made in two copies.",
      "Is it signed?",
    ]);
  });
});

describe("a slanted word", () => {
  it("does not keep its line from being read", () => {
    // Chrome slants a font that has no italic letters.
    const items = itemsOfPieces([
      ["المبلغ", 530, 24],
      [" ", 527, 3],
      ["فقط", 508, 18],
      [" ", 505, 3],
      ["1,450.75", 465, 38],
      [" ", 462, 3],
      ["ريالا", 440, 20],
    ]).reverse();
    expect(items.some((item) => item.str === "فقط")).toBe(true);
    const slanted = items.map((item) => {
      if (item.str !== "فقط") return item;
      const [a, b, , d, x, y] = item.transform as number[];
      return { ...item, transform: [a, b, 0.33 * d!, d, x, y] };
    });
    expect(textItemsToPlainText(readingItems(slanted)).trim()).toBe(
      "المبلغ فقط 1,450.75 ريالا",
    );
  });
});

describe("numbers with their signs", () => {
  it("a degree sign stays behind its number", () => {
    expect(
      readAs([
        ["37.5\u00b0", 513, 22],
        [" ", 535, 3],
        ["חום", 538, 16],
      ]),
    ).toBe("חום 37.5\u00b0");
  });

  it("a percent sign that was typed first stays first", () => {
    const line = (sign: number, number: number): Piece[] => [
      ["\u0665\u0660", number, 10],
      ["نسبة", 592, 14],
      [" ", 589.5, 3],
      ["\u066a", sign, 5],
    ];
    expect(readAs(line(584.5, 574.5))).toBe("نسبة \u066a\u0665\u0660");
    expect(readAs(line(574.5, 579.5))).toBe("نسبة \u0665\u0660\u066a");
  });

  it("two numbers in Persian digits, alone in a cell, stand as drawn", () => {
    const [from, to] = ["\u06f1\u06f3\u06f9\u06f8", "\u06f1\u06f4\u06f0\u06f3"];
    const alone: Piece[] = [
      [from, 561, 21],
      ["-", 582, 3],
      [to, 585, 21],
    ];
    expect(lastLine(RIGHT_PAGE, alone)).toBe(`${from}-${to}`);
    // After a word they are drawn the other way round.
    const after: Piece[] = [
      [to, 546, 21],
      ["-", 567, 3],
      [from, 570, 21],
      [" ", 591, 3],
      ["سال", 594, 12],
    ];
    expect(lastLine(RIGHT_PAGE, after)).toBe(`سال ${from}-${to}`);
  });
});

describe("a sign beside a word", () => {
  it("a bracket that the next line closes stays open", () => {
    const start: Piece[] = [
      ["المجموع 5", 500, 40],
      ["(", 493, 4],
    ];
    expect(lastLine(RIGHT_PAGE, start)).toBe("المجموع 5 (");
  });

  it("a bracket that the line before opened is closed", () => {
    const end: Piece[] = [[".(5-7%", 500, 40]];
    expect(lastLine(RIGHT_PAGE, end)).toBe("5-7%).");
  });

  it("has no space that stands at the other side of the word", () => {
    // Word: pdf.js gives the space at the right of the letter as its last.
    expect(
      readAs([
        ["טיסה", 513, 22],
        ["LY-008", 476.6, 33.6],
        ["מ ", 466.9, 6.6],
        ["-", 463.2, 3.7],
        ["TLV", 444, 19.2],
      ]),
    ).toBe("טיסה LY-008 מ-TLV");
  });

  it("a full stop at the right of one word closes it", () => {
    // The last line of a Hebrew paragraph that starts at the left.
    expect(
      readAs([
        ["החתימה", 305, 39.5],
        [".", 344.5, 3],
      ]),
    ).toBe("החתימה.");
  });
});

describe("lanesOf", () => {
  const piece = (nth: number, text: string, x0: number, x1: number) => ({
    ...{ nth, text, x0, x1 },
    em: 10,
  });
  const word = piece(0, "Trading", 100, 140);

  it("parts two words at one place", () => {
    expect(lanesOf([word, piece(1, "12,450.00", 110, 150)])).toHaveLength(2);
  });

  it("keeps a sign on its word, and a word in the gap left for it", () => {
    expect(lanesOf([word, piece(1, "...", 110, 150)])).toHaveLength(1);
    expect(lanesOf([piece(1, "...", 90, 130), word])).toHaveLength(1);
    const withGap = piece(0, "Noor Trading", 100, 200);
    expect(lanesOf([withGap, piece(1, "and", 120, 135)])).toHaveLength(1);
  });

  it("takes no line of more pieces or letters than a page has", () => {
    const many = (count: number, text: string) =>
      Array.from({ length: count }, (_, i) => piece(i, text, 100, 140));
    expect(lanesOf(many(60, "ab")).length).toBeGreaterThan(1);
    expect(lanesOf(many(600, "ab"))).toHaveLength(1);
    expect(lanesOf(many(60, "ab".repeat(200)))).toHaveLength(1);
  });
});
