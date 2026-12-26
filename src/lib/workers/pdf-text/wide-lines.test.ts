/**
 * Text set in 1.5, double or wider spacing (`./wide-lines`, through
 * `flowText`), and paragraphs that only an indent tells apart (`./flow`).
 *
 * The pages are captures, `src/tests/wide-spacing-pages.json`: printed by
 * Chromium or by Microsoft Word and read on 2026-12-26 with `pdftotext
 * -bbox-layout` in the worker image production ran that day (poppler 22.12).
 * `paragraphs` are what each page was MADE from, not what this code gives. The
 * lines below them are drawn here, one shape for each thing a rule rests on.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { capturedPage, type CapturedPage } from "@/tests/captured-pages";
import { flowText } from "./flow";

const pages = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL("../../../tests/wide-spacing-pages.json", import.meta.url),
    ),
    "utf8",
  ),
) as Record<string, CapturedPage & { size: number }>;

const read = (page: Pick<CapturedPage, "blocks">): string[] =>
  flowText(capturedPage(page)).pages.flatMap((p) =>
    p.paragraphs.map((cells) => cells.join(" ").replace(/\s+/g, " ").trim()),
  );

/** Whole paragraphs until 2026-12-26 and since, of how many. */
const WHOLE: Record<string, [before: number, now: number, of: number]> = {
  "word-onehalf-indent": [8, 12, 12],
  "word-onehalf-gap": [8, 12, 12],
  // Ordinary spacing: the essay's first four lines were one, as no paragraph
  // on the page counted as running text to measure them by.
  "word-multiple-1.15-indent": [8, 12, 12],
  // Exactly 1.5: poppler joins some of its lines and not others.
  "table-and-items": [10, 10, 10],
  "essay-head-and-bullets": [9, 13, 13],
  "items-and-quote": [6, 14, 14],
  "quote-in-indented-text": [1, 5, 5],
  "two-columns": [1, 5, 5],
  "verse-under-text": [7, 9, 9],
  // Two of its paragraphs are one: nothing on the page tells them apart.
  "neither-gap-nor-indent": [9, 13, 15],
};

describe("pages in wide spacing, as the production reader captured them", () => {
  it("has a figure for every captured page", () => {
    expect(Object.keys(WHOLE).sort()).toEqual(Object.keys(pages).sort());
  });

  it.each(Object.entries(WHOLE))("%s", (name, [before, now, of]) => {
    const { blocks, paragraphs } = pages[name]!;
    const got = read({ blocks });
    expect(paragraphs).toHaveLength(of);
    expect(now).toBeGreaterThanOrEqual(before);
    expect(paragraphs.filter((p) => got.includes(p))).toHaveLength(now);
    if (now === of) expect(got).toEqual(paragraphs);
  });

  it("POSITIVE CONTROL: they are pages whose paragraphs poppler cuts", () => {
    const cut = Object.values(pages).filter(({ blocks, paragraphs }) => {
      const text = blocks.map((lines) =>
        lines
          .flatMap((l) => l.split("|").slice(1))
          .map((w) => w.split(" ").slice(2).join(" "))
          .join(" "),
      );
      return paragraphs.some((p) =>
        text.some((t) => t !== p && t.length > 40 && p.startsWith(t)),
      );
    });
    expect(cut.length).toBeGreaterThanOrEqual(7);
  });
});

/** Letters 10 high, 5 wide, a space of 3, from `x`: a block of its own. */
const line = (text: string, x: number, y: number, size = 10): string[] => {
  let at = x;
  const words = text.split(" ").map((w) => {
    const from = at;
    at += ([...w].length * size) / 2 + 0.3 * size;
    return `${from} ${at - 0.3 * size} ${w}`;
  });
  return [`${y} ${y + size}|${words.join("|")}`];
};
const STEP = 24;
/** Lines from `y`, each in the block poppler makes of it at this spacing. */
const lines = (texts: readonly string[], x = 60, y = 60, step = STEP) =>
  texts.map((t, i) => line(t, x, y + i * step));
