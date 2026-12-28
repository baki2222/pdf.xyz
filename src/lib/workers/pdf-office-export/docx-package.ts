/**
 * Write a {@link DocxDocument} as a .docx: the body's paragraphs and
 * pictures in order, a page break between PDF pages that put anything in
 * the document, each picture's file once however often it is shown, and a
 * section whose page is the one `./docx-layout` chose (`docxPageOf`).
 *
 * ── WHAT A PICTURE IS IN THE FILE ───────────────────────────────────────────
 *
 * A paragraph of its own holding one INLINE picture (`wp:inline`), at its
 * extent (`wp:extent`, EMU), showing its media part (`a:blip`), with the part
 * of the media the page cuts away cut here too (`a:srcRect`) and a turn or a
 * flip on its shape (`a:xfrm`). Inline, not anchored: an inline picture flows
 * with the text it was placed among, which is the order this export
 * promises; an anchored one sits at a position on a Word page, and Word's
 * pages are not the PDF's. A plain JPEG the page reader copied byte for byte
 * goes in as that JPEG; anything else is the PNG it wrote.
 *
 * ── WHAT A WORD IS IN THE FILE (since 2026-11-15) ───────────────────────────
 *
 * Each paragraph is written as runs (`w:r`), one per stretch of words in one
 * formatting (`./docx-run-style`, coalesced by `./docx-layout`), each run's
 * `w:rPr` in the schema's order: `w:rFonts` when the word has a typeface,
 * `w:b` and `w:bCs` when bold, `w:i` and `w:iCs` when italic, `w:color`,
 * then `w:sz` and `w:szCs`. The complex-script twins are ALWAYS written
 * beside the plain ones, so Bengali and Arabic text gets the weight and the
 * size too (Word reads the `Cs` property for those scripts). A word with no
 * style has no `w:rPr` at all: Word's default. A tabbed row's cells — since
 * #28 slice 2 only a lone wide-gapped line or a table kept as tabs — are
 * separated by a tab in a run of its own. No styles part: Word supplies its
 * built-in defaults for a package without one.
 *
 * WHERE A PARAGRAPH STANDS (since 2026-12-26; until then a paragraph of the
 * text had no `w:pPr` at all, and the page an inch of margin). A placed block
 * carries what `./docx-placement` measured: `w:tabs`, `w:spacing`, `w:ind` and
 * `w:jc`, in that order (CT_PPr), and the section the PDF's own margins. A
 * list item's marker is followed by its one space, as before, that space a
 * run of its own with `w:spacing` to make it as wide as the PDF's gap. White
 * at the top of a later page is an empty paragraph of that height, because
 * Word drops a space above the first paragraph after a page break (read from
 * Word 16 that day). A block without a placement is written as it was.
 *
 * THE TYPEFACE (#28 slice 4, since 2026-11-15; until then no run had a
 * `w:rFonts` and every word opened in Word's default font). `w:rFonts`
 * carries ONE Office family (`./typeface`: a family Windows or Office ships,
 * or Arial, Times New Roman or Courier New by the PDF font's kind) in
 * `w:ascii`, `w:hAnsi` and `w:cs`, in that order. Which of them Word reads goes
 * by the letter: Russian and Greek from `w:hAnsi`, a run from the right from
 * `w:cs` (seen in Word 16 on 2026-12-27, no `w:hint` was needed). A Chinese,
 * Japanese or Korean word whose family is known has it in `w:eastAsia` as
 * well, before `w:cs`, for Word reads those letters from nowhere else. Never
 * a `w:hint` or a theme font. Only the NAME: no font is embedded, there is no
 * font table part (`word/fontTable.xml`) and no `word/fonts/` part. A word
 * with a letter its family lacks, a symbol or dingbat word, and an OCR layer's
 * words carry no `w:rFonts` (`./docx-run-style`), so Word chooses their
 * font; a hand-built page's paragraph style (`whole`, below) has none.
 *
 * ── WHAT A TABLE IS IN THE FILE (since #28 slice 2, 2026-11-15) ─────────────
 *
 * A table whose lines the PDF draws has the PDF's own (`drawnTableXml`, since
 * 2026-12-27). What follows is the other kind, read from its words alone.
 *
 * A `w:tbl`: `w:tblPr` in `CT_TblPr` order — its width (`w:tblW`, twips, the
 * sum of its columns), its place (`w:tblInd`, since 2026-12-23), thin light-grey single borders on every side and
 * between every cell (sz 4, BFBFBF: the PDF's own rules and shading are not
 * read, so these are added, never matched), a fixed layout, and since
 * 2026-12-23 the white on each side of a cell's text (`w:tblCellMar`; Word
 * gives a package without styles half a point) — then
 * `w:tblGrid` and one `w:tr` per row. Each `w:tc` has its width (`w:tcW`)
 * and ONE paragraph: the slot's cells, each as its runs, separated by a tab
 * run; an empty slot has no run at all, and is never `<w:p/>`
 * (both flat readers once swallowed that form). Since 2026-12-23 every one of
 * them says its own spacing (none before or after, single lines: without it
 * Word's own default line is taller than the text) and a cell of a
 * right-aligned column `w:jc` right (`./docx-table-columns`). After a table
 * comes an empty paragraph when the next block is another table or the
 * section (Word needs a paragraph there); a table that ends a page is
 * followed by the paragraph the next page starts with.
 *
 * ── THE PARAGRAPHS NOBODY READS ─────────────────────────────────────────────
 *
 * A page after the first starts with an empty paragraph that has
 * `w:pageBreakBefore`: its white when it starts lower than the others, else
 * one point ({@link WORD_PAGE_BREAK}). Until 2026-12-26 the break
 * (`w:br`) was a paragraph of its own at the FOOT of the page before. On a
 * page full to the foot that paragraph did not fit, went onto the next page and
 * left it blank: a line tall until 2026-12-23, and one point tall it still did
 * (a full page of a two-page contract came out as three). The property is not on the
 * page's first line of text, because Word copies it to the next paragraph when
 * somebody presses Enter there. The empty paragraph after the document's last
 * table is one point tall too ({@link TABLE_END}).
 */
