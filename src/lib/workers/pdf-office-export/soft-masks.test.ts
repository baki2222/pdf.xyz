// @vitest-environment node
// @native-canvas
/**
 * A soft mask is part of what is painted through it, never ink of its own.
 *
 * ── THE DEFECT (measured 2026-12-26, on pages printed by Chrome) ────────────
 *
 * A browser prints a soft shadow as a grey picture inside a mask, and black
 * painted through it. PDF to PowerPoint put that grey picture on the slide: a
 * black box round every card, photo and heading with a shadow, 19 of 255
 * levels away from the page on average, and 67 on a page of twelve cards.
 * There were two causes, and each alone was enough to spoil the page:
 *
 *  1. The page reader took what is painted INTO a mask for drawing, and drew
 *     the mask without it.
 *  2. The canvas under pdf.js moved the pixels of a grey mask when they were
 *     put back under the page's scale (`./pdfjs-node`, `putPixelsInPlace`).
 *
 * PDF to Word carries pictures and no drawing, so there a mask's picture stays
 * when it is the only trace of what is painted through it (a signature), and
 * is left out when it is a shadow under something.
 *
 * ── HOW THESE ASK ───────────────────────────────────────────────────────────
 *
 * The masks here have cells of known strength, so what must show at each
 * point is written down, not taken from another render, which could have the
 * same fault. Words are read, never looked at: no test depends on a font.
 */
