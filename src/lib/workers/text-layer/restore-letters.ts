/**
 * The letters of the original, put back into the file Ghostscript wrote.
 *
 * pdfwrite 10.00.0 keeps every glyph and every code and writes wrong letters
 * for them (`./gs-letters`), or, for a font whose table has more than a
 * hundred lines in one block, no letters at all. The page looks right; text
 * copied out of it is not.
 *
 * WHICH FONT IS WHICH. The names stay but for the subset prefix, and two
 * fonts of a file can share one: a report joined from two others has two
 * subsets of one face, and code 3 is another letter in each. So a name only
 * says who may be asked. For each code the original's value must become,
 * by the damage, exactly what Ghostscript wrote there; when two originals
 * pass with different letters, only those that explain the font's whole
 * table are asked, then only those with its glyph widths. Still two answers,
 * or none: the entry stays as Ghostscript wrote it.
 *
 * A font that lost its table has no such witness. It gets one only when every
 * original of its name with its widths agrees, code for code.
 *
 * Measured over 366 recorded files in each of three settings (2026-12-27): of
 * 318 fonts with a table in the original, 294 find it by this witness and the
 * other 24 are those that lost theirs. None accepts the table of a font of the
 * same name from any other file.
 *
 * NOT PUT BACK: `/ActualText`, the page's own note of what a run says, which
 * Ghostscript drops. 70 of the 366 have it, all from Chromium or its like. A
 * reader that honours it (poppler does, pdf.js does not) still gets another
 * order of vowel signs from those copies than from the originals.
 */
import { constants, deflateSync, inflateSync } from "node:zlib";
import type { PDFContext, PDFDict, PDFObject } from "pdf-lib";
import { loadPdfLib, type PdfLibModule } from "@/lib/pdf/pdf-lib";
import { changeGsFile, openGsFile } from "./gs-file";
import {
  readToUnicode,
  writeToUnicode,
  type CodeBudget,
  type Letters,
  type ToUnicodeTable,
} from "./to-unicode";

/** A table of 65,535 codes, one line each, is under 2 MB. */
const MAX_TABLE_BYTES = 4 * 1024 * 1024;
/** What the tables of one file may hold in all. */
const MAX_TABLES_BYTES = 128 * 1024 * 1024;
const MAX_CODES = 8_000_000;
/** Same-named originals that are asked. More is no document's doing. */
const MAX_CANDIDATES = 64;
/** Dictionaries are nested a few deep; a page's fonts at most three. */
const MAX_DEPTH = 8;

/** Fonts Ghostscript may turn into one another are one kind. */
type Kind = "composite" | "simple" | "type3";

interface FontRead {
  /** Its object; null for a font written inside another object. */
  object: number | null;
  kind: Kind;
  name: string;
  /** A code is the glyph's own number, so it stays the same. */
  identity: boolean;
  /** The table; null when the font has none, or none that can be read. */
  table: ToUnicodeTable | null;
  tableObject: number | null;
  widths: Map<number, number>;
  defaultWidth: number | null;
  /** The glyphs in the file, where the font says so. */
  glyphs: Set<number> | null;
}

export interface RestoreReport {
  /** Fonts with letters in the original that this could compare. */
  fonts: number;
  /** Codes whose letters were put right. */
  restored: number;
  /** Fonts that got their lost table back. */
  tables: number;
  /** Codes with wrong letters that stay so: more than one answer. */
  unsure: number;
}

export interface Restored {
  /** The file with its letters, or null when there is nothing to change. */
  bytes: Uint8Array | null;
  report: RestoreReport;
}

interface Budget extends CodeBudget {
  bytes: number;
}

/** A name without its subset prefix or its spaces, which Ghostscript drops. */
const plainName = (name: string) =>
  name.replace(/^[A-Z]{6}\+/, "").replace(/\s/g, "");

class Reader {
  constructor(
    private readonly lib: PdfLibModule,
    private readonly context: PDFContext,
    private readonly budget: Budget,
  ) {}

