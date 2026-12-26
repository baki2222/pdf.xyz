/**
 * In which order a page is read, what stands on one line with what, and where
 * a line ended (`./page-order`, `./ended-lines`, through `flowText`).
 *
 * The pages are captures (`src/tests/captured-pages.ts`): what each was made
 * from is known, so the figures below are measured against the page's own
 * writer, not against this code. The shapes further down are drawn here, one
 * for each property a rule rests on, with the same shape short of it beside.
 */
import { describe, expect, it } from "vitest";
import {
  capturedPage,
  capturedPages,
  type CapturedPage,
} from "@/tests/captured-pages";
import { flowText } from "./flow";
import { orderBlocks } from "./page-order";
import type { FlowBlock, FlowLine } from "./parse";

const { live, standIn } = capturedPages();

const read = (page: Pick<CapturedPage, "blocks">): string[] =>
  flowText(capturedPage(page)).pages.flatMap((p) =>
    p.paragraphs.map((cells) => cells.join("\t")),
  );
const plain = (s: string) => s.replace(/\s+/g, " ").trim();

/** How many of `want` are whole paragraphs, and how often the order jumps. */
function against(want: readonly string[], got: readonly string[]) {
  const text = got.map(plain);
  const places = new Map<string, number[]>();
  text
    .join(" ")
    .split(" ")
    .forEach((w, i) => {
      const at = places.get(w);
      if (at) at.push(i);
      else places.set(w, [i]);
    });
  let at = -1;
  let jumps = 0;
  for (const w of want.join(" ").split(" ")) {
    const all = places.get(w) ?? [];
    if (all.includes(at + 1)) at += 1;
    else if (all.length > 0) {
      jumps += 1;
      at = all.find((i) => i > at) ?? all[0]!;
    }
  }
  return { whole: want.filter((p) => text.includes(p)).length, jumps };
}

/**
 * Whole paragraphs and jumps, until 2026-12-26 and since. What is still not
 * whole is a paragraph that runs on in the next column (two paragraphs, as
 * before), and:
 *  - `invoice-halves`: made half by half, printed row by row. It is read row
 *    by row, as it was.
 *  - `paper-headings-level`: made section by section over a page of two
 *    columns. It is read column by column.
 *  - `paper-bengali`: one word whose letters poppler orders otherwise.
 */
const PAGES: Record<string, [before: string, now: string]> = {
  "contract-lettered": ["3 of 12, 0", "12 of 12, 0"],
  "contract-numbers": ["1 of 6, 11", "6 of 6, 0"],
  "contract-one-line-clauses": ["8 of 8, 0", "8 of 8, 0"],
  "cv-dates": ["5 of 8, 0", "8 of 8, 0"],
  "cv-sidebar": ["10 of 19, 0", "19 of 19, 0"],
  "form-answers": ["6 of 6, 2", "6 of 6, 0"],
  interview: ["1 of 5, 0", "5 of 5, 0"],
  "invoice-halves": ["0 of 14, 12", "0 of 14, 12"],
  "letter-address": ["7 of 12, 0", "12 of 12, 0"],
  letterhead: ["4 of 12, 0", "12 of 12, 0"],
  "list-outside": ["7 of 7, 0", "7 of 7, 0"],
  "margin-notes": ["1 of 5, 0", "5 of 5, 0"],
  "newsletter-three": ["10 of 11, 3", "10 of 11, 0"],
  "paper-abstract": ["12 of 13, 0", "12 of 13, 0"],
  "paper-bengali": ["6 of 7, 1", "6 of 7, 1"],
  "paper-figure-middle": ["7 of 8, 9", "7 of 8, 0"],
  "paper-headings-level": ["11 of 11, 8", "11 of 11, 3"],
  "paper-title": ["14 of 15, 0", "14 of 15, 0"],
  poem: ["2 of 14, 0", "14 of 14, 0"],
  "prose-one-column": ["7 of 7, 0", "7 of 7, 0"],
  recipe: ["7 of 12, 3", "12 of 12, 0"],
  timetable: ["7 of 7, 0", "7 of 7, 0"],
  "two-columns-no-title": ["6 of 6, 0", "6 of 6, 0"],
  "two-columns-uneven": ["8 of 8, 3", "8 of 8, 0"],
  "word-contract": ["1 of 6, 11", "6 of 6, 0"],
  "word-letter": ["12 of 12, 0", "12 of 12, 0"],
  "word-newsletter": ["7 of 11, 3", "7 of 11, 0"],
  "word-paper": ["12 of 13, 0", "12 of 13, 0"],
};

