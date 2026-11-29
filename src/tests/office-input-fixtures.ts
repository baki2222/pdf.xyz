/**
 * Real OpenDocument and RTF files, built here, for the formats Word, Excel and
 * PowerPoint to PDF began taking on 2026-11-04 — one distinctive word in each,
 * so a proof can read that word back out of the PDF LibreOffice makes.
 *
 * Each OpenDocument file is what the spec asks for and what LibreOffice
 * writes: a ZIP whose FIRST entry is `mimetype`, STORED, holding the exact
 * type; then `META-INF/manifest.xml` and `content.xml` (and, for the deck,
 * `styles.xml` with the master page its slide names). The RTF is plain text.
 *
 * Used by the in-image proof (`pnpm worker:office-input-proof`) and the
 * production proof (`pnpm worker:prove-tools`), so the file the CI image
 * converts is the file production is asked to convert.
 */
import JSZip from "jszip";
import type { OfficeInputFixture } from "@/lib/workers/office-conversion/input-proof";

const OFFICE = "urn:oasis:names:tc:opendocument:xmlns:office:1.0";
const TEXT = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";
const TABLE = "urn:oasis:names:tc:opendocument:xmlns:table:1.0";
const DRAW = "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0";
const SVG = "urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0";
const STYLE = "urn:oasis:names:tc:opendocument:xmlns:style:1.0";
const FO = "urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0";
const PRESENTATION = "urn:oasis:names:tc:opendocument:xmlns:presentation:1.0";
const MANIFEST = "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0";
const DECL = `<?xml version="1.0" encoding="UTF-8"?>`;

const ODF_TYPES = {
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
} as const;

/** An OpenDocument package: `mimetype` stored first, the parts after it. */
async function odfPackage(
  kind: keyof typeof ODF_TYPES,
  parts: Record<string, string>,
): Promise<Uint8Array> {
  const type = ODF_TYPES[kind];
  const zip = new JSZip();
  zip.file("mimetype", type, { compression: "STORE" });
  const entries = Object.keys(parts)
    .map(
      (path) =>
        `<manifest:file-entry manifest:full-path="${path}" manifest:media-type="text/xml"/>`,
    )
    .join("");
  zip.file(
    "META-INF/manifest.xml",
    `${DECL}<manifest:manifest xmlns:manifest="${MANIFEST}" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:version="1.2" manifest:media-type="${type}"/>${entries}</manifest:manifest>`,
  );
  for (const [path, xml] of Object.entries(parts)) zip.file(path, xml);
  return zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
  });
}

const documentContent = (body: string, extraNs = "") =>
  `${DECL}<office:document-content xmlns:office="${OFFICE}" xmlns:text="${TEXT}"${extraNs} office:version="1.2"><office:body>${body}</office:body></office:document-content>`;

export async function odtWith(word: string): Promise<Uint8Array> {
  return odfPackage("odt", {
    "content.xml": documentContent(
      `<office:text><text:p>OpenDocument text proof: ${word}</text:p></office:text>`,
    ),
  });
}

export async function odsWith(word: string): Promise<Uint8Array> {
  const cell = (text: string) =>
    `<table:table-cell office:value-type="string"><text:p>${text}</text:p></table:table-cell>`;
  return odfPackage("ods", {
    "content.xml": documentContent(
      `<office:spreadsheet><table:table table:name="Proof"><table:table-row>${cell("Region")}${cell(word)}</table:table-row><table:table-row>${cell("North")}${cell("1200")}</table:table-row></table:table></office:spreadsheet>`,
      ` xmlns:table="${TABLE}"`,
    ),
  });
}

export async function odpWith(word: string): Promise<Uint8Array> {
  return odfPackage("odp", {
    "styles.xml": `${DECL}<office:document-styles xmlns:office="${OFFICE}" xmlns:style="${STYLE}" xmlns:fo="${FO}" office:version="1.2"><office:automatic-styles><style:page-layout style:name="PM1"><style:page-layout-properties fo:page-width="28cm" fo:page-height="15.75cm" style:print-orientation="landscape"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="PM1"/></office:master-styles></office:document-styles>`,
    "content.xml": documentContent(
      `<office:presentation><draw:page draw:name="Slide1" draw:master-page-name="Default"><draw:frame svg:x="2cm" svg:y="2cm" svg:width="24cm" svg:height="4cm"><draw:text-box><text:p>OpenDocument slide proof: ${word}</text:p></draw:text-box></draw:frame></draw:page></office:presentation>`,
      ` xmlns:draw="${DRAW}" xmlns:svg="${SVG}" xmlns:presentation="${PRESENTATION}"`,
    ),
  });
}

export function rtfWith(word: string): Uint8Array {
  return new TextEncoder().encode(
    `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Times New Roman;}}\\f0\\fs24 Rich Text proof: ${word}\\par}`,
  );
}