  private get(dict: PDFDict, key: string): PDFObject | undefined {
    const value = dict.get(this.lib.PDFName.of(key));
    return value && this.context.lookup(value);
  }
  private word(dict: PDFDict, key: string): string {
    const value = this.get(dict, key);
    return value instanceof this.lib.PDFName ? value.decodeText() : "";
  }
  private number(value: PDFObject | undefined): number | null {
    const found = value && this.context.lookup(value);
    return found instanceof this.lib.PDFNumber ? found.asNumber() : null;
  }

  /** A stream's bytes, or null: too large, damaged or in a rare filter. */
  private stream(value: PDFObject | undefined): Uint8Array | null {
    if (!(value instanceof this.lib.PDFRawStream)) return null;
    let filter = this.get(value.dict, "Filter");
    if (filter instanceof this.lib.PDFArray) {
      if (filter.size() > 1) return null;
      filter = filter.size() ? filter.lookup(0) : undefined;
    }
    let data = value.contents;
    if (filter !== undefined) {
      if (
        String(filter) !== "/FlateDecode" ||
        this.get(value.dict, "DecodeParms")
      )
        return null;
      try {
        data = inflateSync(data, {
          maxOutputLength: MAX_TABLE_BYTES,
          finishFlush: constants.Z_SYNC_FLUSH,
        });
      } catch {
        return null;
      }
    }
    this.budget.bytes -= data.length;
    if (data.length > MAX_TABLE_BYTES || this.budget.bytes < 0) return null;
    return data;
  }

  private widths(
    dict: PDFDict,
    kind: Kind,
  ): Pick<FontRead, "widths" | "defaultWidth" | "glyphs"> {
    const { PDFArray, PDFDict } = this.lib;
    const widths = new Map<number, number>();
    const set = (code: number, width: number | null) => {
      if ((this.budget.left -= 1) >= 0 && width !== null)
        widths.set(code, width);
    };
    if (kind !== "composite" && this.word(dict, "Subtype") !== "Type0") {
      const first = this.number(this.get(dict, "FirstChar"));
      const list = this.get(dict, "Widths");
      if (first !== null && list instanceof PDFArray)
        for (let i = 0; i < Math.min(list.size(), 256); i += 1)
          set(first + i, this.number(list.get(i)));
      return { widths, defaultWidth: null, glyphs: null };
    }
    const list = this.get(dict, "DescendantFonts");
    const font =
      list instanceof PDFArray && list.size() ? list.lookup(0) : null;
    if (!(font instanceof PDFDict))
      return { widths, defaultWidth: null, glyphs: null };
    const w = this.get(font, "W");
    if (w instanceof PDFArray)
      for (let i = 0; i + 1 < w.size();) {
        const from = this.number(w.get(i)) ?? 0;
        const second = w.lookup(i + 1);
        if (second instanceof PDFArray) {
          for (let j = 0; j < second.size(); j += 1)
            set(from + j, this.number(second.get(j)));
          i += 2;
        } else {
          const to = Math.min(this.number(second) ?? 0, 0xffff);
          const width = i + 2 < w.size() ? this.number(w.get(i + 2)) : null;
          for (let code = from; code <= to; code += 1) set(code, width);
          i += 3;
        }
      }
    let glyphs: Set<number> | null = null;
    const descriptor = this.get(font, "FontDescriptor");
    if (descriptor instanceof PDFDict) {
      const bits = this.stream(this.get(descriptor, "CIDSet"));
      if (bits) {
        glyphs = new Set();
        for (let i = 0; i < Math.min(bits.length, 8192); i += 1)
          for (let bit = 0; bits[i]! && bit < 8; bit += 1)
            if (bits[i]! & (0x80 >> bit)) glyphs.add(i * 8 + bit);
      }
    }
    return {
      widths,
      defaultWidth: this.number(this.get(font, "DW")) ?? 1000,
      glyphs,
    };
  }

