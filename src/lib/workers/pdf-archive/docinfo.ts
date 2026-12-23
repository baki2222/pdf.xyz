/**
 * Carry a PDF's title, author, subject and keywords into its PDF/A copy
 * (audit pdf-to-pdfa#3, 2026-11-08). WORKER-ONLY: pdf-lib is loaded here.
 *
 * Measured on production (gs 10.00.0, 2026-08-11): Ghostscript prints
 * "Text string detected in DOCINFO cannot be represented in XMP for PDF/A1,
 * discarding DOCINFO" for essentially every PDF that carries producer or
 * creator text, and the copy comes back without the original's title and
 * author. Archives and repositories index on exactly those two fields.
 *
 * The fix is Ghostscript's own recipe: its `lib/PDFA_def.ps` sets the title
 * with a `/DOCINFO pdfmark` in the prefix that runs before the document. So
 * the worker reads the four fields with pdf-lib BEFORE Ghostscript runs and
 * writes them into that prefix (`pdfaDefinition` in `./native`) as one
 * pdfmark, which pdfwrite puts in the copy's Info dictionary and, for PDF/A,
 * its XMP metadata. The original's own DOCINFO still reaches Ghostscript as
 * before, so its "discarding DOCINFO" notice can still appear; it is about
 * that copy of the fields, not the one written here.
 *
 * Only what Ghostscript KEEPS is written. Measured on the production worker
 * image (gs 10.00.0, 2026-11-07, `docker run --network none` on this tree):
 * in PDF/A mode pdfwrite drops a DOCINFO value that holds a round bracket, a
 * backslash or any byte above 0x7E, from the Info dictionary AND the XMP,
 * however the prefix spells it (escaped, balanced, hex, octal Latin-1,
 * UTF-16). The first version of this file carried Latin-1 ("Zo\353 M\374ller")
 * and escaped brackets ("Annual report \(2025\)") on the theory that only the
 * input's UTF-16 pairs were refused; production dropped both, while the
 * plain-ASCII Subject and Keywords of the same job arrived in Info and XMP.
 * So a field is carried only when every character is printable ASCII other
 * than `\`, `(` and `)`, and it is at most {@link MAX_CARRIED_FIELD_CHARS}
 * long. Anything else is NOT carried rather than rewritten. Line breaks and
 * tabs become spaces. The verdicts are a fixture in `./docinfo.test.ts`.
 *
 * An encrypted input (one with only an owner password still opens) is not
 * read at all: pdf-lib does not decrypt, so its strings would be ciphertext.
 */
import { PDFDocument } from "pdf-lib";

import {
  CARRIED_DOCINFO_FIELDS,
  MAX_CARRIED_FIELD_CHARS,
} from "./docinfo-words";

export { CARRIED_DOCINFO_FIELDS, MAX_CARRIED_FIELD_CHARS };
export type CarriedDocInfoField = (typeof CARRIED_DOCINFO_FIELDS)[number];
export type CarriedDocInfo = Partial<Record<CarriedDocInfoField, string>>;

/** Printable ASCII other than `\`, `(` and `)`: what gs 10.00.0 keeps in PDF/A. */
function survivesGhostscript(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code < 0x20 || code > 0x7e) return false;
    if (ch === "\\" || ch === "(" || ch === ")") return false;
  }
  return true;
}

/** The value as it will be written, or undefined when it is not carried. */
export function carriedValue(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const text = raw.replace(/[\t\r\n]+/g, " ").trim();
  if (text.length === 0 || text.length > MAX_CARRIED_FIELD_CHARS)
    return undefined;
  return survivesGhostscript(text) ? text : undefined;
}

/**
 * The value as the AFTER-Ghostscript writer carries it (audit wave 2,
 * pdf-to-pdfa#3, `./docinfo-xmp`): any printable text, any script, round
 * brackets and backslashes included; line breaks and tabs become spaces; a
 * value with any other control character, a Unicode noncharacter or an
 * unpaired surrogate (review 2026-11-28), or longer than
 * {@link MAX_CARRIED_FIELD_CHARS}, is not carried.
 */
