import {
  placeTiltedAt,
  viewerSize,
  type PlaceTiltedInput,
  type StampPlacement,
} from "./stamp";

/**
 * Tiling a tilted stamp across a page, for the watermark tool alone. It lives
 * apart from `stamp.ts` because webpack keeps an export in every chunk that
 * carries its module once ANY page uses it: here, only the watermark page
 * carries it, while `stamp.ts` is in the first load of eighteen tool pages
 * (audit wave 5, lane w5b). `lazy-chunks.test.ts` finds this marker in the
 * build and holds every other page's first load clear of it.
 */
export const STAMP_TILES_CHUNK = "pdfxyz:lazy:stamp-tiles";

/** Upper bound on tiles drawn per page, so a tiny mark on a huge sheet stays cheap. */
export const MAX_TILES_PER_PAGE = 400;

/** How a tiled stamp repeats (audit watermark-pdf#4). */
export interface TileLayout {
  /**
   * The gap between copies as a multiple of the usual one
   * (half the stamp's height plus 15% of its width). Default 1.
   */
  spacing?: number;
  /** Shift every other row by half a step. Default true. */
  stagger?: boolean;
}

/**
 * Repeat a tilted stamp across the reader's page: rows run along the tilt,
 * every other row shifted half a step (unless `stagger` is false), laid from
 * the page centre. With no layout given this is the layout it always drew:
 * `watermark-tiling.test.ts` holds it to a hash recorded before the options. Only copies
 * whose WHOLE tilted box lies inside the visible page are kept, so no tile is
 * cut off at an edge; of the lattice through the centre and its three
 * half-step offsets, the one keeping the most copies wins. A stamp that fits
 * the page at all (the caller's fit) always yields at least the centre copy.
 */
export function tilePlacements(
  input: PlaceTiltedInput & TileLayout,
): StampPlacement[] {
  // A lattice with more whole copies than the cap is spread out until it
  // fits, so the copies that are drawn still cover the whole page instead of
  // stopping part-way up it. A page with room to spare draws at the first
  // try, exactly as before (watermark-tiling.test.ts holds both).
  // Spacing grows by a fifth a try; the copies fall each time, so it ends,
  // as long as the gap (a multiple of the mark's size) is above 0.
  if (!(0.5 * input.height + 0.15 * input.width > 0))
    throw new Error(`${STAMP_TILES_CHUNK}: a mark with no size cannot tile`);
  for (let spacing = input.spacing ?? 1; ; spacing = spacing * 1.2 + 0.05) {
    const fitted = tileLattice(input, spacing);
    if (fitted) return fitted;
  }
}

function tileLattice(
  input: PlaceTiltedInput & TileLayout,
  spacing: number,
): StampPlacement[] | null {
  const { width: vw, height: vh } = viewerSize(input.box, input.pageRotation);
  const w = input.width;
  const h = input.height;
  const gap = (0.5 * h + 0.15 * w) * spacing;
  const stepU = w + gap;
  const stepN = h + gap;
  const rad = (input.tilt * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const nx = -uy;
  const ny = ux;
  const reach = Math.hypot(vw, vh);
  const rows = Math.ceil(reach / stepN) + 1;
  const cols = Math.ceil(reach / stepU) + 1;
  const eps = 1e-6;
  const corners = [
    [-w / 2, -h / 2],
    [w / 2, -h / 2],
    [w / 2, h / 2],
    [-w / 2, h / 2],
  ] as const;
  const lattice = (phaseU: number, phaseN: number) => {
    const centres: { cx: number; cy: number }[] = [];
    for (let j = -rows; j <= rows; j += 1) {
      const shift =
        input.stagger !== false && Math.abs(j) % 2 === 1 ? stepU / 2 : 0;
      for (let i = -cols; i <= cols; i += 1) {
        const along = (i + phaseU) * stepU + shift;
        const across = (j + phaseN) * stepN;
        const cx = vw / 2 + along * ux + across * nx;
        const cy = vh / 2 + along * uy + across * ny;
        const whole = corners.every(([a, b]) => {
          const px = cx + a * ux + b * nx;
          const py = cy + a * uy + b * ny;
          return px >= -eps && px <= vw + eps && py >= -eps && py <= vh + eps;
        });
        if (!whole) continue;
        centres.push({ cx, cy });
        if (centres.length > MAX_TILES_PER_PAGE) return null;
      }
    }
    return centres;
  };
  // The lattice through the page centre first, so a tie keeps the
  // symmetric layout; then the three half-step offsets, which fit more
  // copies on a page whose size falls between two rows.
  let best = lattice(0, 0);
  if (!best) return null;
  for (const [pu, pn] of [
    [0.5, 0],
    [0, 0.5],
    [0.5, 0.5],
  ] as const) {
    const next = lattice(pu, pn);
    if (!next) return null;
    if (next.length > best.length) best = next;
  }
  return best.map(({ cx, cy }) => placeTiltedAt({ ...input, cx, cy }));
}