import JSZip from "jszip";
import { xmlEscape } from "../ooxml/sheet-cells";
import type {
  DocxDocument,
  DocxPictureBlock,
  DocxStyledRun,
  DocxTableBlock,
  DocxTextBlock,
} from "./docx-layout";
import type { DocxRunStyle } from "./docx-run-style";
import { marginsOf } from "./docx-layout";
import {
  alignIn,
  runsBySide,
  startsAtRight,
  type Align,
  type PageReading,
} from "./docx-direction";
import type { DocxPlacement } from "./docx-placement";
import type { CellSide } from "../pdf-text/ruled";
import { sidesOf, type DrawnCell, type DrawnTable } from "./docx-drawn-table";
import { BORDER_EIGHTHS_RANGE } from "./docx-structure";
import { CELL_MARGIN_PT } from "./docx-table-columns";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const WP =
  "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const CT = "http://schemas.openxmlformats.org/package/2006/content-types";
const XML_DECL = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;

/** An empty paragraph `height` twips tall; `newPage`: it starts a page. */
const emptyParagraph = (height: number, newPage = false) =>
  `<w:p><w:pPr>${newPage ? "<w:pageBreakBefore/>" : ""}<w:spacing w:before="0" w:after="0" w:line="${height}" w:lineRule="exact"/></w:pPr></w:p>`;
/** One point: the height of a paragraph nobody reads (module docblock). */
const TINY = 20;
/** What a page after the first starts with, unless it starts with white. */
export const WORD_PAGE_BREAK = emptyParagraph(TINY, true);
const EMU_PER_POINT = 12_700;
const TWIPS_PER_POINT = 20;

/** A plain colour behind a run, a paragraph or a cell. */
const shadeXml = (color: string | undefined) =>
  color ? `<w:shd w:val="clear" w:color="auto" w:fill="${color}"/>` : "";

