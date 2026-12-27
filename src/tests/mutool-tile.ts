/**
 * A page of repeating patterns as mutool 1.21.1 writes it (`svg_dev_end_tile`):
 * the frames, and which copies it lays where, are those of nine pages it drew.
 * It knows of a tile what the PDF says; the tile's box is in the page only as
 * the clip of a form, which is there once `for-mutool` put the tile in one.
 */
import type { ProofTile } from "@/lib/workers/pdf-to-svg/proof-tiles";

const g = (n: number) => String(Number(n.toPrecision(8)));

/** `[a b c d e f]` upside down, as a page of `height` has it in an SVG. */
const onPage = ([a, b, c, d, e, f]: readonly number[], height: number) => [
  a!,
  -b!,
  c!,
  -d!,
  e!,
  height - f!,
];
const inverse = ([a, b, c, d, e, f]: readonly number[]) => {
  const det = a! * d! - b! * c!;
  return [
    d! / det,
    -b! / det,
    -c! / det,
    a! / det,
    (c! * f! - d! * e!) / det,
    (b! * e! - a! * f!) / det,
  ];
};
const matrix = (m: readonly number[]) => `matrix(${m.map(g).join(",")})`;

export function mutoolTiles(
  tiles: readonly ProofTile[],
  { inForms, size = [200, 200] }: { inForms: boolean; size?: number[] },
): string {
  const [width, height] = size as [number, number];
  let id = 1;
  const parts = tiles.map(({ box, step, matrix: own, boxes, area }) => {
    const ctm = onPage(own, height);
    const at = `transform="${matrix(ctm)}"`;
    const [clip, tile, cell] = [id++, id++, id++];
    const [left, low, right, high] = box;
    const drawing = boxes
      .map(
        ({ at: [x, y, w, h], fill }) =>
          `<path ${at} d="M${x} ${y}H${x + w}V${y + h}H${x}Z" fill="${fill}"/>`,
      )
      .join("\n");
    const cut = `<clipPath id="clip_${clip}">
<path ${at} d="M${left} ${low}H${right}V${high}H${left}Z"/>
</clipPath>
<g clip-path="url(#clip_${clip})">
${drawing}
</g>`;
    const uses: string[] = [];
    for (let x = 0; x > left - right; x -= step)
      for (let y = 0; y > low - high; y -= step)
        uses.push(
          `<use x="${x}" y="${y}" xlink:href="#pattern_tile_${tile}"/>`,
        );
    const all = `<g transform="${matrix(inverse(ctm))}">
${uses.join("\n")}
</g>`;
    // Only here it says anything of the tile's box.
    const larger = left > 0 || step < right || low > 0 || step < high;
    const [ax, ay, aw, ah] = area;
    // The area, told in the tile's own numbers.
    const [sx, sy, dx, dy] = [own[0]!, own[3]!, own[4]!, own[5]!];
    return `<defs>
<g id="pattern_tile_${tile}">
${inForms ? cut : drawing}
</g>
<pattern id="pattern_${tile}" patternUnits="userSpaceOnUse" patternContentUnits="userSpaceOnUse" x="0" y="0" width="${step}" height="${step}">
${
  larger
    ? `<clipPath id="clip_${cell}">
<path d="M ${left} ${low} L ${right} ${low} L ${right} ${high} L ${left} ${high} Z"/>
</clipPath>
<g clip-path="url(#clip_${cell})">
${all}
</g>`
    : all
}
</pattern>
</defs>
<rect ${at} fill="url(#pattern_${tile})" x="${g((ax - dx) / sx)}" y="${g((ay - dy) / sy)}" width="${g(aw / sx)}" height="${g(ah / sy)}"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="${width}pt" height="${height}pt" viewBox="0 0 ${width} ${height}">
${parts.join("\n")}
</svg>
`;
}