import { PDFDocument, PDFName, PDFRawStream, type PDFRef } from "pdf-lib";
import { deflateSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import { decodePng } from "@/lib/png-probe";
import {
  scanPdfPages,
  type ScannedPage,
  type ScannedPicture,
} from "./page-scan";
import { canvasFactoryOf, loadNodeCanvas, openNodePdf } from "./pdfjs-node";

const WIDTH = 480;
const HEIGHT = 270;

type Box = readonly [x: number, y: number, width: number, height: number];

/** A grey picture: its levels, row by row. */
interface Grey {
  width: number;
  height: number;
  levels: readonly number[];
}

/** How much each cell of a mask lets by, no two rows or columns alike. */
const CELLS: Grey = {
  width: 4,
  height: 2,
  levels: [255, 0, 128, 64, 0, 192, 32, 255],
};
const MASK_BOX: Box = [120, 60, 240, 120];

/** A blurred box, as a browser stores one: `edge` of every side fades. */
function shadowPicture(width: number, height: number, edge: number): Grey {
  const fade = (v: number, size: number) =>
    Math.min(1, (Math.min(v, size - 1 - v) + 0.5) / edge);
  const levels: number[] = [];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      levels.push(Math.round(255 * fade(x, width) * fade(y, height)));
  return { width, height, levels };
}

interface MaskedPage {
  /** Content operators; `/M0`, `/M1` … set the masks and `/P` is a photo. */
  content: string;
  /** A picture in `box`, or drawing of the mask's own. */
  masks: { picture: Grey | PDFBuild | string; box: Box }[];
}
type PDFBuild = (doc: PDFDocument) => PDFRef;

/** `box`, y from the top, as the operand of `re` or a picture's `cm`. */
const rect = ([x, y, w, h]: Box) => `${x} ${HEIGHT - y - h} ${w} ${h} re f`;
const place = ([x, y, w, h]: Box, name: string) =>
  `q ${w} 0 0 ${h} ${x} ${HEIGHT - y - h} cm /${name} Do Q`;

const FONT = {
  F: { Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" },
};

async function maskedPdf(page: MaskedPage): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p = doc.addPage([WIDTH, HEIGHT]);
  const stream = (dict: Record<string, unknown>, data: Uint8Array | string) =>
    doc.context.register(
      PDFRawStream.of(
        doc.context.obj({
          ...dict,
          Filter: "FlateDecode",
        } as never) as never,
        deflateSync(data),
      ),
    );
  const picture = (g: Grey, colour = "DeviceGray") =>
    stream(
      {
        Type: "XObject",
        Subtype: "Image",
        Width: g.width,
        Height: g.height,
        BitsPerComponent: 8,
        ColorSpace: colour,
      },
      Uint8Array.from(
        colour === "DeviceGray" ? g.levels : g.levels.flatMap((l) => [l, 0, l]),
      ),
    );
  const group = { S: "Transparency", CS: "DeviceGray", I: true };
  const states: Record<string, unknown> = {
    None: { Type: "ExtGState", SMask: "None" },
    Clear: { Type: "ExtGState", ca: 0.4 },
  };
  page.masks.forEach((mask, k) => {
    const content = stream(
      {
        Type: "XObject",
        Subtype: "Form",
        BBox: [0, 0, WIDTH, HEIGHT],
        Group: group,
        Resources: {
          Font: FONT,
          XObject: {
            G:
              typeof mask.picture === "function"
                ? mask.picture(doc)
                : picture(
                    typeof mask.picture === "string" ? CELLS : mask.picture,
                  ),
          },
        },
      },
      typeof mask.picture === "string" ? mask.picture : place(mask.box, "G"),
    );
    states[`M${k}`] = {
      Type: "ExtGState",
      SMask: { Type: "Mask", S: "Luminosity", G: content },
    };
  });
  // The page's own drawing once more, as a group painted as a whole.
  const inGroup = stream(
    {
      Type: "XObject",
      Subtype: "Form",
      BBox: [0, 0, WIDTH, HEIGHT],
      Group: { S: "Transparency", I: true },
    },
    `0 0 0.8 rg ${rect(MASK_BOX)}`,
  );
  p.node.set(
    PDFName.of("Resources"),
    doc.context.obj({
      ExtGState: states,
      Font: FONT,
      XObject: {
        P: picture(
          { width: 8, height: 8, levels: Array(64).fill(200) },
          "DeviceRGB",
        ),
        Group: inGroup,
      },
    } as never),
  );
  p.node.set(PDFName.of("Contents"), stream({}, page.content));
  return doc.save();
}

/** RGBA at a point of the page: what `pic` shows there. Clear outside it. */
function reader(pic: ScannedPicture) {
  const png = decodePng(pic.media.bytes);
  return (x: number, y: number): [number, number, number, number] => {
    const px = Math.floor(((x - pic.x) / pic.width) * png.width);
    const py = Math.floor(((y - pic.y) / pic.height) * png.height);
    if (px < 0 || py < 0 || px >= png.width || py >= png.height)
      return [0, 0, 0, 0];
    const q = (py * png.width + px) * 4;
    const at = (k: number) => png.data[q + k]!;
    return [at(0), at(1), at(2), at(3)];
  };
}

const pictures = (page: ScannedPage) =>
  page.items.filter((i): i is ScannedPicture => i.kind === "picture");

async function slide(page: MaskedPage) {
  const scan = await scanPdfPages(await maskedPdf(page));
  return { scan, page: scan.pages[0]!, pics: pictures(scan.pages[0]!) };
}
async function word(page: MaskedPage) {
  const scan = await scanPdfPages(await maskedPdf(page), {
    picturesOnly: true,
  });
  return pictures(scan.pages[0]!);
}

/**
 * `at` shows the blue painted through CELLS exactly as strong as each cell
 * says, and nothing round the mask. Read in the middle of each cell: between
 * cells the picture is smoothed.
 */
function expectCells(
  at: (x: number, y: number) => readonly number[],
  [x, y, w, h]: Box = MASK_BOX,
) {
  const cw = w / CELLS.width;
  const ch = h / CELLS.height;
  const seen = CELLS.levels.map(
    (_, k) =>
      at(
        x + ((k % CELLS.width) + 0.5) * cw,
        y + (Math.floor(k / CELLS.width) + 0.5) * ch,
      )[3]!,
  );
  const off = seen.map((a, k) => Math.abs(a - CELLS.levels[k]!));
  expect(
    Math.max(...off),
    `the cells let ${CELLS.levels} by; the slide shows ${seen}`,
  ).toBeLessThanOrEqual(6);
  const [r, g, b] = at(x + 0.5 * cw, y + 0.5 * ch);
  expect([r, g, b]).toEqual([0, 0, 204]);
  for (const [ox, oy] of [
    [x - 4, y + h / 2],
    [x + w + 4, y + h / 2],
    [x + w / 2, y - 4],
    [x + w / 2, y + h + 4],
  ] as const)
    expect(at(ox, oy)[3], `ink at ${ox}, ${oy}, outside the mask`).toBe(0);
}

const BLUE = "0 0 0.8 rg";
const throughCells: MaskedPage = {
  masks: [{ picture: CELLS, box: MASK_BOX }],
  // Painted over the whole page: only the mask says where it shows.
  content: `q /M0 gs ${BLUE} ${rect([0, 0, WIDTH, HEIGHT])} Q`,
};

const CARD: Box = [60, 50, 220, 160];
const SHADOW: Box = [36, 34, 268, 208];
/**
 * A card with its shadow, as Chrome prints one: a black box through the mask,
 * the card's own shape cut out of it, then the card.
 */
function shadowPage(card: Box, shadow: Box, edge: number): MaskedPage {
  const [x, y, w, h] = card;
  const all = `0 0 ${WIDTH} ${HEIGHT} re`;
  const hole = `${x} ${HEIGHT - y - h} ${w} ${h} re`;
  return {
    masks: [
      {
        picture: shadowPicture(shadow[2] / 2, shadow[3] / 2, edge),
        box: shadow,
      },
    ],
    content: [
      `0.6 0.8 1 rg ${rect([0, 0, WIDTH, HEIGHT])}`,
      `q ${all} ${hole} W* n /Clear gs /M0 gs 0 g ${rect(shadow)} Q`,
      `1 g ${rect(card)}`,
    ].join("\n"),
  };
}

describe("pixels put back on a canvas stay where they were read", () => {
  const SIZE = 60;
  /**
   * Draw, read under `m` and put straight back, as pdf.js does to turn a
   * group grey: where is it now? (With a `clearRect` in between the package
   * keeps to the standard, and this asks nothing.)
   */
  const roundTrip = (context: Record<string, never>, m: readonly number[]) => {
    const c = context as unknown as {
      setTransform(...m: number[]): void;
      fillRect(x: number, y: number, w: number, h: number): void;
      getImageData(x: number, y: number, w: number, h: number): unknown;
      putImageData(image: unknown, x: number, y: number): void;
    };
    const read = () =>
      (
        c.getImageData(0, 0, SIZE, SIZE) as { data: Uint8ClampedArray }
      ).data.slice();
    c.fillRect(6, 9, 12, 7);
    const before = read();
    c.setTransform(...m);
    const image = c.getImageData(0, 0, SIZE, SIZE);
    c.putImageData(image, 0, 0);
    return { before, after: read() };
  };
  const inked = (d: Uint8ClampedArray) =>
    d.reduce((n, v, i) => n + (i % 4 === 3 && v > 0 ? 1 : 0), 0);
  const TRANSFORMS = {
    none: [1, 0, 0, 1, 0, 0],
    "twice as large": [2, 0, 0, 2, 0, 0],
    "upside down, as every PDF page": [1, 0, 0, -1, 0, SIZE],
    moved: [1, 0, 0, 1, 11, 5],
    turned: [0, 1, -1, 0, SIZE, 0],
  } as const;

  let factory: ReturnType<typeof canvasFactoryOf>;
  beforeAll(async () => {
    const opened = await openNodePdf(await maskedPdf(throughCells), {
      maxImageSize: 1_000_000,
    });
    factory = canvasFactoryOf(opened.doc);
    return () => opened.close();
  });

  it.each(Object.entries(TRANSFORMS))("%s", (_, m) => {
    const { context } = factory.create(SIZE, SIZE);
    const { before, after } = roundTrip(context as never, m);
    // Health: something was drawn, or nothing could have moved.
    expect(inked(before)).toBe(12 * 7);
    expect(Buffer.from(after).equals(Buffer.from(before))).toBe(true);
  });

  /**
   * The reason for the repair, and its end: the day this fails, the package
   * keeps to the standard and `putPixelsInPlace` can go.
   */
  it("the package itself still moves them, so the repair is still needed", () => {
    const context = loadNodeCanvas().createCanvas(SIZE, SIZE).getContext("2d");
    const { before, after } = roundTrip(
      context as never,
      TRANSFORMS["twice as large"],
    );
    expect(inked(before)).toBe(12 * 7);
    expect(Buffer.from(after).equals(Buffer.from(before))).toBe(false);
  });
});

describe("PDF to PowerPoint: what is painted through a mask, as the page shows it", () => {
  it("one picture of the drawing, as strong as the mask says, cell by cell", async () => {
    const { pics } = await slide(throughCells);
    expect(pics.map((p) => p.role)).toEqual(["layer"]);
    expectCells(reader(pics[0]!));
  });

  it("the same when a whole group is painted through the mask", async () => {
    const { pics } = await slide({
      ...throughCells,
      content: `q /M0 gs /Group Do Q`,
    });
    expect(pics.map((p) => p.role)).toEqual(["layer"]);
    expectCells(reader(pics[0]!));
  });

  it("the same for a drawing on top of a photo, which takes a layer of its own", async () => {
    const second: Box = [140, 80, 200, 100];
    const { pics } = await slide({
      masks: [
        { picture: CELLS, box: MASK_BOX },
        { picture: CELLS, box: second },
      ],
      content: [
        `q /M0 gs ${BLUE} ${rect(MASK_BOX)} Q`,
        place([100, 40, 280, 190], "P"),
        `q /M1 gs ${BLUE} ${rect(second)} Q`,
      ].join("\n"),
    });
    expect(pics.map((p) => p.role)).toEqual(["layer", "image", "layer"]);
    expectCells(reader(pics[0]!));
    expectCells(reader(pics[2]!), second);
  });

  it("the same when the mask is drawn, not a picture: its drawing is no ink", async () => {
    const [x, y, w, h] = MASK_BOX;
    const right: Box = [x + w / 2, y, w / 2, h];
    const { pics } = await slide({
      ...throughCells,
      masks: [
        {
          box: MASK_BOX,
          // A black box, which lets nothing by, and a white one on its right.
          picture: `0 g ${rect([0, 0, WIDTH, HEIGHT])} 1 g ${rect(right)}`,
        },
      ],
    });
    expect(pics.map((p) => p.role)).toEqual(["layer"]);
    const at = reader(pics[0]!);
    expect(at(right[0] + 9, y + 9)).toEqual([0, 0, 204, 255]);
    expect(at(right[0] - 9, y + 9)[3]).toBe(0);
    // The picture is what shows, not what the mask was drawn with.
    [pics[0]!.x, pics[0]!.y, pics[0]!.width, pics[0]!.height].forEach((v, k) =>
      expect(v).toBeCloseTo(right[k]!, 0),
    );
  });

  it("a shadow fades to the white of the page, and is not cut where it is pale", async () => {
    const box: Box = [100, 60, 200, 120];
    const { pics } = await slide({
      // Black at a tenth in the middle, fading over 60 of its 120 points.
      masks: [{ picture: shadowPicture(100, 60, 30), box }],
      content: `q /M0 gs 0.9 g ${rect(box)} Q`,
    });
    expect(pics).toHaveLength(1);
    // Cut at 8 of 255 levels, as a whole layer is, 18 points a side were gone.
    expect(pics[0]!.x).toBeLessThan(box[0] + 9);
    expect(pics[0]!.height).toBeGreaterThan(box[3] - 18);
    const [, , , edge] = reader(pics[0]!)(200, pics[0]!.y + 0.5);
    expect(edge).toBeLessThan(40);
  });

  it("a mask's drawing under many photos does not flatten the page", async () => {
    const photos = Array.from({ length: 40 }, (_, k): Box => [
      10 + (k % 10) * 30,
      10 + Math.floor(k / 10) * 30,
      20,
      20,
    ]);
    const { page, pics } = await slide({
      // Black all over: it lies on every photo painted before it.
      masks: [
        {
          box: MASK_BOX,
          picture: `0 g ${rect([0, 0, WIDTH, HEIGHT])} 1 g ${rect([400, 200, 40, 40])}`,
        },
      ],
      content: photos
        .map(
          (box) =>
            `${place(box, "P")} q /M0 gs ${BLUE} ${rect([400, 200, 40, 40])} Q`,
        )
        .join("\n"),
    });
    expect(page.flattened).toBe(false);
    expect(pics.filter((p) => p.role === "image")).toHaveLength(photos.length);
    expect(pics.filter((p) => p.role === "layer")).toHaveLength(1);
  });

  it("letters that are a mask are part of the picture, not words in a box", async () => {
    const { page, pics } = await slide({
      masks: [
        {
          box: MASK_BOX,
          picture: "1 g BT /F 60 Tf 130 120 Td (Gradient) Tj ET",
        },
      ],
      content: [
        `q /M0 gs ${BLUE} ${rect([0, 0, WIDTH, HEIGHT])} Q`,
        "0 g BT /F 20 Tf 130 20 Td (Plain words) Tj ET",
      ].join("\n"),
    });
    const words = page.items.flatMap((i) =>
      i.kind === "text" ? [i.runs.map((r) => r.text).join("")] : [],
    );
    expect(words).toEqual(["Plain words"]);
    expect(pics.map((p) => p.role)).toEqual(["layer"]);
  });

  it("a card's shadow darkens the page round the card, and only there", async () => {
    const { page, pics } = await slide(shadowPage(CARD, SHADOW, 12));
    expect(page.flattened).toBe(false);
    expect(pics.map((p) => p.role)).toEqual(["layer"]);
    // The page's own colour is a shape under the picture since 2026-12-26.
    expect(page.items[0]).toMatchObject({
      kind: "shape",
      fill: { color: "99CCFF", alpha: 1 },
      ...{ x: 0, y: 0, width: WIDTH, height: HEIGHT },
    });
    const ink = reader(pics[0]!);
    const at = (x: number, y: number) => {
      const [r, g, b, a] = ink(x, y);
      const over = (c: number, under: number) =>
        Math.round((c * a! + under * (255 - a!)) / 255);
      return [over(r!, 0x99), over(g!, 0xcc), over(b!, 0xff)] as const;
    };
    const inside = ([x, y, w, h]: Box, px: number, py: number) =>
      px >= x && px < x + w && py >= y && py < y + h;
    let offShadow = 0;
    let dark = 0;
    for (let y = 1; y < HEIGHT; y += 3)
      for (let x = 1; x < WIDTH; x += 3) {
        const [r, g, b] = at(x, y);
        // The page is 99CCFF; 40% black over it is 5C7A99.
        if (inside(CARD, x, y) && inside(CARD, x + 1, y + 1)) {
          if (x > CARD[0] + 1 && y > CARD[1] + 1)
            expect([r, g, b], `on the card at ${x}, ${y}`).toEqual([
              255, 255, 255,
            ]);
        } else if (!inside(SHADOW, x, y)) {
          expect([r, g, b], `off the shadow at ${x}, ${y}`).toEqual([
            153, 204, 255,
          ]);
          offShadow++;
        } else {
          expect(g, `darker than its shadow at ${x}, ${y}`).toBeGreaterThan(
            0x7a - 3,
          );
          if (g < 0xa0) dark++;
        }
      }
    // Health: both were looked at, and there is a shadow.
    expect(offShadow).toBeGreaterThan(1_000);
    expect(dark).toBeGreaterThan(100);
  });

  it("a mask too large to paint is left out, and the page says so", async () => {
    const side = 7_000;
    const { scan, pics } = await slide({
      ...throughCells,
      masks: [
        {
          box: MASK_BOX,
          picture: (doc) =>
            doc.context.register(
              PDFRawStream.of(
                doc.context.obj({
                  Type: "XObject",
                  Subtype: "Image",
                  Width: side,
                  Height: side,
                  BitsPerComponent: 1,
                  ColorSpace: "DeviceGray",
                  Filter: "FlateDecode",
                }) as never,
                deflateSync(new Uint8Array((side / 8) * side).fill(255)),
              ),
            ),
        },
      ],
    });
    expect(pics).toEqual([]);
    expect(scan.tooLargeImages).toBe(1);
  });
});

describe("PDF to Word: a mask's picture stays unless it is a shadow under something", () => {
  it("what is painted through a mask stays, in its own colour", async () => {
    const pics = await word(throughCells);
    expect(pics).toHaveLength(1);
    expectCells(reader(pics[0]!));
  });

  it("a card's shadow is no picture", async () => {
    expect(await word(shadowPage(CARD, SHADOW, 12))).toEqual([]);
  });

  it("nor is a wide shadow round a small card, which covers a third of its box", async () => {
    const card: Box = [150, 100, 150, 70];
    const shadow: Box = [110, 64, 230, 142];
    const share = (card[2] * card[3]) / (shadow[2] * shadow[3]);
    expect(share).toBeLessThan(0.35);
    expect(await word(shadowPage(card, shadow, 30))).toEqual([]);
  });

  it("a photo keeps its place, without its shadow", async () => {
    const page = shadowPage(CARD, SHADOW, 12);
    const pics = await word({
      ...page,
      content: `${page.content}\n${place(CARD, "P")}`,
    });
    expect(pics).toHaveLength(1);
    const { x, y, width, height } = pics[0]!;
    [x, y, width, height].forEach((v, k) => expect(v).toBeCloseTo(CARD[k]!, 1));
  });

  it("a small thing on top of it does not make it a shadow", async () => {
    const pics = await word({
      ...throughCells,
      content: `${throughCells.content}\n1 0 0 rg ${rect([300, 120, 60, 60])}`,
    });
    expect(pics).toHaveLength(1);
    const at = reader(pics[0]!);
    expect(at(330, 150)).toEqual([255, 0, 0, 255]);
    expect(at(150, 90)).toEqual([0, 0, 204, 255]);
  });
});