describe("pages as the production reader captured them", () => {
  it("has a figure for every captured page", () => {
    expect(Object.keys(PAGES).sort()).toEqual(Object.keys(live).sort());
  });

  it.each(Object.entries(PAGES))("%s", (name, [, now]) => {
    const page = live[name]!;
    const { whole, jumps } = against(page.paragraphs, read(page));
    expect(`${whole} of ${page.paragraphs.length}, ${jumps}`).toBe(now);
  });

  it("POSITIVE CONTROL: two paragraphs changed about are seen as jumps, a cut one as not whole", () => {
    const { paragraphs } = live["contract-numbers"]!;
    const [a, b, c, ...rest] = paragraphs;
    expect(against(paragraphs, paragraphs)).toEqual({ whole: 6, jumps: 0 });
    expect(against(paragraphs, [a!, c!, b!, ...rest]).jumps).toBeGreaterThan(0);
    const words = b!.split(" ");
    const cut = [words.slice(0, 9).join(" "), words.slice(9).join(" ")];
    expect(against(paragraphs, [a!, ...cut, c!, ...rest]).whole).toBe(5);
  });

  it("a clause's number stands before its clause, a tab between them", () => {
    const got = read(live["contract-numbers"]!);
    expect(got).toHaveLength(6);
    for (const clause of got.slice(1))
      expect(clause).toMatch(/^\d\.\d\tItem\d+ /);
  });
});

describe("pages made to be read wrong", () => {
  it.each(Object.entries(standIn))("%s", (_, page) => {
    expect(read(page).map(plain)).toEqual(page.paragraphs);
  });
});

/** Letters 10 high, 5 wide, a space of 3: a line of `text` from `x`. */
const drawn = (text: string, x: number, y: number, size = 10) => {
  let at = x;
  const words = text.split(" ").map((w) => {
    const from = at;
    const to = from + (w.length * size) / 2;
    at = to + 0.3 * size;
    return `${from} ${to} ${w}`;
  });
  return `${y} ${y + size}|${words.join("|")}`;
};
const width = (text: string) => text.length * 5 - 2 * text.split(" ").length;
/** One block: lines 14 apart. */
const block = (lines: readonly string[], x: number, y: number, size = 10) =>
  lines.map((l, i) => drawn(l, x, y + i * 14, size));
/** The same, each line ending at `right`. */
const flushRight = (lines: readonly string[], right: number, y: number) =>
  lines.map((l, i) => drawn(l, right - width(l) - 2, y + i * 14));

const PROSE = [
  "the ferry leaves the harbour every morning at",
  "seven and comes back at noon when the tide is",
  "low, so that the market can open in the yard",
  "behind the school and the boats can be washed.",
];
const MORE = [
  "nobody on the island owns a car, and the road",
  "from the pier to the village is walked by all",
  "who live there, in the rain as well as in the",
  "sun, with a cart for whatever is too heavy.",
];
const THIRD = [
  "when the wind is from the north the boats are",
  "kept in, and the men who mend the nets sit in",
  "the hall with the door shut and tell the same",
  "old stories to the children, who know them all.",
];
const FOURTH = [
  "the paper is printed on the mainland and gets",
  "here a day late, which is no trouble to those",
  "who read it, since hardly anything it says is",
  "about them and none of it cannot wait a while.",
];
const one = (lines: readonly string[]) => lines.join(" ");

