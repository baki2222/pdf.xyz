/**
 * The letters of the original, put back into the file Ghostscript wrote.
 *
 * pdfwrite 10.00.0 keeps every glyph and every code and writes wrong letters
 * for them (`./gs-letters`), or, for a font whose table has more than a
 * hundred lines in one block, no letters at all. The page looks right; text
 * copied out of it is not.
 *
 * WHICH FONT IS WHICH. What a name becomes is known (`nameItGives`), and two
 * fonts of a file can share one: a report joined from two others has two
 * subsets of one face, and code 3 is another letter in each. So a name only
 * says who may be asked. For each code the original's value must become,
 * by the damage, exactly what Ghostscript wrote there; when two originals
 * pass with different letters, only those that explain the font's whole
 * table are asked, then only those with its glyph widths. Still two answers,
 * or none: the entry stays as Ghostscript wrote it. It also stays when an
 * original of the name has a table that cannot be read here, unless that
 * one's glyph is of another width: its answer might have been the right one.
 *
 * A font that lost its table has no such witness. It gets one only when every
 * original of its name with its widths agrees, and a code that one of them
 * has no letters for gets none.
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
import { createHash } from "node:crypto";
import { constants, deflateSync, inflateSync } from "node:zlib";
import type { PDFContext, PDFDict, PDFObject, PDFRawStream } from "pdf-lib";
import { withDecodeBudget } from "@/lib/pdf/decode-budget";
import { loadPdfLib, type PdfLibModule } from "@/lib/pdf/pdf-lib";
import { changeGsFile, openGsFile } from "./gs-file";
import {
  readToUnicode,
  TableTooLargeError,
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
/**
 * Entries and widths that may be compared, for a hostile file: about a second
 * and a half. 80 reports joined into one, each font its own, take under one
 * in a hundred of it.
 */
const MAX_COMPARISONS = 100_000_000;
/** Filters on one stream. One is the rule, two are seen. */
const MAX_FILTERS = 4;
/** Dictionaries are nested a few deep; a page's fonts at most three. */
const MAX_DEPTH = 8;

/** Fonts Ghostscript may turn into one another are one kind. */
type Kind = "composite" | "simple" | "type3";

interface FontRead {
  /** Its object; null for a font written inside another object. */
  object: number | null;
  kind: Kind;
  /**
   * Its name; of a composite font also the one of the font inside, last. By
   * the standard the outer one ends in "-Identity-H" for some fonts, and
   * programs differ in writing that.
   */
  names: string[];
  /** A code is the glyph's own number, so it stays the same. */
  identity: boolean;
  /** The table; null when the font has none, or none that can be read. */
  table: ToUnicodeTable | null;
  /** It has one that cannot be read. */
  unread: boolean;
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
  /** Codes that stay as they are: more than one answer, or one unread. */
  unsure: number;
  /** Fonts not looked at, because the limit on the work was met. */
  skipped: number;
}

export interface Restored {
  /** The file with its letters, or null when there is nothing to change. */
  bytes: Uint8Array | null;
  report: RestoreReport;
}

interface Budget extends CodeBudget {
  bytes: number;
}

/** What Ghostscript calls a font without a name. */
const NAMELESS = "Anonymous";
/** The bytes of a font's name that Ghostscript 10.00.0 reads, prefix and all. */
const NAME_BYTES = 47;

/**
 * The name Ghostscript gives a font of the original, before its own prefix: cut
 * first, then without spaces (a tab stays), then without prefixes, also two.
 * A name is read as one character for each byte.
 */
const nameItGives = (name: string) =>
  name
    .slice(0, NAME_BYTES)
    .replaceAll(" ", "")
    .replace(/^(?:[A-Z]{6}\+)+/, "") || NAMELESS;

/** The name a font of the copy has, without the prefix Ghostscript gave it. */
const nameItGave = (name: string) =>
  name.replace(/^[A-Z]{6}\+/, "") || NAMELESS;

/** The limit on comparisons was met. */
class WorkDoneError extends Error {}

class Work {
  constructor(private left: number) {}
  one(): void {
    if ((this.left -= 1) < 0) throw new WorkDoneError();
  }
}

class Reader {
  /** By content: a joined report holds one table many times. */
  private readonly tables = new Map<string, ToUnicodeTable | null>();

