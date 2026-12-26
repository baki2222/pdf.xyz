// @vitest-environment node
// @native-canvas
/**
 * From the page's paint to the finished .pptx: which drawing is a shape of the
 * slide, where it is, how it looks, and what the file says about it.
 *
 * `native-shapes.test.ts` asks the same of a path and a state typed by hand.
 * Here the states are set the way PDF files set them, by operators and by
 * graphics state dictionaries, so a state the page reader never hands over is
 * seen: that shape would come out solid, opaque or whole.
 */
import {
  PDFDocument,
  PDFName,
  PDFOperator,
  PDFRawStream,
  StandardFonts,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import { pdftotextStandIn } from "@/tests/pptx-fidelity-fixtures";
import { readDeck } from "@/tests/pptx-deck-read";
import {
  pptxShapesProbePdf,
  pptxShapesProblem,
  provesPptxNativeShapes,
} from "./capability";
import { runPdfOfficeExport } from "./engine";
import { pdfOfficeExportDeps } from "./native";
import { scanPdfPages, type ScannedItem } from "./page-scan";
import { inspectPptxPackage } from "./pptx-inspect";

const [WIDTH, HEIGHT] = [480, 270];
/** The box each state paints, and where it is on the slide. */
const BOX = "100 100 200 80 re";
const ON_SLIDE = { x: 100, y: HEIGHT - 180, width: 200, height: 80 };

interface Page {
  content: string;
  size?: readonly [number, number];
  text?: string;
}

/** Everything a page here may name in its content. */
async function pdfOf(...pages: Page[]) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const obj = (o: unknown) => doc.context.obj(o as never) as never;
  const stream = (dict: Record<string, unknown>, text: string) =>
    doc.context.register(
      PDFRawStream.of(obj(dict), new TextEncoder().encode(text)),
    );
  const group = (resources = {}) =>
    stream(
      {
        Type: "XObject",
        Subtype: "Form",
        BBox: [0, 0, WIDTH, HEIGHT],
        Group: { S: "Transparency", CS: "DeviceGray", I: true },
        Resources: resources,
      },
      `0.2 0.4 0.8 rg ${BOX} f`,
    );
  const fade = (from: number[], to: number[]) => ({
    PatternType: 2,
    Shading: {
      ShadingType: 2,
      ColorSpace: "DeviceRGB",
      Coords: [100, 0, 300, 0],
      Function: { FunctionType: 2, Domain: [0, 1], C0: from, C1: to, N: 1 },
    },
  });
  for (const { content, size, text } of pages) {
    const page = doc.addPage([...(size ?? [WIDTH, HEIGHT])]);
    page.node.set(
      PDFName.of("Resources"),
      obj({
        ExtGState: {
          Half: { ca: 0.5, CA: 0.5 },
          Dashed: { D: [[6, 3], 0] },
          Wide: { LW: 9, LC: 1, LJ: 1 },
          Multiply: { BM: "Multiply" },
          Masked: { SMask: { S: "Luminosity", G: group() } },
          Unmasked: { SMask: "None" },
        },
        XObject: { Group: group() },
        Pattern: {
          Fade: fade([1, 0, 0], [0, 0, 1]),
          Tiles: stream(
            {
              PatternType: 1,
              PaintType: 1,
              TilingType: 1,
              BBox: [0, 0, 8, 8],
              XStep: 8,
              YStep: 8,
              Resources: {},
            },
            "1 0 0 rg 0 0 4 4 re f",
          ),
        },
      }),
    );
    page.pushOperators(PDFOperator.of(content as never));
    if (text) page.drawText(text, { x: 40, y: 40, size: 14, font });
  }
  return doc.save();
}

