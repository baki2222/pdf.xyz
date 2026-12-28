// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  moveObject,
  resizeObject,
  type HighlightObject,
  type Rect,
} from "./model";
import { isVisibleMark, quadsBounds, selectTextQuads } from "./markup-select";
import type { TextRun } from "./runs";
import { createStandardMeasure, STANDARD_FACES } from "./text";

/**
 * Selecting text to mark (audit annotate-pdf#3, 2026-11-08): a press on a
 * word and a drag to another selects the words between, in reading order,
 * one quad per line — what a viewer's own text selection covers.
 */

let n = 0;
function run(str: string, rect: Rect, angle = 0): TextRun {
  n += 1;
  return {
    key: `p0r${n}`,
    page: 0,
    index: n,
    str,
    transform: [1, 0, 0, 1, rect.x, rect.y],
    width: rect.width,
    rect,
    baseX: rect.x,
    baseY: rect.y + rect.height * 0.8,
    size: rect.height / 1.14,
    angle,
  };
}

// Two lines of ten-character runs, each character 10 pt wide.
const L1 = run("alpha beta", { x: 100, y: 100, width: 100, height: 20 });
const L2 = run("gamma delt", { x: 100, y: 130, width: 100, height: 20 });
const RUNS = [L1, L2];

const rect = (x: number, y: number, width: number, height: number): Rect => ({
  x,
  y,
  width,
  height,
});

describe("selectTextQuads", () => {
  it("is null when the press is not on text — the drag is a box (health: not a vacuous [])", () => {
    expect(
      selectTextQuads(RUNS, { x: 20, y: 20 }, { x: 150, y: 140 }),
    ).toBeNull();
    expect(
      selectTextQuads([], { x: 120, y: 110 }, { x: 150, y: 140 }),
    ).toBeNull();
  });

  it("a press without a drag selects the whole word under it", () => {
    // "beta" is characters 6..10: x 160..200.
    expect(
      selectTextQuads(RUNS, { x: 172, y: 110 }, { x: 172, y: 110 }),
    ).toEqual([{ x: 160, y: 100, width: 40, height: 20 }]);
  });

  it("a drag across two lines: the rest of the first line from the word pressed, the second up to the word reached", () => {
    const quads = selectTextQuads(RUNS, { x: 165, y: 110 }, { x: 112, y: 140 });
    expect(quads).toEqual([
      { x: 160, y: 100, width: 40, height: 20 },
      { x: 100, y: 130, width: 50, height: 20 },
    ]);
  });

  it("dragging backwards selects the same words", () => {
    expect(
      selectTextQuads(RUNS, { x: 112, y: 140 }, { x: 165, y: 110 }),
    ).toEqual(selectTextQuads(RUNS, { x: 165, y: 110 }, { x: 112, y: 140 }));
  });

  it("a release past the end of the text snaps to the nearest run", () => {
    const quads = selectTextQuads(RUNS, { x: 105, y: 110 }, { x: 400, y: 112 });
    expect(quads).toEqual([{ x: 100, y: 100, width: 100, height: 20 }]);
  });

  it("two runs side by side on one line merge into one quad; a column gutter does not", () => {
    const a = run("left", { x: 100, y: 200, width: 40, height: 20 });
    const b = run("right", { x: 144, y: 200, width: 50, height: 20 });
    const far = run("other", { x: 400, y: 200, width: 50, height: 20 });
    expect(
      selectTextQuads([a, b], { x: 101, y: 210 }, { x: 190, y: 210 }),
    ).toEqual([{ x: 100, y: 200, width: 94, height: 20 }]);
    expect(
      selectTextQuads([a, far], { x: 101, y: 210 }, { x: 440, y: 210 }),
    ).toHaveLength(2);
  });

  it("turned text is not selected", () => {
    const turned = run(
      "sideways",
      { x: 100, y: 100, width: 20, height: 100 },
      90,
    );
    expect(
      selectTextQuads([turned], { x: 110, y: 150 }, { x: 110, y: 180 }),
    ).toBeNull();
  });
});

