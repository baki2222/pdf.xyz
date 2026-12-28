/**
 * The uploaded bytes as text, before anything reads them as a drawing: a
 * .svgz unpacked within a bound, a picture or a PDF under an .svg name told
 * apart, and the letters decoded as the file declares them. The browser is
 * then always served UTF-8: it ignores an XML declaration's encoding when it
 * draws an `<img>` (measured 2026-12-27), so an older Latin-1 file lost its
 * accents. The markup itself is parsed by the browser alone (`./page-script`).
 */
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { SVG_MAX_UNPACKED_BYTES } from "./native-config";

const unzip = promisify(gunzip);

export type DecodeRefusal =
  | { reason: "unpacked_too_large"; limitBytes: number }
  | { reason: "damaged_svgz" }
  | { reason: "not_svg"; what: string }
  | { reason: "empty_file" };

export type Decoded =
  /**
   * `linesBefore`: empty lines taken off the top, for naming a line.
   * `heldBytes`: what the file holds, unpacked.
   */
  | { ok: true; text: string; linesBefore: number; heldBytes: number }
  | { ok: false; refusal: DecodeRefusal };

/** What a file is, by its first bytes, in the words the refusal uses. */
const OTHER_FILES: readonly (readonly [string, string])[] = [
  ["\x89PNG", "a PNG picture"],
  ["\xff\xd8\xff", "a JPG picture"],
  ["GIF8", "a GIF picture"],
  ["RIFF", "a WebP picture"],
  ["BM", "a BMP picture"],
  ["%PDF-", "a PDF"],
  ["PK\x03\x04", "a ZIP archive or an Office file"],
  ["%!PS", "a PostScript file"],
];

const startsWith = (bytes: Uint8Array, magic: string) =>
  bytes.length >= magic.length &&
  [...magic].every((c, i) => bytes[i] === c.charCodeAt(0));

/** The encoding, from the byte order mark, the first letters or the XML declaration. */
function encodingOf(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    return "utf-8";
  if (bytes[0] === 0x3c && bytes[1] === 0) return "utf-16le";
  if (bytes[0] === 0 && bytes[1] === 0x3c) return "utf-16be";
  const head = Buffer.from(bytes.subarray(0, 256)).toString("latin1");
  const declaration = head.startsWith("<?xml")
    ? head.slice(0, head.indexOf("?>") + 1)
    : "";
  const named = /encoding\s*=\s*["']([\w.:-]+)["']/.exec(declaration)?.[1];
  if (named)
    try {
      // A declared UTF-16 without UTF-16's bytes is a file saved again as
      // UTF-8 with its first line kept.
      if (!/^utf-?16/i.test(named)) return new TextDecoder(named).encoding;
    } catch {
      // A name no browser knows: read as UTF-8 below.
    }
  return "utf-8";
}

/** `limitBytes`: the most a compressed drawing may unpack to. */
export async function decodeDrawing(
  bytes: Uint8Array,
  limitBytes: number = SVG_MAX_UNPACKED_BYTES,
): Promise<Decoded> {
  let raw = bytes;
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      raw = await unzip(bytes, { maxOutputLength: limitBytes });
    } catch (error) {
      return {
        ok: false,
        refusal:
          (error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE"
            ? { reason: "unpacked_too_large", limitBytes }
            : { reason: "damaged_svgz" },
      };
    }
  }
  const other = OTHER_FILES.find(([magic]) => startsWith(raw, magic));
  if (other)
    return { ok: false, refusal: { reason: "not_svg", what: other[1] } };
  const encoding = encodingOf(raw);
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: encoding === "utf-8" }).decode(
      raw,
    );
  } catch {
    // Not UTF-8 and not said to be anything else: the older Windows letters.
    text = new TextDecoder("windows-1252").decode(raw);
  }
  // White space before `<?xml` is an error to an XML parser, and common in
  // files put together by hand; the byte order mark is already gone.
  const trimmed = text.trimStart();
  if (trimmed === "") return { ok: false, refusal: { reason: "empty_file" } };
  // Counted, not split: a small .svgz can unpack to millions of them.
  let linesBefore = 0;
  const top = text.length - trimmed.length;
  for (
    let i = text.indexOf("\n");
    i >= 0 && i < top;
    i = text.indexOf("\n", i + 1)
  )
    linesBefore += 1;
  return { ok: true, text: trimmed, linesBefore, heldBytes: raw.byteLength };
}
