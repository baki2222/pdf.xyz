/**
 * The page `./light-capability` has read with the step for uneven light and
 * without it: eight lines of print in a shadow that covers the left side.
 *
 * The letters are kept here as pixels, so a start-up proof needs no font and
 * no renderer: 1104 by 640 at 200 dpi, one bit each (1 is paper), deflated.
 * Liberation Sans, SIL Open Font License, drawn by Pillow at 34 pixels, cut at
 * 140. The shadow is worked out when it is asked for.
 */
import { deflateSync, inflateSync } from "node:zlib";
import { encodePngImage, pngChunk } from "../pdf-office-export/png-encode";

export const LIGHT_PROBE_LINES = [
  "The council met on Monday to discuss the harbour repairs",
  "Seven engineers inspected both wooden bridges before winter",
  "Local farmers delivered barley, turnips and fresh butter",
  "Please return every borrowed ladder by Thursday morning",
  "Our library opens early while the museum stays closed",
  "Heavy storms damaged eleven roofs along Station Street",
  "Children painted yellow lanterns for the summer parade",
  "A new timetable shows trains leaving at quarter past",
] as const;

export const LIGHT_PROBE_DPI = 200;
export const LIGHT_PROBE_WIDTH = 1104;
export const LIGHT_PROBE_HEIGHT = 640;

const PAPER = 235;
const INK = 45;
/** The light in the darkest corner, against 1 in the lightest. */
const DARKEST = 0.25;

/** The page in the shadow, in even light, or in the shadow and turned over. */
export type LightProbeKind = "shadow" | "even" | "upside down";

/** The page's pixels, one byte each. */
export function lightProbePixels(kind: LightProbeKind = "shadow"): Uint8Array {
  const [w, h] = [LIGHT_PROBE_WIDTH, LIGHT_PROBE_HEIGHT];
  const bits = inflateSync(Buffer.from(LETTERS.join(""), "base64"));
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const paper = (bits[(y * w + x) >> 3]! >> (7 - (x & 7))) & 1;
      const across = (x + 0.35 * y) / (w + 0.35 * h);
      const light = kind !== "even" ? DARKEST + (1 - DARKEST) * across : 1;
      out[y * w + x] = Math.round((paper ? PAPER : INK) * light);
    }
  return kind === "upside down" ? out.reverse() : out;
}

/** A one-page PDF that holds that picture and no text. */
export function lightProbePdf(kind: LightProbeKind = "shadow"): Uint8Array {
  const [w, h] = [LIGHT_PROBE_WIDTH, LIGHT_PROBE_HEIGHT];
  const wide = (w * 72) / LIGHT_PROBE_DPI;
  const high = (h * 72) / LIGHT_PROBE_DPI;
  const picture = deflateSync(lightProbePixels(kind));
  const draw = Buffer.from(`q ${wide} 0 0 ${high} 0 0 cm /P Do Q`);
  const stream = (head: string, data: Uint8Array) =>
    Buffer.concat([
      Buffer.from(`<<${head}/Length ${data.length}>>stream\n`),
      data,
      Buffer.from("\nendstream"),
    ]);
  const objects = [
    Buffer.from("<</Type/Catalog/Pages 2 0 R>>"),
    Buffer.from("<</Type/Pages/Kids[3 0 R]/Count 1>>"),
    Buffer.from(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${wide} ${high}]/Resources<</XObject<</P 5 0 R>>>>/Contents 4 0 R>>`,
    ),
    stream("", draw),
    stream(
      `/Type/XObject/Subtype/Image/Width ${w}/Height ${h}/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/FlateDecode`,
      picture,
    ),
  ];
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n%\u00e2\u00e3\n", "latin1")];
  let at = parts[0]!.length;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(at);
    const whole = Buffer.concat([
      Buffer.from(`${i + 1} 0 obj\n`),
      body,
      Buffer.from("\nendobj\n"),
    ]);
    parts.push(whole);
    at += whole.length;
  });
  parts.push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
        .map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)
        .join(
          "",
        )}trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${at}\n%%EOF\n`,
    ),
  );
  return new Uint8Array(Buffer.concat(parts));
}

/**
 * The same picture as a PNG file. With `clear` it has a see-through channel
 * that hides nothing, as many screenshots do.
 */
export function lightProbePng(
  kind: LightProbeKind = "shadow",
  { dpi = LIGHT_PROBE_DPI, clear = false } = {},
): Uint8Array {
  const [w, h] = [LIGHT_PROBE_WIDTH, LIGHT_PROBE_HEIGHT];
  const gray = lightProbePixels(kind);
  const png = clear
    ? encodePngImage(
        w,
        h,
        "rgba8",
        Uint8Array.from({ length: w * h * 4 }, (_, i) =>
          i % 4 === 3 ? 255 : gray[i >> 2]!,
        ),
      )
    : encodePngImage(w, h, "gray8", gray);
  if (!dpi) return png;
  const density = Buffer.alloc(9);
  density.writeUInt32BE(Math.round(dpi / 0.0254), 0);
  density.writeUInt32BE(Math.round(dpi / 0.0254), 4);
  density[8] = 1;
  // Right after IHDR, which ends at 33.
  return new Uint8Array(
    Buffer.concat([
      png.subarray(0, 33),
      pngChunk("pHYs", density),
      png.subarray(33),
    ]),
  );
}

const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((word) => word.length > 2);

/** The share of the page's words (three letters or more) that `text` holds. */
export function lightProbeShare(text: string): number {
  const have = new Set(wordsOf(text));
  const want = [...new Set(wordsOf(LIGHT_PROBE_LINES.join(" ")))];
  return want.filter((word) => have.has(word)).length / want.length;
}

const LETTERS = [
  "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",
  "KCjo99b/BS00BnE=",
];
