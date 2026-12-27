/**
 * `svgProofPdf()`'s page as mutool 1.21.1 writes one: the frames are copied
 * from its recorded output (`fixtures/pdf-to-svg`, and a PowerPoint page whose
 * half see-through picture gave the mask), the pictures and the letters are
 * made here. The real mutool is asked by `worker:svg-proof`, in the image.
 */
import type { PdfToSvgDeps } from "@/lib/workers/pdf-to-svg/engine";
import { SVG_PROOF_WORD } from "@/lib/workers/pdf-to-svg/proof";
import { encodePngImage } from "@/lib/workers/pdf-office-export/png-encode";

export interface ProofPageFaults {
  /** The picture's rows from the bottom, as `pdftocairo` writes them. */
  upsideDown?: boolean;
  noMask?: boolean;
  noBox?: boolean;
  letters?: number;
}

const data = (bytes: Uint8Array) =>
  Buffer.from(bytes)
    .toString("base64")
    .replace(/.{64}/g, (line) => `${line}\n`);

export function mutoolProofPage(
  letters: "shapes" | "text",
  faults: ProofPageFaults = {},
): string {
  const rows = (top: number[], bottom: number[]) =>
    Array.from({ length: 256 }, (_, n) =>
      n < 128 !== (faults.upsideDown === true) ? top : bottom,
    ).flat();
  const place = `<g transform="matrix(3.75,0,0,3.75,120,100)">\n`;
  const image = (id: number, png: Uint8Array) =>
    `<image id="image_${id}" width="16" height="16" xlink:href="data:image/png;base64,\n${data(png)}"/>\n`;
  const colours = encodePngImage(
    16,
    16,
    "rgb8",
    rows([220, 0, 0], [0, 0, 220]),
  );
  const mask = encodePngImage(16, 16, "gray8", rows([255], [128]));
  const glyphs = [...SVG_PROOF_WORD].slice(0, faults.letters);
  const word =
    letters === "text"
      ? `<text xml:space="preserve" transform="matrix(1 0 -0 1 0 200)" font-size="20" font-family="Noto Sans"><tspan y="-160" x="${glyphs.map((_, n) => 20 + n * 11).join(" ")}">${glyphs.join("")}</tspan></text>\n`
      : glyphs
          .map(
            (_, n) =>
              `<use data-text="x" xlink:href="#font_1_1" transform="matrix(20,0,0,-20,${20 + n * 11},40)" fill="#000000"/>\n`,
          )
          .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="200pt" height="200pt" viewBox="0 0 200 200">
<defs>
${letters === "shapes" ? '<path id="font_1_1" d="M.1 0V.7H.2V0Z"/>\n' : ""}${faults.noMask ? "" : `<mask id="mask_1">\n${place}${image(2, mask)}</g>\n</mask>\n`}</defs>
${word}${faults.noBox ? "" : '<path transform="matrix(1,0,0,-1,0,200)" d="M20 40V100H80V40Z" fill="#0a7d32"/>\n'}${faults.noMask ? "<g>" : '<g mask="url(#mask_1)">'}
${place}${image(3, colours)}</g>
</g>
</svg>
`;
}

/** mutool, played: every page is the proof's. */
export function mutoolProofDeps(faults: ProofPageFaults = {}): PdfToSvgDeps {
  return {
    open: async (_pdf, letters) => ({
      draw: async (pages) => ({
        pages: pages.map(() => mutoolProofPage(letters, faults)),
        end: "done",
      }),
      blank: async (_original, asked) => [...asked],
      close: async () => {},
    }),
  };
}