describe("a selected-text markup moves and resizes with its quads", () => {
  const quads = [
    { x: 160, y: 100, width: 40, height: 20 },
    { x: 100, y: 130, width: 50, height: 20 },
  ];
  const obj: HighlightObject = {
    id: "h",
    kind: "highlight",
    page: 0,
    ...quadsBounds(quads),
    quads,
    markup: "highlight",
    color: "#facc15",
    opacity: 0.4,
  };

  it("the box is the quads' bounds", () => {
    expect(quadsBounds(quads)).toEqual({
      x: 100,
      y: 100,
      width: 100,
      height: 50,
    });
  });

  it("moving shifts every quad", () => {
    const moved = moveObject(obj, 10, 5);
    expect(moved.quads).toEqual([
      { x: 170, y: 105, width: 40, height: 20 },
      { x: 110, y: 135, width: 50, height: 20 },
    ]);
  });

  it("resizing scales every quad with the box", () => {
    const from = { x: 100, y: 100, width: 100, height: 50 };
    const r = resizeObject(obj, from, {
      x: 100,
      y: 100,
      width: 200,
      height: 100,
    });
    expect(r.quads).toEqual([
      { x: 220, y: 100, width: 80, height: 40 },
      { x: 100, y: 160, width: 100, height: 40 },
    ]);
  });
});

describe("the copy that answers 'can I select text to highlight?'", () => {
  // INVERTED 2026-11-08, history kept: both answers began "No." — "A
  // highlight is a see-through rectangle you drag over the words" — true
  // until selectTextQuads shipped (audit annotate-pdf#3).
  it("the Annotate PDF FAQ and the highlight guide say yes, and that a click marks one word", async () => {
    const { default: annotate } =
      await import("@/lib/tools/content/annotate-pdf");
    const { guides } = await import("@/lib/guides/catalog");
    const faq = annotate.faqs.find((f) => /selecting it/.test(f.q));
    const guide = guides
      .find((g) => g.slug === "how-to-highlight-text-in-a-pdf")
      ?.faq.find((f) => /selecting it/.test(f.question));
    for (const answer of [faq?.a, guide?.answer]) {
      expect(answer, "answer not found").toBeTruthy();
      expect(answer).toMatch(/^Yes\./);
      expect(answer).toMatch(/click on (a single|one) word/);
      // A press off text still draws a box — selectTextQuads is null there.
      expect(answer).toMatch(/no selectable text/);
    }
  });
});

/**
 * Review of a8bee7eb (2026-11-08): character positions inside a run were
 * taken as equal widths, so in a proportional font a band could stop short
 * of the selected word or run into the next — an "i" is a quarter of a "W".
 * Where letters fall now comes from real font metrics (`runOffsets`).
 */
describe("where letters fall inside a run", () => {
  const SIZE = 20;
  const STR = "iiiiii WWWWWW";
  async function metrics() {
    const { PDFDocument, StandardFonts } = await import("pdf-lib");
    const doc = await PDFDocument.create();
    const helv = await doc.embedFont(StandardFonts.Helvetica);
    const mono = await doc.embedFont(StandardFonts.Courier);
    return {
      helv: (s: string, size: number) => helv.widthOfTextAtSize(s, size),
      mono: (s: string, size: number) => mono.widthOfTextAtSize(s, size),
    };
  }
  function lineOf(width: number): TextRun {
    const r = run(STR, { x: 100, y: 100, width, height: SIZE * 1.14 });
    return { ...r, size: SIZE };
  }

  it("a click on the wide word of a mixed-width run marks from that word's real left edge", async () => {
    const { helv, mono } = await metrics();
    const line = lineOf(helv(STR, SIZE));
    const left = 100 + helv("iiiiii ", SIZE);
    const wide = helv("WWWWWW", SIZE);
    const mid = left + wide / 2;
    const quads = selectTextQuads(
      [line],
      { x: mid, y: 110 },
      { x: mid, y: 110 },
      [mono, helv],
    );
    expect(quads).toHaveLength(1);
    expect(quads![0]!.x).toBeCloseTo(left, 6);
    // To the run's end: the word's width as the font sets it in the run
    // (the AFM kerns space-W, so the total is not the parts' sum).
    expect(quads![0]!.x + quads![0]!.width).toBeCloseTo(
      100 + line.rect.width,
      6,
    );
    // What equal widths would have said: 7/13 of the way, ~30 pt to the right.
    expect(
      Math.abs(quads![0]!.x - (100 + (line.rect.width * 7) / 13)),
    ).toBeGreaterThan(20);
  });

  it("control: a monospaced run picks the mono metric, and its letters are equal steps", async () => {
    const { helv, mono } = await metrics();
    const line = lineOf(mono(STR, SIZE));
    const step = line.rect.width / STR.length;
    const quads = selectTextQuads(
      [line],
      { x: 100 + step * 10, y: 110 },
      { x: 100 + step * 10, y: 110 },
      [helv, mono],
    );
    expect(quads![0]!.x).toBeCloseTo(100 + step * 7, 6);
    expect(quads![0]!.width).toBeCloseTo(step * 6, 6);
  });
});

