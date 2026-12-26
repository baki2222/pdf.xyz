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
    ];
    expect(read({ blocks: lines(text) })).toEqual([one(text)]);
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

  it("in a script without capitals, read from the right, or in capitals only", () => {
    const loud = A.map((l) => l.toUpperCase());
    expect(read({ blocks: lines(loud) })).toEqual([one(loud)]);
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
