// @vitest-environment node
// @native-canvas
/**
 * PDF to PowerPoint: plain drawing becomes shapes, and nothing the page hides
 * comes loose by it.
 *
 * A shape can be dragged away, a picture's paint cannot. Until 2026-12-26 the
 * drawing of a page was one picture, so a cover and what it covers could not
 * be parted. These pages ask that it stays so: each has something under a
 * cover, drawn in some way that is not text, and the slide must hold the cover
 * in the same picture. No case is told apart by what is hidden.
 *
 * They run the whole page reader on small made-up PDFs and read the finished
 * media, so a rule that is right and never reached fails here too.
 */
import { PDFDocument, PDFName, PDFOperator, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { decodePng } from "@/lib/png-probe";
import { PPTX_FIDELITY_FIXTURES } from "@/tests/pptx-fidelity-fixtures";
import { distanceTo, inkOfShape, type Ink } from "./native-shapes";
import {
  scanPdfPages,
  type ScannedItem,
  type ScannedPicture,
  type ScannedShape,
} from "./page-scan";
import { canvasFactoryOf, openNodePdf } from "./pdfjs-node";
import {
  layersHide,
  MAX_PAGE_SHAPES,
  MAX_SPLIT_THINGS,
  splitLayers,
} from "./split-layer";

const [WIDTH, HEIGHT] = [480, 270];

/** Raw content, y from the bottom as PDF has it. `/A` is 55%, `/B` 40%. */
async function pdfOf(
  ...parts: (string | { text: string; x: number; y: number })[]
) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([WIDTH, HEIGHT]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const state = (name: string, dict: Record<string, unknown>) =>
    page.node.setExtGState(
      PDFName.of(name),
      doc.context.obj(dict as never) as never,
    );
  state("A", { ca: 0.55, CA: 0.55 });
  state("B", { ca: 0.4, CA: 0.4 });
  state("Full", { ca: 1, CA: 1 });
  state("Mul", { BM: "Multiply" });
  for (const p of parts) {
    if (typeof p === "string") page.pushOperators(PDFOperator.of(p as never));
    else page.drawText(p.text, { x: p.x, y: p.y, size: 12, font });
  }
  return doc.save();
}
async function slideOf(...parts: Parameters<typeof pdfOf>) {
  const page = (await scanPdfPages(await pdfOf(...parts))).pages[0]!;
  const of = <K extends ScannedItem["kind"]>(kind: K) =>
    page.items.filter(
      (i): i is Extract<ScannedItem, { kind: K }> => i.kind === kind,
    );
  return { page, shapes: of("shape"), pictures: of("picture") };
}

type Rgba = readonly [number, number, number, number];
/** What a picture shows at a point of the page (y down). */
function reader(pic: ScannedPicture) {
  const png = decodePng(pic.media.bytes);
  return (x: number, y: number): Rgba => {
    const px = Math.floor(((x - pic.x) / pic.width) * png.width);
    const py = Math.floor(((y - pic.y) / pic.height) * png.height);
    if (px < 0 || py < 0 || px >= png.width || py >= png.height)
      return [0, 0, 0, 0];
    const at = (k: number) => png.data[(py * png.width + px) * 4 + k]!;
    return [at(0), at(1), at(2), at(3)];
  };
}

/* ------------------------------------------------------------------ *
 *  Nothing hidden comes loose
 * ------------------------------------------------------------------ */

/** What is hidden: three marks 6 points wide, 14 apart, 24 high. */
const MARKS = [100, 114, 128];
const Y = 120;
/** In the middle of each mark, and in the gaps beside it. */
const MARK_POINTS = MARKS.map((x) => [x + 3, HEIGHT - Y - 12] as const);
const GAP_POINTS = MARKS.map((x) => [x + 10, HEIGHT - Y - 12] as const);
const HIDDEN = {
  /** One outline of eight corners each, as headings drawn as outlines are. */
  letters: MARKS.map(
    (x) =>
      `${x} ${Y} m ${x + 6} ${Y} l ${x + 6} ${Y + 10} l ${x + 9} ${Y + 10} l ${x + 9} ${Y + 14} l ${x + 6} ${Y + 14} l ${x + 6} ${Y + 24} l ${x} ${Y + 24} l h f`,
  ).join("\n"),
  /** Plain boxes, as a font of blocks or a chart is. */
  blocks: MARKS.map((x) => `${x} ${Y} 6 24 re f`).join("\n"),
  sticks: `6 w ${MARKS.map((x) => `${x + 3} ${Y} m ${x + 3} ${Y + 24} l S`).join(" ")}`,
  /** Lines thinner than what counts as thick, in shapes that are no box. */
  "thin curves": `0.8 w ${MARKS.map((x) => `${x} ${Y} m ${x + 9} ${Y + 8} ${x - 4} ${Y + 16} ${x + 6} ${Y + 24} c S`).join(" ")}`,
};
const COVER = [90, Y - 8, 60, 40] as const;
const [CX, CY, CW, CH] = COVER;
const rounded = (r: number) => {
  const k = r * 0.5523;
  const [a, b] = [CX + CW, CY + CH];
  return `${CX + r} ${CY} m ${a - r} ${CY} l ${a - r + k} ${CY} ${a} ${CY + r - k} ${a} ${CY + r} c ${a} ${b - r} l ${a} ${b - r + k} ${a - r + k} ${b} ${a - r} ${b} c ${CX + r} ${b} l ${CX + r - k} ${b} ${CX} ${b - r + k} ${CX} ${b - r} c ${CX} ${CY + r} l ${CX} ${CY + r - k} ${CX + r - k} ${CY} ${CX + r} ${CY} c h f`;
};
const COVERS = {
  "one box": `${COVER.join(" ")} re f`,
  "a rounded box": rounded(6),
  "a box turned by two degrees": `q 0.9994 0.0349 -0.0349 0.9994 5 -4 cm ${COVER.join(" ")} re f Q`,
  "two boxes, half each": `${CX} ${CY} ${CW} 24 re f ${CX} ${CY + 24} ${CW} 16 re f`,
  "eight strips": Array.from(
    { length: 8 },
    (_, k) => `${CX + 7.5 * k} ${CY} 7.5 ${CH} re f`,
  ).join(" "),
  "strips with a hair between them": Array.from(
    { length: 8 },
    (_, k) => `${CX + 7.5 * k} ${CY} 7.2 ${CH} re f`,
  ).join(" "),
  "one very thick line": `${CH} w ${CX} ${Y + 12} m ${CX + CW} ${Y + 12} l S`,
  "a clear highlight, then a box": `/B gs 1 1 0 rg 80 ${Y - 20} 90 60 re f /Full gs 0.6 0.1 0.1 rg ${COVER.join(" ")} re f`,
  "a gradient-free curve": `${CX} ${CY} m ${CX} ${CY + CH} l ${CX + 30} ${CY + CH + 6} ${CX + 30} ${CY + CH + 6} ${CX + CW} ${CY + CH} c ${CX + CW} ${CY} l h f`,
};
const INK = "0 0 0 rg 0 0 0 RG";
const PAINT = "0.6 0.1 0.1 rg 0.6 0.1 0.1 RG";

describe("PRIVACY: what a cover hides stays in one picture with its cover", () => {
  const cases = Object.keys(HIDDEN).flatMap((hidden) =>
    Object.keys(COVERS).map((cover) => [hidden, cover] as const),
  );
  // Plain boxes and lines wholly under ONE opaque thing are not in the file at
  // all since 2026-12-26, and then the cover may be a shape. The first version
  // of this asked for the picture in these cases too.
  const PLAIN = ["blocks", "sticks"];
  const ONE_COVER = [
    "one box",
    "a rounded box",
    "two boxes, half each",
    "eight strips",
    "a clear highlight, then a box",
  ];
  it.each(cases)("%s under %s", async (hidden, cover) => {
    const { shapes, pictures } = await slideOf(
      `${INK}\n${HIDDEN[hidden as keyof typeof HIDDEN]}`,
      `${PAINT}\n${COVERS[cover as keyof typeof COVERS]}`,
    );
    const there = shapes.filter((s) => s.x < 160 && s.x + s.width > 95);
    if (PLAIN.includes(hidden) && ONE_COVER.includes(cover) && there.length) {
      const colours = there.map((s) => s.fill?.color ?? s.stroke?.color);
      expect(colours, "what is hidden is a shape").not.toContain("000000");
      expect(colours).toContain("991A1A");
      expect(pictures, "what is hidden is in a picture").toEqual([]);
      return;
    }
    expect(there, "a shape lies where something is hidden").toEqual([]);
    expect(pictures).toHaveLength(1);
    const at = reader(pictures[0]!);
    for (const p of [...MARK_POINTS, ...GAP_POINTS]) {
      const [r, g, b, a] = at(...p);
      expect(a, `clear at ${p}`).toBe(255);
      expect([r, g, b], `the cover at ${p}`).toEqual([153, 26, 26]);
    }
  });

  it.each(Object.entries(HIDDEN))(
    "CONTROL: %s with nothing over them are looked at where they are",
    async (name, hidden) => {
      const { shapes, pictures } = await slideOf(`${INK}\n${hidden}`);
      const seen = MARK_POINTS.filter(
        ([x, y]) =>
          shapes.some(
            (s) => distanceTo(s, [x, y]) <= (s.stroke?.width ?? 0) / 2,
          ) || pictures.some((p) => reader(p)(x, y)[3] > 200),
      );
      // The thin curves pass beside the points; that they are drawn is enough.
      if (name !== "thin curves") expect(seen).toHaveLength(MARKS.length);
      expect(shapes.length + pictures.length).toBeGreaterThan(0);
    },
  );

  it.each(
    Object.entries(COVERS).filter(([name]) => !/turned|curve/.test(name)),
  )("CONTROL: with nothing under it, %s is shapes", async (_, cover) => {
    const { shapes, pictures } = await slideOf(`${PAINT}\n${cover}`);
    expect(pictures).toEqual([]);
    expect(shapes.length).toBeGreaterThan(0);
  });

  it("letters under a cover over half opaque stay with it, as pale as they are", async () => {
    const { shapes, pictures } = await slideOf(
      `${INK}\n${HIDDEN.letters}`,
      `/A gs ${PAINT}\n${COVER.join(" ")} re f`,
    );
    expect(shapes).toEqual([]);
    expect(pictures).toHaveLength(1);
  });

  it("two clear covers that hide together stay; one alone hides nothing", async () => {
    const clear = `${COVER.join(" ")} re f`;
    const two = await slideOf(
      `${INK}\n${HIDDEN.letters}`,
      `/B gs ${PAINT}\n${clear} ${clear}`,
    );
    expect(two.shapes).toEqual([]);
    const one = await slideOf(
      `${INK}\n${HIDDEN.letters}`,
      `/B gs ${PAINT}\n${clear}`,
    );
    expect(one.shapes).toHaveLength(1);
  });

  it("black letters on a black box: no picture shows them, no shape uncovers them", async () => {
    const { shapes, pictures } = await slideOf(
      `${INK}\n${COVERS["one box"]}\n${HIDDEN.letters}`,
      `0 0.5 0 rg 300 100 60 60 re f`,
    );
    // The green box far away is a shape: the page IS taken apart.
    expect(shapes.map((s) => s.fill?.color)).toEqual(["008000"]);
    const at = reader(pictures[0]!);
    for (const p of [...MARK_POINTS, ...GAP_POINTS])
      expect(at(...p), `at ${p}`).toEqual([0, 0, 0, 255]);
  });

  it("black blocks on a black box are not in the file at all", async () => {
    const { shapes, pictures } = await slideOf(
      `${INK}\n${COVERS["one box"]}\n${HIDDEN.blocks}`,
    );
    expect(pictures).toEqual([]);
    expect(shapes).toMatchObject([{ x: CX, width: CW, height: CH }]);
  });

  it("the end of a chart's bar under a white box stays under it", async () => {
    const { shapes, pictures } = await slideOf(
      `0.2 0.4 0.8 rg 100 40 20 150 re f 140 40 20 110 re f`,
      `1 1 1 rg 90 110 90 100 re f`,
      `0 0 0 RG 1 w 60 40 m 300 40 l S`,
    );
    expect(shapes.map((s) => s.geom)).toEqual(["line"]);
    // White there, or cut away with the bare slide: not the bar's blue.
    const [r, , , a] = reader(pictures[0]!)(110, HEIGHT - 150);
    expect(a === 0 || r === 255).toBe(true);
    expect(reader(pictures[0]!)(110, HEIGHT - 60)).toEqual([51, 102, 204, 255]);
  });

  it("a page past its layers is not taken apart when a later layer hides an earlier one", async () => {
    // 40 cells, each its words and then a border: more layers than a page may
    // have, and every border a shape.
    const cells = Array.from({ length: 40 }, (_, k) => {
      const [x, y] = [30 + (k % 8) * 50, 30 + Math.floor(k / 8) * 30];
      return [
        { text: "cell", x: x + 5, y: y + 9 },
        `0 0 0 RG 1 w ${x} ${y} 50 30 re S`,
      ];
    }).flat();
    const plain = await slideOf(...cells);
    expect(plain.page.flattened).toBe(false);
    expect(plain.shapes).toHaveLength(40);
    const covered = await slideOf(
      `${INK}\n${HIDDEN.blocks}`,
      // Words between the two, so they cannot share a layer.
      { text: "cell", x: 104, y: 126 },
      ...cells,
      `${PAINT}\n${COVERS["one box"]}`,
    );
    expect(covered.page.flattened).toBe(true);
    expect(covered.shapes).toEqual([]);
  });

  it("nor when it hides words: they would be a text box under a box", async () => {
    const cells = Array.from({ length: 40 }, (_, k) => {
      const [x, y] = [30 + (k % 8) * 50, 30 + Math.floor(k / 8) * 30];
      return [
        { text: "cell", x: x + 5, y: y + 9 },
        `0 0 0 RG 1 w ${x} ${y} 50 30 re S`,
      ];
    }).flat();
    const words = { text: "covered words", x: 100, y: 230 };
    const wordsOf = (page: { items: readonly ScannedItem[] }) =>
      page.items.flatMap((i) =>
        i.kind === "text" && i.runs.some((r) => r.text.startsWith("covered"))
          ? i.runs
          : [],
      );
    for (const colour of ["0 0 0", "1 1 1"]) {
      const { page } = await slideOf(
        ...cells,
        words,
        `${colour} rg 95 224 100 20 re f`,
      );
      expect(page.flattened).toBe(true);
      expect(wordsOf(page).every((r) => r.invisible)).toBe(true);
    }
    // CONTROL: beside the words the box covers nothing.
    const { page } = await slideOf(
      ...cells,
      words,
      "0 0 0 rg 300 224 90 20 re f",
    );
    expect(page.flattened).toBe(false);
    expect(wordsOf(page).some((r) => !r.invisible)).toBe(true);
  });
});

/** A rounded box or, with `r` half its side, a circle. */
const round = (x: number, y: number, w: number, h: number, r: number) => {
  const k = r * 0.5523;
  const [a, b] = [x + w, y + h];
  return `${x + r} ${y} m ${a - r} ${y} l ${a - r + k} ${y} ${a} ${y + r - k} ${a} ${y + r} c ${a} ${b - r} l ${a} ${b - r + k} ${a - r + k} ${b} ${a - r} ${b} c ${x + r} ${b} l ${x + r - k} ${b} ${x} ${b - r + k} ${x} ${b - r} c ${x} ${y + r} l ${x} ${y + r - k} ${x + r - k} ${y} ${x + r} ${y} c h f`;
};

describe("PRIVACY: what is painted out by things of its own size", () => {
  // Found 2026-12-26: a thing that lay "wholly on" another could always be a
  // shape of its own, and a repaint of the same size lies wholly on it too.
  const RED = "0.8 0 0 rg";
  const GREEN = "0 0.6 0 rg";
  const colours = (shapes: readonly ScannedShape[]) =>
    shapes.map((s) => s.fill?.color);

  it.each<[string, string, string]>([
    ["a box", "60 60 80 30 re f", "60 60 80 30 re f"],
    ["a box, a little larger", "60 60 80 30 re f", "59.6 59.6 80.8 30.8 re f"],
    ["a circle", round(60, 60, 40, 40, 20), round(60, 60, 40, 40, 20)],
    ["a rounded box", round(60, 60, 80, 40, 8), round(60, 60, 80, 40, 8)],
    [
      "a box by three",
      "60 60 90 30 re f",
      "60 60 30 30 re f 90 60 30 30 re f 120 60 30 30 re f",
    ],
  ])("%s is gone, and what is on it is one shape", async (_, under, over) => {
    const { shapes, pictures } = await slideOf(
      `${RED} ${under}`,
      `${GREEN} ${over}`,
    );
    expect(pictures).toEqual([]);
    expect(colours(shapes)).toEqual(["009900"]);
    // CONTROL: the other way round, or half as wide, both are there to see.
    const seen = await slideOf(`${RED} ${under}`, `${GREEN} 70 65 20 20 re f`);
    expect(colours(seen.shapes)).toEqual(["CC0000", "009900"]);
  });

  it("a box repainted a little smaller stays in one picture with it", async () => {
    const { shapes, pictures } = await slideOf(
      `${RED} 60 60 80 30 re f`,
      `${GREEN} 60.3 60.3 79.4 29.4 re f`,
    );
    expect(shapes).toEqual([]);
    expect(pictures).toHaveLength(1);
    const [r, g] = reader(pictures[0]!)(100, HEIGHT - 75);
    expect([r, g]).toEqual([0, 153]);
  });

  it.each([
    ["the bare slide", "", "1 1 1 rg", []],
    ["a panel", `0.8 0.9 1 rg 40 100 200 70 re f`, "0.8 0.9 1 rg", ["CCE6FF"]],
  ])(
    "a word of blocks painted out block by block on %s leaves nothing to read",
    async (_, panel, paint, left) => {
      const { shapes, pictures } = await slideOf(
        `${panel}\n${INK}\n${HIDDEN.blocks}`,
        `${paint} ${HIDDEN.blocks}`,
      );
      expect(pictures).toEqual([]);
      // Not the blocks, and not what painted them out.
      expect(colours(shapes)).toEqual(left);
    },
  );

  it("the end of a bar painted out flush stays; a heading flush on its card is a shape", async () => {
    const bar = "0.2 0.4 0.8 rg 60 100 300 20 re f";
    // White on the white slide looks like the end of the bar.
    const cut = await slideOf(bar, "1 1 1 rg 320 100 40 20 re f");
    expect(cut.shapes).toEqual([]);
    expect(reader(cut.pictures[0]!)(340, HEIGHT - 110)[0]).not.toBe(51);
    expect(reader(cut.pictures[0]!)(200, HEIGHT - 110)[0]).toBe(51);
    // On a panel, the panel's own colour does.
    const onPanel = await slideOf(
      "0.8 0.9 1 rg 40 80 400 60 re f",
      bar,
      "0.8 0.9 1 rg 320 100 40 20 re f",
    );
    expect(onPanel.shapes).toEqual([]);
    const heading = await slideOf(
      "0.9 0.9 0.9 rg 60 60 200 100 re f",
      "0.2 0.4 0.8 rg 60 130 200 30 re f",
    );
    expect(colours(heading.shapes)).toEqual(["E6E6E6", "3366CC"]);
    // A heading and a foot: what lies between could be anything's middle.
    const both = await slideOf(
      "0.9 0.9 0.9 rg 60 60 200 100 re f",
      "0.2 0.4 0.8 rg 60 130 200 30 re f 60 60 200 30 re f",
    );
    expect(both.shapes).toEqual([]);
  });

  it("tiles that cover all of a panel leave only the tiles; with a gap, all stay", async () => {
    const panel = "0.9 0.9 0.9 rg 60 60 200 100 re f";
    const tiles = (gap: number) =>
      [0, 1, 2, 3]
        .map(
          (k) =>
            `0.${k + 1} 0.3 0.7 rg ${60 + 50 * k} 60 ${k < 3 ? 50 - gap : 50} 100 re f`,
        )
        .join(" ");
    const whole = await slideOf(panel, tiles(0));
    expect(whole.pictures).toEqual([]);
    expect(whole.shapes).toHaveLength(4);
    expect(colours(whole.shapes)).not.toContain("E6E6E6");
    const gaps = await slideOf(panel, tiles(4));
    expect(colours(gaps.shapes)).toEqual([]);
    expect(reader(gaps.pictures[0]!)(108, HEIGHT - 100)[0]).toBe(230);
  });

  it("a badge on one corner of a card hides nothing; on two corners it does", async () => {
    const card = "0.9 0.9 0.9 rg 60 60 200 100 re f";
    const one = await slideOf(card, `${RED} 220 120 60 60 re f`);
    expect(colours(one.shapes)).toEqual(["E6E6E6", "CC0000"]);
    const two = await slideOf(card, `${RED} 220 50 60 120 re f`);
    expect(two.shapes).toEqual([]);
  });
});

describe("PRIVACY: covers that are thin one by one", () => {
  // One outline of 65 letters, as a page of outlined text is written, and a
  // few of them under thin things: under a tenth of it is hidden.
  const letter = (x: number, y: number) =>
    `${x} ${y} m ${x + 6} ${y} l ${x + 6} ${y + 10} l ${x + 9} ${y + 10} l ${x + 9} ${y + 14} l ${x + 6} ${y + 14} l ${x + 6} ${y + 24} l ${x} ${y + 24} l h`;
  const page = Array.from({ length: 65 }, (_, k) =>
    letter(30 + 14 * (k % 13), 30 + 40 * Math.floor(k / 13)),
  ).join(" ");
  const NAME = [33, 47, 61, 75].map((x) => [x, HEIGHT - 42] as const);
  const COVERS_OF = {
    lines: `0.6 0.1 0.1 RG 1.4 w ${Array.from({ length: 20 }, (_, k) => `26 ${29 + 1.3 * k} m 84 ${29 + 1.3 * k} l S`).join(" ")}`,
    strips: Array.from(
      { length: 22 },
      (_, k) =>
        `${k % 2 ? "0.6 0.1 0.1" : "0.61 0.1 0.1"} rg 26 ${28.5 + 1.2 * k} 58 1.2 re f`,
    ).join(" "),
  };
  it.each(Object.entries(COVERS_OF))(
    "letters of a large outline under thin %s",
    async (_, covers) => {
      const { pictures } = await slideOf(`${INK} ${page} f`, covers);
      expect(pictures).toHaveLength(1);
      const at = reader(pictures[0]!);
      for (const p of NAME) expect(at(...p)[0], `at ${p}`).toBeGreaterThan(140);
      // CONTROL: the picture holds the other letters, and is not all covers.
      expect(at(33, HEIGHT - 82)).toEqual([0, 0, 0, 255]);
    },
  );

  it("a connector ending under the edge of a box leaves the box a shape", async () => {
    const elbow = "0.4 0.4 0.4 RG 1.5 w 100 100 m 100 130 l 200 130 l S";
    const { shapes, pictures } = await slideOf(
      elbow,
      "0.9 0.7 0.2 rg 60 60 80 40 re f",
    );
    expect([shapes.length, pictures.length]).toEqual([1, 1]);
    const under = await slideOf(elbow, "0.9 0.7 0.2 rg 60 60 80 50 re f");
    expect(under.shapes).toEqual([]);
  });
});

describe("what may leave the picture, and what goes back with its neighbours", () => {
  it("a bar painted across a card, and a card on a gradient-like drawing", async () => {
    const card = await slideOf(
      `0.95 0.95 1 rg 0.2 0.4 0.8 RG 1 w 60 60 200 150 re B`,
      `0.2 0.4 0.8 rg 60 150 200 6 re f`,
    );
    expect(card.shapes.map((s) => s.geom)).toEqual(["rect", "rect"]);
    // A fill and the border painted right after it are one shape.
    expect(card.shapes[0]).toMatchObject({
      fill: { color: "F2F2FF" },
      stroke: { color: "3366CC", width: 1 },
    });
    expect(card.pictures).toEqual([]);
  });

  it("a fill and the same outline stroked by the next operator are one shape", async () => {
    const { shapes } = await slideOf(
      `0.9 0.9 0.9 rg 60 60 200 100 re f`,
      `1 0 0 RG 2 w 60 60 200 100 re S`,
    );
    expect(shapes).toHaveLength(1);
    expect(shapes[0]).toMatchObject({
      fill: { color: "E6E6E6" },
      stroke: { color: "FF0000", width: 2 },
    });
  });

  it("an arrow's line stays with its head; a line of another colour does not", async () => {
    const head = "300 140 m 312 146 l 300 152 l h f";
    const arrow = await slideOf(
      `0.2 0.2 0.2 RG 0.2 0.2 0.2 rg 2 w 60 146 m 300 146 l S ${head}`,
    );
    expect(arrow.shapes).toEqual([]);
    const other = await slideOf(
      `0.8 0.2 0.2 RG 0.2 0.2 0.2 rg 2 w 60 146 m 300 146 l S ${head}`,
    );
    expect(other.shapes.map((s) => s.geom)).toEqual(["line"]);
    expect(other.pictures).toHaveLength(1);
  });

  it("a box with drawing under it and drawing over it stays between them", async () => {
    const zigzag = (y: number, colour: string) =>
      `${colour} RG 1 w 60 ${y} m 90 ${y + 9} l 120 ${y} l 150 ${y + 9} l S`;
    // Under the box only the ends of a clear blot: it hides nothing of it.
    const under = `0.8 0.9 0.8 rg 40 60 m 40 200 l 300 210 l 300 50 l 170 40 l h f`;
    const box = `0.9 0.9 0.9 rg 56 100 100 60 re f`;
    const between = await slideOf(
      `/B gs ${under}`,
      `/Full gs ${box}`,
      zigzag(120, "0 0 0.8"),
    );
    expect(between.shapes).toEqual([]);
    const over = await slideOf(box, zigzag(120, "0 0 0.8"));
    expect([over.shapes.length, over.pictures.length]).toEqual([1, 1]);
  });

  it("a blend mode keeps what is under it in its picture", async () => {
    const { shapes } = await slideOf(
      `0.2 0.6 0.9 rg 60 60 200 100 re f`,
      `/Mul gs 1 1 0 rg 100 40 60 160 re f`,
    );
    expect(shapes).toEqual([]);
  });

  it("nine boxes of one colour that make one box are one", async () => {
    const cells = Array.from(
      { length: 9 },
      (_, k) => `${60 + 20 * ((k * 4) % 9)} 60 20 40 re f`,
    ).join(" ");
    const { shapes } = await slideOf(`0.1 0.5 0.4 rg ${cells}`);
    expect(shapes).toMatchObject([{ x: 60, width: 180, height: 40 }]);
    // With a gap they are the boxes they are.
    const gap = await slideOf(
      `0.1 0.5 0.4 rg 60 60 20 40 re f 90 60 20 40 re f`,
    );
    expect(gap.shapes).toHaveLength(2);
  });

  it("white on the bare slide is not put on it; on a colour it is", async () => {
    const white = "1 1 1 rg 60 60 100 80 re f";
    expect((await slideOf(white)).page.items).toEqual([]);
    const on = await slideOf(
      `0.2 0.3 0.4 rg 0 0 ${WIDTH} ${HEIGHT} re f`,
      white,
    );
    expect(on.shapes.map((s) => s.fill?.color)).toEqual(["334C66", "FFFFFF"]);
  });

  it("white on the bare slide is left out wherever it is in the paint order", async () => {
    // Until 2026-12-26 it was left out only when it came first.
    const blue = "0.2 0.4 0.8 rg 300 40 80 50 re f";
    const white = (what: string) => `1 1 1 rg 1 1 1 RG ${what}`;
    for (const what of [HIDDEN.blocks, HIDDEN.letters])
      for (const order of [
        [blue, white(what)],
        [white(what), blue],
      ]) {
        const { shapes, pictures } = await slideOf(...order);
        expect(pictures).toEqual([]);
        expect(shapes.map((s) => s.fill?.color)).toEqual(["3366CC"]);
      }
    // CONTROL: on the blue box the same white is there, as shapes or picture.
    const at = "1 0 0 1 210 -70 cm";
    const on = await slideOf(blue, `q ${at} ${white(HIDDEN.letters)} Q`);
    expect(on.pictures).toHaveLength(1);
    // And a white line between two cells is seen, though it is mostly beside them.
    const cells = await slideOf(
      "0.2 0.4 0.8 rg 60 60 50 30 re f 0.8 0.4 0.2 rg 110 60 50 30 re f",
      "1 1 1 rg 109.8 60 0.4 30 re f",
    );
    expect(cells.shapes).toHaveLength(3);
  });

  it("a page of the palest grey stays grey when its white cards are no plain boxes", async () => {
    const card = (x: number) =>
      `1 1 1 rg ${x} 60 m ${x + 90} 60 l ${x + 90} 160 l ${x + 20} 160 l ${x} 140 l h f`;
    const { page, shapes, pictures } = await slideOf(
      `0.973 0.98 0.988 rg 0 0 ${WIDTH} ${HEIGHT} re f`,
      [40, 180, 320].map(card).join(" "),
    );
    expect(page.items.length).toBeGreaterThan(0);
    const shown = shownBy([...shapes, ...pictures]);
    expect(shown(10, 10)).toEqual([248, 250, 252]);
    expect(shown(100, HEIGHT - 100)).toEqual([255, 255, 255]);
    // CONTROL: a layer without any plain shape is cropped as it always was.
    const curve = await slideOf(
      `0.98 0.98 0.98 rg 20 20 m 200 30 l 220 200 l 10 180 l h f`,
    );
    expect(curve.pictures).toEqual([]);
  });
});

/* ------------------------------------------------------------------ *
 *  Bounds
 * ------------------------------------------------------------------ */

const boxInk = (x: number, y: number, w: number, h: number, color = "336699") =>
  inkOfShape({
    geom: "rect",
    x,
    y,
    width: w,
    height: h,
    fill: { color, alpha: 1 },
    stroke: null,
  });
/** `n` small boxes that touch nothing, in rows of 60. */
const spread = (n: number, from = 0): Ink[] =>
  Array.from({ length: n }, (_, k) =>
    boxInk(10 * ((k + from) % 60), 10 * Math.floor((k + from) / 60), 6, 6),
  );

describe("a page stays one people can work on, and is read in bounded time", () => {
  it("a layer of more things than are looked at is one picture, as before", () => {
    const large = boxInk(0, 9_000, 400, 90);
    const split = (n: number) =>
      splitLayers([[...spread(n - 1), large], [boxInk(0, 0, 400, 90)]]);
    // Within the bound the small boxes go back and the large one is free.
    const [at, over] = [split(MAX_SPLIT_THINGS), split(MAX_SPLIT_THINGS + 1)];
    expect(at[0]!.below).toHaveLength(1);
    expect(over[0]).toMatchObject({ below: [], above: [] });
    expect(over[0]!.ink).toHaveLength(MAX_SPLIT_THINGS + 1);
    // The other layer of that page is still taken apart.
    for (const s of [at, over]) expect(s[1]!.below).toHaveLength(1);
  });

  it("past 200 shapes the small ones go back and the large ones stay", () => {
    const large = [boxInk(0, 5_000, 500, 60), boxInk(0, 5_100, 500, 60)];
    const few = splitLayers([[...spread(MAX_PAGE_SHAPES - 2), ...large]])[0]!;
    expect(few.below).toHaveLength(MAX_PAGE_SHAPES);
    const many = splitLayers([[...spread(MAX_PAGE_SHAPES), ...large]])[0]!;
    expect(many.below.map((s) => s.width)).toEqual([500, 500]);
    expect(many.ink).toHaveLength(MAX_PAGE_SHAPES);
    // The bound is the page's, not a layer's.
    const half = MAX_PAGE_SHAPES / 2;
    const two = splitLayers([spread(half), spread(half + 1, half)]);
    expect(two.flatMap((s) => s.below)).toEqual([]);
  });

  it("parallel lines whose boxes overlap are counted by their pieces", () => {
    // Long lines side by side: a pair is one, its pieces a quarter million.
    // Counting pairs alone, 700 of them in 16 KB took a minute and a half
    // (2026-12-26).
    const line = (k: number) =>
      inkOfShape({
        geom: "line",
        x: 9 * k,
        y: 0,
        width: 4_000,
        height: 4_000,
        fill: null,
        stroke: {
          color: "000000",
          alpha: 1,
          width: 0.3,
          cap: "flat",
          join: "miter",
          miterLimit: 10,
        },
      });
    expect(line(0).parts.length).toBeGreaterThan(400);
    const lines = Array.from({ length: 300 }, (_, k) => line(k));
    // The page's bound is reached, so its next layer comes back whole too.
    const box = boxInk(0, 0, 90, 60);
    const next = (n: number) => splitLayers([lines.slice(0, n), [box]])[1]!;
    expect(next(10).below).toHaveLength(1);
    expect(next(300)).toEqual({ below: [], ink: [0], above: [] });
    // Past the bound a flattened page stays flattened.
    const one = (ink: Ink) => [ink];
    expect(layersHide(lines.map(one))).toBe(true);
    expect(layersHide(lines.slice(0, 10).map(one))).toBe(false);
  });

  /**
   * Work, not time: how often a box's side is read. A ratio of times would
   * say the same and depend on what else the machine does.
   */
  const reads = (n: number, make: (k: number) => Ink) => {
    let count = 0;
    const watched = <T extends object>(o: T): T =>
      new Proxy(o, {
        get(target, key, self) {
          count++;
          return Reflect.get(target, key, self) as unknown;
        },
      });
    splitLayers([
      Array.from({ length: n }, (_, k) => {
        const ink = make(k);
        return { ...ink, box: watched(ink.box), parts: ink.parts.map(watched) };
      }),
    ]);
    return count;
  };
  it.each<[string, (k: number) => Ink]>([
    [
      "spread out",
      (k) =>
        boxInk(
          10 * (k % 60),
          10 * Math.floor(k / 60),
          6,
          6,
          k % 2 ? "111111" : "222222",
        ),
    ],
    [
      "one on another",
      (k) => boxInk(k % 7, k % 5, 300, 200, k % 2 ? "111111" : "222222"),
    ],
    ["in steps", (k) => boxInk(k, k, 300, 200, k % 2 ? "111111" : "222222")],
  ])("three times as many boxes, %s, take no more than pairs do", (_, make) => {
    // Half of what a page may have (`MAX_SPLIT_THINGS`): with all 3,000 the
    // counting alone took CI 4.6 to 5.5 s of the 5 s a test has.
    const [small, large] = [reads(500, make), reads(1_500, make)];
    expect(small).toBeGreaterThan(1_000);
    // Three times as many boxes are nine times as many pairs.
    expect(large / small).toBeLessThan(12);
    expect(large).toBeLessThan(50_000_000);
  });

  it("whether a page's layers hide each other is asked in order, and not past the bound", () => {
    const low = boxInk(20, 20, 40, 40);
    const top = boxInk(5, 5, 90, 90, "AA0000");
    expect(layersHide([[low], [top]])).toBe(true);
    // Within one layer the picture keeps them together; the other way round
    // nothing is hidden.
    expect(layersHide([[low, top]])).toBe(false);
    expect(layersHide([[top], [low]])).toBe(false);
    expect(layersHide([spread(MAX_SPLIT_THINGS), [low]])).toBe(true);
  });
});

/* ------------------------------------------------------------------ *
 *  The page is still the page
 * ------------------------------------------------------------------ */

/**
 * Pictures of drawing on each page the day before there were shapes, or "flat"
 * (measured 2026-12-26 on ddc200c7). A new fixture adds its own line.
 */
const BEFORE: Readonly<Record<string, readonly (number | "flat")[]>> = {
  imageCaptionPdf: [0],
  vectorShapesPdf: [1],
  scannedPdf: [0],
  paintOrderPdf: [1],
  mixedSizesPdf: [1, 1, 1, 1],
  oversizeScanPdf: [0],
  circleClipPdf: [0],
  rotatedFramePdf: [1],
};

describe("no page has more pictures of drawing than it had, and none is newly flattened", () => {
  it.each(PPTX_FIDELITY_FIXTURES.map((make) => [make.name, make] as const))(
    "%s",
    async (name, make) => {
      const { pages } = await scanPdfPages((await make()).pdf);
      const before = BEFORE[name];
      expect(before, `no numbers from before for ${name}`).toBeDefined();
      expect(pages).toHaveLength(before!.length);
      pages.forEach((page, k) => {
        const was = before![k]!;
        if (was !== "flat") expect(page.flattened).toBe(false);
        expect(
          page.items.filter((i) => i.kind === "picture" && i.role === "layer")
            .length,
        ).toBeLessThanOrEqual(was === "flat" ? 1 : was);
      });
    },
  );
});

/** Mulberry32: the same pages in every run. */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface RandomPage {
  content: string;
  /** Marks no shape can be, each with the covers painted later over it. */
  marks: { x: number; y: number }[];
  covers: { x: number; y: number; w: number; h: number; after: number }[];
}
const MARK_COLOUR = [255, 0, 255] as const;

/** Boxes, ovals, lines, blots and marks, some clear, some alike. */
function randomPage(seed: number): RandomPage {
  const next = random(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo));
  const colours = [
    "0.2 0.4 0.8",
    "0.9 0.9 0.9",
    "0 0 0",
    "1 1 1",
    "0.8 0.5 0.1",
  ];
  const out: string[] = [];
  const page: RandomPage = { content: "", marks: [], covers: [] };
  for (let k = 0; k < 14; k++) {
    const [x, y, w, h] = [int(10, 380), int(10, 200), int(20, 90), int(14, 60)];
    const c = colours[int(0, colours.length)]!;
    const clear = next() < 0.2;
    out.push(clear ? "/B gs" : "/Full gs", `${c} rg ${c} RG 2 w`);
    const kind = int(0, 7);
    const mark = page.marks[int(0, page.marks.length)];
    if (kind <= 1 && mark && !clear) {
      // A cover, over one of the marks and anything else that is there.
      const [cx, cy] = [mark.x - int(11, 30), mark.y - int(11, 30)];
      out.push(`${cx} ${cy} ${w + 40} ${h + 40} re f`);
      page.covers.push({
        ...{ x: cx, y: cy, w: w + 40, h: h + 40 },
        after: page.marks.length,
      });
    } else if (kind <= 1) {
      out.push(`${x} ${y} ${w} ${h} re f`);
      if (!clear) page.covers.push({ x, y, w, h, after: page.marks.length });
    } else if (kind === 2) out.push(`${x} ${y} ${w} ${h} re S`);
    else if (kind === 3)
      out.push(`${x} ${y} m ${x + w} ${y + int(-30, 30)} l S`);
    else if (kind === 4) {
      const [a, b] = [w / 2, h / 2];
      const [p, q] = [a * 0.5523, b * 0.5523];
      const [u, v] = [x + a, y + b];
      out.push(
        `${u + a} ${v} m ${u + a} ${v + q} ${u + p} ${v + b} ${u} ${v + b} c ${u - p} ${v + b} ${u - a} ${v + q} ${u - a} ${v} c ${u - a} ${v - q} ${u - p} ${v - b} ${u} ${v - b} c ${u + p} ${v - b} ${u + a} ${v - q} ${u + a} ${v} c f`,
      );
    } else if (kind === 5)
      out.push(
        `${x} ${y} m ${x + w} ${y + 5} l ${x + w - 9} ${y + h} l ${x + 12} ${y + h - 6} l h f`,
      );
    else {
      out.push(
        `/Full gs 1 0 1 rg ${x} ${y} m ${x + 12} ${y} l ${x + 12} ${y + 12} l ${x + 6} ${y + 18} l ${x} ${y + 12} l h f`,
      );
      page.marks.push({ x: x + 6, y: y + 6 });
    }
  }
  page.content = out.join("\n");
  return page;
}