describe("a label belongs to the line it stands on", () => {
  const clauses = (label: (i: number) => string[]) => ({
    blocks: [
      ...[0, 1, 2].map((i) => label(i)),
      ...[0, 1, 2].map((i) => block(PROSE, 120, 100 + i * 80)),
    ],
  });

  it("on the baseline of the paragraph's first line", () => {
    expect(
      read(clauses((i) => block([`1.${i + 1}`], 60, 100 + i * 80))),
    ).toEqual([1, 2, 3].map((i) => `1.${i}\t${one(PROSE)}`));
  });

  it("NOT beside the paragraph's second line: the page is read as before", () => {
    expect(
      read(clauses((i) => block([`1.${i + 1}`], 60, 114 + i * 80))),
    ).toEqual(["1.1", "1.2", "1.3", ...[1, 2, 3].map(() => one(PROSE))]);
  });

  it("NOT when its letters are of another kind: a stamp up the margin", () => {
    // As high as it is long, its middle on the first line of the paragraph.
    const stamp = ["45 165|60 70 RECEIVED"];
    expect(read({ blocks: [stamp, block(PROSE, 120, 100)] })).toEqual([
      "RECEIVED",
      one(PROSE),
    ]);
  });

  it("a label with no answer stays alone, in its place", () => {
    expect(
      read({
        blocks: [
          block(["Name"], 60, 100),
          block(["Town"], 60, 130),
          block(["Telephone"], 60, 160),
          block(["Nadia Rahman"], 200, 100),
          block(["031 555 0134"], 200, 160),
        ],
      }),
    ).toEqual(["Name\tNadia Rahman", "Town", "Telephone\t031 555 0134"]);
  });

  it("NOT two columns of prose, whose lines are level too", () => {
    expect(
      read({ blocks: [block(PROSE, 60, 100), block(MORE, 320, 100)] }),
    ).toEqual([one(PROSE), one(MORE)]);
  });

  it("NOT when poppler gave the two columns line by line", () => {
    const got = read({
      blocks: PROSE.flatMap((l, i) => [
        block([l], 60, 100 + i * 14),
        block([MORE[i]!], 320, 100 + i * 14),
      ]),
    });
    expect(got.join(" ")).toBe(`${one(PROSE)} ${one(MORE)}`);
  });

  it("NOT an address beside a paragraph: its lines ended, a label's wrap", () => {
    const got = (lines: string[]) =>
      read({ blocks: [block(lines, 60, 100), block(PROSE, 200, 100)] });
    expect(got(["Karim", "44 Lake Street", "Port Ellen"])).toEqual([
      "Karim",
      "44 Lake Street",
      "Port Ellen",
      one(PROSE),
    ]);
    expect(got(["What the ferry", "commissioners", "agreed"])).toEqual([
      `What the ferry commissioners agreed\t${one(PROSE)}`,
    ]);
  });

  it("NOT when the text runs on beside the next one", () => {
    // Two columns to the right of the dates; the first goes on past 1908.
    const got = read({
      blocks: [
        block(["1907"], 60, 100),
        block(["1908"], 60, 128),
        block(PROSE, 120, 100),
        block(MORE, 380, 127),
      ],
    });
    expect(got).toEqual(["1907", "1908", one(PROSE), one(MORE)]);
  });

  it("NOT the headings of two short columns under a title", () => {
    const title = "Why the ferry and not the bridge, in two words and a few";
    expect(
      read({
        blocks: [
          block([title], 80, 60),
          block(["Fast"], 60, 90),
          block(["Safe"], 320, 90),
          block(PROSE.slice(0, 2), 60, 110),
          block(MORE.slice(0, 2), 320, 110),
        ],
      }),
    ).toEqual([
      title,
      "Fast",
      "Safe",
      one(PROSE.slice(0, 2)),
      one(MORE.slice(0, 2)),
    ]);
  });

  it("a list's marker is the item's first word, with a space", () => {
    expect(
      read({
        blocks: [
          block(["a)"], 60, 100),
          block(["b)"], 60, 180),
          block(PROSE, 90, 100),
          block(MORE, 90, 180),
        ],
      }),
    ).toEqual([`a) ${one(PROSE)}`, `b) ${one(MORE)}`]);
  });
});