/** `w:rPr` for a style, children in `CT_RPr` order; "" for Word's default. */
function runProperties(
  { style, fromRight, language }: DocxStyledRun,
  wider = 0,
): string {
  // `w:rtl` and `w:lang` are the last of them (CT_RPr).
  const side =
    (fromRight ? "<w:rtl/>" : "") +
    (language ? `<w:lang w:bidi="${language}"/>` : "");
  if (!style) {
    const props = (wider ? `<w:spacing w:val="${wider}"/>` : "") + side;
    return props ? `<w:rPr>${props}</w:rPr>` : "";
  }
  // `w:rFonts` first (CT_RPr: rStyle, rFonts, b, …), its attributes in
  // CT_Fonts order (hint, ascii, hAnsi, eastAsia, cs): never a hint or a
  // theme font (module docblock).
  const face = style.typeface ? xmlEscape(style.typeface) : null;
  const east = style.eastAsia
    ? ` w:eastAsia="${xmlEscape(style.eastAsia)}"`
    : "";
  const props =
    (face
      ? `<w:rFonts w:ascii="${face}" w:hAnsi="${face}"${east} w:cs="${face}"/>`
      : east && `<w:rFonts${east}/>`) +
    (style.bold ? "<w:b/><w:bCs/>" : "") +
    (style.italic ? "<w:i/><w:iCs/>" : "") +
    (style.color ? `<w:color w:val="${style.color}"/>` : "") +
    (wider ? `<w:spacing w:val="${wider}"/>` : "") +
    (style.halfPoints !== undefined
      ? `<w:sz w:val="${style.halfPoints}"/><w:szCs w:val="${style.halfPoints}"/>`
      : "") +
    shadeXml(style.ground) +
    side;
  return props ? `<w:rPr>${props}</w:rPr>` : "";
}

/** One run. The shared escape also drops what XML 1.0 cannot carry. */
const runXml = (run: DocxStyledRun, wider = 0) =>
  `<w:r>${runProperties(run, wider)}<w:t xml:space="preserve">${xmlEscape(run.text)}</w:t></w:r>`;

/**
 * A paragraph's place (`./docx-placement`) as `w:pPr`, children in `CT_PPr`
 * order (shd, tabs, bidi, spacing, ind, jc); "" for a paragraph without one.
 */
function paragraphProperties(
  place: DocxPlacement | undefined,
  fromRight = false,
  ground?: string,
): string {
  const shade = shadeXml(ground);
  const bidi = fromRight ? BIDI : "";
  if (!place) return shade + bidi && `<w:pPr>${shade}${bidi}</w:pPr>`;
  const { left, right, firstLine, tabs, align } = place;
  const stops = tabs?.length
    ? `<w:tabs>${tabs
        .map((t) => `<w:tab w:val="${t.kind}" w:pos="${t.pos}"/>`)
        .join("")}</w:tabs>`
    : "";
  const ind =
    (left ? ` w:left="${left}"` : "") +
    (right ? ` w:right="${right}"` : "") +
    (firstLine
      ? firstLine > 0
        ? ` w:firstLine="${firstLine}"`
        : ` w:hanging="${-firstLine}"`
      : "");
  return `<w:pPr>${shade}${stops}${bidi}<w:spacing w:before="${place.before}" w:after="${place.after}" w:line="${place.line}" w:lineRule="${place.lineRule}"/>${ind ? `<w:ind${ind}/>` : ""}${align ? `<w:jc w:val="${align}"/>` : ""}</w:pPr>`;
}

/**
 * A list item's runs, the space after its marker `gap` twips wider: that
 * space is a run of its own, and the text is the same.
 */
function listItemRuns(runs: readonly DocxStyledRun[], gap: number): string {
  let found = false;
  return runs
    .map((run) => {
      const at = found ? -1 : run.text.search(/\s/);
      if (at < 0) return runXml(run);
      found = true;
      const part = (text: string, wider = 0) =>
        text ? runXml({ ...run, text }, wider) : "";
      return (
        part(run.text.slice(0, at)) +
        part(run.text.slice(at, at + 1), gap) +
        part(run.text.slice(at + 1))
      );
    })
    .join("");
}