/** One fixture per new format, in the order the tools list them. */
export const OFFICE_INPUT_FIXTURES: readonly OfficeInputFixture[] = [
  {
    kind: "odt",
    tool: "word-to-pdf",
    name: "letter.odt",
    type: ODF_TYPES.odt,
    word: "Quillwort",
    build: () => odtWith("Quillwort"),
  },
  {
    kind: "rtf",
    tool: "word-to-pdf",
    name: "memo.rtf",
    type: "application/rtf",
    word: "Marzipane",
    build: async () => rtfWith("Marzipane"),
  },
  {
    kind: "ods",
    tool: "excel-to-pdf",
    name: "budget.ods",
    type: ODF_TYPES.ods,
    word: "Zinnober",
    build: () => odsWith("Zinnober"),
  },
  {
    kind: "odp",
    tool: "powerpoint-to-pdf",
    name: "deck.odp",
    type: ODF_TYPES.odp,
    word: "Narwhalia",
    build: () => odpWith("Narwhalia"),
  },
];

/**
 * Audit wave 2 excel-to-pdf#1 (2026-11-28): the wide sheet of
 * `sheet-layout-proof.ts` (`WIDE_SHEET`: numbers in every cell but the last
 * of each row, which holds `QQ<row>`) as a .csv and as an .ods, so the
 * container proof can run Orientation and fit on both formats through the
 * image's LibreOffice and judge each PDF with `sheetLayoutProofVerdict`.
 */
function wideCells(cols: number, rows: number): string[][] {
  return Array.from({ length: rows }, (_, i) => {
    const r = i + 1;
    return [
      ...Array.from(
        { length: cols - 1 },
        (_, c) => `${(r * 31 + c * 7) % 997}`,
      ),
      `QQ${r}`,
    ];
  });
}

export function wideSheetCsv(cols = 40, rows = 400): Uint8Array {
  return new TextEncoder().encode(
    wideCells(cols, rows)
      .map((row) => row.join(","))
      .join("\n") + "\n",
  );
}

export async function wideSheetOds(cols = 40, rows = 400): Promise<Uint8Array> {
  const cell = (v: string) =>
    v.startsWith("QQ")
      ? `<table:table-cell office:value-type="string"><text:p>${v}</text:p></table:table-cell>`
      : `<table:table-cell office:value-type="float" office:value="${v}"><text:p>${v}</text:p></table:table-cell>`;
  const body = wideCells(cols, rows)
    .map(
      (row) => `<table:table-row>${row.map(cell).join("")}</table:table-row>`,
    )
    .join("");
  return odfPackage("ods", {
    "content.xml": documentContent(
      `<office:spreadsheet><table:table table:name="Wide">${body}</table:table></office:spreadsheet>`,
      ` xmlns:table="${TABLE}"`,
    ),
  });
}

/**
 * The words of {@link slideDeckOdp}: three slides, the second marked hidden,
 * the first carrying a speaker note (audit wave 2 powerpoint-to-pdf#2 and
 * #3). Each word is on one slide or note and nowhere else.
 */
export const SLIDE_DECK_WORDS = {
  slides: ["Alpha slide proof", "Hidden slide proof", "Gamma slide proof"],
  hidden: 1,
  note: "Speaker note proof",
} as const;

/**
 * A three-slide OpenDocument deck: slide 2 is hidden (its drawing-page style
 * says `presentation:visibility="hidden"`) and slide 1 has a speaker note.
 * LibreOffice's default PDF export prints slides 1 and 3 only; with
 * ExportHiddenSlides it prints all three, and with ExportNotesPages it adds
 * a notes page per printed slide. The in-image proof converts it to .pptx
 * and .ppt with the image's own LibreOffice, so no binary fixture is
 * checked in.
 */
export async function slideDeckOdp(): Promise<Uint8Array> {
  const w = SLIDE_DECK_WORDS;
  const frame = (text: string) =>
    `<draw:frame svg:x="2cm" svg:y="2cm" svg:width="24cm" svg:height="4cm"><draw:text-box><text:p>${text}</text:p></draw:text-box></draw:frame>`;
  const notes = `<presentation:notes><draw:frame presentation:class="notes" svg:x="2cm" svg:y="14cm" svg:width="17cm" svg:height="8cm"><draw:text-box><text:p>${w.note}</text:p></draw:text-box></draw:frame></presentation:notes>`;
  const pages = w.slides
    .map(
      (text, i) =>
        `<draw:page draw:name="Slide${i + 1}" draw:master-page-name="Default"${i === w.hidden ? ' draw:style-name="dpHidden"' : ""}>${frame(text)}${i === 0 ? notes : ""}</draw:page>`,
    )
    .join("");
  return odfPackage("odp", {
    "styles.xml": `${DECL}<office:document-styles xmlns:office="${OFFICE}" xmlns:style="${STYLE}" xmlns:fo="${FO}" office:version="1.2"><office:automatic-styles><style:page-layout style:name="PM1"><style:page-layout-properties fo:page-width="28cm" fo:page-height="15.75cm" style:print-orientation="landscape"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="PM1"/></office:master-styles></office:document-styles>`,
    "content.xml": `${DECL}<office:document-content xmlns:office="${OFFICE}" xmlns:text="${TEXT}" xmlns:draw="${DRAW}" xmlns:svg="${SVG}" xmlns:style="${STYLE}" xmlns:presentation="${PRESENTATION}" office:version="1.2"><office:automatic-styles><style:style style:name="dpHidden" style:family="drawing-page"><style:drawing-page-properties presentation:visibility="hidden"/></style:style></office:automatic-styles><office:body><office:presentation>${pages}</office:presentation></office:body></office:document-content>`,
  });
}
