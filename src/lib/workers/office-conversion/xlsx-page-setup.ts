/**
 * Excel to PDF's orientation and fit-to-width (audit excel-to-pdf#1, review
 * 2026-11-08), done the way Excel itself stores them: by rewriting each
 * worksheet's `<pageSetup>` (orientation, `fitToWidth="1"`,
 * `fitToHeight="0"`) and `<sheetPr><pageSetUpPr fitToPage="1"/>` in the
 * .xlsx BEFORE LibreOffice opens it. WORKER-ONLY: jszip is loaded here, and
 * the engine imports this module lazily, only for a job that asked.
 *
 * Why a rewrite: LibreOffice's PDF export has no filter option for either
 * setting (`SinglePageSheets` is the only sheet-layout one, `./native`).
 * They are page-style settings, and LibreOffice reads them from the
 * workbook's own page setup. No macro runs and nothing else in the package
 * changes: every other entry keeps its original compressed bytes.
 *
 * Measured on the production worker image (LibreOffice 7.4, 2026-11-07,
 * `docker run --network none`, this module through the processor): a
 * 40-column, 400-row .xlsx with no page setup printed on 32 A4 portrait
 * pages, the last column on only 8 of them. Landscape alone: 33 A4
 * landscape pages, last column on 11. Fit columns: 2 A4 portrait pages;
 * fit + landscape: 4 A4 landscape pages; the last column on EVERY page and
 * the last cell present in both, so `fitToHeight="0"` is read as "as many
 * pages as it takes". The first run printed Letter, not A4, because a new
 * `<pageSetup>` without a paperSize means Letter; see A4_PAPER_SIZE.
 *
 * .xlsx only, as input. Since 2026-11-28 (audit wave 2 excel-to-pdf#1) an
 * .xls, .ods or .csv is first saved as .xlsx by LibreOffice
 * (`convertToXlsx` in `./native`) and that .xlsx comes here; a runner
 * without that step refuses the options rather than ignore them.
 *
 * The package is opened with the BOUNDED reader EPUB to PDF uses
 * (`../epub/zip`): its directory is judged before anything is inflated, and
 * each worksheet is inflated within its declared size, so a ZIP bomb cannot
 * exhaust the worker's memory here.
 */
import JSZip from "jszip";
import { atOnce, inTurns } from "../breathe";
import { openBoundedZip } from "../epub/zip";
import type { SheetOrientation } from "./sheet-layout";

export interface XlsxPageSetup {
  /** null leaves each sheet's own orientation. */
  orientation: SheetOrientation | null;
  /** Shrink each sheet until its columns fit one page width. */
  fitColumnsToWidth: boolean;
}

const WORKSHEET = /^xl\/worksheets\/[^/]+\.xml$/;

/** OOXML's paperSize code for A4 (ECMA-376 18.3.1.63). */
export const A4_PAPER_SIZE = "9";

/**
 * CT_Worksheet's children that must come AFTER `<pageSetup>` (ECMA-376
 * 18.3.1.99), so a new one is inserted before the first of these present.
 */
const AFTER_PAGE_SETUP = [
  "headerFooter",
  "rowBreaks",
  "colBreaks",
  "customProperties",
  "cellWatches",
  "ignoredErrors",
  "smartTags",
  "drawing",
  "legacyDrawing",
  "legacyDrawingHF",
  "drawingHF",
  "picture",
  "oleObjects",
  "controls",
  "webPublishItems",
  "tableParts",
  "extLst",
] as const;

/** Set (or add) one attribute on a start tag such as `<pageSetup a="1"/>`. */
export function withAttribute(
  tag: string,
  name: string,
  value: string,
): string {
  const existing = new RegExp(`(\\s${name}\\s*=\\s*)(["'])[^"']*\\2`);
  if (existing.test(tag)) return tag.replace(existing, `$1"${value}"`);
  const end = tag.endsWith("/>") ? "/>" : ">";
  return `${tag.slice(0, -end.length).trimEnd()} ${name}="${value}"${end}`;
}

/** An element inside another, by position. */
interface Child {
  /** Offset of its start tag's `<`. */
  start: number;
  /** Its start tag as written. */
  tag: string;
}

/** A tag's local name, straight after its `<` or `</`. */
const LOCAL_NAME = /(?:[A-Za-z_][\w.-]*:)?([A-Za-z_][\w.-]*)/y;

/** How many tags are read between two offers to let something else run. */
const TAGS_PER_STEP = 20_000;