/** One paragraph: a prose cell, or a table row whose cells are tab-separated. */
function textParagraph(block: DocxTextBlock): string {
  // Without poppler's words (a page built by hand) a cell is one run, in
  // the paragraph's own bold or italics (`paragraphStyle`), if any.
  const whole: DocxRunStyle | null =
    block.bold || block.italic
      ? {
          ...(block.bold ? { bold: true as const } : {}),
          ...(block.italic ? { italic: true as const } : {}),
        }
      : null;
  const { reading } = block;
  const fromRight =
    block.fromRight ??
    (reading !== undefined && startsAtRight(block.cells.join(" "), reading));
  const cells = block.cells.map((cell, c) => {
    const runs = block.runs?.[c] ?? [{ text: cell, style: whole }];
    return reading ? runsBySide(runs, fromRight, reading) : runs;
  });
  return `<w:p>${paragraphProperties(block.placement, fromRight, block.shade)}${cells
    .map((runs, c) =>
      c === 0 && block.placement?.markerGap
        ? listItemRuns(runs, block.placement.markerGap)
        : runs.map((run) => runXml(run)).join(""),
    )
    .join(TAB_RUN)}</w:p>`;
}

const TAB_RUN = "<w:r><w:tab/></w:r>";
/** The paragraph a table needs after it before another table. */
export const TABLE_SEPARATOR = "<w:p></w:p>";
/** The one the document's last table needs before the section. */
export const TABLE_END = emptyParagraph(TINY);
/** The paragraph starts at the right (`./docx-direction`). */
const BIDI = "<w:bidi/>";
const CELL_SPACING = `<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>`;
/** A cell's paragraph properties: bidi, spacing, jc (CT_PPr). */
const cellProperties = (bidi: string, right: boolean) =>
  `<w:pPr>${bidi}${CELL_SPACING}${right ? `<w:jc w:val="right"/>` : ""}</w:pPr>`;