export function widenedValue(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const text = raw.replace(/[\t\r\n]+/g, " ").trim();
  if (text.length === 0 || text.length > MAX_CARRIED_FIELD_CHARS)
    return undefined;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return undefined;
    // An unpaired surrogate (iterated alone: a pair is one code point), and
    // the Unicode noncharacters (U+FDD0..U+FDEF, and the last two code
    // points of every plane): XML 1.0 forbids them in the XMP, and the
    // UTF-16 Info and the UTF-8 XMP would not hold the same text.
    if (code >= 0xd800 && code <= 0xdfff) return undefined;
    if ((code >= 0xfdd0 && code <= 0xfdef) || (code & 0xfffe) === 0xfffe)
      return undefined;
  }
  return text;
}

/**
 * Read the carried fields from the input. Never throws and never fails the
 * job: an unreadable or encrypted input simply carries nothing, which is the
 * conversion exactly as it ran before.
 */
export async function readCarriedDocInfo(
  input: Uint8Array,
  keep: (raw: string | undefined) => string | undefined = carriedValue,
): Promise<CarriedDocInfo> {
  return (await readFields(input, [keep]))[0]!;
}

/** The fields as each of `keeps` keeps them, from ONE parse of the file. */
async function readFields(
  input: Uint8Array,
  keeps: readonly ((raw: string | undefined) => string | undefined)[],
): Promise<CarriedDocInfo[]> {
  const none = () => keeps.map(() => ({}));
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(input, {
      ignoreEncryption: true,
      updateMetadata: false,
      throwOnInvalidObject: false,
    });
  } catch {
    return none();
  }
  if (doc.isEncrypted) return none();
  const read: Record<CarriedDocInfoField, () => string | undefined> = {
    Title: () => doc.getTitle(),
    Author: () => doc.getAuthor(),
    Subject: () => doc.getSubject(),
    Keywords: () => doc.getKeywords(),
  };
  return keeps.map((keep) => {
    const info: CarriedDocInfo = {};
    for (const field of CARRIED_DOCINFO_FIELDS) {
      let value: string | undefined;
      try {
        value = keep(read[field]());
      } catch {
        value = undefined;
      }
      if (value !== undefined) info[field] = value;
    }
    return info;
  });
}

/** What the prefix carries, and what the after-Ghostscript writer does. */
export interface BothDocInfos {
  carried: CarriedDocInfo;
  widened: CarriedDocInfo;
}

/** {@link readCarriedDocInfo} and {@link readWidenedDocInfo}, one parse. */
export async function readBothDocInfos(
  input: Uint8Array,
): Promise<BothDocInfos> {
  const [carried, widened] = await readFields(input, [
    carriedValue,
    widenedValue,
  ]);
  return { carried: carried!, widened: widened! };
}

/** The fields the after-Ghostscript writer carries ({@link widenedValue}). */
export function readWidenedDocInfo(input: Uint8Array): Promise<CarriedDocInfo> {
  return readCarriedDocInfo(input, widenedValue);
}

/** A PostScript literal string: `\`, `(`, `)` escaped, any byte above 0x7E as octal. */
function postscriptLatin1(text: string): string {
  let out = "(";
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (ch === "\\" || ch === "(" || ch === ")") out += `\\${ch}`;
    else if (code > 0x7e) out += `\\${code.toString(8).padStart(3, "0")}`;
    else out += ch;
  }
  return `${out})`;
}

/** The prefix line that sets the carried fields, or null when there are none. */
export function docInfoPdfmark(info: CarriedDocInfo): string | null {
  const pairs = CARRIED_DOCINFO_FIELDS.flatMap((field) => {
    const value = info[field];
    return value === undefined ? [] : [`/${field} ${postscriptLatin1(value)}`];
  });
  return pairs.length > 0 ? `[${pairs.join(" ")} /DOCINFO pdfmark` : null;
}