const one = (texts: readonly string[]) => texts.join(" ");

const A = [
  "The ferry leaves the harbour every morning at",
  "seven and comes back at noon when the tide is",
  "low, so that the market can open in the yard",
  "behind the school.",
];
const B = [
  "Nobody on the island owns a car, and the road",
  "from the pier to the village is walked by all",
  "who live there, with a cart for heavy things.",
];
const C = [
  "The paper is printed on the mainland and gets",
  "here a day late, which is no trouble at all.",
];

describe("one paragraph", () => {
  it("whatever the step between its lines, if it is the text's own", () => {
    for (const step of [16, 20, 24, 30])
      expect(read({ blocks: lines(A, 60, 60, step) })).toEqual([one(A)]);
  });

  it("with a line that starts a sentence", () => {
    const text = [
      A[0]!,
      "Seven boats lie there at noon when the tide is",
      A[2]!,
      A[3]!,
    ];
    expect(read({ blocks: lines(text) })).toEqual([one(text)]);
  });

  it("two lines alone on a page, if they hold one sentence", () => {
    const text = [A[0]!, "seven and comes back at noon."];
    expect(read({ blocks: lines(text) })).toEqual([one(text)]);
    // The control: a shop's name and what stands under it show none.
    const sign = ["The Harbour Shop on the Pier", "open every day from nine"];
    expect(read({ blocks: lines(sign) })).toEqual(sign);
  });

  it("each of two columns, though their lines stand side by side", () => {
    const blocks = [...lines(A), ...lines(B, 340)];
    expect(read({ blocks })).toEqual([one(A), one(B)]);
    // A line across both says nothing of how far a column's lines may run.
    const across = `${C[0]} ${C[1]}`;
    const text = [
      A[0]!,
      "Seven boats lie there at noon when the tide is",
      A[2]!,
      A[3]!,
    ];
    const under = [...lines(text), ...lines(B, 340)];
    expect(read({ blocks: [line(across, 60, 20), ...under] })).toEqual([
      across,
      one(text),
      one(B),
    ]);
  });

  it("a list's item under its own text, and a source under its first line", () => {
    const item = [`1. ${B[0]}`, B[1]!, B[2]!];
    const at = (texts: string[], y: number) => [
      line(texts[0]!, 60, y),
      ...lines(texts.slice(1), 73, y + STEP),
    ];
    expect(
      read({ blocks: [...at(item, 60), line("2. Rope", 60, 132)] }),
    ).toEqual([one(item), "2. Rope"]);
    // "Nobody" starts with a capital, set in: a line under its source's.
    const source = [C[0]!, "Ferries, Roads and Boats, a book of the coast"];
    expect(read({ blocks: [...at(A, 60), ...at(source, 156)] })).toEqual([
      one(A),
      one(source),
    ]);
  });

  // Until later on 2026-12-26 lines in capitals were evidence of their own,
  // and a thesis's title page came out as one paragraph.
  it("in capitals, where other text on the page shows how wide it runs", () => {
    const loud = A.map((l) => l.toUpperCase());
    const under = lines(loud, 60, 60 + 4 * STEP + 12);
    expect(read({ blocks: [...lines(A), ...under] })).toEqual([
      one(A),
      one(loud),
    ]);
    expect(read({ blocks: lines(loud) })).toEqual(loud);
  });

  it("in a script without capitals, or read from the right", () => {
    const bengali = [
      "নৌকা প্রতিদিন সকালে ঘাট ছেড়ে যায় এবং দুপুরে ফিরে আসে যখন",
      "জোয়ার কম থাকে তাই বাজার খোলা যায় স্কুলের পেছনের মাঠে আর",
      "সন্ধ্যার আগে সবাই বাড়ি ফিরে।",
    ];
    expect(read({ blocks: lines(bengali) })).toEqual([one(bengali)]);
    const arabic = [
      "تغادر العبارة الميناء كل صباح في السابعة وتعود",
      "عند الظهر حين يكون المد في أدنى مستوى له هناك",
      "ثم يفتح السوق.",
    ];
    const width = (t: string) =>
      [...t.replace(/ /g, "")].length * 5 + (t.split(" ").length - 1) * 3;
    // Its lines end at the left: they share the right edge.
    const blocks = arabic.map((t, i) => line(t, 400 - width(t), 60 + i * STEP));
    expect(read({ blocks })).toEqual([one(arabic)]);
  });
});