const CELL_MARGIN_TWIPS = Math.round(CELL_MARGIN_PT * TWIPS_PER_POINT);
const BORDER_SIDES = [
  "top",
  "left",
  "bottom",
  "right",
  "insideH",
  "insideV",
] as const;
const TABLE_BORDERS = `<w:tblBorders>${BORDER_SIDES.map(
  (side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`,
).join("")}</w:tblBorders>`;

/**
 * Where the table starts: its first text on the page margin, in line with the
 * paragraphs around it, or as far in from it as the PDF has it. Without it Word 16 put a table with its own cell
 * margins 5.4 points further right (read through COM, 2026-12-23).
 */
const tableIndent = (twips = 0) => `<w:tblInd w:w="${twips}" w:type="dxa"/>`;

/** The first column is the rightmost. */
const tableSide = ({ reading }: DocxTableBlock) =>
  reading?.fromRight ? "<w:bidiVisual/>" : "";

/** One line of a table as `w:sz` has it, eighths of a point, and its colour. */
function sideXml(name: string, side: CellSide | null): string {
  if (!side) return `<w:${name} w:val="nil"/>`;
  const [least, most] = BORDER_EIGHTHS_RANGE;
  const eighths = Math.min(most, Math.max(least, Math.round(side.width * 8)));
  return `<w:${name} w:val="single" w:sz="${eighths}" w:space="0" w:color="${side.color}"/>`;
}

const textOf = (runs: readonly DocxStyledRun[]) =>
  runs.map((run) => run.text).join("");

/** What a paragraph in a table, with this text, says of its side. */
function sideOf(
  text: string,
  reading: PageReading | undefined,
): {
  bidi: string;
  align: (to: Align | undefined) => Align | undefined;
  runs: (runs: readonly DocxStyledRun[]) => readonly DocxStyledRun[];
} {
  if (!reading) return { bidi: "", align: (to) => to, runs: (runs) => runs };
  const fromRight = startsAtRight(text, reading);
  return {
    runs: (runs) => runsBySide(runs, fromRight, reading),
    bidi: fromRight ? BIDI : "",
    align: (to) => alignIn(to, reading.fromRight, fromRight),
  };
}

/** A cell's paragraphs: a line feed ends one, a tab is Word's own. */
function cellParagraphs(
  runs: readonly DocxStyledRun[],
  { align, paragraphs: set, halfPoints }: DrawnCell,
  reading: PageReading | undefined,
): string {
  const paragraphs: DocxStyledRun[][] = [[]];
  for (const run of runs)
    for (const text of run.text.split(/([\n\t])/)) {
      if (text === "\n") paragraphs.push([]);
      else if (text !== "")
        paragraphs[paragraphs.length - 1]!.push({ ...run, text });
    }
  const mark = halfPoints
    ? `<w:rPr><w:sz w:val="${halfPoints}"/><w:szCs w:val="${halfPoints}"/></w:rPr>`
    : "";
  return paragraphs
    .map((p, k) => {
      const side = sideOf(textOf(p), reading);
      const own = set?.[k];
      const spacing = own
        ? `<w:spacing w:before="${own.before}" w:after="0" w:line="${own.line}" w:lineRule="auto"/>`
        : CELL_SPACING;
      const to = side.align(align ?? (own?.both ? "both" : undefined));
      const jc = to ? `<w:jc w:val="${to}"/>` : "";
      const xml = side
        .runs(p)
        .map((run) => (run.text === "\t" ? TAB_RUN : runXml(run)))
        .join("");
      return `<w:p><w:pPr>${side.bidi}${spacing}${jc}${mark}</w:pPr>${xml}</w:p>`;
    })
    .join("");
}

/**
 * A table with the PDF's own grid (`./docx-drawn-table`). The line that most
 * sides have is the table's, and a cell names only a side that differs: a
 * page of Word's own borders costs a third of what it did with every side
 * written out.
 */
function drawnTableXml(block: DocxTableBlock, drawn: DrawnTable): string {
  const { columns } = block;
  const counts = new Map<string, number>();
  for (const cell of drawn.cells.flat())
    for (const side of sidesOf(cell)) {
      const xml = sideXml("_", side);
      counts.set(xml, (counts.get(xml) ?? 0) + 1);
    }
  let common: string | null = null;
  for (const [xml, n] of counts)
    if (common === null || n > counts.get(common)!) common = xml;
  const own = ({ sides }: DrawnCell) => {
    if (!sides) return "";
    const xml = (["top", "left", "bottom", "right"] as const)
      .filter((name) => sideXml("_", sides[name]) !== common)
      .map((name) => sideXml(name, sides[name]))
      .join("");
    return xml && `<w:tcBorders>${xml}</w:tcBorders>`;
  };
  const borders =
    common === null
      ? TABLE_BORDERS
      : `<w:tblBorders>${BORDER_SIDES.map((side) =>
          common.replace("<w:_", `<w:${side}`),
        ).join("")}</w:tblBorders>`;
  const rows = drawn.cells
    .map((cells, r) => {
      const { slots } = block.rows[r]!;
      const xml = cells.map((cell) => {
        let width = 0;
        for (let k = cell.col; k < cell.col + cell.cols; k++)
          width += columns[k]!;
        const span = cell.cols > 1 ? `<w:gridSpan w:val="${cell.cols}"/>` : "";
        const merge =
          cell.merge === "start"
            ? `<w:vMerge w:val="restart"/>`
            : cell.merge
              ? "<w:vMerge/>"
              : "";
        const vertical = cell.vertical
          ? `<w:vAlign w:val="${cell.vertical}"/>`
          : "";
        const turned = cell.turned
          ? `<w:textDirection w:val="${cell.turned}"/>`
          : "";
        const shade = shadeXml(cell.fill);
        const runs = cell.merge === "on" ? [] : (slots[cell.col]?.flat() ?? []);
        return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${span}${merge}${own(cell)}${shade}${turned}${vertical}</w:tcPr>${cellParagraphs(runs, cell, block.reading)}</w:tc>`;
      });
      return `<w:tr><w:trPr><w:trHeight w:val="${drawn.heights[r]}" w:hRule="atLeast"/></w:trPr>${xml.join("")}</w:tr>`;
    })
    .join("");
  const total = columns.reduce((s, w) => s + w, 0);
  const margin = (side: string, twips: number) =>
    `<w:${side} w:w="${twips}" w:type="dxa"/>`;
  const beside = block.cellMargin ?? CELL_MARGIN_TWIPS;
  const margins = `<w:tblCellMar>${margin("top", drawn.marginTop)}${margin("left", beside)}${margin("right", beside)}</w:tblCellMar>`;
  const grid = columns.map((w) => `<w:gridCol w:w="${w}"/>`).join("");
  return `<w:tbl><w:tblPr>${tableSide(block)}<w:tblW w:w="${total}" w:type="dxa"/>${tableIndent(block.indent)}${borders}<w:tblLayout w:type="fixed"/>${margins}</w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rows}</w:tbl>`;
}

