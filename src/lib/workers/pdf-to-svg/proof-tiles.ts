/**
 * The proof page of repeating patterns (`./for-mutool`, `pattern` in
 * `./page-svg`), and its judge. Two areas, each filled with a tile that a PDF
 * viewer shows whole and an SVG of mutool's own does not:
 *  - one whose box starts left of and below its corner, drawn twice as large;
 *  - one that is larger than its step, so its neighbours reach into it.
 * Both draw something outside their box too, which nobody may see.
 *
 * The judge asks the colour of every point of the tile in the file, and of the
 * same point by the PDF's own rule. It reads boxes only, and shares nothing with
 * the code that wrote them.
 */
import { PDFDocument, PDFName } from "pdf-lib";

type Four = readonly [number, number, number, number];
export interface ProofTile {
  box: Four;
  step: number;
  /** The pattern's own matrix. */
  matrix: readonly number[];
  /** x, y, width, height and colour, in the order they are drawn. */
  boxes: readonly { at: Four; fill: string }[];
  /** The area it fills. */
  area: Four;
}

const [RED, BLUE, GREEN] = ["#ff0000", "#0000ff", "#00ff00"] as const;
export const PROOF_TILES: readonly ProofTile[] = [
  {
    box: [-10, -10, 10, 10],
    step: 20,
    matrix: [2, 0, 0, 2, 5, 3],
    boxes: [
      { at: [-10, -10, 10, 10], fill: RED },
      { at: [0, 0, 10, 10], fill: BLUE },
      { at: [12, 2, 5, 5], fill: GREEN },
    ],
    area: [10, 110, 180, 80],
  },
  {
    box: [0, 0, 30, 30],
    step: 20,
    matrix: [1, 0, 0, 1, 0, 0],
    boxes: [
      { at: [2, 2, 5, 5], fill: RED },
      { at: [22, 12, 5, 5], fill: BLUE },
      { at: [12, 31, 5, 5], fill: GREEN },
    ],
    area: [10, 10, 180, 80],
  },
];

const inks = (fill: string) =>
  [1, 3, 5].map((at) => (fill.slice(at, at + 2) === "ff" ? 1 : 0)).join(" ");

export async function tilesPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  page.node.normalize();
  const { context } = doc;
  const patterns = PROOF_TILES.map(({ box, step, matrix, boxes }) =>
    context.register(
      context.flateStream(
        boxes
          .map(({ at, fill }) => `${inks(fill)} rg ${at.join(" ")} re f\n`)
          .join(""),
        {
          Type: "Pattern",
          PatternType: 1,
          PaintType: 1,
          TilingType: 1,
          BBox: [...box],
          XStep: step,
          // The same tiles as a step up.
          YStep: -step,
          Matrix: [...matrix],
          Resources: {},
        },
      ),
    ),
  );
  page.node
    .Resources()!
    .set(
      PDFName.of("Pattern"),
      context.obj(Object.fromEntries(patterns.map((one, n) => [`P${n}`, one]))),
    );
  page.node.set(
    PDFName.of("Contents"),
    context.register(
      context.stream(
        PROOF_TILES.map(
          ({ area }, n) => `/Pattern cs /P${n} scn ${area.join(" ")} re f\n`,
        ).join(""),
      ),
    ),
  );
  return doc.save();
}

/** The colours a viewer may show at this point of the tile, by the PDF. */
function wanted({ box, step, boxes }: ProofTile, x: number, y: number) {
  const inside = ([left, low, right, high]: Four, px: number, py: number) =>
    px > left && px < right && py > low && py < high;
  const found: string[] = [];
  for (let i = -3; i <= 3; i++)
    for (let j = -3; j <= 3; j++) {
      const [px, py] = [x - i * step, y - j * step];
      if (!inside(box, px, py)) continue;
      for (const { at, fill } of boxes)
        if (inside([at[0], at[1], at[0] + at[2], at[1] + at[3]], px, py))
          found.push(fill);
    }
  return found.at(-1) ?? "none";
}

/** What is wrong with the SVG of {@link tilesPdf}, or null. */
export function tilesProblem(bytes: Uint8Array): string | null {
  const svg = new TextDecoder().decode(bytes);
  const patterns = [
    ...svg.matchAll(/<pattern\b([^>]*)>([^]*?)<\/pattern>/g),
  ].map(([, head, inside]) => ({ head: head!, inside: inside! }));
  if (patterns.length !== PROOF_TILES.length)
    return `it has ${patterns.length} patterns`;
  for (const [n, tile] of PROOF_TILES.entries()) {
    const { head, inside } = patterns[n]!;
    const which = `pattern ${n + 1}`;
    const [a, b, c, d, e, f] = tile.matrix as number[];
    const place = [a, b === 0 ? 0 : -b!, c, -d!, e, 200 - f!].join(" ");
    if (!head.includes(` width="${tile.step}" height="${tile.step}"`))
      return `${which} has another step`;
    if (!head.includes(` patternTransform="matrix(${place})"`))
      return `${which} is not where it was`;
    if (/<(?!path\b)/.test(inside)) return `${which} is more than boxes`;
    const boxes = [
      ...inside.matchAll(
        /<path d="M(\S+) (\S+)h(\S+)v(\S+)h(\S+)z" fill="(#[0-9a-f]{6})"\/>/g,
      ),
    ].map(([, x, y, w, h, , fill]) => ({
      x: Number(x),
      y: Number(y),
      w: Number(w),
      h: Number(h),
      fill: fill!,
    }));
    for (let x = 0.5; x < tile.step; x++)
      for (let y = 0.5; y < tile.step; y++) {
        const has =
          boxes
            .filter(
              (one) =>
                x > one.x &&
                x < one.x + one.w &&
                y > one.y &&
                y < one.y + one.h,
            )
            .at(-1)?.fill ?? "none";
        const want = wanted(tile, x, y);
        if (has !== want)
          return `${which} is ${has} at ${x} ${y} and not ${want}`;
      }
  }
  return null;
}