describe("two paragraphs", () => {
  /** A paragraph whose last line is full, then another: only one thing tells. */
  const full = A.slice(0, 3).map((l, i) => (i === 2 ? `${l}.` : l));

  it("by a gap alone", () => {
    expect(
      read({ blocks: [...lines(full), ...lines(B, 60, 60 + 3 * STEP + 8)] }),
    ).toEqual([one(full), one(B)]);
  });

  it("by an indent alone", () => {
    const y = 60 + 3 * STEP;
    const second = [line(B[0]!, 84, y), ...lines(B.slice(1), 60, y + STEP)];
    expect(read({ blocks: [...lines(full), ...second] })).toEqual([
      one(full),
      one(B),
    ]);
  });

  it("by a short last line alone", () => {
    expect(
      read({ blocks: [...lines(A), ...lines(B, 60, 60 + 4 * STEP)] }),
    ).toEqual([one(A), one(B)]);
  });

  it("LIMIT: with none of the three they are read as one", () => {
    expect(
      read({ blocks: [...lines(full), ...lines(B, 60, 60 + 3 * STEP)] }),
    ).toEqual([one([...full, ...B])]);
  });

  it("a quote set in from both sides, and the text after it", () => {
    const quote = [
      "the boats are kept in when",
      "the wind is from the north",
      "and nobody minds.",
    ];
    const blocks = [
      ...lines(A),
      ...lines(quote, 100, 60 + 4 * STEP),
      ...lines(B, 60, 60 + 7 * STEP),
    ];
    expect(read({ blocks })).toEqual([one(A), one(quote), one(B)]);
  });
});

