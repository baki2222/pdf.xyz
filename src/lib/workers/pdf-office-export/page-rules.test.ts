// @vitest-environment node
// @native-canvas
/**
 * The lines PDF to Word reads off a page for its tables (`./page-rules`), on
 * pages drawn the way the programs that print tables draw them. Every page is
 * read by the real page reader; no test looks at ink.
 */
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { drawnPdf, strokedGrid, words } from "@/tests/drawn-page";
import { popplerFlowStandIn } from "@/tests/poppler-flow-standin";
import type { DrawnLine } from "../pdf-text/ruled";
import { scanPdfPages } from "./page-scan";

type Page = Parameters<typeof drawnPdf>[0];
const rulesOf = async (page: Page) =>
  (await scanPdfPages(await drawnPdf(page), { picturesOnly: true })).pages[0]!
    .rules;

const isLevel = ({ box }: DrawnLine) => box[2] - box[0] > box[3] - box[1];
/** Where the lines stand, each place once, to a tenth of a point. */
const places = (lines: readonly DrawnLine[]) => {
  const at = (level: boolean) =>
    [
      ...new Set(
        lines
          .filter((l) => isLevel(l) === level)
          .map((l) => Math.round(5 * (l.box[+level]! + l.box[2 + +level]!))),
      ),
    ]
      .map((v) => v / 10)
      .sort((a, b) => a - b);
  return { xs: at(false), ys: at(true) };
};
const XS = [100, 200, 300];
/** From the bottom of a 792 point page, and from its top as poppler has it. */
const YS = [600, 650, 700];
const TOP = [92, 142, 192];
const GRID = strokedGrid(XS, YS);