/** One Word table (#28 slice 2); the module docblock says what it holds. */
function tableXml(block: DocxTableBlock): string {
  if (block.drawn) return drawnTableXml(block, block.drawn);
  let width = 0;
  for (const w of block.columns) width += w;
  const grid = block.columns.map((w) => `<w:gridCol w:w="${w}"/>`).join("");
  const rows = block.rows
    .map(
      (row) =>
        `<w:tr>${row.slots
          .map((slot, k) => {
            const text = (slot ?? []).map(textOf).join(" ");
            const side = sideOf(text, block.reading);
            const right = side.align(row.right?.[k] ? "right" : undefined);
            const cells = slot?.map(side.runs);
            const body = cells
              ? cells
                  .map((runs) =>
                    // A real cell always has a run, so it is never read as
                    // an empty slot — even when its text is empty.
                    (runs.length ? runs : [{ text: "", style: null }])
                      .map((run) => runXml(run))
                      .join(""),
                  )
                  .join(TAB_RUN)
              : "";
            return `<w:tc><w:tcPr><w:tcW w:w="${block.columns[k]}" w:type="dxa"/>${shadeXml(row.fills?.[k])}</w:tcPr><w:p>${cellProperties(side.bidi, right === "right")}${body}</w:p></w:tc>`;
          })
          .join("")}</w:tr>`,
    )
    .join("");
  const margin = block.cellMargin ?? CELL_MARGIN_TWIPS;
  const margins = `<w:tblCellMar><w:left w:w="${margin}" w:type="dxa"/><w:right w:w="${margin}" w:type="dxa"/></w:tblCellMar>`;
  return `<w:tbl><w:tblPr>${tableSide(block)}<w:tblW w:w="${width}" w:type="dxa"/>${tableIndent(block.indent)}${TABLE_BORDERS}<w:tblLayout w:type="fixed"/>${margins}</w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rows}</w:tbl>`;
}

const emu = (pt: number) => Math.max(1, Math.round(pt * EMU_PER_POINT));
/** A crop fraction in `a:srcRect`'s units: thousandths of a percent. */
const pct = (f: number) => Math.round(Math.min(1, Math.max(0, f)) * 100_000);

function pictureParagraph(
  pic: DocxPictureBlock,
  id: number,
  rel: string,
): string {
  const cx = emu(pic.width);
  const cy = emu(pic.height);
  const crop = pic.crop
    ? `<a:srcRect l="${pct(pic.crop.left)}" t="${pct(pic.crop.top)}" r="${pct(pic.crop.right)}" b="${pct(pic.crop.bottom)}"/>`
    : "";
  const xfrm = [
    pic.rotation ? ` rot="${Math.round(pic.rotation * 60_000)}"` : "",
    pic.flipH ? ` flipH="1"` : "",
    pic.flipV ? ` flipV="1"` : "",
  ].join("");
  const name = `Picture ${id}`;
  return (
    `<w:p>${paragraphProperties(pic.placement)}<w:r><w:drawing>` +
    `<wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="${cx}" cy="${cy}"/>` +
    `<wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:docPr id="${id}" name="${name}"/>` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic><a:graphicData uri="${PIC}"><pic:pic>` +
    `<pic:nvPicPr><pic:cNvPr id="${id}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${rel}"/>${crop}<a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm${xfrm}><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    `</pic:pic></a:graphicData></a:graphic></wp:inline>` +
    `</w:drawing></w:r></w:p>`
  );
}