/** Offset just past the tag that opens at `from`, its quoted values skipped; -1 when it never ends. */
function endOfTag(xml: string, from: number): number {
  for (let at = from; at < xml.length; at += 1) {
    const c = xml.charCodeAt(at);
    if (c === 0x3e) return at + 1;
    if (c !== 0x22 && c !== 0x27) continue;
    at = xml.indexOf(c === 0x22 ? '"' : "'", at + 1);
    if (at < 0) return -1;
  }
  return -1;
}

/**
 * The FIRST child of each wanted name among the elements at `from`, up to the
 * end tag of the element that holds them, or until all are found. `extLst`, `pageSetup`,
 * `headerFooter` and others also occur NESTED (a data bar's `cfRule`, a
 * `sheetView`, a `customSheetView`), so a search of the whole document finds
 * the wrong one; only depth 1 is CT_Worksheet's sequence.
 *
 * One pass, and every character is read once or twice whatever the file holds.
 * It was one regular expression until 2026-12-23: on a 62 KB sheet made of tags
 * that never close it took seconds, four times as long for twice the file, with
 * the worker's only thread held throughout. Markup that never ends is not XML
 * LibreOffice can read either, so the pass stops there instead of starting again
 * at the next `<`.
 *
 * Only the first of each name is kept, so a sheet made of nothing but children
 * costs no memory. Yields now and then: a full-size sheet is a second's work.
 */
function* firstChildren(
  xml: string,
  from: number,
  wanted: ReadonlySet<string>,
): Generator<void, Map<string, Child>> {
  const found = new Map<string, Child>();
  let depth = 0;
  let tags = 0;
  for (
    let start = xml.indexOf("<", from);
    start >= 0;
    start = xml.indexOf("<", start)
  ) {
    const next = xml.charCodeAt(start + 1);
    if (next === 0x21 || next === 0x3f) {
      // <!-- -->, <![CDATA[ ]]>, <? ?> or a declaration: nothing inside counts.
      const close = xml.startsWith("<!--", start)
        ? "-->"
        : xml.startsWith("<![CDATA[", start)
          ? "]]>"
          : ">";
      const end = xml.indexOf(close, start + (close === "-->" ? 4 : 2));
      if (end < 0) break;
      start = end + close.length;
      continue;
    }
    const ends = next === 0x2f;
    LOCAL_NAME.lastIndex = start + (ends ? 2 : 1);
    const name = LOCAL_NAME.exec(xml)?.[1];
    if (name === undefined) {
      start += 1;
      continue;
    }
    const end = endOfTag(xml, LOCAL_NAME.lastIndex);
    if (end < 0) break;
    if (ends) {
      if (depth === 0) break; // the holder's own end tag
      depth -= 1;
    } else {
      if (depth === 0 && wanted.has(name) && !found.has(name))
        found.set(name, { start, tag: xml.slice(start, end) });
      if (found.size === wanted.size) break;
      if (xml.charCodeAt(end - 2) !== 0x2f) depth += 1;
    }
    start = end;
    tags += 1;
    if (tags % TAGS_PER_STEP === 0) yield;
  }
  return found;
}

/** The worksheet's root start tag, after any declaration and comments; null for any other root. */
function* rootOf(
  xml: string,
): Generator<void, { prefix: string; end: number } | null> {
  const root = (yield* firstChildren(xml, 0, new Set(["worksheet"]))).get(
    "worksheet",
  );
  if (!root) return null;
  const colon = root.tag.indexOf(":worksheet");
  // A colon further on belongs to an attribute.
  const prefix = colon > 0 && !/\s/.test(root.tag.slice(0, colon));
  return {
    prefix: prefix ? root.tag.slice(1, colon + 1) : "",
    end: root.start + root.tag.length,
  };
}

/** Rewrite one worksheet's XML. Returns null when it is not a worksheet. */
export function rewriteWorksheetXml(
  xml: string,
  setup: XlsxPageSetup,
): string | null {
  return atOnce(worksheetRewrite(xml, setup));
}

