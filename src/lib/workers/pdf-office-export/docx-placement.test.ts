/**
 * Where a paragraph stands (`./docx-placement`, audit wave 10, 2026-12-26),
 * from words put on a page by hand. The numbers are points on an A4 page
 * whose text runs from 72 to 523. Each rule has the page that must get it and
 * the nearest page that must not; what Word makes of the answer was measured
 * in the desktop Word and is in the lane's report.
 */
import { describe, expect, it } from "vitest";
import type { FlowBox, FlowPiece } from "../pdf-text/flow";
import {
  documentFrame,
  isPlaceable,
  LINE_HEIGHTS,
  measurePage,
  pageExtent,
  placePage,
  printedLines,
  type DocxPlacement,
  type PageExtent,
  type PageItem,
  type PlacementPage,
} from "./docx-placement";
import { wordWidth } from "./docx-table-columns";
import { OFFICE_FAMILIES } from "./typeface";

const PAGE: FlowBox = [0, 0, 595, 842];
const L = 72;
const R = 523;
const SIZE = 11;
const STYLE = { typeface: "Arial", halfPoints: SIZE * 2 } as const;
const wide = (text: string) => wordWidth(text, STYLE)!;

/** One printed line, its first word at `x`, its baseline at `y`. */
interface Line {
  text: string;
  x: number;
  y: number;
  /** Stretched to end here, as a justified line is. */
  to?: number;
}
const lineAt = (text: string, x: number, y: number, to?: number): Line => ({
  text,
  x,
  y,
  ...(to === undefined ? {} : { to }),
});
const rightOf = (text: string, edge: number, y: number) =>
  lineAt(text, edge - wide(text), y);
const centredOn = (text: string, middle: number, y: number) =>
  lineAt(text, middle - wide(text) / 2, y);

function pieces(lines: readonly Line[]): FlowPiece[] {
  return lines.flatMap(({ text, x, y, to }) => {
    const words = text.split(" ");
    const ink = words.reduce((s, w) => s + wide(w), 0);
    const gap =
      to === undefined ? wide(" ") : (to - x - ink) / (words.length - 1);
    let at = x;
    return words.map((word): FlowPiece => {
      const box: FlowBox = [
        at,
        y - 0.78 * SIZE,
        at + wide(word),
        y + 0.22 * SIZE,
      ];
      at += wide(word) + gap;
      return { text: word, box };
    });
  });
}

/** A paragraph: its cells, each a list of printed lines. */
type Para = Line[][];
const prose = (...lines: Line[]): Para => [lines];
const row = (...cells: Line[]): Para => cells.map((c) => [c]);

const pageOf = (paras: readonly Para[], box = PAGE): PlacementPage => ({
  box,
  pieces: paras.map((cells) => cells.map(pieces)),
});

/** Every paragraph's place on a page of its own, on the page's own margins. */
function place(
  paras: readonly Para[],
  o: { margins?: ReturnType<typeof documentFrame>; room?: number } = {},
) {
  const page = pageOf(paras);
  const extent = pageExtent(page)!;
  const margins = o.margins ?? documentFrame([extent], 595, 842)!;
  const measured = measurePage(
    page,
    paras.map((cells, i) => ({
      cells: cells.map((c) => c.map((l) => l.text).join(" ")),
      pieces: page.pieces[i]!,
      styles: page.pieces[i]!.map((c) => c.map(() => STYLE)),
      inTable: false,
    })),
    margins,
    595,
  )!;
  const items = paras.map((_, index): PageItem => ({ kind: "text", index }));
  const placed = placePage(measured, items, {
    top: margins.top,
    room: o.room ?? 842 - margins.top - margins.bottom,
    area: 595 - margins.left - margins.right,
  });
  return {
    margins,
    start: placed.start,
    at: placed.items as DocxPlacement[],
  };
}

/** Only what stands across the page. */
const across = (p: DocxPlacement) => {
  const { before, after, line, lineRule, ...rest } = p;
  void [before, after, line, lineRule];
  return rest;
};
/** Twips, give or take a point. */
const near = (pt: number) => expect.closeTo(pt * 20, -1.4);