async function deckOf(...pages: Page[]) {
  const pdf = await pdfOf(...pages);
  const run = await runPdfOfficeExport("pdf-to-powerpoint", pdf, {
    ...pdfOfficeExportDeps(),
    extract: async () =>
      pdftotextStandIn({
        name: "shapes",
        pdf,
        pages: pages.map(() => ({ texts: [], hiddenTexts: [] })),
      } as never),
  });
  if (!run.ok) throw new Error(`${run.kind}: ${run.message}`);
  return { run, deck: await readDeck(run.output) };
}
const slideOf = async (content: string) =>
  (await deckOf({ content })).deck.slides[0]!;

const full480 = `0.1 0.2 0.3 rg 0 0 ${WIDTH} ${HEIGHT} re f`;
const FILLED = `0.2 0.4 0.8 rg ${BOX} f`;
const BORDERED = `0.2 0.4 0.8 rg 0.6 0 0 RG 3 w ${BOX} B`;

describe("the same box under each state a page can set", () => {
  it.each([
    ["plain", FILLED],
    ["bordered", BORDERED],
    ["after a dash was set and unset", `[4 2] 0 d [] 0 d ${BORDERED}`],
    ["after a mask was set and unset", `/Masked gs /Unmasked gs ${FILLED}`],
    ["after a pattern was the colour", `/Pattern cs /Tiles scn ${FILLED}`],
    ["in a plain group", "/Group Do"],
    ["inside a clip that holds it", `90 90 220 100 re W n ${FILLED}`],
  ])("CONTROL: %s, it is one shape", async (_, content) => {
    const slide = await slideOf(content);
    expect(slide.pictures).toEqual([]);
    expect(slide.shapes).toHaveLength(1);
    const s = slide.shapes[0]!;
    expect(s).toMatchObject({ geometry: "rect", fill: { color: "3366CC" } });
    for (const k of ["x", "y", "width", "height"] as const)
      expect(s[k]).toBeCloseTo(ON_SLIDE[k], 2);
  });

  it.each([
    ["dashed by an operator", `[4 2] 0 d ${BORDERED}`],
    ["dashed by a dictionary", `/Dashed gs ${BORDERED}`],
    ["blended", `/Multiply gs ${FILLED}`],
    ["through a mask", `/Masked gs ${FILLED}`],
    ["in a half clear group", "/Half gs /Group Do"],
    ["in a blended group", "/Multiply gs /Group Do"],
    ["filled with a gradient", `/Pattern cs /Fade scn ${BOX} f`],
    ["filled with a pattern", `/Pattern cs /Tiles scn ${BOX} f`],
    ["under a pen wider one way", `q 1 0 0 3 0 -200 cm ${BORDERED} Q`],
    [
      "cut by a clip that is not upright",
      `90 90 m 320 90 l 90 190 l h W n ${FILLED}`,
    ],
  ])("%s, it is a picture", async (_, content) => {
    const slide = await slideOf(content);
    expect(slide.shapes).toEqual([]);
    expect(slide.pictures).toHaveLength(1);
  });

  it("what a blended group is mixed with stays in its picture", async () => {
    const under = "1 0.9 0 rg 60 60 300 160 re f";
    expect((await slideOf(`${under} /Multiply gs /Group Do`)).shapes).toEqual(
      [],
    );
    // CONTROL: over a plain group's box it is a shape like the box.
    expect((await slideOf(`${under} /Group Do`)).shapes).toHaveLength(2);
  });

  it("clearness, and the pen a dictionary sets, are the shape's", async () => {
    const half = await slideOf(`/Half gs ${BORDERED}`);
    expect(half.shapes[0]).toMatchObject({
      fill: { alpha: 0.5 },
      line: { alpha: 0.5, width: 3 },
    });
    const { items } = (
      await scanPdfPages(await pdfOf({ content: `/Wide gs 0 0 0 RG ${BOX} S` }))
    ).pages[0]!;
    expect(items).toMatchObject([
      { kind: "shape", stroke: { width: 9, cap: "round", join: "round" } },
    ]);
  });
});