describe("no paragraph", () => {
  const under = lines(A, 60, 60 + 4 * STEP);

  it("the first lines of an essay, short lines of a list, a title", () => {
    const head = [
      "Mina Berg",
      "Professor Dahl",
      "History 101",
      "12 March 2026",
    ];
    expect(read({ blocks: [...lines(head), ...under] })).toEqual([
      ...head,
      one(A),
    ]);
    const things = ["rope and lamp oil", "bread", "nails", "a new net"];
    expect(read({ blocks: [...lines(things), ...under] })).toEqual([
      ...things,
      one(A),
    ]);
    const title = "The Harbour And The Road";
    expect(
      read({ blocks: [line(title, 100, 60 + 3 * STEP), ...under] }),
    ).toEqual([title, one(A)]);
  });

  it("a poem, in capitals or in small letters", () => {
    const poem = [
      "The boats come in at the break of the day",
      "And nobody waits for the light",
      "The nets are hung out to be dried in the bay",
      "And mended before it is night",
    ];
    expect(read({ blocks: lines(poem) })).toEqual(poem);
    const small = poem.map((l) => l.toLowerCase());
    expect(read({ blocks: lines(small) })).toEqual(small);
  });

  it("a page's number and a note under its last line, which is full", () => {
    const y = 60 + 3 * STEP;
    const text = A.slice(0, 3);
    expect(read({ blocks: [...lines(text), line("3", 170, y + 10)] })).toEqual([
      one(text),
      "3",
    ]);
    const note = "See the paper of the third of March, page two.";
    expect(
      read({ blocks: [...lines(text), line(note, 60, y + 6, 8)] }),
    ).toEqual([one(text), note]);
  });

  it("a full line over an indented paragraph", () => {
    const y = 60 + 4 * STEP;
    const lone = `${A[0]!.slice(0, -3)}.`;
    const blocks = [
      ...lines(A),
      line(lone, 60, y),
      line(B[0]!, 84, y + STEP),
      ...lines(B.slice(1), 60, y + 2 * STEP),
    ];
    expect(read({ blocks })).toEqual([one(A), lone, one(B)]);
  });

  it("verse whose lines start in a small letter here and there", () => {
    const poem = [
      "The boats come in at the break of a windy day",
      "and nobody on the pier now waits for the sun",
      "The nets are hung out to be dried in the bays",
      "and mended before it is night up in the town",
      "The men go home to eat and rest",
      "and sleep in the light of the lamp by the door",
      "The sea is still and very dark",
      "and sings to the stones of the pier for a time",
    ];
    expect(read({ blocks: lines(poem) })).toEqual(poem);
  });

  it("the items of a list, each a full line", () => {
    const items = [
      "1. Nobody on the island owns a car or a cart",
      "2. The paper gets here a day late in winter",
      "3. The market opens in the yard at the pier",
    ];
    const blocks = [...lines(A), ...lines(items, 60, 60 + 4 * STEP)];
    expect(read({ blocks })).toEqual([one(A), ...items]);
  });

  it("a full line in larger letters over the text", () => {
    const title = "The Harbour, the Road and the";
    const blocks = [line(title, 60, 60, 15), ...lines(A, 60, 60 + STEP)];
    expect(read({ blocks })).toEqual([title, one(A)]);
  });

  it("a line in a script without spaces that had room for more letters", () => {
    const row = "渡船每天早晨七点离开港口中午潮水低的时候回来";
    const text = [row + row, row + row, row + row, row + row, `${row}。`];
    const title = "岛上的渡船和道路以及从码头到村子的市场和学校";
    const blocks = [...lines(text), ...lines([title, ...text], 60, 220)];
    // TODAY the lines are joined with a space, as in tight text.
    expect(read({ blocks })).toEqual([one(text), title, one(text)]);
  });

  it("a full line over text whose own lines stand closer", () => {
    const tight = A.slice(1).map((l, i) => line(l, 60, 90 + i * 14)[0]!);
    expect(read({ blocks: [line(A[0]!, 60, 60), tight] })).toEqual([
      A[0]!,
      one(A.slice(1)),
    ]);
    // The control: the same text at the first step is one paragraph.
    expect(read({ blocks: lines(A, 60, 60, 30) })).toEqual([one(A)]);
  });
});

describe("paragraphs in one block, told apart by where they start", () => {
  /** Lines 14 apart, one block. */
  const block = (parts: readonly (readonly [string, number])[]) =>
    parts.map(([t, x], i) => line(t, x, 60 + i * 14)[0]!);
  const at = (texts: readonly string[], x: number) =>
    texts.map((t) => [t, x] as const);
  const full = A.slice(0, 3).map((l, i) => (i === 2 ? `${l}.` : l));

  it("an indent after a full line", () => {
    const text = block([...at(full, 60), [B[0]!, 84], ...at(B.slice(1), 60)]);
    expect(read({ blocks: [text] })).toEqual([one(full), one(B)]);
  });

  it("an indent after a paragraph of one full line", () => {
    const text = block([[full[2]!, 60], [B[0]!, 84], ...at(B.slice(1), 60)]);
    expect(read({ blocks: [text] })).toEqual([full[2]!, one(B)]);
  });

  it("a quote under a full line, and the text under the quote", () => {
    const quote = ["The boats are kept in when", "the wind is from the north."];
    const text = block([...at(full, 60), ...at(quote, 100), ...at(B, 60)]);
    expect(read({ blocks: [text] })).toEqual([one(full), one(quote), one(B)]);
  });

  it("NOT a sentence that starts on an item's second line", () => {
    const item = `2. ${A[0]!.slice(0, -4)}.`;
    const text = block([
      ["1. Rope", 60],
      [item, 60],
      [C[0]!, 73],
    ]);
    expect(read({ blocks: [text] })).toEqual(["1. Rope", one([item, C[0]!])]);
    // The control: a quote stands further in than the item's own text.
    const quote = ["The boats are kept in when", "the wind is from the north."];
    const quoted = block([["1. Rope", 60], [item, 60], ...at(quote, 100)]);
    expect(read({ blocks: [quoted] })).toEqual(["1. Rope", item, one(quote)]);
  });

  it("NOT lines that hang under their first, nor lines on one middle", () => {
    const source = [`${A[0]!.slice(0, -3)}.`, C[0]!, C[1]!];
    const hung = block([[source[0]!, 60], ...at(source.slice(1), 84)]);
    expect(read({ blocks: [hung] })).toEqual([one(source)]);
    const middle = [
      "The ferry leaves the old harbour of the island.",
      "Every boat comes back at noon.",
      "from the pier to the village and to the road there",
    ];
    const width = (t: string) => t.length * 5 - 2 * (t.split(" ").length - 1);
    const text = block(middle.map((t) => [t, 300 - width(t) / 2] as const));
    expect(read({ blocks: [text] })).toEqual([one(middle)]);
  });
});