/**
 * Found by using the tool (2026-12-28, editing-1): on a line in Russian,
 * Polish, Chinese, Hebrew… a press marked nothing. The standard faces throw on
 * a letter outside WinAnsi, and the tests above handed over faces of their own
 * or English words. These take the editor's own measure.
 */
describe("marking words in other languages, with the editor's own faces", () => {
  async function faces() {
    const measure = await createStandardMeasure();
    return STANDARD_FACES.map((face) => measure(face));
  }
  const line = (str: string, width = 400): TextRun => ({
    ...run(str, { x: 100, y: 100, width, height: 22.8 }),
    size: 20,
  });
  const at = (x: number) => ({ x, y: 110 });

  it("control: those faces do throw on these letters", async () => {
    const all = await faces();
    expect(all).toHaveLength(12);
    for (const m of all) expect(() => m("Аренда", 20)).toThrow(/WinAnsi/);
  });

  it.each([
    ["Russian", "Аренда жилого помещения"],
    ["Greek", "Μίσθωση κατοικίας Αθήνα"],
    ["Polish", "Umowa najmu małżeństwo"],
    ["Turkish", "Kiracı sözleşmesi ışık"],
    ["Vietnamese", "Hợp đồng thuê nhà"],
    ["Hindi", "किराया अनुबंध पत्र"],
    ["Bengali", "ভাড়ার চুক্তি পত্র"],
  ])("%s: a click marks one word, a drag marks to the last", async (_, str) => {
    const metrics = await faces();
    const l = line(str);
    // The first word, and no more than it.
    const one = selectTextQuads([l], at(105), at(105), metrics)!;
    expect(one).toHaveLength(1);
    expect(one[0]!.x).toBeCloseTo(100, 6);
    const share = str.indexOf(" ") / str.length;
    expect(one[0]!.width / 400).toBeGreaterThan(share * 0.5);
    expect(one[0]!.width / 400).toBeLessThan(share * 1.6);
    expect(selectTextQuads([l], at(105), at(495), metrics)).toEqual([l.rect]);
  });

  it("a Polish word ends where the same word without its accents does", async () => {
    const metrics = await faces();
    const word = (str: string) =>
      selectTextQuads([line(str)], at(105), at(105), metrics)![0]!.width;
    expect(word("zażąć umowę")).toBeCloseTo(word("zazac umowe"), 6);
  });

  it("Hebrew and Arabic: the first word is at the right end of its line", async () => {
    const metrics = await faces();
    for (const str of ["הסכם שכירות לדירה", "عقد إيجار سكني"]) {
      const l = line(str);
      const [first] = selectTextQuads([l], at(495), at(495), metrics)!;
      expect(first!.x + first!.width).toBeCloseTo(500, 6);
      expect(first!.width).toBeLessThan(250);
      const [last] = selectTextQuads([l], at(105), at(105), metrics)!;
      expect(last!.x).toBeCloseTo(100, 6);
      expect(last!.width).toBeLessThan(250);
      expect(selectTextQuads([l], at(495), at(105), metrics)).toEqual([l.rect]);
      expect(selectTextQuads([l], at(105), at(495), metrics)).toEqual([l.rect]);
    }
  });

  it("a Hebrew line of a long word and a short one: the long one is at the right", () => {
    const l = line("אבגד ה", 60);
    expect(selectTextQuads([l], at(158), at(158))).toEqual([
      { ...l.rect, x: 120, width: 40 },
    ]);
    expect(selectTextQuads([l], at(102), at(102))).toEqual([
      { ...l.rect, x: 100, width: 10 },
    ]);
  });

  it("a number of two parts in a Hebrew line is marked where it is drawn", () => {
    // Equal steps of 10 pt. Drawn: מ, a space, "12 34", a space, בא (from the
    // left), and read from the right.
    const l = line("אב 12 34 מ", 100);
    expect(selectTextQuads([l], at(122), at(122))).toEqual([
      { ...l.rect, x: 120, width: 20 },
    ]);
    expect(selectTextQuads([l], at(152), at(152))).toEqual([
      { ...l.rect, x: 150, width: 20 },
    ]);
  });

  it("Chinese and Japanese: a click marks a word, not the whole line", async () => {
    const metrics = await faces();
    for (const str of ["房屋租赁合同由双方签订", "契約書を確認してください"]) {
      const l = line(str, 20 * str.length);
      const [one] = selectTextQuads([l], at(105), at(105), metrics)!;
      expect(one!.x).toBe(100);
      expect(one!.width).toBeGreaterThanOrEqual(20 - 1e-6);
      expect(one!.width).toBeLessThan(100);
      const all = selectTextQuads([l], at(105), at(99 + 20 * str.length));
      expect(all).toEqual([l.rect]);
    }
  });
});

