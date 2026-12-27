/**
 * The proof page of what a PDF says about a JPEG and the JPEG does not
 * (`./plain-pictures`, `./jpeg`), and its judge. Each picture is 16 by 16 and
 * is red over blue in a PDF viewer; each comes out as something else when
 * mutool's own copy of it is put in an SVG as it is.
 */
import { PDFDocument, PDFName, type PDFDict } from "pdf-lib";
import { decodePng } from "@/lib/png-probe";

const jpeg = (base64: string) => Uint8Array.from(Buffer.from(base64, "base64"));

/** Written by Pillow (libjpeg-turbo): light blue over yellow. */
export const TURNED_ROUND_JPEG = jpeg(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAQABADAREAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAAAAUG/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/EABcBAQEBAQAAAAAAAAAAAAAAAAAHBQb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwDTNVwACylakgP/2Q==",
);
/** The same red over blue in four inks, as Photoshop stores them. */
export const FOUR_INKS_JPEG = jpeg(
  "/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwANCQoLCggNCwoLDg4NDxMgFRMSEhMnHB4XIC4pMTAuKS0sMzpKPjM2RjcsLUBXQUZMTlJTUjI+WmFaUGBKUVJP/8AAFAgAEAAQBEMRAE0RAFkRAEsRAP/EABYAAQEBAAAAAAAAAAAAAAAAAAAHCP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAOBEMATQBZAEsAAD8ApyYJgpwAzENOgA//2Q==",
);
/** "Shown turned a quarter", as a phone or a scanner writes it. */
const TURN = Uint8Array.from([
  0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0,
  8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0,
]);
export const QUARTER_TURN_JPEG = Uint8Array.from([
  ...TURNED_ROUND_JPEG.subarray(0, 2),
  ...TURN,
  ...TURNED_ROUND_JPEG.subarray(2),
]);

const backwards = (colours: number) =>
  Array.from({ length: colours * 2 }, (_, n) => 1 - (n % 2));

/** Three pictures side by side; the last one's colours are as stored. */
export async function jpegPicturesPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  page.node.normalize();
  const { context } = doc;
  const image = (bytes: Uint8Array, space: string, decode?: number[]) =>
    context.register(
      context.stream(bytes, {
        Type: "XObject",
        Subtype: "Image",
        Width: 16,
        Height: 16,
        BitsPerComponent: 8,
        ColorSpace: space,
        Filter: "DCTDecode",
        ...(decode ? { Decode: decode } : {}),
      }),
    );
  page.node.Resources()!.set(
    PDFName.of("XObject"),
    context.obj({
      A: image(TURNED_ROUND_JPEG, "DeviceRGB", backwards(3)),
      B: image(FOUR_INKS_JPEG, "DeviceCMYK", backwards(4)),
      C: image(QUARTER_TURN_JPEG, "DeviceRGB"),
    }) as PDFDict,
  );
  const place = (name: string, x: number) =>
    `q 48 0 0 48 ${x} 100 cm /${name} Do Q\n`;
  page.node.set(
    PDFName.of("Contents"),
    context.register(
      context.stream(place("A", 10) + place("B", 70) + place("C", 130)),
    ),
  );
  return doc.save();
}

/** What is wrong with the SVG of {@link jpegPicturesPdf}, or null. */
export function jpegPicturesProblem(bytes: Uint8Array): string | null {
  const svg = new TextDecoder().decode(bytes);
  const pictures = [
    ...svg.matchAll(/href="data:image\/(png|jpeg);base64,([^"]+)"/g),
  ].map(([, kind, data]) => ({
    kind,
    bytes: Uint8Array.from(Buffer.from(data!, "base64")),
  }));
  if (pictures.length !== 3) return `it has ${pictures.length} pictures`;
  for (const [n, what] of [
    [0, "the picture with its colours turned round"],
    [1, "the picture in four inks"],
  ] as const) {
    const one = pictures[n]!;
    if (one.kind !== "png") return `${what} is a JPEG still`;
    const png = decodePng(one.bytes);
    if (png.width !== 16 || png.height !== 16) return `${what} lost its size`;
    const at = (y: number) => [
      ...png.data.subarray((y * 16 + 8) * 4, (y * 16 + 8) * 4 + 3),
    ];
    const [top, low] = [at(2), at(13)];
    if (!(top[0]! > 170 && top[1]! < 100 && top[2]! < 100))
      return `${what} is not red on top but ${top.join(" ")}`;
    if (!(low[2]! > 100 && low[0]! < 100))
      return `${what} is not blue below but ${low.join(" ")}`;
  }
  return Buffer.from(pictures[2]!.bytes).includes("Exif")
    ? "a browser would turn the last picture"
    : null;
}

/** A clip "to everything", then one with a hole in it. */
export async function clipsPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  page.node.normalize();
  page.node.set(
    PDFName.of("Contents"),
    doc.context.register(
      doc.context.stream(
        "q -100000000 -100000000 200000000 200000000 re W n\n" +
          "0.8 0 0 rg 10 10 20 20 re f Q\n" +
          "q 50 50 100 100 re 80 80 40 40 re W* n\n" +
          "0 0 0.8 rg 40 40 m 160 40 l 100 160 l h f Q\n",
      ),
    ),
  );
  return doc.save();
}

export function clipsProblem(bytes: Uint8Array): string | null {
  const svg = new TextDecoder().decode(bytes);
  if (!/<path d="M10 1[79]0[^"]*" fill="#c[bcd]0000"/.test(svg))
    return "the box under the wide clip is missing";
  if (!svg.includes("<clipPath")) return "the clip is missing";
  return svg.includes('clip-rule="evenodd"')
    ? null
    : "the hole in the clip is filled";
}