/**
 * Lines of much the same length: of each the next word "had no room", by
 * chance. Every one of these came out as ONE paragraph when wide text was
 * first joined, and in ordinary spacing too where white stood between them.
 */
describe("lines of much the same length are no paragraph", () => {
  const LISTS: Record<string, readonly string[]> = {
    "items in small letters": [
      "free delivery on all orders over fifty dollars",
      "returns accepted within thirty days of sale",
      "friendly help from people who know the boats",
      "gift cards sold at the counter and by post",
    ],
    "items after a line with a colon": [
      "The shop on the pier offers all its customers:",
      "free delivery on all orders over fifty dollars",
      "returns accepted within thirty days of sale",
      "friendly help from people who know the boats",
    ],
    "items under a heading in capitals": [
      "WHAT WE OFFER ALL OF YOU AT THE SHOP ON PIER 2",
      "free delivery on all orders over fifty dollars",
      "returns accepted within thirty days of sale",
      "friendly help from people who know the boats",
    ],
    "items with a mark after each": [
      "free delivery on all orders over fifty euros,",
      "returns accepted within thirty days of sale,",
      "friendly help from people who know the boats,",
      "and gift cards by post.",
    ],
    links: [
      "https://www.example.org/harbour/winter-2026.html",
      "https://www.example.org/harbour/summer-2026.html",
      "https://www.example.org/market/opening-hours.html",
    ],
    addresses: [
      "mina.berg.harbour@island.example.org",
      "peter.dahl.harbour@island.example.org",
      "karin.eide.school@island.example.org",
    ],
    "a title page in capitals": [
      "THE FERRY AND THE ROAD ON A SMALL ISLAND",
      "HANDED IN AS A THESIS ON ROADS AND FERRIES",
      "OF THE UNIVERSITY OF THE NORTH AND THE EAST",
      "IN PARTIAL FULFILLMENT OF THE REQUIREMENTS",
    ],
    "verse in Bengali": [
      "সকালবেলা নৌকা চলে নদীর বুকে ধীরে",
      "আকাশ জুড়ে মেঘের খেলা বাতাস বহে তীরে",
      "গাছের পাতা নড়ে ওঠে পাখির মধুর গানে",
      "মাঝি তখন হাল ধরেছে দূর গাঁয়ের পানে",
    ],
    "a list in Hindi": [
      "नाव हर सुबह सात बजे घाट से चलती है",
      "बाज़ार दोपहर को मैदान में खुलता है",
      "स्कूल शाम को चार बजे बंद होता है",
    ],
    "verse in Chinese": [
      "床前明月光疑是地上霜床前明月光疑是地上霜",
      "举头望明月低头思故乡举头望明月低头思故乡",
      "白日依山尽黄河入海流白日依山尽黄河入海流",
    ],
  };

  it.each(Object.entries(LISTS))("%s", (_, texts) => {
    expect(read({ blocks: lines(texts) })).toEqual(texts);
    // Under running text whose room they do not fill, neither they nor the
    // text are read differently.
    const y = 60 + 4 * STEP + 12;
    expect(read({ blocks: [...lines(A), ...lines(texts, 60, y)] })).toEqual([
      one(A),
      ...texts,
    ]);
  });

  it("POSITIVE CONTROL: each next word had no room", () => {
    for (const texts of Object.values(LISTS)) {
      const drawn = lines(texts).map((l) => l[0]!.split("|").slice(1));
      const ends = drawn.map((words) => Number(words.at(-1)!.split(" ")[1]));
      const room = Math.max(...ends);
      drawn.slice(1).forEach((words, i) => {
        const [from, to] = words[0]!.split(" ").map(Number) as [number, number];
        const letter = (to - from) / [...words[0]!.split(" ")[2]!].length;
        const next = words.length === 1 && letter === 5 ? to - from : to - from;
        expect([texts[i], ends[i]! + 2.5 + next > room]).toEqual([
          texts[i],
          true,
        ]);
      });
    }
  });
});