/** What the slide shows at a point: its items over each other, on white. */
function shownBy(items: readonly ScannedItem[]) {
  const layers = items.map((item) => {
    if (item.kind === "picture") return reader(item);
    const s = item as ScannedShape;
    const level = (c: string) =>
      [0, 2, 4].map((k) => parseInt(c.slice(k, k + 2), 16));
    return (x: number, y: number): Rgba => {
      const d = distanceTo(s, [x, y]);
      const paint =
        s.stroke && Math.abs(d) <= s.stroke.width / 2
          ? s.stroke
          : s.fill && d <= 0
            ? s.fill
            : null;
      const [r, g, b] = level(paint?.color ?? "000000");
      return [r!, g!, b!, 255 * (paint?.alpha ?? 0)];
    };
  });
  return (x: number, y: number) =>
    layers.reduce<readonly number[]>(
      (under, at) => {
        const [r, g, b, a] = at(x, y);
        return [r, g, b].map((c, k) => (c * a + under[k]! * (255 - a)) / 255);
      },
      [255, 255, 255],
    );
}

describe("sixty made-up pages, drawn back from the slide", () => {
  const SEEDS = Array.from({ length: 60 }, (_, k) => k + 1);
  it("look as the page does, and show no mark the page hides", async () => {
    let compared = 0;
    let hidden = 0;
    let free = 0;
    let seen = 0;
    for (const seed of SEEDS) {
      const made = randomPage(seed);
      const pdf = await pdfOf(made.content);
      const page = (await scanPdfPages(pdf)).pages[0]!;
      const pictures = page.items.filter((i) => i.kind === "picture");
      free += page.items.length - pictures.length;
      expect(pictures.length, `page ${seed}`).toBeLessThanOrEqual(1);

      const { doc } = await openNodePdf(pdf, { maxImageSize: 1e6 });
      const source = await doc.getPage(1);
      const canvas = canvasFactoryOf(doc).create(WIDTH, HEIGHT);
      await source.render({
        canvas: canvas.canvas as never,
        canvasContext: canvas.context as never,
        viewport: source.getViewport({ scale: 1 }),
        background: "#ffffff",
      }).promise;
      const truth = canvas.context.getImageData(0, 0, WIDTH, HEIGHT).data;
      const want = (x: number, y: number) =>
        [0, 1, 2].map((k) => truth[(y * WIDTH + x) * 4 + k]!);
      const shown = shownBy(page.items);
      for (let y = 4; y < HEIGHT - 4; y += 5)
        for (let x = 4; x < WIDTH - 4; x += 5) {
          const here = want(x, y);
          // Not on an edge, where each painter smooths in its own way.
          const flat = [-2, 0, 2].every((dy) =>
            [-2, 0, 2].every((dx) =>
              want(x + dx, y + dy).every((c, k) => Math.abs(c - here[k]!) < 2),
            ),
          );
          if (!flat) continue;
          compared++;
          const got = shown(x + 0.5, y + 0.5);
          const off = Math.max(...got.map((c, k) => Math.abs(c - here[k]!)));
          expect(
            off,
            `page ${seed} at ${x}, ${y}: ${got} for ${here}`,
          ).toBeLessThanOrEqual(3);
        }

      const pic = pictures[0] && reader(pictures[0]);
      made.marks.forEach((mark, k) => {
        const covered = made.covers.some(
          (c) =>
            c.after > k &&
            mark.x >= c.x + 4 &&
            mark.x <= c.x + c.w - 4 &&
            mark.y >= c.y + 4 &&
            mark.y <= c.y + c.h - 4,
        );
        const got = pic?.(mark.x, HEIGHT - mark.y);
        const loose =
          !!got &&
          got[3] > 100 &&
          MARK_COLOUR.every((c, j) => Math.abs(c - got[j]!) < 40);
        if (covered) {
          hidden++;
          expect(loose, `page ${seed}: mark ${k} can be uncovered`).toBe(false);
        } else if (loose) seen++;
      });
    }
    // Health: there was much to compare, to hide, and to set free.
    expect(compared).toBeGreaterThan(100_000);
    expect(hidden).toBeGreaterThan(15);
    expect(seen).toBeGreaterThan(30);
    expect(free).toBeGreaterThan(200);
  }, 120_000);
});