/** Ragged text that fixes the page's margins at 72 and 523. */
const RAGGED = [
  "Thank you for your order of the twelfth and for the drawings that came with",
  "it. We have read them with care, and the work can be done in the time",
  "you ask for, provided the timber reaches us before the month ends here.",
];
const text = (y: number, x = L, words: readonly string[] = RAGGED) =>
  prose(...words.map((w, k) => lineAt(w, x, y + 14 * k)));

describe("the page's margins", () => {
  it("are where its lines start, and as wide at the right", () => {
    const { margins } = place([text(100), text(160), text(220)]);
    expect(margins.left).toBeCloseTo(72, 1);
    expect(margins.right).toBeCloseTo(72, 1);
    expect(margins.top).toBeCloseTo(100 - 0.78 * SIZE, 1);
  });

  it("are not set by one line that stands out in the margin", () => {
    const { margins } = place([
      prose(lineAt("7", 30, 80)),
      text(100),
      text(160),
      text(220),
    ]);
    expect(margins.left).toBeCloseTo(72, 1);
  });

  it("are the edge its lines end at, where they end at one", () => {
    const set = RAGGED.map((w, k) => lineAt(w, L, 100 + 14 * k, 480));
    const { margins } = place([prose(...set)]);
    expect(margins.right).toBeCloseTo(595 - 480, 1);
  });

  it("never leave the text less than a third of the page, or none at the edge", () => {
    const narrow: PageExtent = {
      left: 400,
      right: 440,
      hard: true,
      sure: true,
      top: 700,
      bottom: 712,
    };
    const m = documentFrame([narrow], 595, 842)!;
    expect(595 - m.left - m.right).toBeGreaterThan(595 / 3);
    expect(m.top).toBeLessThanOrEqual(842 / 4);
    const edge = documentFrame(
      [{ ...narrow, left: 0, right: 595, top: 0, bottom: 842 }],
      595,
      842,
    )!;
    expect(Math.min(edge.left, edge.right, edge.top, edge.bottom)).toBe(18);
  });

  it("a book's other side is measured from its own edges", () => {
    const set = (x: number, to: number) => [
      prose(...RAGGED.map((w, k) => lineAt(w, x, 100 + 14 * k, to))),
      prose(...RAGGED.map((w, k) => lineAt(w, x, 160 + 14 * k, to))),
    ];
    const margins = documentFrame(
      [pageExtent(pageOf(set(60, 500)))!, pageExtent(pageOf(set(90, 530)))!],
      595,
      842,
    )!;
    for (const side of [set(60, 500), set(90, 530)])
      for (const p of place(side, { margins }).at)
        expect(across(p)).toEqual({ align: "both" });
  });
});