/**
 * The most bytes one picture adds to the file BESIDES its media: its
 * paragraph and drawing (stored, not compressed), its relationship, its
 * media part's zip entries, and the page break a page with only that
 * picture brings. Measured 2026-10-17 on this writer at 1,122 bytes a
 * picture, cropped, each on a page of its own, 600 of them; a turn or a
 * flip adds tens of bytes, and four-digit ids a few more. PDF to Word's page
 * reader charges it per picture against the size budget, so the budget
 * bounds the FILE: `docx-pictures.test.ts` measures the real writer against
 * it, from both sides.
 */
export const DOCX_PICTURE_OVERHEAD_BYTES = 1_536;

/** What the writer put in the file, for the engine's check before delivery. */
export interface DocxPlan {
  pictures: number;
  mediaParts: number;
  pageBreaks: number;
}

/** The .docx for `doc`, and what it holds. */
export async function docxPackage(
  doc: DocxDocument,
): Promise<{ bytes: Uint8Array; plan: DocxPlan }> {
  const media = new Map<
    string,
    { part: string; rel: string; bytes: Uint8Array }
  >();
  let pictures = 0;
  const written = doc.pages.filter((blocks) => blocks.length > 0);
  const pageXml = written.map((blocks, n) => {
    const breaks = n > 0 && blocks[0]!.kind !== "space" ? WORD_PAGE_BREAK : "";
    const body = blocks
      .map((block, b) => {
        if (block.kind === "text") return textParagraph(block);
        if (block.kind === "space")
          return emptyParagraph(block.height, n > 0 && b === 0);
        if (block.kind === "table") {
          // Word needs a paragraph between a table and the next table, and
          // between a table and the section; the next page starts with one.
          const next = blocks[b + 1];
          const last = n === written.length - 1;
          return (
            tableXml(block) +
            (next?.kind === "table"
              ? TABLE_SEPARATOR
              : !next && last
                ? TABLE_END
                : "")
          );
        }
        let part = media.get(block.media.key);
        if (!part) {
          const n = media.size + 1;
          part = {
            part: `media/image${n}.${block.media.ext}`,
            rel: `rIdImage${n}`,
            bytes: block.media.bytes,
          };
          media.set(block.media.key, part);
        }
        pictures += 1;
        return pictureParagraph(block, pictures, part.rel);
      })
      .join("");
    return breaks + body;
  });
  const twips = (pt: number) => Math.round(pt * TWIPS_PER_POINT);
  const { page } = doc;
  const m = marginsOf(page);
  const [top, right, bottom, left] = [m.top, m.right, m.bottom, m.left].map(
    twips,
  );
  const sect =
    `<w:sectPr><w:pgSz w:w="${twips(page.width)}" w:h="${twips(page.height)}"` +
    `${page.width > page.height ? ` w:orient="landscape"` : ""}/>` +
    `<w:pgMar w:top="${top}" w:right="${right}" w:bottom="${bottom}" w:left="${left}" w:header="${Math.round(top! / 2)}" w:footer="${Math.round(bottom! / 2)}" w:gutter="0"/>` +
    `</w:sectPr>`;
  const exts = [
    ...new Set([...media.values()].map((m) => m.part.split(".").pop()!)),
  ];
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `${XML_DECL}<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${exts
      .map(
        (ext) =>
          `<Default Extension="${ext}" ContentType="image/${ext === "jpeg" ? "jpeg" : "png"}"/>`,
      )
      .join(
        "",
      )}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `${XML_DECL}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `${XML_DECL}<Relationships xmlns="${PKG_REL}">${[...media.values()]
      .map(
        (m) =>
          `<Relationship Id="${m.rel}" Type="${R}/image" Target="${m.part}"/>`,
      )
      .join("")}</Relationships>`,
  );
  for (const m of media.values()) zip.file(`word/${m.part}`, m.bytes);
  zip.file(
    "word/document.xml",
    `${XML_DECL}<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}"><w:body>${pageXml.join("")}${sect}</w:body></w:document>`,
  );
  return {
    bytes: new Uint8Array(await zip.generateAsync({ type: "uint8array" })),
    plan: {
      pictures,
      mediaParts: media.size,
      pageBreaks: Math.max(0, pageXml.length - 1),
    },
  };
}