describe("a line, a rounded box and an oval land as PowerPoint reads them", () => {
  it("lines keep their slope, and only a rising one is flipped", async () => {
    const slide = await slideOf(
      `0 0 0 RG 2 w 60 60 m 200 160 l S 260 160 m 400 60 l S 60 40 m 400 40 l S`,
    );
    expect(
      slide.shapes.map((s) => [s.connector, s.geometry, s.flipV, s.fill]),
    ).toEqual([
      [true, "line", true, null],
      [true, "line", false, null],
      [true, "line", false, null],
    ]);
    expect(slide.shapes[0]).toMatchObject({
      x: 60,
      y: 110,
      width: 140,
      height: 100,
    });
  });

  it("a rounded box says its radius as a share of its short side", async () => {
    const k = 20 * 0.5523;
    const { run } = await deckOf({
      content: `0.2 0.4 0.8 rg 120 100 m 280 100 l ${280 + k} 100 300 ${120 - k} 300 120 c 300 160 l 300 ${160 + k} ${280 + k} 180 280 180 c 120 180 l ${120 - k} 180 100 ${160 + k} 100 160 c 100 120 l 100 ${120 - k} ${120 - k} 100 120 100 c h f`,
    });
    const { default: JSZip } = await import("jszip");
    const xml = await (
      await JSZip.loadAsync(run.output)
    )
      .file("ppt/slides/slide1.xml")!
      .async("string");
    // 20 of 80 points: a quarter, in hundred-thousandths.
    const adj = Number(/name="adj" fmla="val (\d+)"/.exec(xml)![1]);
    expect(Math.abs(adj - 25_000)).toBeLessThan(400);
    expect(xml).toContain('prst="roundRect"');
  });
});

describe("a page of one colour is a slide with that background", () => {
  const full = ([w, h]: readonly [number, number]) =>
    `0.1 0.2 0.3 rg 0 0 ${w} ${h} re f`;

  it("on a page that fills its slide; the last full fill is the one seen", async () => {
    const { deck, run } = await deckOf({
      content: `1 1 0 rg 0 0 ${WIDTH} ${HEIGHT} re f ${full([WIDTH, HEIGHT])} ${FILLED}`,
    });
    expect(deck.slides[0]).toMatchObject({
      background: "1A334C",
      pictures: [],
      shapes: [{ fill: { color: "3366CC" } }],
    });
    expect((await inspectPptxPackage(run.output)).counts).toMatchObject({
      shapes: 1,
      connectors: 0,
      backgrounds: 1,
    });
  });

  it("not on a page of another shape: the bars beside it are not the page's", async () => {
    const wide = [WIDTH, HEIGHT] as const;
    const tall = [300, 400] as const;
    const { deck } = await deckOf(
      { content: full(wide), size: wide },
      { content: full(wide), size: wide },
      { content: full(tall), size: tall },
    );
    expect(deck.slides.map((s) => s.background)).toEqual([
      "1A334C",
      "1A334C",
      undefined,
    ]);
    const [page] = deck.slides[2]!.shapes;
    expect(page!.width).toBeCloseTo((300 * HEIGHT) / 400, 1);
  });

  it("not when something is painted before it, or it is clear", async () => {
    for (const content of [
      `/Half gs ${full([WIDTH, HEIGHT])}`,
      `0 0 0 RG [3 2] 0 d ${BOX} S ${full([WIDTH, HEIGHT])}`,
    ])
      expect((await slideOf(content)).background).toBeUndefined();
  });
});