describe("a paragraph's place across the page", () => {
  const between = (p: Para) => place([text(100), p, text(220)]).at[1]!;

  it("plain text at the margin gets neither indent nor alignment", () => {
    expect(across(between(text(160)))).toEqual({});
  });

  it("a name in the middle is centred", () => {
    const mid = (L + R) / 2;
    expect(across(between(prose(centredOn("A Name", mid, 170))))).toEqual({
      align: "center",
    });
    // Two lines of different widths, too.
    expect(
      across(
        between(
          prose(
            centredOn("The Name of the Firm", mid, 160),
            centredOn("of builders", mid, 174),
          ),
        ),
      ),
    ).toEqual({ align: "center" });
  });

  it("NEAR MISS: a line under another with its left edge is indented, not centred", () => {
    const x = (L + R) / 2 - wide("Second") / 2;
    const { at } = place([
      text(100),
      prose(lineAt("A longer first line", x, 160)),
      prose(lineAt("Second", x, 176)),
      text(220),
    ]);
    expect(across(at[2]!)).toEqual({ left: near(x - L) });
  });

  it("a date at the right edge is set right, in one line or more", () => {
    expect(across(between(prose(rightOf("26 May 2026", R, 170))))).toEqual({
      align: "right",
    });
    expect(
      across(
        between(
          prose(rightOf("Harbour Joinery", R, 160), rightOf("Port", R, 174)),
        ),
      ),
    ).toEqual({ align: "right" });
  });

  it("a quotation keeps its left indent, a first line its own", () => {
    const words = ["The frames, the glass and two", "visits by our fitter"];
    expect(across(between(text(160, L + 36, words)))).toEqual({
      left: near(36),
    });
    expect(
      across(
        between(
          prose(
            lineAt(RAGGED[0]!.slice(0, 60), L + 18, 160),
            lineAt(RAGGED[1]!, L, 174),
            lineAt(RAGGED[2]!, L, 188),
          ),
        ),
      ),
    ).toEqual({ firstLine: near(18) });
  });

  it("a list item's marker hangs, its space as wide as the PDF's gap", () => {
    const item = (y: number, ...rest: Line[]): Para => [
      [lineAt("\u2022", L + 18, y), lineAt("Pipes laid", L + 36, y), ...rest],
    ];
    const gap = 18 - wide("\u2022 ");
    const want = { left: near(36), firstLine: near(-18), markerGap: near(gap) };
    // One line has nothing but the gap to say where its words start.
    expect(across(between(item(170)))).toEqual(want);
    expect(
      across(between(item(160, lineAt("before the war", L + 36, 174)))),
    ).toEqual(want);
  });

  it("NEAR MISS: a list marker one word space from its words asks for nothing", () => {
    const p = between(prose(lineAt("\u2022 Pipes laid", L, 170)));
    expect(p.markerGap).toBeUndefined();
  });

  it("text set to both edges is justified; ragged text is not", () => {
    const set = (y: number) =>
      prose(
        ...RAGGED.map((w, k) =>
          lineAt(w, L, y + 14 * k, k < RAGGED.length - 1 ? R : undefined),
        ),
      );
    expect(place([set(100), set(160), set(220)]).at.map(across)).toEqual([
      { align: "both" },
      { align: "both" },
      { align: "both" },
    ]);
    expect(
      place([text(100), text(160), text(220)]).at.map((p) => p.align),
    ).toEqual([undefined, undefined, undefined]);
  });

  it("NEAR MISS: two-line paragraphs, each with a longest line, are ragged", () => {
    const two = (k: number) =>
      text(100 + 60 * k, L, [RAGGED[k]!, "and a second line"]);
    expect(place([two(0), two(1), two(2)]).at.map((p) => p.align)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("lines that share no edge and no middle say nothing", () => {
    const p = between(
      prose(
        lineAt("one word here", 100, 160),
        lineAt("and another", 180, 170),
        lineAt("then", 130, 180),
        lineAt("last of them", 240, 190),
      ),
    );
    expect(across(p)).toEqual({});
  });

  it("Arabic and Hebrew get their spacing and no side", () => {
    for (const letter of ["\u0633", "\u05d0"]) {
      const p = place([text(100), prose(rightOf("abc", R, 170)), text(220)]);
      expect(across(p.at[1]!)).toEqual({ align: "right" });
      const page = pageOf([text(100), prose(rightOf("abc", R, 170))]);
      const margins = documentFrame([pageExtent(page)!], 595, 842)!;
      const m = measurePage(
        page,
        page.pieces.map((cells, i) => ({
          cells: [i === 1 ? letter : "words"],
          pieces: cells,
          styles: undefined,
          inTable: false,
        })),
        margins,
        595,
      )!;
      expect(m.across[1]).toEqual({});
    }
  });

  it("a line too long for its indent moves back instead of breaking", () => {
    const long = "A line that Word sets a little wider than the PDF does it";
    const p = pieces([lineAt(long, 230, 170)]);
    const page: PlacementPage = {
      box: PAGE,
      pieces: [...pageOf([text(100), text(220)]).pieces, [p]],
    };
    const margins = documentFrame([pageExtent(page)!], 595, 842)!;
    // Drawn condensed in the PDF, so Word needs more than it had.
    const wider = { typeface: "Arial", halfPoints: 25 } as const;
    const m = measurePage(
      page,
      page.pieces.map((cells) => ({
        cells: ["words"],
        pieces: cells,
        styles: cells.map((c) => c.map(() => wider)),
        inTable: false,
      })),
      margins,
      595,
    )!;
    const area = 595 - margins.left - margins.right;
    const left = (m.across[2]!.left ?? 0) / 20;
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(230 - margins.left);
    const set = long.split(" ").reduce((s, w) => s + wordWidth(w, wider)!, 0);
    expect(left + set).toBeLessThanOrEqual(area);
  });
});

describe("the pieces of one line", () => {
  const between = (...ps: Para[]) =>
    place([text(100), ...ps, text(300)]).at.slice(1, 1 + ps.length);

  it("answers of a form line up on a stop where they start", () => {
    const got = between(
      row(lineAt("Full name:", L, 160), lineAt("Salma Khatun", 220, 160)),
      row(lineAt("Address:", L, 180), lineAt("9 Garden Road", 220, 180)),
    );
    for (const p of got)
      expect(across(p)).toEqual({
        tabs: [{ pos: near(220 - L), kind: "left" }],
      });
  });

  it("a date at the right edge gets a stop there, that its end keeps", () => {
    const [p] = between(
      row(lineAt("Northwind Tools", L, 160), rightOf("INVOICE", R, 160)),
    );
    expect(across(p!)).toEqual({
      tabs: [{ pos: near(R - L), kind: "right" }],
    });
  });

  it("a stop near the right edge keeps its piece's end, with room to spare", () => {
    const [p] = between(
      row(lineAt("Northwind Tools", L, 160), rightOf("INVOICE", R - 2, 160)),
    );
    expect(p!.tabs).toEqual([{ pos: near(R - 2 - L), kind: "right" }]);
  });

  it("figures under each other keep the edge they share", () => {
    const got = between(
      row(lineAt("Glass", L, 160), rightOf("1,200.00", 400, 160)),
      row(lineAt("Frames", L, 180), rightOf("20.00", 400, 180)),
    );
    for (const p of got)
      expect(across(p)).toEqual({
        tabs: [{ pos: near(400 - L), kind: "right" }],
      });
  });

  it("no stop is written that the words before it would run past", () => {
    const left = "A long left half of a line that ends just here";
    const [p] = between(
      row(lineAt(left, L, 160), lineAt("next", L + wide(left) + 0.5, 160)),
    );
    expect(across(p!)).toEqual({});
  });
});

describe("text side by side", () => {
  const COLUMN = [
    "Customers noticed the faster uploads in",
    "days, the support queue shrank, and the",
    "feedback was great.",
  ];

  it("a column of running text takes the whole width, as it always did", () => {
    const { at } = place([
      text(100, L, COLUMN),
      text(100, 320, COLUMN),
      text(200),
      text(260),
    ]);
    expect(at.slice(0, 2).map(across)).toEqual([{}, {}]);
  });

  it("NEAR MISS: the short right half of a header keeps its place", () => {
    const { at } = place([
      prose(lineAt("Bill to", L, 100)),
      prose(lineAt("Invoice 114", 400, 100)),
      text(200),
      text(260),
    ]);
    expect(across(at[1]!)).toEqual({ left: near(400 - L) });
  });

  it("a contract's paragraphs beside their numbers keep their indent", () => {
    const { at } = place([
      prose(lineAt("1.", L, 100)),
      text(100, L + 30),
      prose(lineAt("2.", L, 160)),
      text(160, L + 30),
    ]);
    expect(across(at[1]!)).toEqual({ left: near(30) });
    expect(across(at[3]!)).toEqual({ left: near(30) });
  });
});

describe("the space above a paragraph", () => {
  it("is the PDF's distance less what Word's own lines take", () => {
    const { at } = place([text(100), text(170)]);
    // Baselines 128 and 170; under the first 2.42, over the next 14 - 2.42.
    expect(at[1]!.before).toBe(Math.round((170 - 128 - 14) * 20));
    expect(at[0]).toMatchObject({ before: 0, line: 280, lineRule: "atLeast" });
  });

  it("lines set tighter than Word's single ones get a part of them", () => {
    const tight = prose(...RAGGED.map((w, k) => lineAt(w, L, 100 + 11 * k)));
    const { at } = place([tight]);
    expect(at[0]!.lineRule).toBe("auto");
    expect(at[0]!.line).toBe(Math.round((240 * 11) / (1.15 * SIZE)));
  });

  it("shrinks where the page would not hold it, and never below nothing", () => {
    const paras = [text(100), text(400), text(700)];
    const free = place(paras).at.map((p) => p.before);
    const held = place(paras, { room: 300 }).at.map((p) => p.before);
    expect(free[1]).toBeGreaterThan(4000);
    expect(held[1]!).toBeGreaterThan(0);
    // Nine lines of 14 points and the two spaces.
    expect(9 * 14 * 20 + held[1]! + held[2]!).toBeLessThanOrEqual(300 * 20 + 2);
    expect(held[1]).toBe(held[2]);
    for (const p of place(paras, { room: 50 }).at)
      expect(p.before).toBeLessThanOrEqual(240);
  });

  it("a page that starts lower than the others says by how much", () => {
    const margins = { left: 72, right: 72, top: 60, bottom: 36 };
    const { start, at } = place([text(160)], { margins });
    expect(start).toBeGreaterThan(80 * 20);
    expect(at[0]!.before).toBe(0);
  });
});

describe("what is placed at all", () => {
  const page = pageOf([text(100)]);
  const words = page.pieces.flat(2).length;

  it("a page whose words carry their size; not one of an OCR layer", () => {
    expect(isPlaceable(page, words, words)).toBe(true);
    expect(isPlaceable(page, Math.floor(words * 0.7), words)).toBe(false);
    expect(isPlaceable({ ...page, pieces: [] }, 0, 0)).toBe(false);
  });

  it("not a page whose words run up the side", () => {
    const up: PlacementPage = {
      box: PAGE,
      pieces: page.pieces.map((cells) =>
        cells.map((c) =>
          c.map(({ text: t, box }) => ({
            text: t,
            box: [box[1], box[0], box[3], box[2]] as FlowBox,
          })),
        ),
      ),
    };
    expect(isPlaceable(up, words, words)).toBe(false);
  });

  it("an Arabic line's words, right to left, are one line", () => {
    const [a, b] = pieces([lineAt("one two", L, 100)]);
    expect(printedLines([b!, a!])).toHaveLength(1);
    expect(printedLines([a!, b!])).toHaveLength(1);
    expect(
      printedLines(pieces([lineAt("one", L, 100), lineAt("two", L, 112)])),
    ).toHaveLength(2);
  });
});

describe("the heights of Word's lines", () => {
  it("are known for every family a word can be written in, and no other", () => {
    const symbols = /^(?:Segoe UI Symbol|Symbol|Wingdings.*|Webdings)$/;
    const text = OFFICE_FAMILIES.filter((f) => !symbols.test(f));
    expect(text.length).toBeGreaterThan(20);
    expect(Object.keys(LINE_HEIGHTS).sort()).toEqual([...text].sort());
    for (const ems of Object.values(LINE_HEIGHTS)) {
      expect(ems).toBeGreaterThanOrEqual(1);
      expect(ems).toBeLessThan(1.6);
    }
  });
});

describe("the work", () => {
  /** Reads of the words' boxes on a page of `n` paragraphs, all overlapping. */
  function reads(n: number): number {
    let count = 0;
    const paras = Array.from({ length: n }, (_, i): FlowPiece[][] => [
      [0, 1].map((k) => {
        const box: FlowBox = [
          20 + ((i * 7) % 500),
          20 + (i % 700) + k * 9,
          30 + ((i * 7) % 500),
          32 + (i % 700) + k * 9,
        ];
        return {
          text: "word",
          get box() {
            count += 1;
            return box;
          },
        };
      }),
    ]);
    const page: PlacementPage = { box: PAGE, pieces: paras };
    const margins = documentFrame([pageExtent(page)!], 595, 842)!;
    const measured = measurePage(
      page,
      paras.map((p) => ({
        cells: ["word word"],
        pieces: p,
        styles: undefined,
        inTable: false,
      })),
      margins,
      595,
    )!;
    const placed = placePage(
      measured,
      paras.map((_, index) => ({ kind: "text", index })),
      { top: margins.top, room: 700, area: 451 },
    );
    expect(placed.items).toHaveLength(n);
    return count;
  }

  it("grows with the page's words, not with their square", () => {
    const small = reads(1_000);
    expect(small).toBeGreaterThan(1_000);
    // Eight times the words: eight times the reads, 64 if each met each.
    expect(reads(8_000) / small).toBeLessThan(12);
  });
});