describe("lines that are full, on a page of running text", () => {
  /** After the text that shows the room: each of these reaches its edge. */
  const after = (texts: readonly string[]) =>
    read({
      blocks: [...lines(A), ...lines(texts, 60, 60 + 4 * STEP)],
    });

  it.each<[string, string[]]>([
    [
      "a form",
      [
        "Name of the applicant _______________________",
        "Address on the island _______________________",
        "Signature of the applicant __________________",
        "Nobody on the island owns a car, and the road",
      ],
    ],
    [
      "a table of contents",
      [
        "Introduction to the island and people .......3",
        "The ferry and the road from the pier ........7",
        "The market in the yard behind the shop .....12",
      ],
    ],
    [
      "Word's bullets of the second level",
      [
        "o Collect the letters from the pier each day",
        "o Count the boats that lie in the harbour now",
        "o Close the market gate when the last is gone",
      ],
    ],
    [
      "Word's other bullets",
      [
        "➢ Collect the letters from the pier each day",
        "\uF0A7 Count the boats that lie in the harbour now",
        "✓ Close the market gate when the last is gone",
      ],
    ],
    [
      "a play",
      [
        "MINA. The ferry is late again, and the market.",
        "PETER. It was late yesterday as well, I think.",
        "MRS BERG: Then let us walk down to the pier.",
        "Karin Eide: Let us go before the tide is low.",
      ],
    ],
    [
      "recitals",
      [
        "WHEREAS the Company owns the ferry and pier; and",
        "WHEREAS the Buyer has seen the ferry and pier;",
        "The Parties agree on the price and on the day.",
      ],
    ],
    [
      "verse",
      [
        "Thou art more lovely than the wind that comes",
        "Rough winds do shake the darling buds of May",
        "And summer has a date for us",
        "Sometimes too hot the eye of heaven shines on",
      ],
    ],
    [
      "code",
      [
        "const ferry = await harbour.find(name, true);",
        "if (ferry.returns > market.opens_at) {",
        "return ferry.passengers.filter(who_lives);",
      ],
    ],
  ])("%s", (_, texts) => {
    expect(after(texts)).toEqual([one(A), ...texts]);
  });

  it("Word's round bullets, by their number or by the tab after them", () => {
    const items = [
      "What we do on the pier each day of the winter",
      "o collect the letters from the pier each day",
      "o count the boats that lie in the harbour now",
    ];
    expect(after(items)).toEqual([one(A), ...items]);
    // One alone, its text 12 further on.
    const [words] = line("count the boats at noon", 77, 60 + 5 * STEP);
    const tab = [words!.replace("|", "|60 65 o|")];
    expect(
      read({
        blocks: [...lines(A), line(items[0]!, 60, 60 + 4 * STEP), tab],
      }),
    ).toEqual([one(A), items[0], "o count the boats at noon"]);
  });

  it("a line in capitals over the text, or under it", () => {
    const loud = "THE FERRY AND THE ROAD ON AN ISLAND UP NORTH";
    const text = B.map((l, i) => (i === 2 ? `${l.slice(0, -1)}s.` : l));
    expect(after([loud, ...text, loud, ...text])).toEqual([
      one(A),
      loud,
      one(text),
      loud,
      one(text),
    ]);
  });

  it("LIMIT: a link under a full line is its next word; those under it are not", () => {
    const links = [
      "https://harbour.example.org/winter.html",
      "https://harbour.example.org/summer.html",
      "https://market.example.org/hours.html",
    ];
    const text = "All that the harbour office has put on a page";
    expect(after([text, ...links])).toEqual([
      one(A),
      one([text, links[0]!]),
      ...links.slice(1),
    ]);
  });

  it("text that goes on from the page before is whole", () => {
    // It starts in a small letter and shows no sentence's end.
    const rest = [A[1]!, A[2]!, B[1]!];
    const y = 60 + 3 * STEP + 12;
    expect(read({ blocks: [...lines(rest), ...lines(A, 60, y)] })).toEqual([
      one(rest),
      one(A),
    ]);
  });

  it("CONTROL: the same places hold a paragraph together", () => {
    const text = [
      B[0]!,
      "Mina walks to the pier with all who live there",
      B[2]!,
    ];
    expect(after(text)).toEqual([one(A), one(text)]);
    // "o" is a word in Portuguese; so it is met inside lines as well.
    const word = [
      "A barca sai do porto todas as manhas e leva",
      "o Pedro e a Maria para a ilha onde viveram",
      "o Joaquim, que abre o mercado ao meio dia e",
      "fecha.",
    ];
    expect(read({ blocks: lines(word) })).toEqual([one(word)]);
    // Names and sentences of a contract that break before a small letter.
    const clause = [
      B[0]!,
      "from the pier to the village; and the walk of",
      B[2]!,
    ];
    expect(after(clause)).toEqual([one(A), one(clause)]);
  });

  it("a poem in small letters does not cut the text over it", () => {
    const poem = [
      "the boats come in at the break of day",
      "and nobody waits for the light",
      "the nets are hung out to be dried",
      "and mended before it is night",
    ];
    expect(after(poem)).toEqual([one(A), ...poem]);
    // Text of two pairs: the step to another line is not counted against it.
    const short = [A[0]!, A[1]!, "low, and the men come home."];
    const y = 60 + 3 * STEP;
    expect(read({ blocks: [...lines(short), line(poem[1]!, 60, y)] })).toEqual([
      one(short),
      poem[1],
    ]);
  });
});