describe("columns are read to their end", () => {
  /** Two columns whose bands of white fall on one height. */
  const columns = (y: number) => [
    block(PROSE, 60, y),
    block(MORE, 320, y),
    block(THIRD, 60, y + 70),
    block(FOURTH, 320, y + 70),
  ];
  // Four texts: with two, slices and columns would read the same.
  const READ = [one(PROSE), one(THIRD), one(MORE), one(FOURTH)];

  it("under a title that crosses them, and above a line that does", () => {
    const wide =
      "The harbour and the road, a report on both of them for the year";
    expect(
      read({
        blocks: [
          block([wide], 100, 60),
          ...columns(100),
          block([wide], 100, 260),
        ],
      }),
    ).toEqual([wide, ...READ, wide]);
  });

  it("a picture's caption across them ends the columns above it", () => {
    const caption =
      "Figure 1. The pier in winter, seen from the market in the yard";
    expect(
      read({
        blocks: [...columns(60), block([caption], 60, 230), ...columns(270)],
      }),
    ).toEqual([...READ, caption, ...READ]);
  });

  it("and so does a paragraph across them", () => {
    const across = PROSE.slice(0, 3).map((l, i) => `${l} ${MORE[i]}`);
    expect(read({ blocks: [block(across, 60, 230), ...columns(60)] })).toEqual([
      ...READ,
      one(across),
    ]);
  });

  it("a table under the two halves of a line does not come between them", () => {
    expect(
      read({
        blocks: [
          block(["Invoice 1042"], 60, 60),
          // A block a column, as poppler gives a table.
          block(["Order details"], 60, 90),
          block(["Item", "Hinge", "Handle", "Brush"], 60, 120),
          block(["Price", "2.40", "11.90", "3.10"], 320, 120),
          block(["Due in 30 days"], 320, 60),
        ],
      }),
    ).toEqual([
      "Invoice 1042\tDue in 30 days",
      "Order details",
      "Item\tPrice",
      "Hinge\t2.40",
      "Handle\t11.90",
      "Brush\t3.10",
    ]);
  });

  it("a taller title above the right column only comes first", () => {
    expect(
      read({ blocks: [...columns(100), block(["Harbour"], 320, 50, 20)] })[0],
    ).toBe("Harbour");
  });

  it("NOT an invoice's halves: no column of running text, read row by row", () => {
    const got = read({
      blocks: [
        block(
          ["Invoice for the repair of the pier and of the road to it"],
          100,
          40,
        ),
        block(["From", "Harbour Joinery"], 60, 80),
        block(["To", "Lake School"], 320, 86),
        block(["Number", "1042"], 60, 130),
        block(["Due", "30 June"], 320, 136),
      ],
    }).join(" ");
    expect(got.indexOf("Lake School")).toBeLessThan(got.indexOf("1042"));
  });
});