/** {@link rewriteWorksheetXml}, a step at a time. */
function* worksheetRewrite(
  xml: string,
  setup: XlsxPageSetup,
): Generator<void, string | null> {
  const root = yield* rootOf(xml);
  if (!root) return null;
  const p = root.prefix;
  const children = yield* firstChildren(
    xml,
    root.end,
    new Set(["sheetPr", "pageSetup", ...AFTER_PAGE_SETUP]),
  );

  // <pageSetup>: orientation and/or the fit counts.
  const attrs: Array<[string, string]> = [];
  if (setup.orientation) attrs.push(["orientation", setup.orientation]);
  if (setup.fitColumnsToWidth)
    attrs.push(["fitToWidth", "1"], ["fitToHeight", "0"]);
  // Text to put at an offset, in place of what is there up to `end`. In document
  // order for two at one offset: sheetPr goes in front of pageSetup.
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const found = children.get("pageSetup");
  if (found) {
    let tag = found.tag;
    for (const [name, value] of attrs) tag = withAttribute(tag, name, value);
    edits.push({
      start: found.start,
      end: found.start + found.tag.length,
      text: tag,
    });
  } else {
    // paperSize first: a pageSetup with none means Letter (OOXML's default,
    // ECMA-376 18.3.1.63), while a sheet with NO pageSetup printed on A4 in
    // the production image (LibreOffice's default there). Measured
    // 2026-11-07: without this, adding orientation turned A4 pages into
    // Letter ones. "9" is A4, the paper the sheet had.
    const tag = `<${p}pageSetup ${[[`paperSize`, A4_PAPER_SIZE], ...attrs].map(([n, v]) => `${n}="${v}"`).join(" ")}/>`;
    const follows = AFTER_PAGE_SETUP.flatMap(
      (name) => children.get(name)?.start ?? [],
    );
    const at =
      follows.length > 0
        ? Math.min(...follows)
        : xml.lastIndexOf(`</${p}worksheet>`);
    if (at < 0) return null;
    edits.push({ start: at, end: at, text: tag });
  }

  // <sheetPr><pageSetUpPr fitToPage="1"/>: without it, the counts are ignored.
  if (setup.fitColumnsToWidth) {
    const fit = `<${p}pageSetUpPr fitToPage="1"/>`;
    const pr = children.get("sheetPr");
    const inside = pr ? pr.start + pr.tag.length : root.end;
    if (!pr) {
      const text = `<${p}sheetPr>${fit}</${p}sheetPr>`;
      edits.unshift({ start: inside, end: inside, text });
    } else if (pr.tag.endsWith("/>")) {
      const text = `${pr.tag.slice(0, -2).trimEnd()}>${fit}</${p}sheetPr>`;
      edits.push({ start: pr.start, end: inside, text });
    } else {
      const close = xml.indexOf(`</${p}sheetPr>`, inside);
      if (close < 0) return null;
      const old = (yield* firstChildren(
        xml.slice(inside, close),
        0,
        new Set(["pageSetUpPr"]),
      )).get("pageSetUpPr");
      edits.push(
        old
          ? {
              start: inside + old.start,
              end: inside + old.start + old.tag.length,
              text: withAttribute(old.tag, "fitToPage", "1"),
            }
          : // pageSetUpPr is CT_SheetPr's LAST child, so it goes at the end.
            { start: close, end: close, text: fit },
      );
    }
  }
  let out = "";
  let from = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    out += xml.slice(from, edit.start) + edit.text;
    from = edit.end;
  }
  return out + xml.slice(from);
}

export type XlsxPageSetupResult =
  { ok: true; bytes: Uint8Array; sheets: number } | { ok: false; why: string };

/** Apply the page setup to every worksheet of an .xlsx package. */
export async function applyXlsxPageSetup(
  input: Uint8Array,
  setup: XlsxPageSetup,
): Promise<XlsxPageSetupResult> {
  const bounded = openBoundedZip(input);
  if (!bounded.ok) return { ok: false, why: bounded.refusal.why };
  const sheets = bounded.zip.names.filter((name) => WORKSHEET.test(name));
  if (!bounded.zip.has("xl/workbook.xml") || sheets.length === 0)
    return { ok: false, why: "not an .xlsx workbook" };
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(input);
  } catch {
    return { ok: false, why: "unreadable package" };
  }
  const decoder = new TextDecoder("utf-8");
  for (const name of sheets) {
    let raw: Uint8Array | null;
    try {
      raw = bounded.zip.read(name);
    } catch {
      return { ok: false, why: `${name} could not be read` };
    }
    if (!raw) return { ok: false, why: `${name} is missing` };
    const next = await inTurns(worksheetRewrite(decoder.decode(raw), setup));
    if (next === null) return { ok: false, why: `${name} is not a worksheet` };
    zip.file(name, next);
  }
  const bytes = await zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
  });
  return { ok: true, bytes, sheets: sheets.length };
}