/**
 * Found by using the tool (2026-12-28, editing-2): a hand starts beside the
 * line, not on its first letter. That press was on no text, so the drag drew
 * a box as high as the hand had moved, which was often one pixel.
 */
describe("a drag that starts beside a line", () => {
  const top = run("First line here", rect(100, 100, 150, 20));
  const low = run("Second line here", rect(100, 130, 160, 20));
  const page = [top, low];

  it("from the margin on the left, marks from the first word", () => {
    const from = { x: 60, y: 110 };
    const quads = selectTextQuads(page, from, { x: 400, y: 111 });
    expect(quads).toEqual([top.rect]);
  });

  it("from the right, marks back from the last word", () => {
    const from = { x: 330, y: 141 };
    expect(selectTextQuads(page, from, { x: 60, y: 140 })).toEqual([low.rect]);
  });

  it("goes on over the next line", () => {
    const from = { x: 60, y: 110 };
    const quads = selectTextQuads(page, from, { x: 400, y: 141 });
    expect(quads).toEqual([top.rect, low.rect]);
  });

  it("from between two columns, marks the one the hand goes to", () => {
    const next = run("Next column", rect(400, 100, 120, 20));
    const from = { x: 260, y: 110 };
    expect(selectTextQuads([top, next], from, { x: 600, y: 110 })).toEqual([
      next.rect,
    ]);
    expect(selectTextQuads([top, next], from, { x: 20, y: 110 })).toEqual([
      top.rect,
    ]);
  });

  it("is a box when it reaches no text, and when no text is level with it", () => {
    const from = { x: 20, y: 110 };
    expect(selectTextQuads(page, from, { x: 80, y: 111 })).toBeNull();
    expect(selectTextQuads(page, from, from)).toBeNull();
    const under = { x: 60, y: 200 };
    expect(selectTextQuads(page, under, { x: 400, y: 240 })).toBeNull();
  });

  it("a box over a picture is no text of the other column that is level with it", () => {
    // 2026-12-28: a box drawn over a chart marked nine lines of the next column.
    const caption = run("Sales by year", rect(120, 200, 80, 12));
    const other = [110, 130, 150, 200].map((y) =>
      run("The other column", rect(320, y, 200, 12)),
    );
    const list = [caption, ...other];
    const over = { x: 60, y: 135 };
    expect(selectTextQuads(list, over, { x: 250, y: 260 })).toBeNull();
    const gutter = { x: 310, y: 135 };
    expect(selectTextQuads(list, gutter, { x: 60, y: 260 })).toBeNull();
    // Control: towards that column it is its text.
    expect(selectTextQuads(list, gutter, { x: 530, y: 136 })).toEqual([
      other[1]!.rect,
    ]);
  });

  it("a box too thin to be seen is none", () => {
    expect(isVisibleMark(rect(60, 110, 300, 1))).toBe(false);
    expect(isVisibleMark(rect(60, 110, 2, 40))).toBe(false);
    expect(isVisibleMark(rect(60, 110, 300, 12))).toBe(true);
  });
});