describe("a line that ended", () => {
  const ADDRESS = ["Karim Ahmed", "44 Lake Street", "Chattogram 4000"];

  it("an address above running text is a paragraph a line", () => {
    expect(
      read({ blocks: [block(ADDRESS, 60, 60), block(PROSE, 60, 120)] }),
    ).toEqual([...ADDRESS, one(PROSE)]);
  });

  it("at the right edge too", () => {
    expect(
      read({
        blocks: [
          flushRight(ADDRESS, 60 + width(PROSE[0]!), 60),
          block(PROSE, 60, 120),
        ],
      }),
    ).toEqual([...ADDRESS, one(PROSE)]);
  });

  it("NOT on a page that says nothing of how wide its text runs", () => {
    expect(read({ blocks: [block(ADDRESS.slice(0, 2), 60, 60)] })).toEqual([
      "Karim Ahmed 44 Lake Street",
    ]);
  });

  /** Prose that has room at its line ends, for a reason the reader can't see. */
  const NARROW: [string, string[]][] = [
    [
      "beside a picture",
      [
        "the old pier was built",
        "by hand in one winter",
        "and stood for ninety",
        "years without repair",
      ],
    ],
    [
      "in German, whose nouns have capitals",
      [
        "Der alte Hafen wurde im",
        "Winter von Hand gebaut und",
        "Stand neunzig Jahre ohne",
        "Reparatur in der Bucht",
      ],
    ],
    [
      "with a sentence that ends inside",
      ["Closed on Mondays. Open", "Tuesday to Friday", "And on Sundays"],
    ],
    [
      "with a word broken at the end",
      ["Karim Ahmed Harbour-", "Joinery and Sons", "Port Ellen"],
    ],
    ["in Arabic", ["مدرسة البحيرة", "شارع النهر", "مدينة الميناء"]],
    [
      "set on no common edge",
      ["Karim Ahmed", "44 Lake Street", "Chattogram 4000"],
    ],
  ];
  it.each(NARROW)("NOT prose %s", (name, lines) => {
    const loose = name === "set on no common edge";
    const own = lines.map((l, i) =>
      drawn(l, 60 + (loose ? [0, 21, 9][i]! : 0), 60 + i * 14),
    );
    const got = read({ blocks: [own, block(PROSE, 60, 160)] });
    expect(got.slice(0, -1).length).toBeLessThan(lines.length);
    expect(got.at(-1)).toBe(one(PROSE));
  });

  it("NOT full lines that all start with a name", () => {
    const names = [
      "Karim rows the boat over to the pier at seven",
      "Nadia ties it up and goes to open the market",
      "Tomas mends the nets in the yard until it is",
      "Anna reads to them all from the paper and the",
      "Harbour is quiet until the ferry is back.",
    ];
    expect(
      read({ blocks: [block(names, 60, 60), block(PROSE, 60, 160)] }),
    ).toEqual([one(names), one(PROSE)]);
    // The same lines in a wide page are a verse.
    const wide = PROSE.map((l, i) => `${l} ${MORE[i]}`);
    expect(
      read({ blocks: [block(names, 60, 60), block(wide, 60, 160)] }),
    ).toEqual([...names, one(wide)]);
  });

  it("NOT two short lines with only a column's edge to go by", () => {
    const got = (lines: string[]) =>
      read({
        blocks: [block(lines, 60, 100), block(PROSE.slice(0, 2), 320, 106)],
      }).slice(0, -1);
    expect(got(ADDRESS.slice(0, 2))).toEqual(["Karim Ahmed 44 Lake Street"]);
    expect(got(ADDRESS)).toEqual(ADDRESS);
  });

  it("NOT a line that nearly fills the width", () => {
    expect(
      read({
        blocks: [
          block(["Harbour Commissioners Association", "Port Ellen"], 60, 60),
          block(PROSE, 60, 120),
        ],
      }),
    ).toEqual(["Harbour Commissioners Association Port Ellen", one(PROSE)]);
  });

  it("NOT a title on two lines, in larger letters", () => {
    const wide = [
      `${PROSE[0]} ${MORE[0]}`,
      `${PROSE[1]} ${MORE[1]}`,
      one(PROSE.slice(2)),
    ];
    const page = (size: number) =>
      read({
        blocks: [
          [
            drawn("The Harbour", 60, 40, size),
            drawn("Of Port Ellen", 60, 40 + size * 1.4, size),
          ],
          block(wide, 60, 120),
        ],
      });
    expect(page(20)[0]).toBe("The Harbour Of Port Ellen");
    expect(page(10).slice(0, 2)).toEqual(["The Harbour", "Of Port Ellen"]);
  });

  it("no line of the captured prose is cut", () => {
    const got = read(live["prose-one-column"]!).map(plain);
    expect(got).toEqual(live["prose-one-column"]!.paragraphs);
  });
});

describe("a page of many words", () => {
  /** How often a line's left edge is read while `n` rows are ordered. */
  const reads = (rows: number, row: (i: number) => [number, number][]) => {
    let count = 0;
    const blocks: FlowBlock[] = [];
    for (let i = 0; i < rows; i++)
      for (const [x, wide] of row(i)) {
        const at = { yMin: 20 + i * 20, yMax: 30 + i * 20 };
        const line: FlowLine = {
          words: [{ text: "Word", xMin: x, xMax: x + wide, ...at }],
          get xMin() {
            count += 1;
            return x;
          },
          xMax: x + wide,
          ...at,
        };
        blocks.push({ flow: blocks.length, lines: [line] });
      }
    const got = orderBlocks(blocks, {
      tableOf: () => undefined,
      startsParagraph: () => true,
    });
    expect(got).toHaveLength(blocks.length);
    return count;
  };

  it.each<[string, (i: number) => [number, number][]]>([
    [
      "labels and answers",
      () => [
        [20, 40],
        [120, 200],
      ],
    ],
    [
      "columns under one title",
      (i) =>
        i === 0
          ? [[20, 560]]
          : [
              [20, 200],
              [300, 200],
            ],
    ],
    [
      "a line across every other row",
      (i) =>
        i % 2
          ? [[20, 560]]
          : [
              [20, 200],
              [300, 200],
            ],
    ],
    ["stairs", (i) => [[20 + i * 3, 20]]],
  ])("twice the rows of %s are about twice the work", (_, row) => {
    const small = reads(1_000, row);
    expect(small).toBeGreaterThan(1_000);
    expect(reads(2_000, row) / small).toBeLessThan(2.5);
  });
});
