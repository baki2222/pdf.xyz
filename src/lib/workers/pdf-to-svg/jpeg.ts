/**
 * What of a PDF's JPEG may leave in an SVG (2026-12-27). mutool puts it in the
 * page byte for byte, and a browser reads more of it than a PDF viewer does:
 *
 *  - ITS EXIF TURN. A scanner writes "shown turned" in the file; a PDF viewer
 *    ignores that and places the picture itself, a browser turns it, inside a
 *    box that was made for the other shape. The same part says where and with
 *    what a photo was taken, which nobody asked for in an SVG.
 *  - ITS INKS. A picture in four inks means nothing sure in a browser. The PDF
 *    is changed so that none comes (`./plain-pictures`); one that comes all the
 *    same is not delivered in the wrong colours.
 */
import { stripJpegMetadata } from "@/lib/pdf/jpeg-metadata";

export interface JpegHead {
  width: number;
  height: number;
  components: number;
}

/** The size and the number of colours, or null when there is no such head. */
export function readJpegHead(bytes: Uint8Array): JpegHead | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  for (;;) {
    if (bytes[at] !== 0xff) return null;
    // Any number of fill bytes may stand before a marker.
    while (bytes[at] === 0xff) at++;
    const marker = bytes[at++];
    if (marker === undefined || marker === 0 || marker === 0xda) return null;
    // These stand alone; every other one says how long it is.
    if (marker === 1 || (marker >= 0xd0 && marker <= 0xd9)) continue;
    const length = bytes[at]! * 256 + bytes[at + 1]!;
    if (!(length >= 2) || at + length > bytes.length) return null;
    const frame =
      marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (frame)
      return length < 8
        ? null
        : {
            height: bytes[at + 3]! * 256 + bytes[at + 4]!,
            width: bytes[at + 5]! * 256 + bytes[at + 6]!,
            components: bytes[at + 7]!,
          };
    at += length;
  }
}

/**
 * A JPEG in base64 as it may leave: its pixels, and the profile that says what
 * its colours are. Null for one that is not grey or three colours. One whose
 * head cannot be read stays as it is: no browser draws it either.
 */
export function plainJpeg(base64: string): string | null {
  const bytes = Buffer.from(base64, "base64");
  const head = readJpegHead(bytes);
  if (head && head.components !== 1 && head.components !== 3) return null;
  const plain = head && stripJpegMetadata(bytes);
  return plain && plain !== bytes
    ? Buffer.from(plain).toString("base64")
    : base64;
}
