/**
 * What a PDF says of its Type 3 fonts that pdf.js (6.2.108) does not hand over:
 * the family, the weight and the slant in a font's descriptor. Chrome writes
 * them there (`/FontFamily`, `/FontWeight`, `/ItalicAngle`), and a variable web
 * font at 700 is bold nowhere else.
 *
 * pdf.js names a font by its descriptor's `/FontName`, and nothing ties its
 * font to the file's object. So a font is known by its name and the names of
 * its glyphs; where two of the file answer to both, only what they agree on is
 * said. The caller brings pdf-lib: in the browser it is not there before the
 * first font that needs it.
 */
import type { PDFDict, PDFDocument, PDFObject } from "pdf-lib";
import type { OwnUnitFont } from "./own-unit-fonts";

export interface OwnFacts {
  family?: string;
  bold?: boolean;
  italic?: boolean;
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

interface Described {
  glyphs: ReadonlySet<string>;
  facts: OwnFacts;
}

/** Every described Type 3 font of `doc`, by the name pdf.js gives it. */
function describedIn(lib: Lib, doc: PDFDocument): Map<string, Described[]> {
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
  const found = new Map<string, Described[]>();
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
        ? family.decodeText().trim()
        : "";
    const list = found.get(name) ?? [];
    list.push({
      glyphs: new Set(glyphs.keys().map((k) => k.decodeText())),
      facts: {
        ...(words && words.length <= 100 ? { family: words } : {}),
        bold:
          number(at(descriptor, "FontWeight")) >= 600 ||
          (flags & FORCE_BOLD) !== 0,
        italic: Math.abs(angle) > 0.5 || (flags & ITALIC) !== 0,
      },
    });
    found.set(name, list);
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
  let found: Map<string, Described[]> | undefined;
  return ({ name, charProcOperatorList }) => {
    if (!doc || !name) return {};
    try {
      found ??= describedIn(lib, doc);
    } catch {
      found = new Map();
    }
    const glyphs = Object.keys(charProcOperatorList ?? {});
    const same = (found.get(name) ?? []).filter(
      (f) =>
        f.glyphs.size === glyphs.length && glyphs.every((g) => f.glyphs.has(g)),
    );
    const first = same[0]?.facts;
    if (!first) return {};
    const agreed = <K extends keyof OwnFacts>(key: K) =>
      same.every((f) => f.facts[key] === first[key]) ? first[key] : undefined;
    return {
      family: agreed("family"),
      bold: agreed("bold"),
      italic: agreed("italic"),
    };
  };
}