  private font(dict: PDFDict, object: number | null): FontRead | null {
    const subtype = this.word(dict, "Subtype");
    if (!/^(Type0|Type1|MMType1|TrueType|Type3)$/.test(subtype)) return null;
    const encoding = this.get(dict, "Encoding");
    // For PDF/A, Ghostscript writes a font of one-byte codes as a composite
    // one, under an encoding of this name.
    const oneByte =
      encoding instanceof this.lib.PDFRawStream &&
      this.word(encoding.dict, "CMapName") === "OneByteIdentityH";
    const kind =
      subtype === "Type3"
        ? "type3"
        : subtype === "Type0" && !oneByte
          ? "composite"
          : "simple";
    const pointer = dict.get(this.lib.PDFName.of("ToUnicode"));
    const data = this.stream(this.get(dict, "ToUnicode"));
    return {
      object,
      kind,
      name: plainName(this.word(dict, "BaseFont")),
      identity:
        kind !== "composite" || /^\/Identity-[HV]$/.test(String(encoding)),
      table: data && readToUnicode(data, this.budget),
      tableObject:
        pointer instanceof this.lib.PDFRef ? pointer.objectNumber : null,
      ...this.widths(dict, kind),
    };
  }

  /** Every font of the file, those written inside another object too. */
  fonts(): FontRead[] {
    const { PDFArray, PDFDict } = this.lib;
    const found: FontRead[] = [];
    const visit = (value: PDFObject, object: number | null, depth: number) => {
      if (value instanceof PDFDict) {
        const font = this.font(value, object);
        if (font) found.push(font);
        else if (depth < MAX_DEPTH)
          for (const child of value.values()) visit(child, null, depth + 1);
      } else if (value instanceof PDFArray && depth < MAX_DEPTH)
        for (const child of value.asArray()) visit(child, null, depth + 1);
    };
    for (const [ref, value] of this.context.enumerateIndirectObjects())
      visit(value, ref.objectNumber, 0);
    return found;
  }
}

/** The objects of a PDF. One that opens without a password is opened. */
async function contextOf(
  lib: PdfLibModule,
  bytes: Uint8Array,
): Promise<PDFContext | null> {
  const doc = await lib.PDFDocument.load(bytes, {
    ignoreEncryption: true,
    updateMetadata: false,
    parseSpeed: Infinity,
  });
  if (!doc.isEncrypted) return doc.context;
  const { decryptDocument, openHandler } =
    await import("@/lib/pdf/security/document");
  const { handler, xref } = await openHandler(bytes);
  return handler && (await decryptDocument(bytes, handler, xref)).context;
}

/** Widths are rounded on the way; a hair more than half a unit. */
const SAME_WIDTH = 1;

const widthOf = (font: FontRead, code: number) =>
  font.widths.get(code) ?? font.defaultWidth;

function sameWidths(a: FontRead, b: FontRead, codes: Iterable<number>) {
  for (const code of codes) {
    const [one, two] = [widthOf(a, code), widthOf(b, code)];
    if (one === null || two === null || Math.abs(one - two) > SAME_WIDTH)
      return false;
  }
  return true;
}

/** The codes Ghostscript kept a glyph for. Never 0, the missing glyph. */
function usedCodes(font: FontRead): Set<number> {
  const used = new Set(font.glyphs ?? font.widths.keys());
  used.delete(0);
  return used;
}

/** Could `written`'s entry for `code` have been made from this original's? */
const explains = (original: FontRead, code: number, written: Letters) =>
  original.table!.entries.get(code)?.damaged.includes(written) ?? false;

/** The one answer of all that have one; null when they differ. */
function agreed(
  originals: readonly FontRead[],
  code: number,
  written?: Letters,
): Letters | null | undefined {
  let answer: Letters | null | undefined;
  for (const original of originals) {
    const entry = original.table?.entries.get(code);
    if (!entry) continue;
    if (written !== undefined && !entry.damaged.includes(written)) continue;
    if (answer !== undefined && answer !== entry.letters) return null;
    answer = entry.letters;
    if (answer === null) return null;
  }
  return answer;
}

