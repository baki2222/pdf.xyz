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
  "paper-headings-level": ["11 of 11, 8", "11 of 11, 0"],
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

  it("NOT when one stands beside the middle of a paragraph", () => {
    // Between two lines of it, level with neither.
    expect(
      read({
        blocks: [
          block(["1907"], 60, 100),
          block(["1908"], 60, 121),
          block(PROSE, 120, 100),
        ],
      }),
    ).toEqual(["1907", "1908", one(PROSE)]);
    // The last a little lower than a line that has no other label.
    expect(
      read({
        blocks: [
          block(PROSE, 120, 100),
          block(MORE, 120, 180),
          block(["the road"], 120, 260),
          ...[100, 180, 267].map((y, i) => block([`190${i}`], 60, y)),
        ],
      }),
    ).toEqual(["1900", "1901", "1902", one(PROSE), one(MORE), "the road"]);
  });

  it("totals beside a note: each with its amount, and none on the note's line", () => {
    const totals = [
      ["Subtotal", "424.00"],
      ["Tax", "63.60"],
      ["Total", "487.60"],
    ] as const;
    expect(
      read({
        blocks: [
          block(PROSE.slice(0, 3), 60, 96),
          ...totals.flatMap(([a, b], i) => [
            block([a], 380, 96 + i * 20),
            block([b], 480, 96 + i * 20),
          ]),
        ],
      }),
    ).toEqual([one(PROSE.slice(0, 3)), ...totals.map((t) => t.join("\t"))]);
  });

  it("two level lines poppler put in one block are one line, but not where the next two are level too", () => {
    const row = (a: string, b: string, y: number, x = 320) => [
      drawn(a, 60, y),
      drawn(b, x, y),
    ];
    expect(
      read({
        blocks: [
          [...row("Site engineer", "2021", 100), ...block(PROSE, 60, 114)],
        ],
      }),
    ).toEqual(["Site engineer\t2021", one(PROSE)]);
    const tabs = (lines: string[]) =>
      read({ blocks: [lines] }).filter((p) => p.includes("\t"));
    // Two columns' lines, given in turn.
    expect(
      tabs(PROSE.flatMap((l, i) => row(l, MORE[i]!, 100 + i * 14))),
    ).toEqual([]);
    // A word apart, not a tab.
    expect(
      tabs([
        ...row("Site engineer", "2021", 100, 130),
        ...block(PROSE, 60, 114),
      ]),
    ).toEqual([]);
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

describe("what stands at the far end of a line", () => {
  const TITLE = "Teacher at the school";
  /** Three jobs, the text of each a block with its title, the dates apart. */
  const jobs = (dates: (i: number) => string, title = TITLE, x = 420) => ({
    blocks: [0, 1, 2].flatMap((i) => [
      block([title, ...PROSE], 60, 100 + i * 90),
      block([dates(i)], x, 100 + i * 90),
    ]),
  });

  it("a job's dates stay on the line of its title, though each is a block", () => {
    // Until later on 2026-12-26 all the dates came after the last job.
    expect(read(jobs((i) => `201${i} to 201${i + 2}`))).toEqual(
      [0, 1, 2].flatMap((i) => [
        `${TITLE}\t201${i} to 201${i + 2}`,
        one(PROSE),
      ]),
    );
  });

  it("and a total under a paragraph", () => {
    expect(
      read({
        blocks: [
          block(PROSE, 60, 100),
          block(["Total"], 60, 180),
          block(["1,204.00"], 420, 180),
        ],
      }),
    ).toEqual([one(PROSE), "Total\t1,204.00"]);
  });

  it("and a day written with a dot", () => {
    expect(read(jobs((i) => `${i + 1}. Mai 2026`))).toEqual(
      [0, 1, 2].flatMap((i) => [`${TITLE}\t${i + 1}. Mai 2026`, one(PROSE)]),
    );
  });

  const apart = (got: string[]) => got.filter((l) => l.includes("\t"));
  it("NOT a year beside a paragraph, which would be cut after its first line", () => {
    const got = read({
      blocks: [0, 1].flatMap((i) => [
        block(PROSE, 60, 100 + i * 90),
        block([`190${i}`], 420, 100 + i * 90),
      ]),
    });
    expect(got).toEqual([one(PROSE), one(PROSE), "1900", "1901"]);
  });

  it("NOT beside a short line inside a paragraph", () => {
    const broken = [PROSE[0]!, "seven and", ...PROSE.slice(2)];
    const got = read({
      blocks: [block(broken, 60, 100), block(["1907"], 420, 114)],
    });
    expect(got).toEqual([one(broken), "1907"]);
  });

  it("NOT the first of two texts on the line, when the second stands nearer", () => {
    const got = read({
      blocks: [
        block([TITLE, ...PROSE], 60, 100),
        block(["Port Ellen", ...PROSE], 300, 100),
        block(["2010"], 540, 100),
      ],
    });
    expect(got).toHaveLength(3);
    expect(apart(got)).toEqual([]);
  });

  it("NOT words, which may be a column's; NOT beside the middle of a paragraph; NOT an item of a list", () => {
    expect(apart(read(jobs(() => "Contact")))).toEqual([]);
    expect(apart(read(jobs((i) => `${i + 1}. The boat`)))).toEqual([]);
    expect(
      apart(read(jobs((i) => `the school of 190${i} and its boats`))),
    ).toEqual([]);
    const second = jobs((i) => `201${i}`).blocks;
    second[1] = block(["2010"], 420, 128);
    expect(apart(read({ blocks: second }))).toEqual([]);
  });
});

describe("lists side by side", () => {
  const list = (items: string[], x: number) =>
    items.map((t, i) => block([t], x, 100 + i * 20));
  const pages: [string, string[], string[]][] = [
    [
      "numbered",
      ["1. Close the gate", "2. Lamp off", "3. Feed the cat"],
      ["4. Water plants", "5. Take the post", "10. Empty bins"],
    ],
    [
      "with bullets",
      ["• Fast crossing for every farmer and driver", "• Cheap tickets"],
      ["• Noise at night", "• Loss of trees"],
    ],
  ];
  it.each(pages)("%s: each is read to its end", (_, left, right) => {
    expect(read({ blocks: [...list(left, 60), ...list(right, 320)] })).toEqual([
      ...left,
      ...right,
    ]);
  });

  it("NOT a numbered label beside a list of another kind: they are a line", () => {
    expect(
      read({
        blocks: [
          ...list(["1. The boat", "2. The pier"], 60),
          ...list(["(a) its oars", "(b) its lamps"], 320),
        ],
      }),
    ).toEqual(["1. The boat\t(a) its oars", "2. The pier\t(b) its lamps"]);
  });

  it("NOT a day beside a numbered label: 12. Mai 2026 is no item", () => {
    const labels = ["1. Name des Kindes", "2. Geboren am"];
    const answers = ["Anna Berg vom Hafen", "12. Mai 2026"];
    expect(
      read({ blocks: [...list(labels, 60), ...list(answers, 320)] }),
    ).toEqual(labels.map((l, i) => `${l}\t${answers[i]}`));
    // Near miss: two lists whose items all look like days.
    const plans = ["1. Budget 2026", "2. Bericht 2025"];
    const more = ["3. Plan 2027", "4. Bericht 2026"];
    expect(read({ blocks: [...list(plans, 60), ...list(more, 320)] })).toEqual([
      ...plans,
      ...more,
    ]);
  });

  it("a marker beside an item that has its own keeps a tab before it, and so does a label with a marker", () => {
    const item = ["1. The boat and all that is in it, down to its", ...PROSE];
    const page = (label: string) =>
      read({ blocks: [block([label], 60, 100), block(item, 150, 100)] });
    expect(page("a)")).toEqual([`a)\t${one(item)}`]);
    expect(
      read({ blocks: [block(["1. Boat"], 60, 100), block(PROSE, 150, 100)] }),
    ).toEqual([`1. Boat\t${one(PROSE)}`]);
  });
});

describe("a grid is read row by row", () => {
  const TITLE = "How to fold a boat from one sheet of paper, in a few steps";
  const cell = (n: number, lines: readonly string[]) => [
    `Step ${n}. ${lines[0]!.slice(9)}`,
    ...lines.slice(1),
  ];
  const texts = [PROSE, MORE, THIRD, FOURTH, PROSE, MORE];
  /** Steps in two columns, `lines[k]` lines in step k. */
  const steps = (lines: number[], pitch = 80) => {
    const cells = lines.map((n, k) => cell(k + 1, texts[k]!.slice(0, n)));
    return {
      cells: cells.map(one),
      blocks: [
        block([TITLE], 80, 60),
        ...cells.map((c, k) =>
          block(c, k % 2 ? 320 : 60, 100 + Math.floor(k / 2) * pitch),
        ),
      ],
    };
  };
  const down = <T>(xs: T[]) => [
    ...xs.filter((_, k) => k % 2 === 0),
    ...xs.filter((_, k) => k % 2 === 1),
  ];

  it("with uneven white under its cells", () => {
    const { cells, blocks } = steps([4, 3, 4, 4]);
    expect(read({ blocks })).toEqual([TITLE, ...cells]);
  });

  it("with three rows that are all level", () => {
    const { cells, blocks } = steps([4, 4, 4, 4, 4, 4]);
    expect(read({ blocks })).toEqual([TITLE, ...cells]);
  });

  it("with room for a picture over each row", () => {
    const { cells, blocks } = steps([4, 4, 4, 4], 150);
    expect(read({ blocks })).toEqual([TITLE, ...cells]);
  });

  it("NOT two level paragraphs in each of two columns: nothing decides, and columns are read down", () => {
    const { cells, blocks } = steps([4, 4, 4, 4]);
    expect(read({ blocks })).toEqual([TITLE, ...down(cells)]);
  });

  it("NOT columns whose second paragraphs start on other lines", () => {
    const { cells, blocks } = steps([4, 2, 4, 4]);
    blocks[4] = blocks[4]!.map((l) => {
      const [y0, y1] = l.split("|")[0]!.split(" ").map(Number);
      return `${y0! - 7} ${y1! - 7}${l.slice(l.indexOf("|"))}`;
    });
    expect(read({ blocks })).toEqual([TITLE, ...down(cells)]);
  });

  it("NOT for a heading beside a paragraph, with more white above it", () => {
    const got = read({
      blocks: [
        block([TITLE], 80, 60),
        block(PROSE, 60, 100),
        block(MORE.slice(0, 3), 320, 100),
        block(THIRD, 60, 162),
        block(["Weather"], 320, 160, 14),
        block(FOURTH, 320, 236),
      ],
    });
    expect(got.slice(0, 3)).toEqual([TITLE, one(PROSE), one(THIRD)]);
  });

  it("a table of prose under its two heads, as captured but for its headings", () => {
    const { blocks } = live["paper-headings-level"]!;
    const cells = blocks.filter((b) => !/\|\S+ \S+ \d\.\|/.test(b[0]!));
    expect(cells).toHaveLength(blocks.length - 4);
    const got = read({ blocks: cells }).map((p) => p.split(" ")[0]);
    expect(got.slice(1)).toEqual(
      ["40", "49", "45", "54", "58", "63"].map((n) => `Item${n}`),
    );
    // With them, each section is read under its own.
    expect(read(live["paper-headings-level"]!).map(plain)).toEqual(
      live["paper-headings-level"]!.paragraphs,
    );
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

  describe("a short heading under which both start again", () => {
    // Word balances the columns of a section, so both end on one line.
    const title =
      "The harbour and the road, a report on both of them for the year";
    const page = (under: string[][], top = title, x = 60) =>
      read({
        blocks: [
          block([top], 100, 30),
          block(PROSE, 60, 60),
          block(MORE, 320, 60),
          block(["Part two"], x, 136),
          ...under,
        ],
      }).slice(1);
    const left = [one(PROSE), "Part two", one(THIRD)];

    it("ends the columns above it", () => {
      expect(page([block(THIRD, 60, 154), block(FOURTH, 320, 154)])).toEqual([
        one(PROSE),
        one(MORE),
        "Part two",
        one(THIRD),
        one(FOURTH),
      ]);
    });

    it("NOT when it is the column's own: the next one starts elsewhere, or is over", () => {
      expect(page([block(THIRD, 60, 154), block(FOURTH, 320, 168)])).toEqual([
        ...left,
        one(MORE),
        one(FOURTH),
      ]);
      expect(page([block(THIRD, 60, 154)])).toEqual([...left, one(MORE)]);
    });

    // The right column's next text: level with a line, a little above it, and
    // level again where the lines are set far apart.
    it.each([
      [14, 0],
      [14, -3],
      [24, 0],
    ])(
      "NOT a line of columns poppler gave line by line, %i apart (%i)",
      (step, by) => {
        const lines = (text: string[], x: number, from: number, up = 0) =>
          text.map((l, i) => block([l], x, 60 + (from + i) * step + up));
        const blocks = [
          block([title], 100, 30),
          ...lines([...PROSE, ...THIRD, ...PROSE], 60, 0),
          ...lines(MORE, 320, 0),
          ...lines([...FOURTH, ...MORE.slice(0, 3)], 320, 5, by),
        ];
        const got = read({ blocks }).join(" ");
        expect(got.indexOf(THIRD[3]!)).toBeGreaterThan(0);
        expect(got.indexOf(THIRD[3]!)).toBeLessThan(got.indexOf(MORE[0]!));
      },
    );

    it("NOT in the right column", () => {
      const under = [block(THIRD, 60, 154), block(FOURTH, 320, 154)];
      expect(page(under, title, 320)).toEqual([
        one(PROSE),
        one(THIRD),
        one(MORE),
        "Part two",
        one(FOURTH),
      ]);
    });

    it("NOT a line closer to the text above it than to the text below", () => {
      expect(page([block(THIRD, 60, 180), block(FOURTH, 320, 180)])).toEqual([
        ...left,
        one(MORE),
        one(FOURTH),
      ]);
    });

    it("a third column that only starts under it is read too", () => {
      const got = page(
        [
          block(THIRD, 60, 154),
          block(FOURTH, 320, 154),
          block(["Lamp oil", "Rope"], 570, 154),
        ],
        `${title} ${title}`,
      );
      expect(got.join(" ")).toContain("Lamp oil");
    });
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

  it("a total under a table comes before the note under it, whatever its columns look like", () => {
    // Its second column would pass for the labels of its third.
    expect(
      read({
        blocks: [
          ...[
            ["Item", "Qty", "Price"],
            ["Hinge", "2", "2.40"],
            ["Handle", "1", "11.90"],
            ["Brush", "3", "3.10"],
          ].flatMap((row, i) =>
            row.map((t, c) => block([t], [60, 300, 420][c]!, 100 + i * 18)),
          ),
          block(["Total due: 17.40"], 380, 190),
          block(["Payment is due in March"], 48, 230),
        ],
      }).slice(4),
    ).toEqual(["Total due: 17.40", "Payment is due in March"]);
  });

  it("a taller title above the right column only comes first", () => {
    expect(
      read({ blocks: [...columns(100), block(["Harbour"], 320, 50, 20)] })[0],
    ).toBe("Harbour");
  });

  it("a heading at the top of the right column beside a picture stays with its text", () => {
    // As captured, but for the left column's heading and first paragraph:
    // the space of a picture. Until later on 2026-12-26 "2. Method" was read
    // before the left column.
    const { blocks } = live["two-columns-no-title"]!;
    const text = (b: string[]) =>
      b[0]!
        .split("|")
        .slice(1)
        .map((w) => w.split(" ")[2])
        .join(" ");
    const rest = blocks.filter((b) => !/^1\. Intro|^Item125/.test(text(b)));
    expect(rest).toHaveLength(blocks.length - 2);
    const heading = rest.findIndex((b) => text(b) === "2. Method");
    const got = (change: (line: string) => string) =>
      read({
        blocks: rest.map((b, i) => (i === heading ? b.map(change) : b)),
      }).map((p) => p.split(" ").slice(0, 2).join(" ").slice(0, 9));
    const [y0, y1] = rest[heading]![0]!.split("|")[0]!.split(" ").map(Number);
    const words = (l: string) => l.slice(l.indexOf("|"));
    const taller = (l: string) => `${y1! - 1.2 * (y1! - y0!)} ${y1}${words(l)}`;
    const setIn = (l: string) =>
      `${y0} ${y1}${words(l).replace(
        /\|(\S+) (\S+) /g,
        (_, a: string, b: string) => `|${+a + 14} ${+b + 14} `,
      )}`;
    for (const change of [(l: string) => l, taller, setIn]) {
      const read = got(change);
      expect(read[0]).toMatch(/^Item131/);
      expect(read[1]).toBe("2. Method");
    }
  });

  it("a title and who wrote it, all over the right column, come first", () => {
    const got = read({
      blocks: [
        ...columns(130),
        block(["Harbour"], 320, 50, 20),
        block(["by Karim Ahmed"], 350, 80),
        block(["in March"], 370, 100),
      ],
    });
    expect(got).toEqual(["Harbour", "by Karim Ahmed", "in March", ...READ]);
  });

  it("a page number under the left column comes last; a number close under it is the column's", () => {
    const page = (y: number, x = 60) =>
      read({ blocks: [...columns(100), block(["12"], x, y)] });
    const [a, b, c, d] = READ;
    // `columns` ends at 222.
    expect(page(300)).toEqual([a, b, c, d, "12"]);
    expect(page(236)).toEqual([a, b, "12", c, d]);
    // In the white between the columns, as a page number often is.
    expect(page(300, 290)).toEqual([a, b, c, d, "12"]);
  });

  const TITLE =
    "The harbour and the road, a report on both of them for the year";
  it("the longer column's rest is read with it, a short line under them after them", () => {
    const under = (lines: readonly string[]) =>
      read({
        blocks: [
          block([TITLE], 100, 60),
          ...columns(100),
          block(lines, 60, 240),
        ],
      }).slice(1);
    const [a, b, c, d] = READ;
    expect(under(PROSE)).toEqual([a, b, one(PROSE), c, d]);
    expect(under(["Signed in March"])).toEqual([a, b, c, d, "Signed in March"]);
  });

  it("a list set in from the column's edge is the column's; a block far from it is not", () => {
    const set = (x: number) =>
      read({
        blocks: [
          block([TITLE], 100, 60),
          block(PROSE, 60, 100),
          block(MORE, 320, 100),
          block(
            THIRD.map((l) => l.slice(0, 26).trim()),
            60 + x,
            170,
          ),
          block(FOURTH, 320, 170),
        ],
      }).findIndex((p) => p === one(MORE));
    expect(set(18)).toBe(3);
    expect(set(60)).toBe(2);
  });

  it("a table under the columns comes after both", () => {
    const got = read({
      blocks: [
        block([TITLE], 100, 60),
        // On lines of their own: level ones run into the table's rows.
        block(PROSE, 60, 100),
        block(MORE, 320, 107),
        block(THIRD, 60, 170),
        block(FOURTH, 320, 177),
        block(["Item", "Hinge", "Handle", "Brush"], 60, 262),
        block(["Price", "2.40", "11.90", "3.10"], 320, 262),
      ],
    });
    expect(got).toEqual([
      TITLE,
      ...READ,
      "Item\tPrice",
      "Hinge\t2.40",
      "Handle\t11.90",
      "Brush\t3.10",
    ]);
  });

  it("nine columns are a table's, eight may be text", () => {
    const four = [
      "the old pier",
      "was built by",
      "hand in one",
      "great winter",
    ];
    const page = (n: number) => {
      const wide = "a title over all of them ".repeat(12).trim();
      return read({
        blocks: [
          block([wide], 20, 40),
          ...Array.from({ length: n }, (_, c) => [
            block([`${c}a ${four[0]}`, ...four.slice(1)], 20 + c * 100, 80),
            block([`${c}b ${four[0]}`, ...four.slice(1)], 20 + c * 100, 150),
          ]).flat(),
        ],
      })
        .slice(1, 4)
        .map((p) => p.slice(0, 2));
    };
    expect(page(8)).toEqual(["0a", "0b", "1a"]);
    expect(page(9)).toEqual(["0a", "1a", "2a"]);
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

  /** Lines above running text, and whether they stay apart. */
  const CUT = (lines: string[], size = 10) =>
    read({ blocks: [block(lines, 60, 60, size), block(PROSE, 60, 160)] })
      .length > 2;

  it.each<[string, string[]]>([
    [
      "an address, its first line the widest",
      ["Harbour Office", "12 Pier Road", "Port Ellen"],
    ],
    [
      "an address with a small word",
      ["Office of the Registrar", "University Road", "Dhaka 1000"],
    ],
    ["a name and what he is", ["Nadia Rahman", "Head teacher"]],
    ["two things to buy", ["200 g red lentils", "1 onion"]],
  ])("%s stays apart", (_, lines) => {
    expect(CUT(lines)).toBe(true);
  });

  // Each of these was cut until later on 2026-12-26: set in a box as narrow as
  // their picture or their heading, not in the width of the text.
  it.each<[string, string[]]>([
    [
      "a caption that wrapped before a year",
      ["Market day, Dhaka, May", "1964"],
    ],
    ["a caption with its label", ["Abbildung 3: Die", "Brücke im Winter"]],
    [
      "a caption with its label, in capitals",
      ["Figure 2. Boats", "North Pier 2026"],
    ],
    [
      "a heading broken after a small word",
      ["Terms and Conditions of", "Carriage For Passengers"],
    ],
    [
      "a heading with one word on its second line",
      ["Rules For All Boats", "Ferries"],
    ],
    [
      "a line that ends in a comma",
      ["Lake School, Port Ellen,", "Isle Of Islay Harbour"],
    ],
    [
      "a title in capitals on four full lines",
      ["Annual General", "Meeting Of The", "Harbour Office", "Commissioners"],
    ],
    [
      "a German sentence beside a picture",
      ["Die Schule am", "Hafen hat im", "Winter Fenster", "Türen Dächer"],
    ],
    [
      "Bengali, which has no capitals",
      ["আমাদের গ্রামের পাশে নদী", "আর পুরনো নৌকার ঘাট"],
    ],
    ["Korean", ["강 옆에 있는 마을과", "오래된 나루터의 모습", "그리고 다리"]],
  ])("NOT %s", (_, lines) => {
    expect(CUT(lines)).toBe(false);
  });

  it("NOT in letters a little taller than the text's: a heading", () => {
    const heading = ["The New Pier", "Bridge Report 2026", "Port Ellen"];
    expect(CUT(heading)).toBe(true);
    expect(CUT(heading, 12)).toBe(false);
  });

  it("NOT when the next word would only just have fitted", () => {
    const names = [
      "Karim rows the boat over to the pier at seven",
      "Nadia ties it up and goes to open the market",
      "Tomas mends the nets in the yard until it is",
      "Anna reads to them all from the paper",
    ];
    const needs = Math.max(
      ...names
        .slice(1)
        .map((l, i) => width(names[i]!) + 2.5 + 5 * l.split(" ")[0]!.length),
    );
    const got = (room: number) => {
      const wide = PROSE.map((l, i) => {
        const y = 160 + i * 14;
        const words = drawn(l, 60, y).split("|").slice(0, -1);
        return [...words, `255 ${60 + needs + room} end`].join("|");
      });
      return read({ blocks: [block(names, 60, 60), wide] }).length - 1;
    };
    expect(got(3)).toBe(1);
    expect(got(8)).toBe(4);
  });

  it("NOT lines that nearly reach the white before the next column", () => {
    const got = (x: number) =>
      read({
        blocks: [block(ADDRESS, 60, 100), block(PROSE.slice(0, 2), x, 106)],
      }).length - 1;
    expect(got(206)).toBe(3);
    expect(got(195)).toBe(1);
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
