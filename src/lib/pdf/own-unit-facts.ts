/**
 * What a PDF says of its Type 3 fonts that pdf.js (6.2.108) does not hand over:
 * the family, the weight and the slant in a font's descriptor. Chrome writes
 * them there (`/FontFamily`, `/FontWeight`, `/ItalicAngle`), and a variable web
 * font at 700 is bold nowhere else.
 *
 * pdf.js names a font by its descriptor's `/FontName`, and nothing ties its
 * font to the file's object. So a font is known by its name and the names of
 * its glyphs; where two of the file answer to both, only what they agree on is
 * said, and each file's fonts are gone through once, however many there are. The caller brings pdf-lib: in the browser it is not there before the
 * first font that needs it.
 */
import type { PDFDict, PDFDocument, PDFObject } from "pdf-lib";
import type { OwnUnitFont } from "./own-unit-fonts";

export interface OwnFacts {
  family?: string;
  bold?: boolean;
  italic?: boolean;
}

/**
 * The family of a font called `named`. The descriptor's word counts, but not for
 * the spaces or a last "MT" alone: the plain words of the same line are in another font, which
 * has only its name, and one line should not have two typefaces.
 */
export function familyFrom({ family }: OwnFacts, named: string): string {
  const letters = (s: string) => s.toLowerCase().replace(/\s|mt$/g, "");
  return family && letters(family) !== letters(named) ? family : named;
}

/** What this needs of pdf-lib. */
type Lib = Pick<
  typeof import("pdf-lib"),
  "PDFDict" | "PDFHexString" | "PDFName" | "PDFNumber" | "PDFString"
>;

/** So many Type 3 fonts of one file are looked at. */
const MAX_FONTS = 5_000;

const FORCE_BOLD = 1 << 18;
const ITALIC = 1 << 6;

/** What a font is known by: its name and its glyphs' names. */
const keyOf = (name: string, glyphs: readonly string[]) =>
  JSON.stringify([name, ...[...glyphs].sort()]);

/** The first family of a list, without quotes and signs that are no letters. */
const familyIn = (words: string) =>
  words
    .split(",")[0]!
    .replace(/["'\p{Cc}\p{Cn}]/gu, "")
    .trim();

/** What is said of every described Type 3 font of `doc`, by {@link keyOf}. */
function describedIn(lib: Lib, doc: PDFDocument): Map<string, OwnFacts> {
  const { PDFDict, PDFHexString, PDFName, PDFNumber, PDFString } = lib;
  const { context } = doc;
  const at = (dict: PDFDict, key: string): PDFObject | undefined => {
    try {
      return context.lookup(dict.get(PDFName.of(key)));
    } catch {
      return undefined;
    }
  };
  const number = (o: PDFObject | undefined) =>
    o instanceof PDFNumber ? o.asNumber() : 0;
  const found = new Map<string, OwnFacts>();
  let count = 0;
  for (const [, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict)) continue;
    if (object.get(PDFName.of("Subtype")) !== PDFName.of("Type3")) continue;
    if (++count > MAX_FONTS) break;
    const descriptor = at(object, "FontDescriptor");
    const glyphs = at(object, "CharProcs");
    if (!(descriptor instanceof PDFDict) || !(glyphs instanceof PDFDict))
      continue;
    const called = at(descriptor, "FontName");
    const name =
      called instanceof PDFName
        ? called.decodeText()
        : called instanceof PDFString
          ? called.asString()
          : null;
    if (!name) continue;
    const family = at(descriptor, "FontFamily");
    const flags = number(at(descriptor, "Flags"));
    const angle = number(at(descriptor, "ItalicAngle"));
    const words =
      // The strings of a locked file are not readable here.
      !doc.isEncrypted &&
      (family instanceof PDFString || family instanceof PDFHexString)
        ? familyIn(family.decodeText())
        : "";
    const facts: OwnFacts = {
      family: words && words.length <= 100 ? words : undefined,
      bold:
        number(at(descriptor, "FontWeight")) >= 600 ||
        (flags & FORCE_BOLD) !== 0,
      italic: Math.abs(angle) > 0.5 || (flags & ITALIC) !== 0,
    };
    const key = keyOf(
      name,
      glyphs.keys().map((k) => k.decodeText()),
    );
    const other = found.get(key);
    found.set(
      key,
      other
        ? {
            family: other.family === facts.family ? facts.family : undefined,
            bold: other.bold === facts.bold ? facts.bold : undefined,
            italic: other.italic === facts.italic ? facts.italic : undefined,
          }
        : facts,
    );
  }
  return found;
}

/**
 * Asks `doc` (as pdf-lib loaded it) about a font of pdf.js: what its descriptor
 * says, or `{}`. The file is gone through once, at the first question.
 */
export function ownFacts(
  lib: Lib,
  doc: PDFDocument | null,
): (font: OwnUnitFont & { name?: string }) => OwnFacts {
  let found: Map<string, OwnFacts> | undefined;
  const said = new WeakMap<object, OwnFacts>();
  return (font) => {
    if (!doc || !font.name) return {};
    let facts = said.get(font);
    if (!facts) {
      try {
        found ??= describedIn(lib, doc);
      } catch {
        found = new Map();
      }
      const glyphs = Object.keys(font.charProcOperatorList ?? {});
      said.set(font, (facts = found.get(keyOf(font.name, glyphs)) ?? {}));
    }
    return facts;
  };
}