describe("rows of a table", () => {
  const CELLS = [
    "remove the four screws from the back of the case",
    "lift the cover and unplug the small white cable",
    "replace the battery with one of the same type",
    "close the case and press the power button once",
  ];
  const HEAD = ["Step", "What to do with it", "Time"];
  const row = (cells: readonly string[], y: number) =>
    cells.map((c, i) => line(c, [60, 100, 400][i]!, y));

  it("keep their text, whatever step they are set at", () => {
    const rows = CELLS.map((c, i) => [`${i + 1}`, c, `${i + 2} min`]);
    for (const step of [16, 20, 24, 30]) {
      const table = [HEAD, ...rows].flatMap((r, i) => row(r, 60 + i * step));
      expect(read({ blocks: table })).toEqual(
        [HEAD, ...rows].map((r) => r.join(" ")),
      );
    }
  });

  it("with two columns, and with running text over and under them", () => {
    const names = ["Rope", "Lamp", "Cart", "Book"];
    const table = CELLS.flatMap((c, i) =>
      row([names[i]!, c], 60 + (i + 5) * STEP),
    );
    const blocks = [...lines(A), ...table, ...lines(B, 60, 60 + 10 * STEP)];
    expect(read({ blocks })).toEqual([
      one(A),
      ...CELLS.map((c, i) => `${names[i]} ${c}`),
      one(B),
    ]);
  });

  it("a cell of two lines is whole, and ends where the next row starts", () => {
    const wrapped = [
      ["Rope", "Tying the boats to the pier at night when the", 0],
      [null, "wind blows hard and the sea is high out there", 1],
      ["Lamp", "Seeing the road after four in winter when the", 2],
      [null, "days are short and nobody else is out so late", 3],
      ["Cart", "Bringing heavy things from the pier up to the", 4],
      [null, "shop and to the old school behind the market.", 5],
    ] as const;
    const blocks = wrapped.flatMap(([name, text, i]) => [
      ...(name ? [line(name, 60, 60 + i * STEP)] : []),
      line(text, 130, 60 + i * STEP),
    ]);
    const text = read({ blocks }).join("\n");
    for (const i of [0, 2, 4]) {
      expect(text).toContain(`${wrapped[i]![1]} ${wrapped[i + 1]![1]}`);
      if (i > 0)
        expect(text).not.toContain(`${wrapped[i - 1]![1]} ${wrapped[i]![1]}`);
    }
  });

  it("nor do such cells join when only the first starts with a capital", () => {
    const cells = [
      "Tying the boats to the pier at night when the",
      "wind blows hard and the sea is high out there",
      "seeing the road after four in winter when the",
      "days are short and nobody else is out so late",
      "bringing heavy things from the pier up to the",
      "shop and to the old school behind the market",
    ];
    const blocks = cells.flatMap((text, i) => [
      ...(i % 2
        ? []
        : [line(["Rope", "Lamp", "Cart"][i / 2]!, 60, 60 + i * STEP)]),
      line(text, 130, 60 + i * STEP),
    ]);
    const got = read({ blocks }).join("\n");
    expect(got).toContain(cells[0]);
    for (const i of [2, 4])
      expect(got).not.toContain(`${cells[i - 1]} ${cells[i]}`);
  });

  it("CONTROL: the bullets of the next column are none of this one's", () => {
    const text = [
      A[0]!,
      A[1]!,
      "Seven boats lie there at noon when the tide is",
      A[2]!,
      A[3]!,
    ];
    const marks = [2, 4].flatMap((i) => [
      line("•", 340, 60 + i * STEP),
      line("Rope and lamp oil", 352, 60 + i * STEP),
    ]);
    expect(read({ blocks: [...lines(text), ...marks] })[0]).toBe(one(text));
  });

  it("a page with numbered lines is read line by line, as it is printed", () => {
    const blocks = A.flatMap((t, i) => [
      line(`${i + 1}`, 40, 60 + i * STEP),
      line(t, 72, 60 + i * STEP),
    ]);
    expect(read({ blocks })).toEqual(A.map((t, i) => `${i + 1} ${t}`));
  });

  it("CONTROL: text beside four names at the top of the next column is whole", () => {
    const names = ["Mina Berg", "Professor Dahl", "History 101", "12 March"];
    const text = [
      ...A.slice(0, 3),
      "behind the old school and the road from there",
      ...B.slice(1),
    ];
    const blocks = [...lines(names), ...lines(text, 340)];
    expect(read({ blocks })).toEqual([...names, one(text)]);
    // Beside the names it shows no sentence's end; it runs on under them.
    const long = [
      A[0]!,
      A[1]!,
      A[2]!,
      "Seven boats lie there at noon when the tide is",
      B[1]!,
      A[1]!,
      A[3]!,
    ];
    expect(read({ blocks: [...lines(names), ...lines(long, 340)] })).toEqual([
      ...names,
      one(long),
    ]);
  });
});