/** The letters a damaged table should have had, where they are certain. */
function repaired(
  font: FontRead,
  candidates: readonly FontRead[],
): { letters: Map<number, Letters>; restored: number; unsure: number } {
  const written = new Map<number, Letters>();
  for (const [code, { letters }] of font.table!.entries) {
    // Not a table Ghostscript writes, and one that could not be kept whole.
    if (letters === null) return { letters: written, restored: 0, unsure: 0 };
    written.set(code, letters);
  }
  const withTable = candidates.filter((c) => c.table);
  // Asked only when two disagree, which few files ever need.
  let whole: FontRead[] | null = null;
  let narrow: FontRead[] | null = null;
  const explainAll = () =>
    (whole ??= withTable.filter((c) =>
      [...written].every(
        ([code, value]) =>
          !c.table!.entries.has(code) || explains(c, code, value),
      ),
    ));
  const alsoWidths = () =>
    (narrow ??= explainAll().filter((c) =>
      sameWidths(c, font, usedCodes(font)),
    ));
  const first = withTable.every((c) => c.identity) ? withTable : explainAll();
  let restored = 0;
  let unsure = 0;
  for (const [code, value] of written) {
    let letters = agreed(first, code, value);
    if (letters === null) letters = agreed(explainAll(), code, value) ?? null;
    if (letters === null) letters = agreed(alsoWidths(), code, value) ?? null;
    if (letters === null) unsure += 1;
    else if (letters !== undefined && letters !== value) {
      written.set(code, letters);
      restored += 1;
    }
  }
  return { letters: written, restored, unsure };
}

/** The table a font lost, or null when it is not certain which it was. */
function lost(
  font: FontRead,
  candidates: readonly FontRead[],
): Map<number, Letters> | null {
  const used = usedCodes(font);
  if (!used.size || !font.identity) return null;
  const same = candidates.filter((c) => sameWidths(c, font, used));
  if (
    !same.length ||
    same.some((c) => !c.identity || !c.table || c.table.partial)
  )
    return null;
  const letters = new Map<number, Letters>();
  for (const code of used) {
    const value = agreed(same, code);
    if (value === null) return null;
    if (value !== undefined) letters.set(code, value);
  }
  return letters.size ? letters : null;
}

const pack = (letters: ReadonlyMap<number, Letters>, codeBytes: 1 | 2) =>
  new Uint8Array(
    deflateSync(Buffer.from(writeToUnicode(letters, codeBytes), "latin1"), {
      level: 9,
    }),
  );

/**
 * `written`, Ghostscript's file made from `original`, with the original's
 * letters. It throws on a file it cannot read, and callers then keep
 * Ghostscript's (`./after-ghostscript`).
 */
export async function restoreLetters(
  original: Uint8Array,
  written: Uint8Array,
): Promise<Restored> {
  const report: RestoreReport = { fonts: 0, restored: 0, tables: 0, unsure: 0 };
  const file = openGsFile(written);
  if (!file) return { bytes: null, report };
  const lib = await loadPdfLib();
  const budget: Budget = { left: MAX_CODES, bytes: MAX_TABLES_BYTES };
  const [before, after] = [
    await contextOf(lib, original),
    await contextOf(lib, written),
  ];
  if (!before || !after) return { bytes: null, report };
  const originals = new Map<string, FontRead[]>();
  const key = (font: FontRead) => `${font.kind} ${font.name}`;
  for (const font of new Reader(lib, before, budget).fonts())
    originals.set(key(font), [...(originals.get(key(font)) ?? []), font]);

  const streams = new Map<number, Uint8Array>();
  const tables = new Map<number, Uint8Array>();
  const seen = new Set<number>();
  for (const font of new Reader(lib, after, budget).fonts()) {
    const candidates = originals.get(key(font)) ?? [];
    if (!candidates.some((c) => c.table) || candidates.length > MAX_CANDIDATES)
      continue;
    report.fonts += 1;
    if (font.table && font.tableObject !== null) {
      // One table for two fonts would need one answer for both.
      if (seen.has(font.tableObject)) {
        streams.delete(font.tableObject);
        continue;
      }
      seen.add(font.tableObject);
      const { letters, restored, unsure } = repaired(font, candidates);
      report.unsure += unsure;
      if (!restored) continue;
      report.restored += restored;
      streams.set(font.tableObject, pack(letters, font.table.codeBytes));
    } else if (font.tableObject === null && font.object !== null) {
      if (font.kind !== "composite") continue;
      const letters = lost(font, candidates);
      if (!letters) continue;
      report.tables += 1;
      tables.set(font.object, pack(letters, 2));
    }
  }
  if (!streams.size && !tables.size) return { bytes: null, report };
  return { bytes: changeGsFile(file, { streams, tables }), report };
}