describe("the lines a page draws, as PDF to Word's tables need them", () => {
  it("strokes, in the frame poppler reports words in", async () => {
    const rules = await rulesOf({ content: `2 w 1 0 0 RG\n${GRID}` });
    expect(places(rules!.lines)).toEqual({ xs: XS, ys: TOP });
    expect(rules!.lines).toHaveLength(6);
    expect(new Set(rules!.lines.map((l) => `${l.width} ${l.color}`))).toEqual(
      new Set(["2 FF0000"]),
    );
    expect(rules!.marks).toEqual([]);
  });

  it("Word's borders: a thin filled rectangle for every cell and corner", async () => {
    const parts: string[] = [];
    for (const y of YS)
      for (const x of XS) {
        parts.push(`${x} ${y} 0.48 0.48 re f*`);
        if (x < 300) parts.push(`${x + 0.48} ${y} 99.52 0.48 re f*`);
        if (y < 700) parts.push(`${x} ${y + 0.48} 0.48 49.52 re f*`);
      }
    const rules = await rulesOf({ content: `0 g\n${parts.join("\n")}` });
    const { xs, ys } = places(
      rules!.lines.filter((l) => l.box[2] - l.box[0] > 1 || !isLevel(l)),
    );
    expect(xs).toEqual(XS.map((x) => x + 0.2));
    expect(ys).toEqual(TOP.map((y) => y - 0.2));
    expect(rules!.lines[0]!.width).toBeCloseTo(0.48, 2);
  });

  it("a browser's borders: rectangles a pixel wide under a scale", async () => {
    const parts: string[] = [];
    for (const y of [80, 120, 160]) parts.push(`40 ${y} 161 1 re f`);
    for (const x of [40, 120, 200]) parts.push(`${x} 80 1 81 re f`);
    const rules = await rulesOf({
      content: `q .75 0 0 -.75 0 792 cm .5 g\n${parts.join("\n")}\nQ`,
    });
    expect(places(rules!.lines)).toEqual({
      xs: [30.4, 90.4, 150.4],
      ys: [60.4, 90.4, 120.4],
    });
    expect(new Set(rules!.lines.map((l) => l.color))).toEqual(
      new Set(["808080"]),
    );
    expect(rules!.lines[0]!.width).toBeCloseTo(0.75, 2);
  });

  it("Excel's: a hairline stroke with a thin rectangle over it, in a clip", async () => {
    const parts = [100, 150, 200, 300]
      .map((x) => `${x} 700 m ${x} 600 l S ${x} 600 .96 100 re f*`)
      .concat(YS.map((y) => `100 ${y} m 300 ${y} l S 100 ${y} 200 .96 re f*`));
    const rules = await rulesOf({
      content: `q 99 599 150 200 re W* n .14 w 0 G 0 g\n${parts.join("\n")}\nQ`,
    });
    expect(rules!.lines.some((l) => l.box[0] > 249.5)).toBe(false);
    expect(Math.max(...rules!.lines.map((l) => l.box[2]))).toBeCloseTo(249, 0);
  });

  it("only as far as the page goes, and none past it", async () => {
    // Until 2026-12-27 a table drawn off the page was as wide in the file.
    const rules = await rulesOf({
      content: `${strokedGrid([-50, 100, 200, 300, 900], [600, 650, 700, 950])}`,
      cropBox: [0, 0, 500, 720],
    });
    const { xs, ys } = places(rules!.lines);
    expect(xs).toEqual(XS);
    expect(ys).toEqual(TOP);
    const ends = rules!.lines.filter(isLevel).map((l) => [l.box[0], l.box[2]]);
    expect(new Set(ends.map(String))).toEqual(new Set(["0,500"]));
    expect(rules!.page).toEqual([0, 72, 500, 792]);
  });

  it("the edges of stroked rectangles, one beside the other", async () => {
    const rules = await rulesOf({
      content: "100 600 100 50 re S 200 600 100 50 re S 100 650 200 50 re S",
    });
    expect(places(rules!.lines)).toEqual({ xs: XS, ys: TOP });
  });

  it.each([0, 90, 180, 270] as const)(
    "land on the words of a page turned by %i, cut, its corner not at 0 0",
    async (rotate) => {
      const page: Page = {
        rotate,
        mediaBox: [-40, 30, 500, 730],
        cropBox: [20, 70, 460, 720],
        content: `${GRID}\n${words(130, 620, "Inside")}`,
      };
      const rules = await rulesOf(page);
      const flow = await popplerFlowStandIn(await drawnPdf(page));
      const word = flow.pages[0]!.blocks[0]!.lines[0]!.words[0]!;
      const { xs, ys } = places(rules!.lines);
      const between = (at: number[], lo: number, hi: number) =>
        at.filter((v) => v <= lo).length * 10 +
        at.filter((v) => v >= hi).length;
      // One line on one side of it and two on the other, both ways: in the
      // corner cell it was drawn in.
      expect([12, 21]).toContain(between(xs, word.xMin, word.xMax));
      expect([12, 21]).toContain(between(ys, word.yMin, word.yMax));
    },
  );

  it("not what stands on a layer that is off", async () => {
    const hidden = `/OC /Off BDC\n${strokedGrid([150, 250], [620, 680])}\nEMC`;
    const rules = await rulesOf({ content: `${hidden}\n${GRID}` });
    expect(places(rules!.lines)).toEqual({ xs: XS, ys: TOP });
    expect(
      await rulesOf({ content: `/OC /Off BDC\n${GRID}\nEMC` }),
    ).toBeUndefined();
  });

  it("in the colour they are seen in: black at 20% is CCCCCC", async () => {
    const colors = (rules: Awaited<ReturnType<typeof rulesOf>>) => [
      ...new Set(rules!.lines.map((l) => l.color)),
    ];
    expect(colors(await rulesOf({ content: `/G20 gs\n${GRID}` }))).toEqual([
      "CCCCCC",
    ]);
    // Full strength inside a group that is painted at 30%.
    expect(
      colors(
        await rulesOf({
          content: `/G30 gs /Group Do`,
          group: `/G100 gs\n${GRID}`,
        }),
      ),
    ).toEqual(["B3B3B3"]);
  });

  it("none too light to see, and none where too few are drawn", async () => {
    expect(await rulesOf({ content: `.97 G\n${GRID}` })).toBeUndefined();
    expect(await rulesOf({ content: `.9 G\n${GRID}` })).toBeDefined();
    // F3F4F6, the palest border web pages are given (from 2026-12-27).
    const pale = await rulesOf({ content: `.953 .957 .965 RG\n${GRID}` });
    expect(pale!.lines[0]!.color).toBe("F3F4F6");
    expect(
      await rulesOf({ content: strokedGrid(XS, [600, 650]) }),
    ).toBeUndefined();
  });

  it("the rest of the drawing apart: fills, curves, slanted strokes", async () => {
    const drawn = [
      "1 0 0 rg 110 610 40 30 re f",
      "/G20 gs 210 610 40 30 re f /G100 gs",
      "110 660 m 150 700 190 660 150 640 c S",
      "210 660 m 290 690 l S",
    ].join("\n");
    const rules = await rulesOf({ content: `${GRID}\n${drawn}` });
    expect(rules!.lines).toHaveLength(6);
    expect(rules!.marks).toHaveLength(4);
    const solid = rules!.marks.find((m) => m.color && !m.alpha)!;
    expect(solid.box.map(Math.round)).toEqual([110, 152, 150, 182]);
    // Strokes cover nothing, whatever stands inside them.
    expect(rules!.marks.map((m) => m.outline ?? false)).toEqual([
      false,
      false,
      true,
      true,
    ]);
    // The slanted stroke: its box, with the room its ink takes.
    const slanted = rules!.marks.at(-1)!;
    expect(slanted.box[0]).toBeCloseTo(209, 0);
    expect(slanted.box[2]).toBeCloseTo(291, 0);
    // Painted after the lines, and said so.
    expect(solid.op).toBeGreaterThan(
      Math.max(...rules!.lines.map((l) => l.op)),
    );
  });

  it("a white rectangle as well: it can hide what is under it", async () => {
    const rules = await rulesOf({
      content: `${GRID}\n1 g 50 550 400 200 re f`,
    });
    expect(rules!.lines).toHaveLength(6);
    expect(rules!.marks).toHaveLength(1);
    expect(rules!.marks[0]).toMatchObject({ color: "FFFFFF" });
    expect(rules!.marks[0]!.alpha).toBeUndefined();
  });

  describe("what a cell may be filled with", () => {
    const FILL = "0 .2 .4 rg 110 610 40 30 re f";
    const marksOf = async (content: string, group?: string) =>
      (await rulesOf({ content: `${GRID}\n${content}`, group }))!.marks;
    const box = [110, 152, 150, 182];

    it("a rectangle in one colour, and how much of it shows", async () => {
      const [plain, ...none] = await marksOf(FILL);
      expect(none).toEqual([]);
      expect(plain!.box.map(Math.round)).toEqual(box);
      expect([plain!.color, plain!.alpha]).toEqual(["003366", undefined]);
      const [pale] = await marksOf(`/G20 gs ${FILL}`);
      expect(pale).toMatchObject({ color: "003366", alpha: 0.2 });
      // The group's own opacity and the one inside it.
      const [both] = await marksOf("/G30 gs /Group Do", `/G20 gs ${FILL}`);
      expect(both!.color).toBe("003366");
      expect(both!.alpha).toBeCloseTo(0.06, 5);
    });

    it("no colour where it is mixed in, or cut to a shape", async () => {
      const [mixed] = await marksOf(`q /Multiply gs ${FILL} Q`);
      expect(mixed!.box.map(Math.round)).toEqual(box);
      expect(mixed!.color).toBeUndefined();
      const [mixedGroup] = await marksOf("/Multiply gs /Group Do", FILL);
      expect(mixedGroup!.box.map(Math.round)).toEqual(box);
      expect(mixedGroup!.color).toBeUndefined();
      const [cut] = await marksOf(
        `q 110 610 m 150 610 l 130 640 l h W n ${FILL} Q`,
      );
      expect(cut!.color).toBeUndefined();
      // Cut to a rectangle it is one still.
      const [part] = await marksOf(`q 100 600 30 90 re W n ${FILL} Q`);
      expect(part!.color).toBe("003366");
      expect(part!.box.map(Math.round)).toEqual([110, 152, 130, 182]);
    });

    it("a border drawn as one shape is open inside", async () => {
      for (const content of [
        "110 610 40 30 re 111 611 38 28 re f*",
        "111 611 38 28 re 110 610 40 30 re f*",
      ]) {
        const marks = await marksOf(content);
        const outer = marks.find((m) => m.hole)!;
        expect(outer.box.map(Math.round)).toEqual(box);
        expect(outer.hole!.map(Math.round)).toEqual([111, 153, 149, 181]);
        // What is cut out is painted in no colour.
        expect(marks).toHaveLength(1);
      }
      // Two beside each other are two, and so are two paths.
      for (const content of [
        "110 610 20 30 re 130 610 20 30 re f*",
        "110 610 40 30 re f 111 611 38 28 re f",
      ]) {
        const marks = await marksOf(content);
        expect(marks.map((m) => m.hole)).toEqual([undefined, undefined]);
      }
    });

    it("a picture, which is neither a line nor a colour", async () => {
      const marks = await marksOf(
        "q 40 0 0 30 110 610 cm BI /W 1 /H 1 /CS /G /BPC 8 ID x EI Q",
      );
      expect(marks).toHaveLength(1);
      expect(marks[0]!.picture).toBe(true);
      expect(marks[0]!.color).toBeUndefined();
      expect(marks[0]!.box.map(Math.round)).toEqual(box);
    });
  });

  it("none on a page with more paths than are read", async () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => `10 ${i % 700} 5 5 re f`).join("\n");
    expect(await rulesOf({ content: `${GRID}\n${many(100)}` })).toBeDefined();
    expect(
      await rulesOf({ content: `${GRID}\n${many(20_100)}` }),
    ).toBeUndefined();
  });

  it("not what a comment draws over the page", async () => {
    const stamped = async (content: string) => {
      const doc = await PDFDocument.load(await drawnPdf({ content }));
      const form = doc.context.register(
        PDFRawStream.of(
          doc.context.obj({
            Type: "XObject",
            Subtype: "Form",
            BBox: [0, 0, 612, 792],
          }),
          new TextEncoder().encode(strokedGrid([120, 220], [610, 690])),
        ),
      );
      doc.getPage(0).node.set(
        PDFName.of("Annots"),
        doc.context.obj([
          {
            Type: "Annot",
            Subtype: "Stamp",
            F: 4,
            Rect: [0, 0, 612, 792],
            AP: { N: form },
          },
        ]),
      );
      const bytes = await doc.save({ useObjectStreams: false });
      const scan = await scanPdfPages(bytes, { picturesOnly: true });
      return scan.pages[0]!.rules;
    };
    expect(places((await stamped(GRID))!.lines)).toEqual({ xs: XS, ys: TOP });
    expect(await stamped("")).toBeUndefined();
  });

  it("PowerPoint's reading has none of it", async () => {
    const scan = await scanPdfPages(await drawnPdf({ content: GRID }));
    expect(scan.pages[0]!.rules).toBeUndefined();
    expect(scan.pages[0]!.items.length).toBeGreaterThan(0);
  });

  it("as wide as their scale draws them", async () => {
    const rules = await rulesOf({
      content: `q .5 0 0 .5 0 0 cm 2 w\n${strokedGrid(
        XS.map((x) => 2 * x),
        YS.map((y) => 2 * y),
      )}\nQ`,
    });
    expect(places(rules!.lines)).toEqual({ xs: XS, ys: TOP });
    expect(rules!.lines[0]!.width).toBeCloseTo(1, 6);
  });

  it("the same on a page whose unit is two points", async () => {
    const pdf = await PDFDocument.load(await drawnPdf({ content: GRID }));
    pdf.getPage(0).node.set(PDFName.of("UserUnit"), pdf.context.obj(2));
    const scan = await scanPdfPages(await pdf.save(), { picturesOnly: true });
    const { lines } = scan.pages[0]!.rules!;
    const { xs } = places(lines);
    // As thick beside their places as the page has them.
    expect(lines[0]!.width / (xs[1]! - xs[0]!)).toBeCloseTo(1 / 100, 6);
  });

  it("none of what is off the page, and nothing without a grid", async () => {
    const off = strokedGrid([700, 760, 820], YS);
    expect(await rulesOf({ content: off })).toBeUndefined();
    const both = await rulesOf({ content: `${GRID}\n${off}` });
    expect(both!.lines).toHaveLength(6);
    // A line just past the edge, beside a table that ends at it.
    const last = strokedGrid([500, 550, 611], YS);
    const past = await rulesOf({
      content: `${last}\n613 600 m 613 700 l S`,
    });
    expect(past!.lines).toHaveLength(6);
    // Six lines, and not one touches another.
    const apart = [
      ...[100, 120, 140].map((y) => `100 ${y} m 200 ${y} l S`),
      ...[300, 320, 340].map((x) => `${x} 100 m ${x} 200 l S`),
    ].join("\n");
    expect(await rulesOf({ content: apart })).toBeUndefined();
  });
});
