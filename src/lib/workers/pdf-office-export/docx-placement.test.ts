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
  isTurned,
  LINE_HEIGHTS,
  marginToTable,
  measurePage,
  pageExtent,
  placePage,
  printedLines,
  tableRoom,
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
  /** Turned a quarter: it reads up the page from `y`, its baseline at `x`. */
  up?: boolean;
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
  return lines.flatMap(({ text, x, y, to, up }) => {
    const words = text.split(" ");
    const ink = words.reduce((s, w) => s + wide(w), 0);
    const gap =
      to === undefined ? wide(" ") : (to - x - ink) / (words.length - 1);
    let at = x;
    return words.map((word): FlowPiece => {
      if (up) {
        const foot = y - (at - x);
        at += wide(word) + gap;
        return {
          text: word,
          box: [x - 0.78 * SIZE, foot - wide(word), x + 0.22 * SIZE, foot],
        };
      }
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

const marginsOf = (...pages: (Para[] | PlacementPage)[]) =>
  documentFrame(
    pages.map((p) => pageExtent(Array.isArray(p) ? pageOf(p) : p)!),
    595,
    842,
  )!;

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

  /** The margins of a document of these pages. */
  const upTo = (y: number, edge: number, x = L) =>
    prose(...RAGGED.map((w, k) => lineAt(w, x, y + 14 * k, edge)));

  it("leave ragged text the longest line of ANY page, not the middle page's", () => {
    const reach = (edge: number) => [
      prose(
        lineAt(RAGGED[0]!, L, 100, edge),
        lineAt(RAGGED[1]!, L, 114, edge - 30),
        lineAt("the end", L, 128),
      ),
    ];
    const { right } = marginsOf(reach(530), reach(541), reach(535));
    expect(595 - right).toBeCloseTo(541, 1);
    // A note out in the margin is no line of it.
    const note = [
      ...reach(530),
      prose(lineAt("See the", 545, 300), lineAt("map", 545, 311)),
    ];
    expect(595 - marginsOf(note).right).toBeCloseTo(530, 1);
  });

  it("are not set by words turned up the side of the page", () => {
    const stamp = prose({
      ...lineAt("arXiv:2101.00001v1 [cs.CL] 5 Jan 2021", 30, 560),
      up: true,
    });
    const under = prose({ ...lineAt("Downloaded in May", 570, 820), up: true });
    const plain = marginsOf([text(100), text(160)]);
    expect(plain.left).toBeCloseTo(L, 1);
    expect(marginsOf([stamp, text(100), text(160), under, prose()])).toEqual(
      plain,
    );
    // NEAR MISS: a narrow word that stands upright is one of its lines.
    expect(
      marginsOf([prose(lineAt("fill", L, 60)), text(100)]).top,
    ).toBeCloseTo(60 - 0.78 * SIZE, 1);
  });

  it("say how much earlier ragged text ends than the rows that set the edge", () => {
    const rows = [0, 1, 2, 3].map((k) =>
      row(lineAt("Oak", L, 400 + 20 * k), rightOf("12.50", 560, 400 + 20 * k)),
    );
    const ragged = (count: number, edge: number) =>
      Array.from({ length: count }, (_, n) =>
        prose(
          lineAt(RAGGED[0]!, L, 100 + 50 * n, edge),
          lineAt(RAGGED[1]!, L, 114 + 50 * n, edge - 25),
          lineAt("the end", L, 128 + 50 * n),
        ),
      );
    const margins = marginsOf([...ragged(4, 520), ...rows]);
    expect(595 - margins.right).toBeCloseTo(560, 1);
    expect(margins.ragged).toBeCloseTo(40 - 3, 1);
    const at = place([...ragged(4, 520), ...rows], { margins }).at;
    expect(across(at[0]!)).toEqual({ right: near(37) });
    // Rows, and one line, have the whole width.
    expect(at[4]).not.toHaveProperty("right");
    expect(
      across(
        place([...ragged(4, 520), prose(lineAt("Prices", L, 380)), ...rows])
          .at[4]!,
      ),
    ).toEqual({});
    // So does a page whose right margin is wider than its left one.
    expect(marginsOf(ragged(4, 480)).ragged).toBeCloseTo(43 - 3, 1);
    // NEAR MISS: too few lines to tell, and lines that end about there.
    expect(marginsOf([...ragged(3, 520), ...rows]).ragged).toBeUndefined();
    expect(marginsOf([...ragged(4, 549), ...rows]).ragged).toBeUndefined();
  });

  it("are not set by the straight edge of one page's rows", () => {
    const rows = Array.from({ length: 12 }, (_, k) =>
      row(
        lineAt("Oak shelf", L, 100 + 20 * k),
        rightOf("12.50", 360, 100 + 20 * k),
      ),
    );
    const text3 = [text(100), text(160, L, [RAGGED[1]!, RAGGED[2]!, "end"])];
    expect(595 - marginsOf(rows, text3, text3).right).toBeCloseTo(523, 0);
    // POSITIVE CONTROL: on their own the rows are what there is.
    expect(595 - marginsOf(rows).right).toBeCloseTo(360, 1);
  });

  it("take a table's left edge and the text's own right one, not the width of either", () => {
    const set = [upTo(100, 479, 134), upTo(160, 479, 134)];
    const wideTable = Array.from({ length: 6 }, (_, k) =>
      row(
        lineAt("Hill", 86, 300 + 14 * k),
        rightOf("4,310", 520, 300 + 14 * k),
      ),
    );
    const margins = marginsOf(set, [...set, ...wideTable], set);
    expect(margins.left).toBeCloseTo(86, 1);
    expect(595 - margins.right).toBeCloseTo(479, 1);
    expect(margins.book).toBeUndefined();
    // Both pages' text where it is, over the whole of its own width.
    for (const page of [set, [...set, ...wideTable]])
      expect(across(place(page, { margins }).at[0]!)).toEqual({
        align: "both",
        left: near(134 - 86),
      });
  });

  it("start at the highest page, pictures included, and not at the middle one", () => {
    const low = prose(lineAt("Figure 4. The reading room", L, 712));
    const figure: PlacementPage = {
      ...pageOf([low]),
      pictures: [[80, 152, 515, 690]],
    };
    const lowOnly = pageOf([low]);
    const top = (...pages: PlacementPage[]) => marginsOf(...pages).top;
    const first = 100 - 0.78 * SIZE;
    expect(top(pageOf([text(100)]), lowOnly, lowOnly, lowOnly)).toBeCloseTo(
      first,
      1,
    );
    expect(top(figure, figure, figure)).toBeCloseTo(152, 1);
    // A picture behind the whole page is its paper.
    expect(
      top({ ...pageOf([text(100)]), pictures: [[0, 0, 595, 842]] }),
    ).toBeCloseTo(first, 1);
    // One page of twenty that starts higher does not move the others.
    expect(
      top(
        pageOf([text(40)]),
        ...Array.from({ length: 19 }, () => pageOf([text(100)])),
      ),
    ).toBeCloseTo(first, 1);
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

/** Three lines set to both edges of a narrow text area. */
const upTo190 = (y: number) =>
  prose(...RAGGED.map((w, k) => lineAt(w.slice(0, 50), 190, y + 14 * k, 525)));

describe("a paragraph's place across the page", () => {
  const between = (p: Para) => place([text(100), p, text(220)]).at[1]!;

  it("a justified note in the page's own margin takes the whole width, on either side", () => {
    const margins = { left: 190, right: 70, top: 60, bottom: 36 };
    const words = [
      "The frames and",
      "the glass and",
      "two visits by",
      "our man",
    ];
    const note = (x: number) =>
      prose(
        ...words.map((w, k) =>
          lineAt(w, x, 300 + 11 * k, k < 3 ? x + 80 : undefined),
        ),
      );
    const body = [upTo190(100), upTo190(160), upTo190(220)];
    for (const x of [60, 530, -5000]) {
      const p = place([...body, note(x)], { margins }).at[3]!;
      expect(across(p), String(x)).toEqual({});
    }
    // POSITIVE CONTROL: inside the text area it keeps its place.
    expect(
      across(place([...body, note(260)], { margins }).at[3]!).left,
    ).toEqual(near(70));
  });

  it("no paragraph is left less room than its longest line had", () => {
    // Set to both edges, and reaching past the text area at the left.
    const margins = { left: 120, right: 70, top: 60, bottom: 36 };
    const area = 595 - 190;
    const lines = [400, 414, 428, 442, 456].map((y, k) =>
      lineAt(
        k < 4 ? "The frames, the glass and two visits" : "end",
        80,
        y,
        k < 4 ? 300 : undefined,
      ),
    );
    const p = across(place([prose(...lines)], { margins }).at[0]!);
    expect(p.align).toBe("both");
    const room = area - ((p.left ?? 0) + (p.right ?? 0)) / 20;
    expect(room).toBeGreaterThanOrEqual(300 - 80 - 2);
  });

  it("NEAR MISS: a list item whose first line fills the text area keeps its indent", () => {
    const p = between(
      prose(
        lineAt("Led the survey of the reading rooms", L, 160, R),
        lineAt("and halls", L + 12, 174),
      ),
    );
    expect(across(p)).toMatchObject({ left: near(12), firstLine: near(-12) });
  });

  it("a line that starts left of the text area and is wider than it reaches into the margin instead of wrapping", () => {
    const margins = { left: 90, right: 72, top: 60, bottom: 36 };
    const line = `${RAGGED[0]!} it by the new sea`;
    const width = wide(line);
    expect(width).toBeGreaterThan(595 - 90 - 72);
    const { at } = place([prose(lineAt(line, 60, 100))], { margins });
    expect(at[0]!.right! / 20).toBeLessThanOrEqual(595 - 162 - width);
    expect(at[0]!.right! / 20).toBeGreaterThan(-(72 - 18));
  });

  it("so does a list item of one line", () => {
    const margins = { left: 90, right: 72, top: 60, bottom: 36 };
    const line = `- ${RAGGED[0]!} it by the new sea`;
    const width = wide(line);
    for (const x of [60, 90]) {
      const p = across(
        place([prose(lineAt(line, x, 100))], { margins }).at[0]!,
      );
      expect(p.left, String(x)).toBeUndefined();
      expect(p.right! / 20, String(x)).toBeLessThanOrEqual(595 - 162 - width);
    }
  });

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

  it("NEAR MISS: ragged lines that happen to end near one place, and two past it, are not justified", () => {
    // The ends of a real page: 533.6 529.3 | 528.1 530.0 | 530.6 (2026-12-26).
    const ends = (y: number, ...xs: number[]) =>
      prose(
        ...xs.map((x, k) => lineAt(RAGGED[k]!, L, y + 14 * k, x)),
        lineAt("the end", L, y + 14 * xs.length),
      );
    const sides = (extra: number) =>
      place([
        ends(100, 530 + extra, 529.3),
        ends(160, 529.5, 530),
        ends(220, 530.6, 530.2),
      ]).at.map((p) => p.align);
    expect(sides(3.6)).toEqual([undefined, undefined, undefined]);
    // A hyphen hung in the margin by two points does not make it ragged.
    expect(sides(2)[2]).toBe("both");
  });

  it("a paragraph with a hyphen or a comma hung in the margin is justified like the others", () => {
    // Programs that hang them do it by about two points. Until the review of
    // 2026-12-26 one such line made its own paragraph ragged.
    const set = (y: number, ...past: number[]) =>
      prose(
        ...past.map((by, k) => lineAt(RAGGED[k]!, L, y + 14 * k, R + by)),
        lineAt("the end", L, y + 14 * past.length),
      );
    const sides = (by: number) =>
      place([set(100, 0, by, 0), set(160, by, 0), set(220, 0, 0, 0)]).at.map(
        (p) => p.align,
      );
    for (const by of [1.7, 2.3, 2.9])
      expect(sides(by), String(by)).toEqual(["both", "both", "both"]);
    // NEAR MISS: a line short of the edge by as much hangs from nothing.
    expect(sides(-2.3)).toEqual([undefined, undefined, "both"]);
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

describe("a label on the first line of its paragraph", () => {
  /** A clause: its number at `x`, its text from `x + 30`. */
  const clause = (
    label: string,
    x: number,
    y: number,
    words = RAGGED,
  ): Para => [
    [lineAt(label, x, y)],
    words.map((w, k) => lineAt(w, x + 30, y + 14 * k)),
  ];

  it("stands where the PDF has it, and the other lines hang under the text", () => {
    const { at, margins } = place([clause("1.", L, 100), clause("2.", L, 160)]);
    // The margin is the number's edge, not the text's.
    expect(margins.left).toBeCloseTo(L, 0);
    for (const p of at)
      expect(across(p)).toEqual({
        left: near(30),
        firstLine: near(-30),
        tabs: [{ pos: near(30), kind: "left" }],
      });
  });

  it("set in under another clause, it keeps its own distance too", () => {
    const { at } = place([text(100), clause("(a)", L + 30, 160)]);
    expect(across(at[1]!)).toEqual({
      left: near(60),
      firstLine: near(-30),
      tabs: [{ pos: near(60), kind: "left" }],
    });
  });

  it("NEAR MISS: a label that would run into the text gets no stop", () => {
    const { at } = place([text(100), clause("Mooring", L, 160)]);
    expect(across(at[1]!)).toEqual({});
  });

  it("clauses set to both edges are justified, by the lines of their text", () => {
    const set = (label: string, y: number): Para => [
      [lineAt(label, L, y)],
      RAGGED.map((w, k) =>
        lineAt(w, L + 30, y + 14 * k, k < RAGGED.length - 1 ? R : undefined),
      ),
    ];
    const all = [100, 180, 260].map((y, i) => set(`${i + 1}.`, y));
    for (const p of place(all).at) expect(p.align).toBe("both");
    // Near miss: the same clauses, ragged.
    const ragged = [100, 180, 260].map((y, i) => clause(`${i + 1}.`, L, y));
    for (const p of place(ragged).at) expect(p.align).toBeUndefined();
  });

  it("the lines' own distance is the text's, not the label's one line", () => {
    const { at } = place([text(100), clause("1.", L, 160)]);
    expect(at[1]).toMatchObject({ line: near(14), lineRule: "atLeast" });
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

  it("a heading in the right column goes with its column, on one line with the left one's or not", () => {
    const { at } = place([
      text(100, L, COLUMN),
      prose(lineAt("Next steps", L, 150)),
      text(170, L, COLUMN),
      text(100, 320, COLUMN),
      prose(lineAt("Open issues", 320, 150)),
      text(170, 320, COLUMN),
      text(260),
      text(320),
    ]);
    expect(at.slice(0, 6).map((p) => across(p))).toEqual([
      {},
      {},
      {},
      {},
      {},
      {},
    ]);
  });

  it("words turned up the page beside a paragraph do not make it a column", () => {
    const set = text(
      200,
      200,
      RAGGED.map((w) => w.slice(0, 55)),
    );
    const label = lineAt("Visitors in thousands", 90, 240);
    const at = (p: Para) =>
      across(place([text(100), p, set, text(300)]).at[2]!);
    expect(at(prose({ ...label, up: true }))).toEqual({ left: near(128) });
    // POSITIVE CONTROL: upright ones do.
    expect(at(prose({ ...label, y: 214 }))).toEqual({});
  });

  it("a short first or last paragraph of the right column goes with its column", () => {
    const { at } = place([
      prose(lineAt("Next steps", L, 80)),
      text(100, L, COLUMN),
      prose(lineAt("A. Khan", L, 160)),
      prose(lineAt("Open issues", 320, 80)),
      text(100, 320, COLUMN),
      prose(lineAt("T. Berg", 320, 160)),
      text(260),
      text(320),
    ]);
    expect(across(at[3]!)).toEqual({});
    expect(across(at[5]!)).toEqual({});
  });

  it("NEAR MISS: a short block beside a column's text, not at its edge, keeps its place", () => {
    const { at } = place([
      prose(lineAt("Bill to", L, 60)),
      text(100, L, COLUMN),
      prose(lineAt("Invoice 114", 420, 60)),
      text(100, 320, COLUMN),
      text(200),
      text(260),
    ]);
    expect(across(at[2]!)).toEqual({ left: near(420 - L) });
  });

  it("NEAR MISS: the right half of a letterhead over a right column keeps its place", () => {
    const { at } = place([
      prose(lineAt("Bill to", L, 60)),
      prose(lineAt("Invoice 114", 320, 60)),
      text(100, L, COLUMN),
      text(100, 320, COLUMN),
      text(200),
      text(260),
    ]);
    expect(across(at[1]!)).toEqual({ left: near(320 - L) });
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

describe("how wide a table may be", () => {
  it("is the text area and its cells' white, never past the page's least margin", () => {
    const m = (right: number) => ({ left: 72, right, top: 60, bottom: 36 });
    expect(tableRoom(m(72), 595, 5.4)).toBeCloseTo(451 + 10.8, 6);
    expect(tableRoom(m(20), 595, 5.4)).toBeCloseTo(503 + 7.4, 6);
    expect(tableRoom(m(18), 595, 5.4)).toBeCloseTo(505 + 5.4, 6);
  });
});

describe("a table that fills its room", () => {
  it("is not a twip wider than the page's margins as they are written", () => {
    // The writer rounds each side by itself.
    const tw = (pt: number) => Math.round(pt * 20);
    let cut = 0;
    for (let k = 0; k < 400; k++) {
      const [left, right] = [70 + k * 0.0137, 71 + k * 0.0091];
      const width = 595 + k * 0.0233;
      const m = { left, right, top: 60, bottom: 36 };
      const written = tw(width) - tw(left) - tw(right) + 2 * tw(5.4);
      const room = Math.floor(tableRoom(m, width, 5.4) * 20);
      expect(room, `${left} ${right}`).toBeLessThanOrEqual(written);
      expect(room).toBeGreaterThanOrEqual(written - 1);
      if ((width - left - right + 10.8) * 20 >= written + 1) cut += 1;
    }
    // POSITIVE CONTROL: some of these sides do round to less.
    expect(cut).toBeGreaterThan(0);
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

  it("one bigger word leaves the other lines their distance", () => {
    const big = { typeface: "Arial", halfPoints: 30 } as const;
    const spacing = (size: number, bigAt: readonly number[], pitch: number) => {
      const lines = [0, 1, 2, 3, 4, 5].map((k) =>
        lineAt(RAGGED[k % 3]!, L, 100 + pitch * k),
      );
      const page = pageOf([prose(...lines)]);
      const margins = documentFrame([pageExtent(page)!], 595, 842)!;
      const normal = { typeface: "Arial", halfPoints: size } as const;
      const cell = page.pieces[0]![0]!;
      const lineOf = (y1: number) =>
        lines.findIndex((l) => Math.abs(l.y + 0.22 * SIZE - y1) < 1);
      const measured = measurePage(
        page,
        [
          {
            cells: ["words"],
            pieces: page.pieces[0]!,
            styles: [
              cell.map(({ box }, k) =>
                bigAt.includes(lineOf(box[3])) &&
                lineOf(cell[k - 1]?.box[3] ?? 0) !== lineOf(box[3])
                  ? big
                  : normal,
              ),
            ],
            inTable: false,
          },
        ],
        margins,
        595,
      )!;
      return placePage(measured, [{ kind: "text", index: 0 }], {
        top: margins.top,
        room: 700,
        area: 451,
      }).items[0]!;
    };
    // 10.5 points at 13: a little more than Word's own 12.1, big word or not.
    for (const at of [[], [2]])
      expect(spacing(21, at, 13)).toMatchObject({
        line: 260,
        lineRule: "atLeast",
      });
    // Set tight, the multiple is of an ordinary line.
    for (const at of [[], [2]])
      expect(spacing(24, at, 12)).toMatchObject({
        line: Math.round((240 * 12) / (1.15 * 12)),
        lineRule: "auto",
      });
    // Half the lines taller: no multiple is right for all of them.
    expect(spacing(24, [0, 2, 4], 12)).toMatchObject({
      line: 240,
      lineRule: "auto",
    });
  });

  it("keeps a line free at the foot of a full page of running text", () => {
    const paras = [text(100), text(400), text(700)];
    const used = (room: number) =>
      place(paras, { room }).at.reduce((s, p) => s + p.before / 20, 0) + 9 * 14;
    // The page needs 642 points; a point is the paragraph it starts with.
    expect(used(900)).toBeCloseTo(642, 0);
    for (const room of [644, 640, 500]) {
      expect(used(room)).toBeLessThanOrEqual(room - 1 - 13.9);
      expect(used(room)).toBeGreaterThan(room - 1 - 15);
    }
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

  it("is not measured from words turned on the page, wherever they are read", () => {
    const up = prose({
      ...lineAt("Visitors in thousands", 300, 640),
      up: true,
    });
    const paras = [text(100), text(400), text(700)];
    const margins = marginsOf(paras);
    const plain = place(paras, { margins });
    const total = (at: readonly DocxPlacement[]) =>
      at.reduce((s, p) => s + p.before, 0);
    for (const k of [0, 1, 3]) {
      const { start, at } = place(
        [...paras.slice(0, k), up, ...paras.slice(k)],
        { margins },
      );
      expect(across(at[k]!)).toEqual({});
      expect(at[k]).toMatchObject({ line: 240, lineRule: "auto" });
      expect(at[k]!.before).toBe(k === 0 ? 0 : 120);
      expect(start).toBe(plain.start);
      // What it takes, a line of 11 points, comes out of the space there was.
      const rest = at.filter((_, i) => i !== k);
      expect(rest.map(across)).toEqual(plain.at.map(across));
      const line = 1.15 * SIZE * 20;
      if (k === 1) expect(total(at) + line).toBeCloseTo(total(plain.at), -1);
      expect(rest.at(-1)!.before).toBe(plain.at.at(-1)!.before);
    }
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

  it("a paragraph is turned by its longer words together, not by one narrow one", () => {
    const up = pieces([{ ...lineAt("5 Jan 2021 [cs.CL]", 30, 500), up: true }]);
    expect(isTurned([up])).toBe(true);
    for (const word of ["fill", "III", "1", "ill 1", "Illi"])
      expect(isTurned([pieces([lineAt(word, L, 100)])]), word).toBe(false);
    // One turned word in a line does not turn the line.
    expect(isTurned([[...pieces([lineAt(RAGGED[0]!, L, 100)]), up[0]!]])).toBe(
      false,
    );
    expect(isTurned([])).toBe(false);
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

describe("where a drawn table stands (2026-12-27)", () => {
  const page = pageOf([
    prose(lineAt("Some words of the page's own text", L, 100, R)),
    prose(lineAt("Some words of the page's own text", L, 130, R)),
  ]);
  /** From the left of the page to its first line, points. */
  const start = (x0: number, x1: number, at = page) => {
    const margins = documentFrame([pageExtent(at)!], 595, 842)!;
    const m = measurePage(
      at,
      at.pieces.map((pieces) => ({
        cells: pieces.map(() => "words"),
        pieces,
        styles: undefined,
        inTable: false,
      })),
      margins,
      595,
    )!;
    const width = Math.round(20 * Math.min(x1 - x0, 595 - 36));
    return margins.left + (m.drawnAt(x0, x1, [width], 100) - 100) / 20;
  };

  it("is where it is drawn, in the margins too, 18 points from the edges", () => {
    expect(start(100, 300)).toBeCloseTo(100, 0);
    expect(start(40, 560)).toBeCloseTo(40, 0);
    expect(start(2, 300)).toBeCloseTo(18, 0);
    expect(start(300, 595)).toBeCloseTo(595 - 18 - 295, 0);
  });

  it("in a column of the text it stands in that column", () => {
    const lines = [
      "Customers noticed the faster uploads in",
      "days, the support queue shrank, and the",
      "feedback was great.",
    ];
    const two = pageOf([
      text(100, L, lines),
      text(100, 320, lines),
      text(200),
      text(260),
    ]);
    // Columns come one after the other, each from the page's own edge.
    expect(start(320, 480, two)).toBeCloseTo(L, 0);
    expect(start(340, 480, two)).toBeCloseTo(L + 20, 0);
  });

  it("shows where ragged text ends only when it is a word further out", () => {
    expect(marginToTable(100, 80)).toBe(80);
    expect(marginToTable(100, 64)).toBe(64);
    expect(marginToTable(100, 63)).toBe(100);
    expect(marginToTable(100, 120)).toBe(100);
    expect(marginToTable(40, 6)).toBe(18);
  });
});