describe("the result says what the slides carry", () => {
  it("a page of nothing but boxes is named as a page without words", async () => {
    const { run, deck } = await deckOf(
      { content: FILLED },
      { content: FILLED, text: "Words" },
    );
    expect(deck.slides[0]!.pictures).toEqual([]);
    expect(run.coverage).toMatchObject({ pagesAsPictures: [1] });
  });

  it("a deck that lost a shape is not whole", async () => {
    const { run } = await deckOf({
      content: `${full480} ${FILLED} 0 0 0 RG 2 w 60 60 m 200 160 l S`,
    });
    const { default: JSZip } = await import("jszip");
    const counts = async (edit: (xml: string) => string) => {
      const zip = await JSZip.loadAsync(run.output);
      const part = "ppt/slides/slide1.xml";
      zip.file(part, edit(await zip.file(part)!.async("string")));
      return (
        await inspectPptxPackage(
          await zip.generateAsync({ type: "uint8array" }),
        )
      ).counts;
    };
    expect(await counts((x) => x)).toMatchObject({
      shapes: 1,
      connectors: 1,
      backgrounds: 1,
    });
    expect(
      await counts((x) => x.replace(/<p:sp>.*?<\/p:sp>/s, "")),
    ).toMatchObject({ shapes: 0, connectors: 1 });
    expect(
      await counts((x) => x.replace(/<p:cxnSp>.*?<\/p:cxnSp>/s, "")),
    ).toMatchObject({ shapes: 1, connectors: 0 });
    expect(
      await counts((x) => x.replace(/<p:bg>.*?<\/p:bg>/s, "")),
    ).toMatchObject({ backgrounds: 0 });
  });
});

describe("the picture that is left is cut only at white", () => {
  it("something almost white under a shape is kept; alone it is no ink", async () => {
    // Five levels from white, and dashed, so no shape. On its own that is no
    // ink, as before; under a shape it is what is left of a drawing, and a
    // gradient's pale end showed where it was cut.
    const pale = `0.98 g 0.98 G [30 5] 0 d 2 w ${BOX} B`;
    expect((await slideOf(pale)).pictures).toEqual([]);
    const { pictures, shapes } = await slideOf(
      `${pale} 0.2 0.4 0.8 rg 120 120 20 20 re f`,
    );
    expect(shapes).toHaveLength(1);
    expect(pictures).toHaveLength(1);
    expect(pictures[0]!.z).toBeLessThan(shapes[0]!.z);
    expect(pictures[0]!.x + pictures[0]!.width).toBeCloseTo(301, 0);
  });
});

describe("provesPptxNativeShapes (heartbeat pptxNativeShapes)", () => {
  const extraction = {
    pageCount: 2,
    pages: [
      { pageNumber: 1, text: "Shapes", characterCount: 6 },
      { pageNumber: 2, text: "", characterCount: 0 },
    ],
    text: "Shapes",
    characterCount: 6,
    hasText: true,
  };
  const deps = { extract: async () => extraction, scanPages: scanPdfPages };

  it("is true for the engine in this tree", async () => {
    await expect(provesPptxNativeShapes(deps)).resolves.toBe(true);
  });

  it("NEGATIVE: no page reader answers false", async () => {
    await expect(
      provesPptxNativeShapes({ ...deps, scanPages: undefined }),
    ).resolves.toBe(false);
  });

  it("NEGATIVE: a deck with a shape, the line, the background or the picture missing fails by name", async () => {
    const without = async (drop: (i: ScannedItem) => boolean) => {
      const run = await runPdfOfficeExport(
        "pdf-to-powerpoint",
        await pptxShapesProbePdf(),
        {
          ...deps,
          scanPages: async (bytes, options) => {
            const scan = await scanPdfPages(bytes, options);
            return {
              ...scan,
              pages: scan.pages.map((p) => ({
                ...p,
                items: p.items.filter((i) => !drop(i)),
              })),
            };
          },
        },
      );
      if (!run.ok) throw new Error(run.message);
      return pptxShapesProblem(run.output);
    };
    const shape = (test: (width: number, geom: string) => boolean) =>
      without((i) => i.kind === "shape" && test(i.width, i.geom));
    expect(await shape(() => false)).toBeNull();
    expect(await shape((w, geom) => geom === "rect" && w < 400)).toBe("shapes");
    expect(await shape((_, geom) => geom === "line")).toBe("connectors");
    expect(await shape((w) => w > 400)).toBe("backgrounds");
    expect(await without((i) => i.kind === "picture")).toBe("pictures");
  });
});