  constructor(
    private readonly lib: PdfLibModule,
    private readonly context: PDFContext,
    private readonly budget: Budget,
    private readonly nameOf: (name: string) => string,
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

  /** The names of a stream's filters, or null where one has a setting. */
  private filters({ dict }: PDFRawStream): string[] | null {
    const { PDFArray, PDFDict } = this.lib;
    const list = (key: string) => {
      const value = this.get(dict, key);
      return value instanceof PDFArray
        ? value.asArray().map((v) => this.context.lookup(v))
        : value === undefined
          ? []
          : [value];
    };
    const names = list("Filter").map(String);
    const plain = list("DecodeParms").every(
      (parms) =>
        !(parms instanceof PDFDict) ||
        (this.number(this.get(parms, "Predictor")) ?? 1) === 1,
    );
    return plain && names.length <= MAX_FILTERS ? names : null;
  }

  /** A stream's bytes, or null: too large, damaged or in a rare filter. */
  private stream(value: PDFObject | undefined): Uint8Array | null {
    if (!(value instanceof this.lib.PDFRawStream)) return null;
    const filters = this.filters(value);
    if (!filters) return null;
    let data = value.contents;
    try {
      if (filters.length === 1 && filters[0] === "/FlateDecode")
        data = inflateSync(data, {
          maxOutputLength: MAX_TABLE_BYTES,
          finishFlush: constants.Z_SYNC_FLUSH,
        });
      else if (filters.length)
        data = withDecodeBudget(MAX_TABLE_BYTES, () =>
          this.lib.decodePDFRawStream(value).decode(),
        );
    } catch {
      return null;
    }
    this.budget.bytes -= data.length;
    if (data.length > MAX_TABLE_BYTES || this.budget.bytes < 0) return null;
    return data;
  }

  private table(value: PDFObject | undefined): ToUnicodeTable | null {
    if (!(value instanceof this.lib.PDFRawStream)) return null;
    const key = createHash("sha256")
      .update(value.dict.toString())
      .update(value.contents)
      .digest("hex");
    let table = this.tables.get(key);
    if (table === undefined) {
      const data = this.stream(value);
      table = data && readToUnicode(data, this.budget);
      this.tables.set(key, table);
    }
    return table;
  }

  /** The font inside a composite one. */
  private descendant(dict: PDFDict): PDFDict | null {
    const { PDFArray, PDFDict } = this.lib;
    const list = this.get(dict, "DescendantFonts");
    const font =
      list instanceof PDFArray && list.size() ? list.lookup(0) : null;
    return font instanceof PDFDict ? font : null;
  }

  private widths(
    dict: PDFDict,
    kind: Kind,
  ): Pick<FontRead, "widths" | "defaultWidth" | "glyphs"> {
    const { PDFArray, PDFDict } = this.lib;
    const widths = new Map<number, number>();
    const set = (code: number, width: number | null) => {
      // Half a list of widths would tell two fonts apart that are one.
      if ((this.budget.left -= 1) < 0) throw new TableTooLargeError();
      if (width !== null) widths.set(code, width);
    };
    if (kind !== "composite" && this.word(dict, "Subtype") !== "Type0") {
      const first = this.number(this.get(dict, "FirstChar"));
      const list = this.get(dict, "Widths");
      if (first !== null && list instanceof PDFArray)
        for (let i = 0; i < Math.min(list.size(), 256); i += 1)
          set(first + i, this.number(list.get(i)));
      return { widths, defaultWidth: null, glyphs: null };
    }
    const font = this.descendant(dict);
    if (!font) return { widths, defaultWidth: null, glyphs: null };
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
    const stream = this.get(dict, "ToUnicode");
    const table = this.table(stream);
    return {
      object,
      kind,
      names: [
        ...new Set(
          [dict, this.descendant(dict) ?? dict].map((d) =>
            this.nameOf(this.word(d, "BaseFont")),
          ),
        ),
      ],
      identity:
        kind !== "composite" || /^\/Identity-[HV]$/.test(String(encoding)),
      table,
      unread:
        stream !== undefined && stream !== this.lib.PDFNull && table === null,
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

function sameWidths(
  a: FontRead,
  b: FontRead,
  codes: Iterable<number>,
  work: Work,
) {
  for (const code of codes) {
    work.one();
    const [one, two] = [widthOf(a, code), widthOf(b, code)];
    if (one === null || two === null || Math.abs(one - two) > SAME_WIDTH)
      return false;
  }
  return true;
}

/**
 * The codes Ghostscript kept a glyph for. Never 0, the missing glyph: where an
 * original gives it letters they are a space or U+FFFF (59 of 59 fonts).
 */
function usedCodes(font: FontRead): Set<number> {
  const used = new Set(font.glyphs ?? font.widths.keys());
  used.delete(0);
  return used;
}

/** Could `written`'s entry for `code` have been made from this original's? */
const explains = (original: FontRead, code: number, written: Letters) =>
  original.table!.entries.get(code)?.damaged.includes(written) ?? false;

/**
 * Could the entry be from this original although it cannot say so? Its table,
 * or the part of it with this code, is not read, and its glyph is as wide.
 */
function mightBe(
  original: FontRead,
  font: FontRead,
  code: number,
  work: Work,
): boolean {
  work.one();
  const silent =
    original.unread ||
    (original.table?.partial && !original.table.entries.has(code));
  if (!silent) return false;
  const [one, two] = [widthOf(original, code), widthOf(font, code)];
  return one === null || two === null || Math.abs(one - two) <= SAME_WIDTH;
}

/** The one answer of all that fit; null when they differ. */
function agreed(
  originals: readonly FontRead[],
  code: number,
  written: Letters,
  work: Work,
): Letters | null | undefined {
  let answer: Letters | null | undefined;
  for (const original of originals) {
    work.one();
    if (!explains(original, code, written)) continue;
    const { letters } = original.table!.entries.get(code)!;
    if (letters === null || (answer !== undefined && answer !== letters))
      return null;
    answer = letters;
  }
  return answer;
}

/** The letters a damaged table should have had, where they are certain. */
function repaired(
  font: FontRead,
  candidates: readonly FontRead[],
  work: Work,
): { letters: Map<number, Letters>; restored: number; unsure: number } {
  const written = new Map<number, Letters>();
  for (const [code, { letters }] of font.table!.entries) {
    // Not a table Ghostscript writes, and one that could not be kept whole.
    if (letters === null) return { letters: written, restored: 0, unsure: 0 };
    written.set(code, letters);
  }
  const withTable = candidates.filter((c) => c.table);
  const silent = candidates.filter((c) => c.unread || c.table?.partial);
  // Asked only when two disagree, which few files ever need.
  let whole: FontRead[] | null = null;
  let narrow: FontRead[] | null = null;
  const explainAll = () =>
    (whole ??= withTable.filter((c) =>
      [...written].every(([code, value]) => {
        work.one();
        return !c.table!.entries.has(code) || explains(c, code, value);
      }),
    ));
  const alsoWidths = () =>
    (narrow ??= explainAll().filter((c) =>
      sameWidths(c, font, usedCodes(font), work),
    ));
  const first = withTable.every((c) => c.identity) ? withTable : explainAll();
  // A map of its own: `written` is the witness, and one letter put right in
  // it would speak against the very original it came from.
  const result = new Map(written);
  let restored = 0;
  let unsure = 0;
  for (const [code, value] of written) {
    let letters = agreed(first, code, value, work);
    if (letters === null)
      letters = agreed(explainAll(), code, value, work) ?? null;
    if (letters === null)
      letters = agreed(alsoWidths(), code, value, work) ?? null;
    if (letters === undefined || letters === value) continue;
    if (letters === null || silent.some((c) => mightBe(c, font, code, work)))
      unsure += 1;
    else {
      result.set(code, letters);
      restored += 1;
    }
  }
  return { letters: result, restored, unsure };
}

/** The table a font lost, or null when it is not certain which it was. */
function lost(
  font: FontRead,
  candidates: readonly FontRead[],
  work: Work,
): Map<number, Letters> | null {
  const used = usedCodes(font);
  if (!used.size || !font.identity) return null;
  const same = candidates.filter((c) => sameWidths(c, font, used, work));
  if (
    !same.length ||
    same.some((c) => !c.identity || !c.table || c.table.partial)
  )
    return null;
  const letters = new Map<number, Letters>();
  for (const code of used) {
    const values = new Set<Letters | null | undefined>();
    for (const { table } of same) {
      work.one();
      values.add(table!.entries.get(code)?.letters);
    }
    // One that has no letters for it may be the one this font came from.
    if (values.delete(undefined)) continue;
    const [value] = values;
    if (values.size !== 1 || value == null) return null;
    letters.set(code, value);
  }
  return letters.size ? letters : null;
}

/**
 * Fonts by kind and name, each of its sort once: 80 copies of one report have
 * 80 subsets that are one and the same.
 */
function byName(fonts: readonly FontRead[]): Map<string, FontRead[]> {
  const groups = new Map<string, FontRead[]>();
  const seen = new Set<string>();
  const tables = new Map<ToUnicodeTable, number>();
  for (const font of fonts) {
    const { table, unread, identity, defaultWidth, widths } = font;
    if (table && !tables.has(table)) tables.set(table, tables.size);
    const sort = createHash("sha256")
      .update(
        JSON.stringify([
          keysOf(font),
          table ? tables.get(table) : unread,
          identity,
          defaultWidth,
          [...widths],
        ]),
      )
      .digest("hex");
    if (seen.has(sort)) continue;
    seen.add(sort);
    for (const key of keysOf(font)) {
      const group = groups.get(key);
      if (group) group.push(font);
      else groups.set(key, [font]);
    }
  }
  return groups;
}
const keysOf = ({ kind, names }: FontRead) => names.map((n) => `${kind} ${n}`);

const pack = (table: string) =>
  new Uint8Array(deflateSync(Buffer.from(table, "latin1"), { level: 9 }));

/**
 * `written`, Ghostscript's file made from `original`, with the original's
 * letters. It throws on a file it cannot read, and callers then keep
 * Ghostscript's (`./after-ghostscript`).
 */
export async function restoreLetters(
  original: Uint8Array,
  written: Uint8Array,
  comparisons = MAX_COMPARISONS,
): Promise<Restored> {
  const report: RestoreReport = {
    fonts: 0,
    restored: 0,
    tables: 0,
    unsure: 0,
    skipped: 0,
  };
  const file = openGsFile(written);
  if (!file) return { bytes: null, report };
  const lib = await loadPdfLib();
  const budget: Budget = { left: MAX_CODES, bytes: MAX_TABLES_BYTES };
  const [before, after] = [
    await contextOf(lib, original),
    await contextOf(lib, written),
  ];
  if (!before || !after) return { bytes: null, report };
  const originals = byName(
    new Reader(lib, before, budget, nameItGives).fonts(),
  );

  const streams = new Map<number, Uint8Array>();
  const tables = new Map<number, Uint8Array>();
  /** What each table becomes; "" for as it is. */
  const settled = new Map<number, string>();
  // One table for two fonts needs one answer from both.
  const settle = (table: number, text: string) => {
    const other = settled.get(table);
    if (other === undefined && text) streams.set(table, pack(text));
    if (other !== undefined && other !== text) streams.delete(table);
    settled.set(table, other === undefined || other === text ? text : "");
  };
  const work = new Work(comparisons);
  for (const font of new Reader(lib, after, budget, nameItGave).fonts()) {
    const { table, tableObject, object } = font;
    let text = "";
    const candidates = originals.get(keysOf(font).at(-1)!) ?? [];
    if (candidates.some((c) => c.table)) {
      report.fonts += 1;
      try {
        if (table && tableObject !== null) {
          const { letters, restored, unsure } = repaired(
            font,
            candidates,
            work,
          );
          report.unsure += unsure;
          report.restored += restored;
          if (restored) text = writeToUnicode(letters, table.codeBytes);
        } else if (
          tableObject === null &&
          object !== null &&
          font.kind === "composite"
        ) {
          const letters = lost(font, candidates, work);
          if (letters) {
            report.tables += 1;
            tables.set(object, pack(writeToUnicode(letters, 2)));
          }
        }
      } catch (error) {
        // What is certain already is kept; the rest stays as it was written.
        if (!(error instanceof WorkDoneError)) throw error;
        report.skipped += 1;
      }
    }
    if (tableObject !== null) settle(tableObject, text);
  }
  if (!streams.size && !tables.size) return { bytes: null, report };
  return { bytes: changeGsFile(file, { streams, tables }), report };
}
