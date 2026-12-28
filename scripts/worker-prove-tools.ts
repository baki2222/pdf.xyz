/**
 * `pnpm worker:prove-tools` — submit ONE REAL JOB per worker-backed tool against a
 * live deployment and verify the artifact that comes back.
 *
 * Why this exists: every readiness surface in this codebase is presence-only. A
 * processor's `ready` is derived from a dependency being *wired*
 * (`deps.extract != null`), never from that dependency being able to run — so a
 * dependency that throws on every call still reports `ready: true`. On 2026-08-01
 * that hid five tools that were live and failing 100% of jobs. No unit test, status
 * endpoint, or log line could see it. A real job could.
 *
 * It is a deployment probe, not a unit test: it needs a running web app + worker,
 * so it is deliberately NOT part of `pnpm test`. Run it after every worker deploy.
 *
 *   BASE=https://pdf.xyz pnpm worker:prove-tools            # every tool
 *   BASE=https://pdf.xyz pnpm worker:prove-tools ocr-pdf    # just these
 *   PROOF_ARTIFACT_DIR=out pnpm worker:prove-tools pdf-to-powerpoint
 *                                         # …and keep each download in out/
 *
 * Privacy: it prints status codes, byte counts, and generated filenames only —
 * never a signed URL, token, or password. Every fixture is generated here; no user
 * document is ever read. Inputs and artifacts land in the deployment's own storage
 * under its normal retention policy.
 *
 * Outcomes (TASK-72): PASS — the tool did the thing and the artifact verified.
 * FAIL — evidence of a defect somewhere on the proof's path. UNPROVEN — the
 * deployment's own policy refused to run the job (the free AI allowance or the
 * AI spend ceiling), which is the limiter working, not evidence about the
 * tool. The license for claiming UNPROVEN, and its corpus, live in
 * `src/lib/probes/proof-outcome.ts`; everything unlicensed stays FAIL, because
 * a false alarm costs one investigation while a false "not evidence" is the
 * convenient defect that ships.
 *
 * Each AI proof declares what the browser declares for its file
 * (`@/lib/probes/ai-proof-declaration`), so it is charged what a user's run
 * of that file is charged. Until 2026-10-09 none declared anything, each
 * reserved a whole run, and one connection's free allowance could not cover
 * the five in a day; declared, one run of all five fits in a day on a worker
 * that proves its read cap (`ai-proof-declaration.test.tsx` prices it with
 * the route's own function). On a worker that does not, the route ignores a
 * per-call declaration and they still cannot all fit. This harness never
 * routes around the limiter — a probe that dodges the cost control stops
 * proving what users actually hit. Coverage is
 * spread over runs instead: AI tools are attempted least-recently-proven
 * first, ordered by a per-deployment ledger (`.worker-prove-tools-ledger.json`
 * at the repo root, gitignored, local to the operator's machine) that records
 * when each AI proof last PASSED; every run prints that table. A refused or
 * failed run does not advance a tool's position, so the rotation converges on
 * whatever remains unproven instead of marching past it.
 *
 * Exit codes: 0 = every selected proof passed (and, on a full run, every
 * worker-backed tool has a spec — a new tool must arrive with a proof).
 * 1 = evidence of a defect: a proof FAILED, or a worker tool has no spec.
 * 2 = incomplete, not failing: nothing failed, but at least one selected proof
 * could not be made — refused by the deployment's own policy, or waiting on an
 * artifact from a proof that was itself never made. Red (1) is reserved for
 * evidence so that red keeps meaning defect; a pipeline that stops on any
 * nonzero still stops on 2 — safe by default, an incomplete run never upgrades
 * itself to proven — but 2 means "rerun after the allowance resets", never
 * "page someone". The closing summary prints one line per cause OBSERVED,
 * never one sentence over the union: a proof nobody asked about was refused by
 * nobody.
 *
 * No CI job runs this today (see `.github/workflows/`); it is owner-run against
 * a live deployment, and the codes above are the contract for the day one does.
 */

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { declaredContentTypeFor } from "../src/lib/jobs/mime-by-format";
import { proveDeclaredPdfA } from "@/lib/workers/pdf-archive/pdfa-markers";
import { deflateSync } from "node:zlib";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { drawRasterImage, embedRasterImage } from "@/lib/pdf/raster-image";
import { PDFJS_DOCUMENT_DEFAULTS } from "@/lib/pdf/wasm-assets";
import { linearizationVerdict } from "@/lib/pdf/linearization";
import {
  docxDeploymentVerdict,
  docxProofPdf,
  docxRoundTripVerdict,
  pptxDeploymentVerdict,
  pptxProofPdf,
} from "@/lib/workers/pdf-office-export/deployment-proof";
import { compareFidelity } from "@/lib/workers/pdf-office-export/fidelity";
import {
  readXlsxSheet,
  sheetGridProblems,
} from "@/lib/workers/ooxml/sheet-read";
import {
  INVOICE_FOOTER,
  INVOICE_ROWS,
  invoicePdf,
  invoiceSheetMismatches,
  letterPdf,
} from "@/tests/pdf-office-fixtures";
import { handBuiltPptx, pptxTitleProofVerdict } from "@/tests/pptx-fixture";
import {
  csvProofFile,
  sheetProofVerdict,
  xlsxProofFile,
} from "@/tests/office-sheet-proof-fixtures";
import { OFFICE_INPUT_FIXTURES, odsWith } from "@/tests/office-input-fixtures";
import {
  CSV_CHARSET_CASES,
  CSV_CHOICE_CASES,
  CSV_FILE_NAME_CASES,
} from "@/tests/csv-charset-fixtures";
import {
  fileNameHeaderVerdict,
  fileNameSpecOk,
  type CsvCharsetCase,
  type CsvChoiceCase,
} from "@/lib/workers/office-conversion/input-proof";
import {
  CSV_CHARSET_OPTION,
  CSV_DELIMITER_OPTION,
  type CsvImportChoice,
} from "@/lib/workers/office-conversion/csv-import";
import { drmBook, epub3Book } from "@/tests/epub-fixtures";
import { epub3Verdict, readEpubPdf } from "@/lib/workers/epub/proof";
import { pdfStructureVerdict } from "@/lib/workers/office-conversion/structure-proof";
import {
  WORD_PDF_TYPES,
  WORD_PDF_TYPE_OPTION,
} from "@/lib/workers/office-conversion/word-export";
import {
  expectedDeckStructure,
  expectedWordStructure,
  linkedDeckPptx,
  structuredDocx,
} from "@/tests/office-structure-fixtures";
import { docFixture } from "@/tests/locked-doc";
import { lockedOdfFixtures } from "@/tests/locked-odf";
import {
  officeFontProofDocx,
  officeFontProofVerdict,
} from "@/tests/office-font-fixtures";
import { mixedScanPdf, mixedSidecarVerdict } from "@/tests/ocr-proof-fixtures";
import {
  SCANNED_LINE,
  scannedDocxVerdict,
  scannedTextPdf,
  scanOfFirstPage,
} from "@/tests/word-ocr-proof-fixtures";
import {
  deskewDocxVerdict,
  pptxOcrVerdict,
  redoDocxVerdict,
  uprightDocxVerdict,
} from "@/lib/workers/pdf-office-export/ocr-first-proof";
import {
  redoTextVerdict,
  withStaleOcrLayer,
} from "@/lib/workers/ocr-redo-proof";
import { OCR_REFUSAL_MESSAGES } from "@/lib/workers/ocr-engine-errors";
import {
  checkOwnerPassword,
  readEncryption,
  restrictedLike,
} from "@/lib/workers/ocr-owner-password";
import { openHandler } from "@/lib/pdf/security/document";

import {
  PDF_TO_WORD_RTL_REFUSAL,
  REDO_OCR_LAYER_OUTCOMES,
} from "@/lib/jobs/ocr";
import {
  OCR_LANGUAGE_SAMPLES,
  sampleVerdict,
  samplePageHtml,
} from "@/lib/workers/ocr-languages-proof";
import {
  layoutProofHtml,
  onePageVerdict,
  pageSizeVerdict,
  viewportVerdict,
} from "@/lib/workers/html-render/layout-proof";
import { grayscaleVerdict } from "@/lib/workers/compression/image-colour";
import { noisePhotoPdf } from "@/lib/workers/compression/colour-image-pdf";
import { targetProofVerdict } from "@/lib/workers/compression/target-proof";
import {
  MONO_PROOF_SOURCE_DPI,
  monoFloorVerdict,
  monoScanPdf,
} from "@/lib/workers/compression/mono-proof";
import { DEEP_MONO_MIN_DPI } from "@/lib/pdf/offered-kinds";
import { OFF_PRESET_BYTES } from "@/lib/pdf/size-targets";
import {
  MIN_TARGET_BYTES,
  TARGET_SIZE_PRESETS,
} from "@/lib/pdf/compress-target";
import {
  imageQualityProofPdf,
  imageQualityProofVerdict,
} from "@/lib/workers/compression/image-quality-proof";
import {
  sheetLayoutProofVerdict,
  wideSheetXlsx,
} from "@/lib/workers/office-conversion/sheet-layout-proof";
import {
  FIT_COLUMNS_TO_WIDTH_OPTION,
  ORIENTATION_OPTION,
} from "@/lib/workers/office-conversion/sheet-layout";
import {
  pdfaLevelProofPdf,
  pdfaLevelProofVerdict,
} from "@/lib/workers/pdf-archive/level-proof";
import { PDFA_LEVEL_OPTION } from "@/lib/workers/pdf-archive/levels";
import { stampProofVerdict } from "@/lib/workers/html-render/stamp-proof";
import {
  createRefusalVerdict,
  expectedCreateRefusal,
} from "@/lib/probes/create-refusal-proof";

/**
 * The target-size proofs' photo: 1380 px over 3 in (460 DPI), one page. Its
 * smallest rung (72 DPI, 216 px of noise) is far over the 20 KB floor, so
 * the floor target cannot be met, and far under 500 KB, so that one can.
 */
const TARGET_PROOF_PHOTO = { px: 1380, inches: 3 };
const TARGET_PROOF_MET = TARGET_SIZE_PRESETS.find(
  (p) => p.label === "500 KB",
)!.bytes;
import { readEncryptPermissions } from "@/lib/workers/pdf-security/permission-bits";
import {
  ALL_PERMISSIONS_ALLOWED,
  permissionMismatches,
} from "@/lib/jobs/pdf-permissions";
import {
  reportTablesPdf,
  tablesProofVerdict,
} from "@/tests/table-extract-fixtures";
import {
  numberCellsPdf,
  repeatedHeaderPdf,
  scannedTablePdf,
} from "@/tests/table-proof-fixtures";
import {
  combinedHeaderVerdict,
  defaultsVerdict,
  NO_TABLES_FAILURE,
  ocrCombinedVerdict,
  ocrPerTableVerdict,
  SCAN_WITHOUT_OCR_FAILURE,
} from "@/lib/workers/table-extract/options-proof";
import {
  statementProofPdf,
  statementVerdict,
} from "@/lib/workers/table-extract/statement-proof";
import { svgZipProblem } from "@/lib/workers/pdf-to-svg/image-proof";
import { svgProofPdf, svgProofProblem } from "@/lib/workers/pdf-to-svg/proof";
import {
  PROOF_DRAWING,
  proofDrawingProblems,
  readDrawnPdf,
} from "@/lib/workers/svg-to-pdf/proof";
import {
  MALFORMED_BAG_FAILURE,
  MALFORMED_BAG_OPTIONS,
  ocrSheetPerPageVerdict,
  sheetPerPageVerdict,
} from "@/lib/workers/pdf-office-export/excel-options-proof";
import {
  recoverablyDamagedPdf,
  repairProofVerdict,
  unrecoverablePdf,
} from "@/tests/repair-proof-fixtures";
import type { JobResults } from "@/lib/jobs/results";
import { OFFICE_EXPORT_ERROR_CODES } from "@/lib/jobs/office-export-results";
import {
  AI_PROOF_SPECS,
  TRANSLATE_OCR_PROOF_SPECS,
} from "@/tests/ai-proof-specs";
import {
  browserAiDeclaration,
  browserTranslateOcrDeclaration,
  type AiJobDeclaration,
} from "@/lib/probes/ai-proof-declaration";
import { getAllToolSlugs, getToolBySlug } from "@/lib/tools";
import { printChromeLeaks } from "@/lib/workers/html-render/print-chrome";
import {
  pageShowsText,
  webpageProof404Url,
  webpageProofPage,
} from "@/lib/probes/webpage-proof";
import { spliceStartxrefPastEnd } from "@/tests/damaged-xref";
import { unsupportedEncryptionPdf } from "@/tests/unsupported-encryption";
import {
  UNREADABLE_MESSAGE,
  WRONG_PASSWORD_MESSAGE,
} from "@/lib/workers/pdf-security/engine";
import { webpageFetchMessage } from "@/lib/workers/html-render/engine";
import { capabilityForMode, usesWorkerBackend } from "@/lib/jobs/capabilities";
import { browserStoppedWaitingAt } from "@/lib/jobs/client-wait";
import {
  harnessExitCode,
  judgeExpectedRefusal,
  matchesExpectedFailure,
  orderSpecsForAllowance,
  refusalVerdict,
  specKey,
  unprovenSummaryLines,
  EXIT_DEFECT,
  EXIT_INCOMPLETE,
  type DeploymentProofLedger,
  type ExpectedFailure,
  type ProofOutcome,
  type UnprovenCause,
} from "@/lib/probes/proof-outcome";
import { awaitPdfjsDocument } from "@/lib/pdf/pdfjs";
import { readDocxParagraphs } from "@/lib/workers/pdf-office-export/docx-text";
import {
  BENGALI_CLEAN_DPI,
  BENGALI_CLEAN_MIN,
  BENGALI_NOISY_DPI,
  BENGALI_NOISY_MIN,
  a4LongSide,
  bengaliVerdict,
  degradeScan,
  wrongLanguageVerdict,
} from "@/lib/probes/bengali-ocr-proof";
import { bengaliProofHtml } from "@/tests/bengali-ocr-fixtures";
import {
  DESKEW_SENTINEL,
  FIXTURE_SKEW_DEGREES,
  SKEW_TOLERANCE_DEGREES,
  STRAIGHT_DEGREES,
  greyOf,
  measureBarSkew,
  skewedBarsPage,
} from "@/lib/workers/ocr-deskew-proof";
import {
  UPRIGHT_SENTINEL,
  orientationOf,
  pageRotation,
  turnedTextPage,
} from "@/lib/workers/ocr-rotate-proof";
import { renderPdfPages } from "@/tests/pdf-render";
import { readNotoTtf } from "@/lib/pdf/noto-source";
import { setFontByteSource } from "@/lib/pdf/unicode-font";

const BASE = process.env.BASE ?? "https://pdf.xyz";

// A fixture that draws past WinAnsi (the number-cells table's ₹) embeds a
// Noto face, which the loader fetches from the site's own origin — there is
// none in Node, and on 2026-11-08 the first such fixture threw before its
// job was ever sent. Read the same TTFs the tests read (`src/tests/setup.ts`);
// the fixture is ours, not a claim about the asset being served.
setFontByteSource(async (pack) => readNotoTtf(pack));
/** When set, every downloaded artifact is also written here (see its use). */
const ARTIFACT_DIR = process.env.PROOF_ARTIFACT_DIR;
const ONLY = process.argv.slice(2).filter((a) => !a.startsWith("-"));
const JOB_TIMEOUT_MS = 240_000;

// A per-run password so a proof job never reuses a fixed secret. It only ever
// protects a generated fixture and is never printed.
const PROOF_PASSWORD = `pdfxyz-proof-${process.pid}-${process.hrtime.bigint()}`;

/** What the permissions proof withholds; everything else must stay granted. */
const PROOF_RESTRICTIONS = { print: false, copy: false, modify: false };

/** The download's /P against {@link PROOF_RESTRICTIONS}, switch by switch. */
function permissionsVerdict(bytes: Uint8Array): {
  ok: boolean;
  detail: string;
} {
  const p = readEncryptPermissions(bytes);
  if (p === null)
    return {
      ok: false,
      detail: "no /Encrypt /P could be read from the output",
    };
  const wanted = { ...ALL_PERMISSIONS_ALLOWED, ...PROOF_RESTRICTIONS };
  const wrong = permissionMismatches(p, wanted);
  return wrong.length === 0
    ? {
        ok: true,
        detail: `/P ${p}: print, copy and modify withheld; the rest granted`,
      }
    : { ok: false, detail: `/P ${p} disagrees on: ${wrong.join(", ")}` };
}

const PDF_MIME = "application/pdf";
const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX_MIME =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

/** The package a proof judges, by its download name (never by list position). */
const isZipFilename = (filename: string): boolean =>
  filename.toLowerCase().endsWith(".zip");
const isPdf = (b: Buffer) => b.subarray(0, 5).toString() === "%PDF-";
/** OOXML and ZIP artifacts alike start with the local-file-header magic `PK\x03\x04`. */
const isZipContainer = (b: Buffer) =>
  b.length > 4 && b[0] === 0x50 && b[1] === 0x4b;

// ───────────────────────────────── fixtures ──────────────────────────────────

/** A PDF with genuinely selectable text — the baseline input for most tools. */
async function textPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText("pdf.xyz deployment proof", { x: 60, y: 770, size: 20, font });
  page.drawText("This document carries real, selectable text so that", {
    x: 60,
    y: 735,
    size: 11,
    font,
  });
  page.drawText("text-extracting tools have something honest to extract.", {
    x: 60,
    y: 718,
    size: 11,
    font,
  });
  return Buffer.from(await doc.save());
}

/**
 * A PDF that opens in every viewer but that qpdf must REPAIR first, so Protect
 * reaches qpdf's exit 3 ("warnings, output written"). How it is damaged, and
 * the two ways that could fail for the wrong reason, are in
 * `src/tests/damaged-xref.ts`.
 */
async function damagedXrefPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText("pdf.xyz proof: a damaged xref", {
    x: 60,
    y: 770,
    size: 20,
    font,
  });
  // The splice (and why it is a splice) lives in one builder shared with the
  // real-qpdf integration suite, so the two cannot drift apart.
  return Buffer.from(
    spliceStartxrefPastEnd(await doc.save({ useObjectStreams: false })),
  );
}

/** A PDF carrying an embedded raster, so deep compression has real image work. */
async function imagePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const size = 64;
  // Deterministic noise: incompressible by structural repack alone, so a size
  // change proves the image pipeline ran rather than a metadata rewrite.
  const raw = Buffer.alloc(size * size * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 7919) % 251;
  const img = await embedRasterImage(doc, encodePng(raw, size, size), "png");
  await drawRasterImage(page, img, { x: 60, y: 400, width: 400, height: 400 });
  page.drawRectangle({
    x: 60,
    y: 300,
    width: 400,
    height: 40,
    color: rgb(0.2, 0.3, 0.9),
  });
  return Buffer.from(await doc.save());
}

/** Minimal PNG encoder — avoids adding an image dependency for one fixture. */
function encodePng(rgbData: Buffer, width: number, height: number): Buffer {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter: none
    rgbData.copy(raw, y * stride + 1, y * width * 3, (y + 1) * width * 3);
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

let CRC_TABLE: Int32Array | null = null;
function crc32(buf: Buffer): number {
  if (!CRC_TABLE) {
    CRC_TABLE = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c;
    }
  }
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return c ^ 0xffffffff;
}

/** A standalone PNG of the same bar pattern — the raster path OCR also accepts. */
function rasterPng(): Buffer {
  const w = 600;
  const h = 200;
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dark = y > 80 && y < 120 && x % 50 < 25;
      raw.fill(dark ? 0 : 255, (y * w + x) * 3, (y * w + x) * 3 + 3);
    }
  }
  return encodePng(raw, w, h);
}

/**
 * A minimal, valid 8×8 baseline JPEG.
 *
 * Built from explicit bytes rather than checked in as an opaque base64 blob so the
 * structure stays reviewable, and generated rather than borrowed so nothing here
 * depends on a binary fixture. It carries no legible text — it does not need to.
 * What it proves is the dispatch and the decode: that an `image/jpeg` upload reaches
 * Tesseract rather than OCRmyPDF, and that the worker image can actually decode a
 * JPEG (a libjpeg dependency a PNG fixture would never exercise).
 *
 * The entropy payload is one all-zero block: a DC difference of 0 followed by
 * end-of-block, using the standard Annex K luminance tables.
 */
function minimalJpeg(): Buffer {
  const seg = (marker: number, body: number[]) =>
    Buffer.from([
      0xff,
      marker,
      ((body.length + 2) >> 8) & 0xff,
      (body.length + 2) & 0xff,
      ...body,
    ]);

  // Quantization table 0 — a flat table; any value in 1..255 is valid.
  const dqt = seg(0xdb, [0x00, ...new Array<number>(64).fill(0x10)]);
  // Baseline, 8-bit, 8×8, one greyscale component with no subsampling.
  const sof = seg(0xc0, [0x08, 0x00, 0x08, 0x00, 0x08, 0x01, 0x01, 0x11, 0x00]);

  // Annex K luminance DC table.
  const dcBits = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
  const dcVals = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const dht0 = seg(0xc4, [0x00, ...dcBits, ...dcVals]);

  // Annex K luminance AC table (only the leading symbols matter here; the full
  // table is declared so the file is a conforming baseline JPEG).
  const acBits = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
  const acVals = [
    0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06,
    0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08,
    0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72,
    0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
    0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45,
    0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59,
    0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75,
    0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
    0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3,
    0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6,
    0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9,
    0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
    0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4,
    0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
  ];
  const dht1 = seg(0xc4, [0x10, ...acBits, ...acVals]);

  const sos = seg(0xda, [0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]);
  // DC symbol 0 is the 2-bit code `00`; AC end-of-block is the 4-bit code `1010`.
  // `00 1010` padded with 1s to a byte boundary is 0b00101011.
  const scan = Buffer.from([0b00101011]);

  return Buffer.concat([
    Buffer.from([0xff, 0xd8]), // SOI
    dqt,
    sof,
    dht0,
    dht1,
    sos,
    scan,
    Buffer.from([0xff, 0xd9]), // EOI
  ]);
}

function rasterJpg(): Buffer {
  return minimalJpeg();
}

/**
 * The title appears nowhere in the body, so finding it in the PDF means
 * Chromium's print header put it there (see `printChromeLeaks`).
 */
const HTML_PROOF_TITLE = "pdf.xyz proof";
/** The page Webpage to PDF is proven on — ours, see `@/lib/probes/webpage-proof`. */
const WEBPAGE_PROOF = webpageProofPage();

/**
 * The OCR samples proved on a live deployment: two scripts added 2026-10-25
 * (Greek, Tamil) and a right-to-left one (Hebrew). The in-image proof runs
 * every sample; these three keep a deploy run short.
 */
const LIVE_OCR_SAMPLES = (["ell", "tam", "heb"] as const).map((code) => {
  const sample = OCR_LANGUAGE_SAMPLES.find((s) => s.code === code);
  if (!sample) throw new Error(`no OCR sample for ${code}`);
  return sample;
});
const HTML_PROOF_VISIBLE = "HTML to PDF";
function htmlFile(): Buffer {
  return Buffer.from(
    `<!doctype html><html><head><meta charset="utf-8"><title>${HTML_PROOF_TITLE}</title>
<style>body{font-family:sans-serif;padding:40px}h1{color:#4c1d95}</style></head>
<body><h1>${HTML_PROOF_VISIBLE}</h1><p>Rendered by Chromium on the secure worker.</p>
<table border="1"><tr><th>Row</th><th>Value</th></tr><tr><td>1</td><td>alpha</td></tr></table>
</body></html>`,
    "utf8",
  );
}

/**
 * The renderer-isolation proof's page. Until 2026-09 the worker rendered an
 * uploaded page from `file://` with Chromium's network open, and this exact
 * page came back with the worker's local files and internal answers printed in
 * it. Each reach below must come back EMPTY, while the visible line proves the
 * page itself rendered (so an empty PDF cannot pass).
 */
const ISOLATION_VISIBLE = "pdf.xyz renderer isolation proof";
function isolationHtmlFile(): Buffer {
  return Buffer.from(
    `<!doctype html><html><head><meta charset="utf-8"><title>isolation</title></head>
<body><h1>${ISOLATION_VISIBLE}</h1>
<iframe src="file:///etc/passwd" width="600" height="200"></iframe>
<iframe src="file:///proc/self/environ" width="600" height="200"></iframe>
<iframe src="http://169.254.169.254/latest/meta-data/" width="600" height="200"></iframe>
<iframe src="http://127.0.0.1:3000/" width="600" height="200"></iframe>
<pre id="out"></pre>
<script>
for (const u of ["file:///etc/passwd", "http://169.254.169.254/latest/meta-data/"])
  fetch(u).then(r => r.text()).then(t => { out.textContent += "REACHED:" + t.slice(0, 200); })
    .catch(() => {});
</script></body></html>`,
    "utf8",
  );
}

/** Markers any one of which means the page read something it must not. */
const ISOLATION_LEAKS: readonly { marker: RegExp; what: string }[] = [
  { marker: /root:[^:\s]*:0:0/, what: "/etc/passwd" },
  { marker: /PDFXYZ_|PATH=|HOSTNAME=/, what: "a process environment" },
  { marker: /ami-id|instance-id|local-ipv4/, what: "a metadata service" },
  { marker: /REACHED:/, what: "a script-side read" },
];

/**
 * The PDF a user downloads must carry the page and nothing else: until 2026-09
 * every page came back with a print date and the `<title>` along the top and
 * the worker's `file:///tmp/pdfxyz-html-…/input.html` (or the webpage's URL)
 * along the bottom, and `isPdf` could not see any of it. `visible` is the
 * positive control — an empty PDF cannot pass by containing no header. It is
 * read ligature- and whitespace-tolerantly (`pageShowsText`): an extractor
 * gives "files" back as "ﬁles" or "fi les", and neither is a missing page.
 */
function verifyPageOnly(
  visible: string,
  context: Parameters<typeof printChromeLeaks>[1],
) {
  return async (bytes: Buffer) => {
    const text = await pdfPlainText(bytes);
    if (!pageShowsText(text, visible))
      return {
        ok: false,
        detail: `the page's own text is missing (${text.length} chars extracted), so an absent header proves nothing`,
      };
    const leaks = printChromeLeaks(text, context);
    return leaks.length === 0
      ? { ok: true, detail: "page rendered; no print header or footer" }
      : {
          ok: false,
          detail: `the PDF carries a print header/footer: ${leaks.join(", ")}`,
        };
  };
}

async function pdfPlainText(bytes: Buffer): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    ...PDFJS_DOCUMENT_DEFAULTS,
    data: new Uint8Array(bytes),
  });
  const doc = await awaitPdfjsDocument(task);
  let text = "";
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    text += content.items
      .map((item) => ("str" in item ? item.str : ""))
      .join(" ");
  }
  await task.destroy();
  return text.replace(/\s+/g, " ");
}

/**
 * Each page's text, in page order, for a verdict about WHICH page holds
 * what (the last column on every page; the stamp on every page). Joined
 * per page as `pdfPlainText` joins the whole file.
 */
async function pdfPageTexts(bytes: Buffer): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    ...PDFJS_DOCUMENT_DEFAULTS,
    data: new Uint8Array(bytes),
  });
  const doc = await awaitPdfjsDocument(task);
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(
      content.items
        .map((item) => ("str" in item ? item.str : ""))
        .join(" ")
        .replace(/\s+/g, " "),
    );
  }
  await task.destroy();
  return pages;
}

/** When this run began: the earliest time a stamp it asked for may name. */
const RUN_STARTED = new Date();
/** Worker and operator clocks are not one clock; the stamp has no seconds. */
const CLOCK_SLACK_MS = 5 * 60_000;

/** One of the CSV choice cases the in-image proof converts too. */
function csvChoiceCase(label: string): CsvChoiceCase {
  const found = CSV_CHOICE_CASES.find((c) => c.label === label);
  if (!found) throw new Error(`no ${label} CSV choice case`);
  return found;
}

/** The job's option bag for a choice: Auto is the key left out. */
function csvChoiceOptions(choice: CsvImportChoice): Record<string, unknown> {
  return {
    ...(choice.delimiter ? { [CSV_DELIMITER_OPTION]: choice.delimiter } : {}),
    ...(choice.charset ? { [CSV_CHARSET_OPTION]: choice.charset } : {}),
  };
}

/**
 * A CSV choice case at the deployment (competitor audit #18): the case's
 * first RIGHT choice must read as intended, and, as its positive control,
 * the same file with its first WRONG choice must come out wrong, so the
 * check can fail (a judge that passes anything fails the control).
 */
function csvChoiceSpecs(label: string): ProofSpec[] {
  const c = csvChoiceCase(label);
  const spec = (choice: CsvImportChoice, right: boolean): ProofSpec => ({
    tool: "excel-to-pdf",
    label: `excel-to-pdf (csv ${label}, ${right ? "chosen" : "control: wrong choice"})`,
    make: async () => Buffer.from(c.build()),
    name: c.name,
    type: "text/csv",
    options: csvChoiceOptions(choice),
    expect: isPdf,
    want: right ? c.want : "the file read the wrong way",
    verify: async (bytes) => {
      const read = c.reads(await pdfPlainText(bytes));
      return {
        ok: read === right,
        detail: read ? `read as intended: ${c.want}` : "not read as intended",
      };
    },
  });
  return [spec(c.right[0]!, true), spec(c.wrong[0]!, false)];
}

/** One of the CSV file-name cases the in-image proof converts too. */
function fileNameCase(label: string) {
  const found = CSV_FILE_NAME_CASES.find((c) => c.label === label);
  if (!found) throw new Error(`no ${label} CSV file-name case`);
  return found;
}

/** One of the CSV charset cases the in-image proof converts too. */
function csvCase(encoding: CsvCharsetCase["encoding"]): CsvCharsetCase {
  const found = CSV_CHARSET_CASES.find((c) => c.encoding === encoding);
  if (!found) throw new Error(`no ${encoding} CSV case`);
  return found;
}

/** One of the OpenDocument / RTF fixtures the in-image proof converts too. */
function officeInput(kind: string) {
  const fixture = OFFICE_INPUT_FIXTURES.find((f) => f.kind === kind);
  if (!fixture) throw new Error(`no office input fixture "${kind}"`);
  return fixture;
}

/**
 * OpenDocument and RTF input at the deployment (2026-11-04): the PDF has a
 * page, carries the fixture's own proof word, and none of the others' — the
 * same verdict `pnpm worker:office-input-proof` gives the image, here on the
 * PDF the deployed worker returned, read by pdf.js rather than pdftotext.
 */
async function officeInputVerdict(
  bytes: Buffer,
  kind: string,
): Promise<{ ok: boolean; detail: string }> {
  const { word } = officeInput(kind);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    ...PDFJS_DOCUMENT_DEFAULTS,
    data: new Uint8Array(bytes),
  });
  const pages = (await awaitPdfjsDocument(task)).numPages;
  await task.destroy();
  const text = await pdfPlainText(bytes);
  const others = OFFICE_INPUT_FIXTURES.filter(
    (f) => f.word !== word && text.includes(f.word),
  ).map((f) => f.word);
  const ok = pages >= 1 && text.includes(word) && others.length === 0;
  return {
    ok,
    detail: `${pages} page(s); "${word}" ${text.includes(word) ? "in" : "NOT in"} the text${others.length ? `; also carries ${others.join(", ")}` : ""}`,
  };
}

/**
 * Excel to PDF (XLSX, CSV) and PowerPoint to PDF (PPTX) at the deployment:
 * the PDF has a page and carries the input's own text. ADDED 2026-11-06
 * (audit #50): these three proofs asserted only `isPdf`, so a worker that
 * returned a blank page passed. `worker-office-proof-verify.test.ts` holds
 * every Office proof to a verdict or a refusal.
 */
async function pdfPageCount(bytes: Buffer): Promise<number> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    ...PDFJS_DOCUMENT_DEFAULTS,
    data: new Uint8Array(bytes),
  });
  const pages = (await awaitPdfjsDocument(task)).numPages;
  await task.destroy();
  return pages;
}

async function sheetVerdict(
  bytes: Buffer,
): Promise<{ ok: boolean; detail: string }> {
  return sheetProofVerdict(
    await pdfPlainText(bytes),
    await pdfPageCount(bytes),
  );
}

async function pptxTitleVerdict(
  bytes: Buffer,
): Promise<{ ok: boolean; detail: string }> {
  return pptxTitleProofVerdict(
    await pdfPlainText(bytes),
    await pdfPageCount(bytes),
  );
}

/**
 * OCR's "Straighten crooked pages" at the deployment: the worker-image
 * proof's own crooked scan (`ocr-deskew-proof.ts`: four bars and rows of
 * text, turned 3.5°, made pixels only), measured on the downloaded PDF with
 * the same instrument and thresholds. The image proof shows the ENGINE
 * straightens; this one shows the deployed path does — panel options through
 * the route, the queue and the worker that is actually running.
 */
async function crookedScan(): Promise<Buffer> {
  return Buffer.from(
    await scanOfFirstPage(await skewedBarsPage(FIXTURE_SKEW_DEGREES), 2000),
  );
}

async function deskewVerdict(
  bytes: Buffer,
  want: "straight" | "crooked",
): Promise<{ ok: boolean; detail: string }> {
  const [page] = await renderPdfPages(new Uint8Array(bytes), 1100);
  if (!page)
    return { ok: false, detail: "the downloaded PDF rendered no page" };
  let degrees: number;
  try {
    degrees = measureBarSkew(greyOf(page)).degrees;
  } catch (error) {
    return { ok: false, detail: `instrument: ${(error as Error).message}` };
  }
  const level =
    want === "straight"
      ? Math.abs(degrees) < STRAIGHT_DEGREES
      : Math.abs(degrees - FIXTURE_SKEW_DEGREES) <= SKEW_TOLERANCE_DEGREES;
  const text = await pdfPlainText(bytes);
  const words = DESKEW_SENTINEL.split(" ");
  const found = words.filter((w) => text.includes(w)).length;
  // Searchable is the tool's job either way; the angle is what the option
  // changes. The control is crooked AND must still be read.
  const ok = level && found === words.length;
  return {
    ok,
    detail: `page 1 measures ${degrees.toFixed(2)}° (want ${
      want === "straight"
        ? `under ${STRAIGHT_DEGREES}°`
        : `~${FIXTURE_SKEW_DEGREES}°, deskew off`
    }); ${found} of ${words.length} sentinel words in the text layer`,
  };
}

/**
 * OCR's "Turn pages upright" at the deployment: the worker-image proof's own
 * upside-down scan (`ocr-rotate-proof.ts`: a full page of body text under a
 * header bar, turned 180°, pixels only), judged on the downloaded PDF with
 * the same instruments: page 1's `/Rotate`, the way pdf.js paints it, and
 * the sentinel in its text. The image proof shows the ENGINE turns it; this
 * one shows the deployed path does, threshold included.
 */
async function upsideDownScan(): Promise<Buffer> {
  return Buffer.from(await scanOfFirstPage(await turnedTextPage(180), 2000));
}

async function uprightVerdict(
  bytes: Buffer,
  want: "upright" | "upside down",
): Promise<{ ok: boolean; detail: string }> {
  const [page] = await renderPdfPages(new Uint8Array(bytes), 1100);
  if (!page)
    return { ok: false, detail: "the downloaded PDF rendered no page" };
  let painted: string;
  try {
    painted = orientationOf(greyOf(page));
  } catch (error) {
    return { ok: false, detail: (error as Error).message };
  }
  const rotate = await pageRotation(new Uint8Array(bytes));
  const text = (await pdfPlainText(bytes)).toLowerCase();
  const words = UPRIGHT_SENTINEL.toLowerCase().split(" ");
  const found = words.filter((w) => text.includes(w)).length;
  // ON: turned by a /Rotate and read. OFF: the same scan, the same path,
  // still upside down and unread, so an upright ON cannot be an instrument
  // that reads every page as upright.
  const ok =
    want === "upright"
      ? rotate === 180 && painted === "upright" && found === words.length
      : rotate === 0 && painted === "upside down" && found < words.length;
  return {
    ok,
    detail: `page 1 /Rotate ${rotate}, painted ${painted} (want ${
      want === "upright"
        ? "/Rotate 180, upright"
        : "/Rotate 0, upside down, option off"
    }); ${found} of ${words.length} sentinel words in the text layer`,
  };
}

// ────────────────────────────────── specs ────────────────────────────────────

interface ProofSpec {
  tool: string;
  /** Distinguishes two specs for the same tool (e.g. xlsx vs csv input). */
  label?: string;
  /**
   * A name several specs answer to on the command line, for a proof made of
   * several jobs (`pnpm worker:prove-tools bengali-ocr` runs all nine).
   */
  group?: string;
  make?: () => Promise<Uint8Array> | Uint8Array;
  /** Reuse a previous spec's artifact as this one's input (protect → unlock). */
  from?: string;
  /**
   * Turn the carried `from` artifact into this spec's input first — an OCR
   * proof scans the page another spec had the worker's Chromium type, so its
   * script is drawn in the image's own fonts (2026-10-25).
   */
  fromTransform?: (bytes: Buffer) => Promise<Uint8Array>;
  name?: string;
  type?: string;
  /** URL-input tools carry no file; the source goes in `options.url`. */
  url?: string;
  options?: Record<string, unknown>;
  /**
   * Build `options` from a previously kept artifact, for a spec whose dependency on
   * the earlier run is its CONTENT rather than its bytes-as-input. `from` re-uploads
   * a prior artifact as the new file; this instead reads a prior artifact to compose
   * the new request — which is what a chat follow-up needs, since it carries the
   * previous question and answer as conversation context while re-sending the same
   * document.
   */
  optionsFrom?: {
    artifact: string;
    build: (bytes: Buffer) => Promise<Record<string, unknown>>;
  };
  expect: (bytes: Buffer) => boolean;
  /**
   * Assert on what is INSIDE the artifact, once its container shape has passed.
   *
   * `expect` can only see the envelope — every AI tool returns a ZIP, so it answers
   * "a ZIP came back", which stays true even if the feature under test did nothing.
   * What is inside says more: for a conversation, the manifest's turn count says
   * the worker's engine was given the prior turns, and the answer can fail a worker
   * that dropped every prior turn before the model — not one that dropped only the
   * assistant's, nor one whose model guessed right (`@/lib/probes/ai-proof-content`,
   * `CHAT_PROOF_FOLLOW_UP`). (Until 2026-10-09 this said the manifest showed the
   * worker "received and used" them; it counts the turns the engine was handed.)
   * The returned detail is printed on success, so a measurement (rather than a
   * mere pass) reaches the operator.
   *
   * `job` is the completed job record exactly as GET /api/jobs/:id served it,
   * for a claim that lives on the record rather than in the bytes — what
   * repair-pdf reported it rebuilt is the sentence the panel shows.
   */
  verify?: (
    bytes: Buffer,
    job: ApiResponse,
  ) => Promise<{ ok: boolean; detail: string }>;
  /**
   * Which artifact to download, by filename, when a job returns several (OCR's
   * "both" mode returns the PDF first). Absent ⇒ the first. A job with no
   * artifact matching it is a FAIL, never a fall-back to another artifact.
   */
  artifact?: (filename: string) => boolean;
  /**
   * The proof passes only if the job FAILS with exactly this user-facing
   * message (see `judgeExpectedRefusal`). A delivered artifact is itself the
   * failure, so `expect` and `verify` are never reached for such a spec.
   */
  refuses?: string;
  /**
   * A proof that the tool REFUSES an input properly: the job must end `failed`
   * with exactly this code and retryability, and a message matching `message`.
   * A job that completes is the FAIL here. `expect` is then never reached.
   */
  expectFailure?: ExpectedFailure;
  /**
   * The proof passes only if POST /api/jobs REFUSES the request, with the
   * status, code and field the job API's own parser gives for the same body
   * (`@/lib/probes/create-refusal-proof`). An accepted job is the FAIL, and
   * nothing is polled or downloaded.
   */
  refusedAtCreate?: true;
  want: string;
  keepArtifactAs?: string;
}

/**
 * The DOCX a Redo run must give for a stale layer whose row in
 * REDO_OCR_LAYER_OUTCOMES says `outcome`: replaced, or the new text beside it.
 */
function redoWant(outcome: string): "replaced" | "beside" {
  return outcome === "replaced" ? "replaced" : "beside";
}

/** The `want` line of a Redo case, from the same row as its verdict. */
function redoWantText(outcome: string): string {
  return redoWant(outcome) === "replaced"
    ? "DOCX with the scan's words and not the earlier layer's"
    : "DOCX with the scan's words beside the earlier layer's";
}

/**
 * The want of an OCR PDF Redo case's text verdict, from its table row:
 * replaced, or (redoTextVerdict's "kept") the new words beside the old.
 */
function redoTextWant(outcome: string): "replaced" | "kept" {
  return outcome === "replaced" ? "replaced" : "kept";
}

/** The `want` line of an OCR PDF Redo case, from the same row as its verdict. */
function redoPdfWantText(outcome: string): string {
  return redoTextWant(outcome) === "replaced"
    ? "searchable PDF with the scan's words and not the earlier layer's"
    : "searchable PDF with the scan's words beside the earlier layer's";
}

/** A pattern matching exactly `text`: the user-facing message, whole. */
function exactly(text: string): RegExp {
  return new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
}

const SPECS: ProofSpec[] = [
  {
    tool: "compress-pdf",
    make: imagePdf,
    name: "photo.pdf",
    type: PDF_MIME,
    options: { profile: "deep" },
    expect: isPdf,
    want: "PDF",
  },
  // Extreme + Grayscale (2026-10-24). `isPdf` passes a colour file under a
  // grayscale label; the verdict reads every image's colour space in the
  // download and fails unless each is one component — and fails a file with
  // no image at all, so a fixture that lost its picture cannot pass.
  {
    tool: "compress-pdf",
    label: "compress-pdf (extreme, grayscale)",
    make: imagePdf,
    name: "photo.pdf",
    type: PDF_MIME,
    options: { profile: "deep", targetDpi: 72, grayscale: true },
    expect: isPdf,
    want: "1-component gray images",
    verify: (bytes) => grayscaleVerdict(new Uint8Array(bytes)),
  },
  // Target size (2026-10-31), both outcomes. The fixture is a 460 DPI photo
  // of noise, so only downsampling can shrink it; the verdict reads the
  // download and holds the job record's target block to it — a worker
  // image older than the feature carries no block and FAILS here.
  {
    tool: "compress-pdf",
    label: "compress-pdf (target size)",
    make: async () => Buffer.from(await noisePhotoPdf(TARGET_PROOF_PHOTO)),
    name: "scan.pdf",
    type: PDF_MIME,
    options: { profile: "deep", targetBytes: TARGET_PROOF_MET },
    expect: isPdf,
    want: `a PDF at or under ${TARGET_PROOF_MET} B`,
    verify: async (bytes, job) =>
      targetProofVerdict(new Uint8Array(bytes), job.results, {
        targetBytes: TARGET_PROOF_MET,
        met: true,
      }),
  },
  // 2 MB (2026-12-06): the compress guide's title names 2 MB (review of
  // audit search-demand#2), so that size is proven at the wire as well. The
  // same photo is about 5.7 MB, so the job must shrink it to fit; `make`
  // refuses to run if the fixture is not over the target.
  {
    tool: "compress-pdf",
    label: "compress-pdf (target size, 2 MB)",
    make: async () => {
      const pdf = await noisePhotoPdf(TARGET_PROOF_PHOTO);
      if (pdf.byteLength <= OFF_PRESET_BYTES)
        throw new Error(
          `the 2 MB proof photo is ${pdf.byteLength} B, not over ${OFF_PRESET_BYTES} B`,
        );
      return Buffer.from(pdf);
    },
    name: "scan.pdf",
    type: PDF_MIME,
    options: { profile: "deep", targetBytes: OFF_PRESET_BYTES },
    expect: isPdf,
    want: `a PDF at or under ${OFF_PRESET_BYTES} B`,
    verify: async (bytes, job) =>
      targetProofVerdict(new Uint8Array(bytes), job.results, {
        targetBytes: OFF_PRESET_BYTES,
        met: true,
      }),
  },
  {
    tool: "compress-pdf",
    label: "compress-pdf (target size, not met)",
    make: async () => Buffer.from(await noisePhotoPdf(TARGET_PROOF_PHOTO)),
    name: "scan.pdf",
    type: PDF_MIME,
    options: { profile: "deep", targetBytes: MIN_TARGET_BYTES },
    expect: isPdf,
    want: "the smallest PDF, reported above the target",
    verify: async (bytes, job) =>
      targetProofVerdict(new Uint8Array(bytes), job.results, {
        targetBytes: MIN_TARGET_BYTES,
        met: false,
      }),
  },
  // The black-and-white floor (audit compress-pdf#3, shipped 2026-11-07 in
  // PR #284): a 600 DPI 1-bit scan compressed at a 72 DPI target must come
  // back at about DEEP_MONO_MIN_DPI, not 72. The argv test proves only that we
  // asked; this reads the image's samples across the page in the download.
  // A worker image from before #284 hands back 72 DPI and FAILS here.
  {
    tool: "compress-pdf",
    label: "compress-pdf (black-and-white scan keeps 300 DPI)",
    make: async () => Buffer.from(await monoScanPdf()),
    name: "bw-scan.pdf",
    type: PDF_MIME,
    options: { profile: "deep", targetDpi: 72 },
    expect: isPdf,
    want: `black-and-white images at ${DEEP_MONO_MIN_DPI} DPI or more`,
    verify: (bytes) =>
      monoFloorVerdict(
        new Uint8Array(bytes),
        DEEP_MONO_MIN_DPI,
        MONO_PROOF_SOURCE_DPI,
      ),
  },
  // Image quality "Lowest" (audit compress-pdf#4, wave 3). The verdict reads
  // the quantisation table of every JPEG in the download and names the
  // offered level it sits nearest; the photo goes in as Flate, so any JPEG
  // was written by the worker, and a download not smaller than the upload
  // is the no-worse swap's original. A worker image from before the option
  // encodes at /ebook's "medium" and records no imageQuality, and FAILS.
  {
    tool: "compress-pdf",
    label: "compress-pdf (image quality lowest)",
    make: imageQualityProofPdf,
    name: "photo.pdf",
    type: PDF_MIME,
    options: { profile: "deep", imageQuality: "lowest" },
    expect: isPdf,
    want: 'JPEG images at the "lowest" level',
    verify: async (bytes, job) =>
      imageQualityProofVerdict(new Uint8Array(bytes), job.results, {
        asked: "lowest",
        inputBytes: (await imageQualityProofPdf()).byteLength,
      }),
  },
  // Until 2026-09-27 this sent the healthy `textPdf` under the name
  // `broken.pdf`, so the only real-job proof of Repair PDF exercised qpdf's
  // exit 0 and nothing a damaged file goes through. Now it sends real damage —
  // the recipe measured on the production worker's qpdf, with the fixture
  // checking itself — and reads what the job record says was rebuilt.
  {
    tool: "repair-pdf",
    make: async () => Buffer.from(await recoverablyDamagedPdf()),
    name: "broken.pdf",
    type: PDF_MIME,
    expect: isPdf,
    want: "rebuilt PDF",
    verify: (bytes, job) => repairProofVerdict(bytes, job, "recovered"),
  },
  // The other half of the panel's sentence: a healthy file must come back
  // reported CLEAN, or "qpdf found no structural damage" would never show.
  {
    tool: "repair-pdf",
    label: "repair-pdf (clean)",
    make: textPdf,
    name: "healthy.pdf",
    type: PDF_MIME,
    expect: isPdf,
    want: "PDF reported clean",
    verify: (bytes, job) => repairProofVerdict(bytes, job, "clean"),
  },
  // Nothing to rebuild from. Until 2026-09-27 qpdf's refusal was a retryable
  // internal_error: three identical runs, then "could not process this file".
  {
    tool: "repair-pdf",
    label: "repair-pdf (unrecoverable)",
    make: async () => Buffer.from(await unrecoverablePdf()),
    name: "rubble.pdf",
    type: PDF_MIME,
    expectFailure: {
      code: OFFICE_EXPORT_ERROR_CODES.unreadable,
      retryable: false,
      message: /could not be rebuilt/,
    },
    expect: () => false,
    want: "a final refusal, not a retry",
  },
  // "linearized PDF" was printed on the strength of `%PDF-` at byte 0 until
  // 2026-09-27; the one property this tool sells was never read. `textPdf` is
  // pdf-lib output and NOT linearized, so a worker that skipped `--linearize`
  // and returned its input rewritten fails here — the verdict reads the
  // linearization dictionary and holds its /L to the artifact's length.
  {
    tool: "optimize-web",
    make: textPdf,
    name: "web.pdf",
    type: PDF_MIME,
    expect: isPdf,
    want: "linearized PDF",
    verify: async (bytes) => linearizationVerdict(bytes),
  },
  // Batch plan P3: a worker batch is N of the single jobs above, sent one
  // after another, each with one input. Two in a row through the public
  // API, each judged on its own output (`pnpm worker:prove-tools
  // worker-batch`). The page's own order — job k ends before file k+1 is
  // reserved — is proved at the wire by e2e/worker-batch.spec.ts.
  ...[1, 2].map((n): ProofSpec => ({
    tool: "optimize-web",
    label: `optimize-web (batch ${n} of 2)`,
    group: "worker-batch",
    make: textPdf,
    name: `batch-${n}.pdf`,
    type: PDF_MIME,
    expect: isPdf,
    want: `linearized PDF (batch file ${n} of 2)`,
    verify: async (bytes) => linearizationVerdict(bytes),
  })),
  {
    tool: "ocr-pdf",
    make: imagePdf,
    name: "scan.pdf",
    type: PDF_MIME,
    expect: isPdf,
    want: "searchable PDF",
  },
  // `ocr-pdf` accepts PDF, JPG and PNG, and the two engines behind it read
  // different things — OCRmyPDF takes a PDF, Tesseract takes a raster. Proving
  // only the PDF path left the other two formats untested, and both were broken:
  // every image upload dispatched to OCRmyPDF and failed inside the engine.
  {
    tool: "ocr-pdf",
    label: "ocr-pdf (png)",
    make: rasterPng,
    name: "scan.png",
    type: "image/png",
    expect: isPdf,
    want: "searchable PDF",
  },
  {
    tool: "ocr-pdf",
    label: "ocr-pdf (jpg)",
    make: rasterJpg,
    name: "scan.jpg",
    type: "image/jpeg",
    expect: isPdf,
    want: "searchable PDF",
  },
  // A page that already has text beside a scanned one, with the panel's
  // defaults plus the text output. The job completing is half the proof (it
  // aborted on every such file until 2026-09-27); the .txt holding the typed
  // page's own words is the other half.
  {
    tool: "ocr-pdf",
    label: "ocr-pdf (text + scan)",
    make: async () => Buffer.from(await mixedScanPdf()),
    name: "mixed.pdf",
    type: PDF_MIME,
    options: { languages: ["eng"], outputMode: "both" },
    artifact: (filename) => filename.endsWith(".txt"),
    expect: (bytes) => bytes.length > 0,
    want: "text sidecar",
    // A page with text AND a scanned one (a scanner app's "searchable PDF", a
    // scan behind a typed cover). Until 2026-09-27 OCRmyPDF aborted every such
    // file; the pure-scan `imagePdf` proof above can never hit it. The same
    // verdict runs through real poppler in `ocr-native.test.ts`.
    verify: (bytes) => mixedSidecarVerdict(bytes),
  },
  // Redo existing OCR in OCR PDF itself (review 2026-11-08): the most
  // direct path the copy describes, a PDF OCR PDF already made searchable
  // (OCRmyPDF's own form layer) redone in OCR PDF. Judged by pdf.js's text
  // of the searchable PDF, which holds every layer a reader gets, not by the
  // .txt sidecar, which carries what this run recognised. The want comes
  // from the same table row as pdf-to-word's twin, so an image without the
  // pre-pass FAILS here.
  {
    tool: "ocr-pdf",
    label: "ocr-pdf (redo, an earlier OCRmyPDF layer)",
    make: async () => withStaleOcrLayer(await scannedTextPdf(), "ocrmypdf"),
    name: "ocrmypdf-layer.pdf",
    type: PDF_MIME,
    options: {
      languages: ["eng"],
      outputMode: "searchable-pdf",
      redoOcr: true,
    },
    expect: isPdf,
    want: redoPdfWantText(REDO_OCR_LAYER_OUTCOMES.ocrmypdf),
    verify: async (bytes) =>
      redoTextVerdict(
        await pdfPlainText(bytes),
        SCANNED_LINE,
        redoTextWant(REDO_OCR_LAYER_OUTCOMES.ocrmypdf),
      ),
  },
  // "Straighten crooked pages" (2026-11-01, #262). The pair is the proof:
  // ON must come back level, and OFF — the same scan, the same path — must
  // come back at the fixture's angle, so a level ON cannot be an instrument
  // that reads every page as level.
  {
    tool: "ocr-pdf",
    label: "ocr-pdf (deskew)",
    make: crookedScan,
    name: "crooked.pdf",
    type: PDF_MIME,
    options: { languages: ["eng"], outputMode: "searchable-pdf", deskew: true },
    expect: isPdf,
    want: "a level searchable PDF",
    verify: (bytes) => deskewVerdict(bytes, "straight"),
  },
  {
    tool: "ocr-pdf",
    label: "ocr-pdf (deskew off control)",
    make: crookedScan,
    name: "crooked.pdf",
    type: PDF_MIME,
    options: {
      languages: ["eng"],
      outputMode: "searchable-pdf",
      deskew: false,
    },
    expect: isPdf,
    want: "a still-crooked searchable PDF",
    verify: (bytes) => deskewVerdict(bytes, "crooked"),
  },
  // "Turn pages upright" (2026-11-01). The same pair shape: ON must come
  // back with /Rotate 180, painted upright and read; OFF must come back
  // upside down and unread.
  {
    tool: "ocr-pdf",
    label: "ocr-pdf (upright)",
    make: upsideDownScan,
    name: "upside-down.pdf",
    type: PDF_MIME,
    options: {
      languages: ["eng"],
      outputMode: "searchable-pdf",
      rotatePages: true,
    },
    expect: isPdf,
    want: "an upright searchable PDF",
    verify: (bytes) => uprightVerdict(bytes, "upright"),
  },
  {
    tool: "ocr-pdf",
    label: "ocr-pdf (upright off control)",
    make: upsideDownScan,
    name: "upside-down.pdf",
    type: PDF_MIME,
    options: {
      languages: ["eng"],
      outputMode: "searchable-pdf",
      rotatePages: false,
    },
    expect: isPdf,
    want: "a still upside-down PDF",
    verify: (bytes) => uprightVerdict(bytes, "upside down"),
  },
  {
    tool: "protect-pdf",
    make: textPdf,
    name: "secret.pdf",
    type: PDF_MIME,
    options: { password: PROOF_PASSWORD, keyLength: 256 },
    expect: isPdf,
    want: "encrypted PDF",
    keepArtifactAs: "encrypted",
  },
  // Permissions (2026-10-24): the /P bits of the DOWNLOAD, read without a
  // password, against what was asked — the restricted ones withheld, every
  // other one granted. A worker image older than the option would ignore it
  // and return an all-allowed file, which this fails.
  {
    tool: "protect-pdf",
    label: "protect-pdf (permissions)",
    make: textPdf,
    name: "restricted.pdf",
    type: PDF_MIME,
    options: {
      password: PROOF_PASSWORD,
      ownerPassword: `${PROOF_PASSWORD}-owner`,
      keyLength: 256,
      permissions: PROOF_RESTRICTIONS,
    },
    expect: isPdf,
    want: "encrypted PDF with print, copy and modify withheld",
    verify: async (bytes) => permissionsVerdict(new Uint8Array(bytes)),
  },
  // A password that begins with a dash, both ways: until 2026-12-23 qpdf read it
  // as an option and every such job failed.
  {
    tool: "protect-pdf",
    label: "protect-pdf (password begins with a dash)",
    make: textPdf,
    name: "dashed.pdf",
    type: PDF_MIME,
    options: { password: `-${PROOF_PASSWORD}`, keyLength: 256 },
    expect: isPdf,
    want: "encrypted PDF",
    keepArtifactAs: "encrypted-dashed",
  },
  {
    tool: "unlock-pdf",
    label: "unlock-pdf (password begins with a dash)",
    from: "encrypted-dashed",
    name: "dashed-protected.pdf",
    type: PDF_MIME,
    options: { password: `-${PROOF_PASSWORD}` },
    expect: isPdf,
    want: "decrypted PDF",
  },
  // Chained deliberately: unlocking the artifact protect-pdf just produced proves
  // both directions against the same document.
  {
    tool: "unlock-pdf",
    from: "encrypted",
    name: "secret-protected.pdf",
    type: PDF_MIME,
    options: { password: PROOF_PASSWORD },
    expect: isPdf,
    want: "decrypted PDF",
  },
  // qpdf exits 2 for a wrong password AND for every other error; until 2026-09
  // the runner called every 2 a wrong password. The two specs below prove both
  // halves of the split on the running worker: a genuinely wrong password is
  // still named as one (established by qpdf's password check, not the 2), and
  // a file qpdf cannot open is not.
  {
    tool: "unlock-pdf",
    label: "unlock-pdf (wrong password)",
    from: "encrypted",
    name: "secret-protected.pdf",
    type: PDF_MIME,
    options: { password: `${PROOF_PASSWORD}-not-it` },
    expect: isPdf,
    refuses: WRONG_PASSWORD_MESSAGE,
    want: "the job refused with 'The password is incorrect'",
  },
  {
    tool: "unlock-pdf",
    label: "unlock-pdf (unsupported encryption)",
    make: async () => Buffer.from(await unsupportedEncryptionPdf()),
    name: "certificate-encrypted.pdf",
    type: PDF_MIME,
    options: { password: PROOF_PASSWORD },
    expect: isPdf,
    refuses: UNREADABLE_MESSAGE,
    want: "the job refused as damaged/unsupported — not 'incorrect password' or 'isn't password-protected'",
  },
  // A damaged-but-recoverable input. qpdf repairs it on the way in and exits 3;
  // until 2026-09 the security runner treated any non-zero exit as failure, so
  // Protect refused every such file with "could not process this file". The
  // clean `textPdf` above could never have shown that.
  {
    tool: "protect-pdf",
    label: "protect-pdf (damaged xref)",
    make: damagedXrefPdf,
    name: "scanner-export.pdf",
    type: PDF_MIME,
    options: { password: PROOF_PASSWORD, keyLength: 256 },
    expect: isPdf,
    verify: async (buf) =>
      buf.includes("/Encrypt")
        ? { ok: true, detail: "the output carries an /Encrypt dictionary" }
        : { ok: false, detail: "no /Encrypt in the output: not encrypted" },
    want: "encrypted PDF",
  },
  // `expect: isPdf` alone was this proof until the PDF/A gate existed: it passed
  // any PDF, so it could not fail on a file whose PDF/A claim no validator
  // accepts. `verify` asks the downloaded artifact the engine's own question.
  // The same locked document through OCR. It can never succeed, so the proof is
  // HOW it fails: final on the first attempt, naming the tool that fixes it.
  // Until 2026-09-27 it was retried three times and reported as "The OCR engine
  // could not process this file".
  {
    tool: "ocr-pdf",
    label: "ocr-pdf (encrypted)",
    from: "encrypted",
    name: "locked.pdf",
    type: PDF_MIME,
    expectFailure: {
      code: "unprocessable_entity",
      retryable: false,
      message: /Unlock PDF/,
    },
    // Never reached: with `expectFailure`, a completed job is itself the FAIL.
    expect: () => false,
    want: "a final refusal naming Unlock PDF",
  },
  // OCR PDF on a PDF its author restricted (wave 3, audit ocr-pdf#4, PR
  // #288): it opens without a password, so the old "password-protected"
  // message was wrong; the worker now names the restriction and the owner
  // password. The open-password fixture is the control: still the old
  // message. Both refusals are final, with no output.
  {
    tool: "ocr-pdf",
    label: "ocr-pdf (restricted by its author, refused)",
    make: () =>
      readFileSync("src/tests/fixtures/restricted-pdf/qpdf-r6-aes256.pdf"),
    name: "restricted.pdf",
    type: PDF_MIME,
    expectFailure: {
      code: "unprocessable_entity",
      retryable: false,
      message: exactly(OCR_REFUSAL_MESSAGES.restricted),
    },
    expect: () => false,
    want: "a final refusal naming the author's restrictions and the owner password",
  },
  // The same restricted file WITH its owner password (competitor-audit
  // backlog #11, 2026-11-17), on a worker that proves `ocrOwnerPassword`
  // (the job route refuses the option otherwise). The download must be
  // restricted exactly like the upload: read back in Node with the in-house
  // handler — opens with no password, the typed password is its OWNER
  // password, the kept grant switches equal the upload's, AES-256 (V5 R6).
  // The owner password is the fixture's published test value. A wrong
  // password is the control: refused, nothing processed.
  {
    tool: "ocr-pdf",
    label: "ocr-pdf (restricted, with its owner password)",
    make: () =>
      readFileSync("src/tests/fixtures/restricted-pdf/qpdf-r6-aes256.pdf"),
    name: "restricted.pdf",
    type: PDF_MIME,
    options: {
      languages: ["eng"],
      outputMode: "searchable-pdf",
      ownerPassword: "owner-r6-test",
    },
    expect: isPdf,
    verify: async (buf) => {
      const original = new Uint8Array(
        readFileSync("src/tests/fixtures/restricted-pdf/qpdf-r6-aes256.pdf"),
      );
      const before = await checkOwnerPassword(
        original,
        "owner-r6-test",
        readEncryption,
      );
      if (before.kind !== "owner")
        return { ok: false, detail: "the fixture did not verify" };
      const out = new Uint8Array(buf);
      const free = await openHandler(out, "").catch(() => null);
      const kept = await restrictedLike(
        out,
        before.grant,
        "owner-r6-test",
        before.strength,
        readEncryption,
      );
      const aes256 =
        free?.params.v === 5 &&
        free.params.r === 6 &&
        free.params.stream === "aesv3";
      return kept && aes256
        ? {
            ok: true,
            detail: `restricted like the upload (/P ${readEncryptPermissions(out)}), owner password kept, no open password, V5 R6 AES-256`,
          }
        : {
            ok: false,
            detail: `restricted like the upload: ${kept}; V${free?.params.v} R${free?.params.r} ${free?.params.stream}`,
          };
    },
    want: "the searchable PDF, restricted exactly like the upload",
  },
  {
    tool: "ocr-pdf",
    label: "ocr-pdf (restricted, wrong owner password, refused control)",
    make: () =>
      readFileSync("src/tests/fixtures/restricted-pdf/qpdf-r6-aes256.pdf"),
    name: "restricted.pdf",
    type: PDF_MIME,
    options: {
      languages: ["eng"],
      outputMode: "searchable-pdf",
      ownerPassword: "owner-r6-test-not-it",
    },
    expectFailure: {
      code: "unprocessable_entity",
      retryable: false,
      message: exactly(OCR_REFUSAL_MESSAGES["wrong-owner-password"]),
    },
    expect: () => false,
    want: "a final refusal of a password that is not the owner's",
  },
  {
    tool: "ocr-pdf",
    label: "ocr-pdf (open password, refused control)",
    make: () =>
      readFileSync(
        "src/tests/fixtures/restricted-pdf/pypdf-r3-open-password.pdf",
      ),
    name: "open-password.pdf",
    type: PDF_MIME,
    expectFailure: {
      code: "unprocessable_entity",
      retryable: false,
      message: exactly(OCR_REFUSAL_MESSAGES.encrypted),
    },
    expect: () => false,
    want: "the password-protected refusal, unchanged",
  },
  // The commonest reason a PDF "won't open" is a password, and Repair PDF is
  // where a user takes it. Until 2026-09-27 that was retried three times and
  // then "could not process this file"; it must be one attempt, naming Unlock.
  {
    tool: "repair-pdf",
    label: "repair-pdf (encrypted)",
    from: "encrypted",
    name: "locked.pdf",
    type: PDF_MIME,
    expectFailure: {
      code: OFFICE_EXPORT_ERROR_CODES.passwordProtected,
      retryable: false,
      message: /Unlock PDF/,
    },
    expect: () => false,
    want: "a final refusal naming Unlock PDF",
  },
  {
    tool: "pdf-to-pdfa",
    make: textPdf,
    name: "archive.pdf",
    type: PDF_MIME,
    expect: isPdf,
    verify: proveDeclaredPdfA,
    want: "PDF/A",
  },
  // The level picker and the carried title and author (audit pdf-to-pdfa#1,
  // #3, wave 3). Each asks the engine's own question for its level, and
  // reads Title and Author back from the Info dictionary and the XMP. A
  // worker image from before the picker writes part 2 whatever was asked
  // and discards the DOCINFO, so 1b and 3b FAIL on the part and all three on
  // the title.
  {
    tool: "pdf-to-pdfa",
    label: "pdf-to-pdfa (1b)",
    make: pdfaLevelProofPdf,
    name: "archive.pdf",
    type: PDF_MIME,
    options: { [PDFA_LEVEL_OPTION]: "1b" },
    expect: isPdf,
    verify: (bytes) => pdfaLevelProofVerdict(new Uint8Array(bytes), "1b"),
    want: "PDF/A-1b on PDF 1.4, title and author carried",
  },
  {
    tool: "pdf-to-pdfa",
    label: "pdf-to-pdfa (2b)",
    make: pdfaLevelProofPdf,
    name: "archive.pdf",
    type: PDF_MIME,
    options: { [PDFA_LEVEL_OPTION]: "2b" },
    expect: isPdf,
    verify: (bytes) => pdfaLevelProofVerdict(new Uint8Array(bytes), "2b"),
    want: "PDF/A-2b, title and author carried",
  },
  {
    tool: "pdf-to-pdfa",
    label: "pdf-to-pdfa (3b)",
    make: pdfaLevelProofPdf,
    name: "archive.pdf",
    type: PDF_MIME,
    options: { [PDFA_LEVEL_OPTION]: "3b" },
    expect: isPdf,
    verify: (bytes) => pdfaLevelProofVerdict(new Uint8Array(bytes), "3b"),
    want: "PDF/A-3b, title and author carried",
  },
  // Refused by the WEB tier at job creation (review 2026-11-08), with what
  // the job API's own parser answers for the same body. A web tier from
  // before the check accepts the job, and that is the FAIL.
  {
    tool: "pdf-to-pdfa",
    label: "pdf-to-pdfa (level 2u refused at creation)",
    make: textPdf,
    name: "archive.pdf",
    type: PDF_MIME,
    options: { [PDFA_LEVEL_OPTION]: "2u" },
    refusedAtCreate: true,
    expect: () => false,
    want: "the job refused at creation, naming options.level",
  },
  {
    tool: "html-to-pdf",
    make: htmlFile,
    name: "page.html",
    type: "text/html",
    expect: isPdf,
    verify: verifyPageOnly(HTML_PROOF_VISIBLE, { title: HTML_PROOF_TITLE }),
    want: "PDF of the page with no print header or footer",
  },
  // The renderer must not read the worker's files or reach its private
  // network on an uploaded page's say-so. `verify` decodes the PDF the user
  // gets back; the visible line is the positive control.
  {
    tool: "html-to-pdf",
    label: "html-to-pdf (isolation)",
    make: isolationHtmlFile,
    name: "isolation.html",
    type: "text/html",
    expect: isPdf,
    verify: async (bytes) => {
      const text = await pdfPlainText(bytes);
      if (!text.includes(ISOLATION_VISIBLE))
        return {
          ok: false,
          detail: `the page's own text is missing (${text.length} chars extracted), so an absent leak proves nothing`,
        };
      const leaks = ISOLATION_LEAKS.filter((l) => l.marker.test(text));
      return leaks.length === 0
        ? {
            ok: true,
            detail: "page rendered; no local file or internal address reached",
          }
        : {
            ok: false,
            detail: `the PDF contains ${leaks.map((l) => l.what).join(", ")}`,
          };
    },
    want: "PDF showing the page and nothing of the worker",
  },
  {
    // A page of OURS, its expected text derived from our source
    // (`@/lib/probes/webpage-proof`). Until 2026-10-09 this rendered a
    // third-party example page and required text typed here; the page was
    // replaced, its text moved into the <title> a correct render never
    // prints, and the proof failed while the worker rendered correctly. The
    // guide's body never prints its own URL (held by webpage-proof.test.tsx),
    // so only the print footer can show it.
    tool: "webpage-to-pdf",
    url: WEBPAGE_PROOF.url,
    expect: isPdf,
    verify: verifyPageOnly(WEBPAGE_PROOF.visible, {
      sourceUrl: WEBPAGE_PROOF.url,
    }),
    want: "PDF of the page with no print header or footer",
  },
  {
    // The NEGATIVE control for the spec above, and the only proof that the
    // worker reads the site's answer at all: a guide slug our route answers
    // with a real 404 (`dynamicParams = false`). Until 2026-10-09 this asked a
    // third-party site that answered unknown paths with a 404 carrying its
    // home page, so until 2026-09 it printed a PDF of that page.
    tool: "webpage-to-pdf",
    label: "webpage-to-pdf (404 refused)",
    url: webpageProof404Url(),
    refuses: webpageFetchMessage({ reason: "http", status: 404 }),
    expect: () => false,
    want: "the job refused with the site's 404, not a PDF of the error page",
  },
  // Page layout (2026-10-25), read from the PDF the user downloads: every
  // page box A4 landscape; one long page holding the guide from its h1 to
  // its last FAQ question; and the proof page laid out at the phone and
  // desktop screen widths (its width-dependent heading read back). The
  // plain webpage spec above is the control: Letter pages, narrow.
  {
    tool: "webpage-to-pdf",
    label: "webpage-to-pdf (A4 landscape)",
    url: WEBPAGE_PROOF.url,
    options: { pageSize: "A4", orientation: "landscape" },
    expect: isPdf,
    want: "every page A4 landscape",
    verify: (bytes) =>
      pageSizeVerdict(new Uint8Array(bytes), "A4", "landscape"),
  },
  {
    tool: "webpage-to-pdf",
    label: "webpage-to-pdf (one long page)",
    url: WEBPAGE_PROOF.url,
    options: { onePage: true },
    expect: isPdf,
    want: "one page holding the whole guide",
    verify: async (bytes) =>
      onePageVerdict(
        new Uint8Array(bytes),
        await pdfPlainText(bytes),
        WEBPAGE_PROOF.landmarks,
      ),
  },
  // "Add the address and date" (audit webpage-to-pdf#7, wave 3): every
  // page's foot names the address asked for and a time inside this run, and
  // the h1 is a bookmark. A worker image from before the option prints
  // neither and FAILS. Hide pop-ups, print styles and lazy images change
  // nothing on a page of ours, so they are proven in real Chromium by
  // capture.chromium.test.ts, not here.
  {
    tool: "webpage-to-pdf",
    label: "webpage-to-pdf (address and date stamp)",
    url: WEBPAGE_PROOF.url,
    options: { stamp: true },
    expect: isPdf,
    want: "every page stamped with the address and the capture time",
    verify: async (bytes) =>
      stampProofVerdict(new Uint8Array(bytes), await pdfPageTexts(bytes), {
        url: WEBPAGE_PROOF.url,
        visible: WEBPAGE_PROOF.visible,
        window: {
          from: new Date(RUN_STARTED.getTime() - CLOCK_SLACK_MS),
          to: new Date(Date.now() + CLOCK_SLACK_MS),
        },
      }),
  },
  {
    tool: "webpage-to-pdf",
    label: "webpage-to-pdf (hideOverlays yes refused at creation)",
    url: WEBPAGE_PROOF.url,
    options: { hideOverlays: "yes" },
    refusedAtCreate: true,
    expect: () => false,
    want: "the job refused at creation, naming options.hideOverlays",
  },
  ...(
    [
      ["phone", "narrow"],
      ["desktop", "wide"],
    ] as const
  ).map(([viewport, want]): ProofSpec => ({
    tool: "html-to-pdf",
    label: `html-to-pdf (${viewport} screen)`,
    make: () => layoutProofHtml(),
    name: "layout.html",
    type: "text/html",
    options: { pageSize: "A4", viewport },
    expect: isPdf,
    want: `the page laid out ${want}`,
    verify: async (bytes) => viewportVerdict(await pdfPlainText(bytes), want),
  })),
  // OCR in scripts added 2026-10-25 (and a right-to-left one): each page is
  // typed by the WORKER's Chromium in the image's fonts (and must carry its
  // words as text), scanned to pixels here, then sent to OCR PDF in that
  // language — whose .txt must hold every word in reading order. Hebrew
  // also goes through PDF to Word's OCR option, where right-to-left words
  // could come back reversed. Same samples and verdict as the in-image
  // proof (`@/lib/workers/ocr-languages-proof`).
  ...LIVE_OCR_SAMPLES.flatMap((sample): ProofSpec[] => [
    {
      tool: "html-to-pdf",
      label: `html-to-pdf (${sample.code} sample page)`,
      make: () => samplePageHtml(sample),
      name: `${sample.code}.html`,
      type: "text/html",
      expect: isPdf,
      want: `a typed ${sample.code} page`,
      // A text layer, not the sample's words: Chromium's ToUnicode for a
      // shaped script does not read back as its input (see the in-image
      // proof). The OCR spec below is the evidence about the words.
      verify: async (bytes) => {
        const text = (await pdfPlainText(bytes)).trim();
        return {
          ok: text.length > 0,
          detail: `${text.length} characters of text`,
        };
      },
      keepArtifactAs: `ocr-sample-${sample.code}`,
    },
    {
      tool: "ocr-pdf",
      label: `ocr-pdf (${sample.code}${sample.rtl ? ", rtl" : ""})`,
      from: `ocr-sample-${sample.code}`,
      fromTransform: (typed) => scanOfFirstPage(new Uint8Array(typed), 2200),
      name: "scan.pdf",
      type: PDF_MIME,
      options: { languages: [sample.code], outputMode: "text" },
      artifact: (filename) => filename.endsWith(".txt"),
      expect: (bytes) => bytes.length > 0,
      want: `the ${sample.code} words, in reading order`,
      verify: async (bytes) =>
        sampleVerdict(sample, new TextDecoder().decode(bytes)),
    },
    ...(sample.rtl
      ? [
          {
            tool: "pdf-to-word",
            label: `pdf-to-word (ocr, ${sample.code}, rtl)`,
            from: `ocr-sample-${sample.code}`,
            fromTransform: (typed: Buffer) =>
              scanOfFirstPage(new Uint8Array(typed), 2200),
            name: "scan.pdf",
            type: PDF_MIME,
            options: { ocr: true, languages: [sample.code] },
            // Withheld from PDF to Word's OCR option (its words came back
            // out of order in the image proof): the job must be REFUSED,
            // by name, not converted into a DOCX of scrambled words.
            refuses: PDF_TO_WORD_RTL_REFUSAL,
            expect: () => false,
            want: "a refusal naming the right-to-left languages",
          },
        ]
      : []),
  ]),
  // Bengali OCR QUALITY (2026-10-31), the evidence behind the Bangla PDF to
  // Word guide: a page of Bengali body text typed by the worker's Chromium,
  // scanned here clean (300 DPI) and degraded (200 DPI, blur + grain +
  // specks), each read by OCR PDF (its searchable PDF's text layer) and by
  // PDF to Word with OCR (the DOCX's paragraphs) - and measured, graphemes
  // against the typed truth, not merely found. The same scans read with
  // English selected are the positive control: they must score BELOW the
  // wrong-language bar, or the measure cannot see a wrong-language read.
  // Bars and why: `@/lib/probes/bengali-ocr-proof`.
  {
    tool: "html-to-pdf",
    label: "html-to-pdf (bengali proof page)",
    group: "bengali-ocr",
    make: () => bengaliProofHtml(),
    name: "bengali.html",
    type: "text/html",
    options: { pageSize: "A4" },
    expect: isPdf,
    want: "a typed Bengali page",
    verify: async (bytes) => {
      const text = (await pdfPlainText(bytes)).trim();
      return {
        ok: text.length > 0,
        detail: `${text.length} characters of text`,
      };
    },
    keepArtifactAs: "bengali-proof-page",
  },
  ...(
    [
      ["clean", BENGALI_CLEAN_DPI, BENGALI_CLEAN_MIN, false],
      ["noisy", BENGALI_NOISY_DPI, BENGALI_NOISY_MIN, true],
    ] as const
  ).flatMap(([variant, dpi, min, noisy]): ProofSpec[] => {
    const scan = (typed: Buffer) =>
      scanOfFirstPage(
        new Uint8Array(typed),
        a4LongSide(dpi),
        noisy ? (g, w, h) => degradeScan(g, w, h) : undefined,
      );
    return (["ben", "eng"] as const).flatMap((lang): ProofSpec[] => {
      const control = lang === "eng";
      const judge = (read: string) =>
        control ? wrongLanguageVerdict(read) : bengaliVerdict(read, min);
      const tag = `bengali, ${variant}${control ? ", english control" : ""}`;
      const want = control
        ? "a clearly worse read than Bengali (the wrong-language control)"
        : `at least ${min * 100}% of the Bengali graphemes`;
      return [
        {
          tool: "ocr-pdf",
          label: `ocr-pdf (${tag})`,
          group: "bengali-ocr",
          from: "bengali-proof-page",
          fromTransform: scan,
          name: "scan.pdf",
          type: PDF_MIME,
          options: { languages: [lang], outputMode: "searchable-pdf" },
          expect: isPdf,
          want,
          verify: async (bytes) => judge(await pdfPlainText(bytes)),
        },
        {
          tool: "pdf-to-word",
          label: `pdf-to-word (ocr, ${tag})`,
          group: "bengali-ocr",
          from: "bengali-proof-page",
          fromTransform: scan,
          name: "scan.pdf",
          type: PDF_MIME,
          options: { ocr: true, languages: [lang] },
          expect: isZipContainer,
          want,
          verify: async (bytes) =>
            judge((await readDocxParagraphs(new Uint8Array(bytes))).join("\n")),
        },
      ];
    });
  }),
  // Until 2026-09-27 this sent one unstyled English line and accepted any
  // `%PDF-`, which the worker passed while its image had no fonts at all:
  // Calibri and Cambria came out in a face with other metrics, and CJK,
  // Bengali, Hindi and Thai as empty boxes. Now the document asks for every
  // Office font and writes every script `office-conversion/fonts.ts` names,
  // and the verdict reads which faces the returned PDF actually embeds.
  {
    tool: "word-to-pdf",
    make: officeFontProofDocx,
    name: "letter.docx",
    type: DOCX_MIME,
    expect: isPdf,
    want: "PDF",
    verify: (bytes) => officeFontProofVerdict(bytes),
  },
  {
    tool: "excel-to-pdf",
    make: xlsxProofFile,
    name: "sheet.xlsx",
    type: XLSX_MIME,
    expect: isPdf,
    want: "PDF",
    verify: (bytes) => sheetVerdict(bytes),
  },
  {
    tool: "excel-to-pdf",
    label: "excel-to-pdf (csv)",
    make: csvProofFile,
    name: "rows.csv",
    type: "text/csv",
    expect: isPdf,
    want: "PDF",
    verify: (bytes) => sheetVerdict(bytes),
  },
  // The control for the UTF-8 import above (2026-11-07): a Windows-1252 CSV
  // must keep its accented letters too. Importing EVERY CSV as UTF-8 would
  // pass the case above and turn "Müller" into "M�ller" here.
  {
    tool: "excel-to-pdf",
    label: "excel-to-pdf (csv, windows-1252)",
    make: async () => Buffer.from(csvCase("windows-1252").build()),
    name: "names.csv",
    type: "text/csv",
    expect: isPdf,
    want: "PDF",
    verify: async (bytes) => {
      const word = csvCase("windows-1252").word;
      const text = await pdfPlainText(bytes);
      return {
        ok: text.includes(word),
        detail: text.includes(word)
          ? `"${word}" in its text`
          : `"${word}" is not in its text`,
      };
    },
  },
  // The file name in a CSV's header (found in production 2026-11-17): every
  // upload was written as input.<ext>, LibreOffice names a CSV's sheet after
  // the file it opened, and Calc prints the sheet name at the top of each
  // page, so every converted CSV said "input" there. Through the deployment,
  // so the name a user's browser sends is the name that reaches LibreOffice:
  // the upload route's sanitizer, the percent-encoded object metadata and the
  // worker's decode, composed. The worker image's own proof
  // (`worker:office-input-proof`) holds the Bengali and CJK stems and the
  // "input.csv" control that shows the header is read. A worker image from
  // before the fix prints "input" here and FAILS.
  {
    tool: "excel-to-pdf",
    label: "excel-to-pdf (csv, its own file name in the header)",
    make: async () => Buffer.from(fileNameCase("Cyrillic stem").build()),
    name: fileNameCase("Cyrillic stem").name,
    type: "text/csv",
    expect: isPdf,
    want: "its file name's stem in the header, never input",
    verify: async (bytes) => {
      const { stem } = fileNameCase("Cyrillic stem");
      const text = await pdfPlainText(bytes);
      const v = fileNameHeaderVerdict(text, stem);
      return {
        ok: fileNameSpecOk(text, stem),
        detail: `stem ${v.shows ? "printed" : "NOT printed"}, "input" ${v.showsInput ? "PRINTED" : "nowhere"}`,
      };
    },
  },
  // A semicolon CSV and a Windows-1251 Cyrillic CSV with the Delimiter and
  // Character set chosen (competitor audit #18), each beside the same file
  // with the wrong choice, which must come out wrong. A worker image from
  // before the choices drops both keys, so the semicolon file prints as one
  // column and the Cyrillic one as Western letters, and the chosen specs
  // FAIL; its job API refuses them first unless the heartbeat proves
  // `csvImportOptions`.
  ...csvChoiceSpecs("semicolon"),
  ...csvChoiceSpecs("windows-1251"),
  // Orientation and "Fit all columns on the page width" (audit
  // excel-to-pdf#1, wave 3): a 40 x 400 sheet with no page setup of its own.
  // The verdict reads every page box (A4 landscape) and each page's text
  // (the last column on EVERY page, the first and last rows present). A
  // worker image from before the options converts the plain file, portrait
  // with the last column on a quarter of the pages, and FAILS.
  {
    tool: "excel-to-pdf",
    label: "excel-to-pdf (landscape, fit columns)",
    make: () => wideSheetXlsx(),
    name: "wide.xlsx",
    type: XLSX_MIME,
    options: {
      [ORIENTATION_OPTION]: "landscape",
      [FIT_COLUMNS_TO_WIDTH_OPTION]: true,
    },
    expect: isPdf,
    want: "A4 landscape pages with every column on each",
    verify: async (bytes) =>
      sheetLayoutProofVerdict(new Uint8Array(bytes), await pdfPageTexts(bytes)),
  },
  {
    tool: "excel-to-pdf",
    label: "excel-to-pdf (orientation auto refused at creation)",
    make: xlsxProofFile,
    name: "sheet.xlsx",
    type: XLSX_MIME,
    options: { [ORIENTATION_OPTION]: "auto" },
    refusedAtCreate: true,
    expect: () => false,
    want: "the job refused at creation, naming options",
  },
  {
    tool: "powerpoint-to-pdf",
    make: handBuiltPptx,
    name: "deck.pptx",
    type: PPTX_MIME,
    expect: isPdf,
    want: "PDF",
    verify: (bytes) => pptxTitleVerdict(bytes),
  },
  // OpenDocument and RTF input (2026-11-04): the fixtures the worker image's
  // `worker:office-input-proof` converts, each judged by its own proof word.
  {
    tool: "word-to-pdf",
    label: "word-to-pdf (odt)",
    make: () => officeInput("odt").build(),
    name: "letter.odt",
    type: "application/vnd.oasis.opendocument.text",
    expect: isPdf,
    want: "PDF",
    verify: (bytes) => officeInputVerdict(bytes, "odt"),
  },
  {
    tool: "word-to-pdf",
    label: "word-to-pdf (rtf)",
    make: () => officeInput("rtf").build(),
    name: "memo.rtf",
    type: "application/rtf",
    expect: isPdf,
    want: "PDF",
    verify: (bytes) => officeInputVerdict(bytes, "rtf"),
  },
  {
    tool: "excel-to-pdf",
    label: "excel-to-pdf (ods)",
    make: () => officeInput("ods").build(),
    name: "budget.ods",
    type: "application/vnd.oasis.opendocument.spreadsheet",
    expect: isPdf,
    want: "PDF",
    verify: (bytes) => officeInputVerdict(bytes, "ods"),
  },
  {
    tool: "powerpoint-to-pdf",
    label: "powerpoint-to-pdf (odp)",
    make: () => officeInput("odp").build(),
    name: "deck.odp",
    type: "application/vnd.oasis.opendocument.presentation",
    expect: isPdf,
    want: "PDF",
    verify: (bytes) => officeInputVerdict(bytes, "odp"),
  },
  // The control: a spreadsheet named .odt is refused by its bytes, once,
  // before LibreOffice runs — not converted into a spreadsheet PDF.
  {
    tool: "word-to-pdf",
    label: "word-to-pdf (ods named odt)",
    make: () => odsWith("Renamed"),
    name: "essay.odt",
    type: "application/vnd.oasis.opendocument.text",
    expectFailure: {
      code: "unprocessable_entity",
      retryable: false,
      message: /its contents are not an OpenDocument text document/,
    },
    expect: () => false,
    want: "a final refusal, not a converted spreadsheet",
  },
  // A file LibreOffice itself locked with a password (src/tests/odf-locked-
  // fixtures/): named password-protected, once, before soffice runs — not
  // "could not be converted … save it again as .docx".
  {
    tool: "word-to-pdf",
    label: "word-to-pdf (locked odt)",
    make: async () => lockedOdfFixtures().locked[0]!.bytes,
    name: "locked.odt",
    type: "application/vnd.oasis.opendocument.text",
    expectFailure: {
      code: "unprocessable_entity",
      retryable: false,
      message:
        /password-protected\. Open it in LibreOffice .*without its password/,
    },
    expect: () => false,
    want: "a final password-protected refusal naming LibreOffice's Save As",
  },
  // A legacy .doc Word itself locked (audit wave 2 word-to-pdf#8): named
  // once, before soffice runs, with where Word takes the password off.
  {
    tool: "word-to-pdf",
    label: "word-to-pdf (locked doc)",
    make: async () => docFixture("word-locked.doc"),
    name: "locked.doc",
    type: "application/msword",
    expectFailure: {
      code: "unprocessable_entity",
      retryable: false,
      message: /password-protected\. Remove the password in Word /,
    },
    expect: () => false,
    want: "a final password-protected refusal naming Word's Protect Document",
  },
  // Word to PDF once per PDF type (audit wave 2 word-to-pdf#7), judged as
  // `pnpm worker:office-input-proof` judges the same document in the image:
  // bookmarks and links every time, tags and PDF/A-2b only where asked for.
  ...WORD_PDF_TYPES.map(({ value }): ProofSpec => ({
    tool: "word-to-pdf",
    label: `word-to-pdf (structure, ${value ?? "standard"})`,
    make: async () => structuredDocx(),
    name: "report.docx",
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    options: value ? { [WORD_PDF_TYPE_OPTION]: value } : {},
    expect: isPdf,
    want: "PDF",
    verify: (bytes) =>
      pdfStructureVerdict(new Uint8Array(bytes), expectedWordStructure(value)),
  })),
  // A deck's links and slide titles (audit wave 2 powerpoint-to-pdf#5).
  {
    tool: "powerpoint-to-pdf",
    label: "powerpoint-to-pdf (links and bookmarks)",
    make: async () => linkedDeckPptx(),
    name: "linked.pptx",
    type: PPTX_MIME,
    expect: isPdf,
    want: "PDF",
    verify: (bytes) =>
      pdfStructureVerdict(new Uint8Array(bytes), expectedDeckStructure()),
  },
  // A PDF with its end cut off (audit wave 2 pdf-to-pdfa#7): final, with the
  // code the panel links to Repair PDF.
  {
    tool: "pdf-to-pdfa",
    label: "pdf-to-pdfa (cut-off PDF)",
    make: async () => {
      const doc = await PDFDocument.create();
      doc.addPage([300, 300]);
      const bytes = await doc.save({ useObjectStreams: false });
      return bytes.slice(0, Buffer.from(bytes).lastIndexOf("startxref"));
    },
    name: "cut-off.pdf",
    type: "application/pdf",
    expectFailure: {
      code: OFFICE_EXPORT_ERROR_CODES.unreadable,
      retryable: false,
      message: /its end is missing.*Repair PDF/,
    },
    expect: () => false,
    want: "a final refusal naming Repair PDF",
  },
  // The same refusal for a PDF that has an EARLIER end marker, as a
  // web-optimized or updated file does (review, 2026-12-23): it used to pass
  // as complete and could come back as one blank page of PDF/A.
  {
    tool: "pdf-to-pdfa",
    label: "pdf-to-pdfa (cut off after an earlier end)",
    make: async () => {
      const doc = await PDFDocument.create();
      doc.addPage([300, 300]);
      const bytes = await doc.save({ useObjectStreams: false });
      const update = "\n90 0 obj\n<</Length 9000>>\nstream\n";
      return new Uint8Array([
        ...bytes,
        ...new TextEncoder().encode(update + "0 0 m ".repeat(500)),
      ]);
    },
    name: "cut-off-update.pdf",
    type: "application/pdf",
    expectFailure: {
      code: OFFICE_EXPORT_ERROR_CODES.unreadable,
      retryable: false,
      message: /its end is missing.*Repair PDF/,
    },
    expect: () => false,
    want: "a final refusal naming Repair PDF",
  },
  // EPUB to PDF (2026-11-06): the book `pnpm worker:epub-proof` converts in
  // the image, judged by the same verdict (`epub/proof.ts`) on the PDF the
  // deployed worker returned: chapters in spine order on their own pages,
  // the book's PNG drawn, its stylesheet's heading colour, the nav as the
  // outline, and its script NOT run.
  {
    tool: "epub-to-pdf",
    label: "epub-to-pdf (epub 3)",
    make: async () => Buffer.from(await epub3Book()),
    name: "book.epub",
    type: "application/epub+zip",
    expect: isPdf,
    want: "PDF",
    verify: async (bytes) => {
      const problems = epub3Verdict(await readEpubPdf(new Uint8Array(bytes)));
      return {
        ok: problems.length === 0,
        detail:
          problems.length === 0
            ? "3 chapters in spine order, image drawn, heading colour, nav outline, no script"
            : problems.join("; "),
      };
    },
  },
  // The refusal: a book whose encryption.xml names a real cipher is DRM, and
  // is refused once, before Chromium, with the sentence that says so.
  {
    tool: "epub-to-pdf",
    label: "epub-to-pdf (drm refused)",
    make: async () => Buffer.from(await drmBook()),
    name: "protected.epub",
    type: "application/epub+zip",
    expectFailure: {
      code: "unprocessable_entity",
      retryable: false,
      message: /protected by DRM/,
    },
    expect: () => false,
    want: "a final DRM refusal",
  },
  {
    tool: "pdf-to-word",
    make: async () => Buffer.from(await docxProofPdf()),
    name: "doc.pdf",
    type: PDF_MIME,
    expect: isZipContainer,
    want: "DOCX",
    // `PK` at byte 0 is true of a DOCX with an empty body, and was true of the
    // column-scrambled DOCX this tool shipped. Read the text a reader gets.
    //
    // AND, since 2026-10-17, the picture. Until then this sent `textPdf` and
    // passed every DOCX that carried the words — including the one with none
    // of the owner's 37 pictures that production returned that day. The proof
    // PDF now has a picture between its words and a line under it, and the
    // verdict fails unless the DOCX carries it there, at its size, its pixels
    // decoded (`deployment-proof.ts`, held to its controls by its test).
    verify: (bytes) => docxDeploymentVerdict(bytes),
    keepArtifactAs: "docx-from-pdf",
  },
  // OCR in the same job (2026-10-24): a real scan with no text layer, which
  // the export alone refuses. Passing means OCR ran on the worker AND its
  // words reached the DOCX as text (`@/tests/word-ocr-proof-fixtures`).
  {
    tool: "pdf-to-word",
    label: "pdf-to-word (ocr)",
    make: scannedTextPdf,
    name: "scan.pdf",
    type: PDF_MIME,
    options: { ocr: true, languages: ["eng"] },
    expect: isZipContainer,
    want: "DOCX with the scan's words as text",
    verify: (bytes) => scannedDocxVerdict(new Uint8Array(bytes)),
  },
  // OCR's page choices on PDF to Word (wave 3, audit pdf-to-word#3). The
  // chain test proves the options reach the OCR request; these read what
  // each one changes in the DOCX (`ocr-first-proof.ts`, controls in its
  // test). Each ON has an OFF beside it — the same scan, the same path — so
  // a passing ON cannot be an instrument that passes everything. A worker
  // image older than the feature ignores the option and FAILS each ON.
  //
  // Turn pages upright: an upside-down scan's sentinel is text only when
  // the page was turned before recognition.
  {
    tool: "pdf-to-word",
    label: "pdf-to-word (ocr, upright)",
    make: upsideDownScan,
    name: "upside-down.pdf",
    type: PDF_MIME,
    options: { ocr: true, languages: ["eng"], rotatePages: true },
    expect: isZipContainer,
    want: "DOCX with the upside-down scan's words read",
    verify: (bytes) => uprightDocxVerdict(new Uint8Array(bytes), "read"),
  },
  {
    tool: "pdf-to-word",
    label: "pdf-to-word (ocr, upright off control)",
    make: upsideDownScan,
    name: "upside-down.pdf",
    type: PDF_MIME,
    options: { ocr: true, languages: ["eng"], rotatePages: false },
    expect: isZipContainer,
    want: "DOCX with the upside-down scan's words NOT read",
    verify: (bytes) => uprightDocxVerdict(new Uint8Array(bytes), "unread"),
  },
  // Straighten: the words are read either way at 3.5°, so the DOCX's
  // picture is what is measured, with the OCR PDF deskew proof's instrument.
  {
    tool: "pdf-to-word",
    label: "pdf-to-word (ocr, deskew)",
    make: crookedScan,
    name: "crooked.pdf",
    type: PDF_MIME,
    options: { ocr: true, languages: ["eng"], deskew: true },
    expect: isZipContainer,
    want: "DOCX whose scan picture is level",
    verify: (bytes) =>
      deskewDocxVerdict(new Uint8Array(bytes), "straight", renderPdfPages),
  },
  {
    tool: "pdf-to-word",
    label: "pdf-to-word (ocr, deskew off control)",
    make: crookedScan,
    name: "crooked.pdf",
    type: PDF_MIME,
    options: { ocr: true, languages: ["eng"], deskew: false },
    expect: isZipContainer,
    want: "DOCX whose scan picture is still crooked",
    verify: (bytes) =>
      deskewDocxVerdict(new Uint8Array(bytes), "crooked", renderPdfPages),
  },
  // Redo existing OCR: a scan with a STALE invisible layer. Off,
  // `--skip-text` keeps the page and the DOCX carries the stale words.
  {
    tool: "pdf-to-word",
    label: "pdf-to-word (ocr, redo)",
    // CHANGED 2026-11-08: the first fixture set `3 Tr` BEFORE its BT, a
    // layer OCRmyPDF 14's --redo-ocr does not strip, so this case failed on
    // a correct product (#290 has the investigation). It now carries the
    // shape Tesseract writes; the cases below carry OCRmyPDF's own layer and
    // the mode-before-text shape. Since the worker's pre-pass
    // (src/lib/workers/strip-invisible-text.ts) Redo replaces all three.
    // Every want comes from the one outcome table, so if a row flips, its
    // case flips.
    make: async () => withStaleOcrLayer(await scannedTextPdf(), "tesseract"),
    name: "stale-ocr.pdf",
    type: PDF_MIME,
    options: { ocr: true, languages: ["eng"], redoOcr: true },
    expect: isZipContainer,
    want: "DOCX with the scan's words and not the stale layer's",
    verify: (bytes) =>
      redoDocxVerdict(
        new Uint8Array(bytes),
        SCANNED_LINE,
        redoWant(REDO_OCR_LAYER_OUTCOMES.tesseract),
      ),
  },
  // CHANGED 2026-11-08: labelled "redo keeps an earlier OCRmyPDF layer"
  // while OCRmyPDF kept it; a worker image from before the pre-pass FAILS
  // these two now, which is the point: they prove the deployed worker.
  {
    tool: "pdf-to-word",
    label: "pdf-to-word (ocr, redo, an earlier OCRmyPDF layer)",
    make: async () => withStaleOcrLayer(await scannedTextPdf(), "ocrmypdf"),
    name: "ocrmypdf-layer.pdf",
    type: PDF_MIME,
    options: { ocr: true, languages: ["eng"], redoOcr: true },
    expect: isZipContainer,
    want: redoWantText(REDO_OCR_LAYER_OUTCOMES.ocrmypdf),
    verify: (bytes) =>
      redoDocxVerdict(
        new Uint8Array(bytes),
        SCANNED_LINE,
        redoWant(REDO_OCR_LAYER_OUTCOMES.ocrmypdf),
      ),
  },
  {
    tool: "pdf-to-word",
    label: "pdf-to-word (ocr, redo, mode set before text)",
    make: async () =>
      withStaleOcrLayer(await scannedTextPdf(), "mode-before-text"),
    name: "mode-before-text.pdf",
    type: PDF_MIME,
    options: { ocr: true, languages: ["eng"], redoOcr: true },
    expect: isZipContainer,
    want: redoWantText(REDO_OCR_LAYER_OUTCOMES["mode-before-text"]),
    verify: (bytes) =>
      redoDocxVerdict(
        new Uint8Array(bytes),
        SCANNED_LINE,
        redoWant(REDO_OCR_LAYER_OUTCOMES["mode-before-text"]),
      ),
  },
  {
    tool: "pdf-to-word",
    label: "pdf-to-word (ocr, redo off control)",
    make: async () => withStaleOcrLayer(await scannedTextPdf(), "tesseract"),
    name: "stale-ocr.pdf",
    type: PDF_MIME,
    options: { ocr: true, languages: ["eng"], redoOcr: false },
    expect: isZipContainer,
    want: "DOCX that kept the stale layer",
    verify: (bytes) =>
      redoDocxVerdict(new Uint8Array(bytes), SCANNED_LINE, "kept"),
  },
  // PDF to PowerPoint, OCR first (wave 3, audit pdf-to-powerpoint#4): an
  // image-only handout. ON: the scan as a picture and its words as text
  // drawn with no fill. OFF: the picture alone — the shape every deck had
  // before, and what a worker that ignores `ocr` still returns for ON.
  {
    tool: "pdf-to-powerpoint",
    label: "pdf-to-powerpoint (ocr)",
    make: scannedTextPdf,
    name: "handout.pdf",
    type: PDF_MIME,
    options: { ocr: true, languages: ["eng"] },
    expect: isZipContainer,
    want: "PPTX with the scan's words as unfilled text over its picture",
    verify: (bytes) =>
      pptxOcrVerdict(new Uint8Array(bytes), SCANNED_LINE, "ocr text"),
  },
  {
    tool: "pdf-to-powerpoint",
    label: "pdf-to-powerpoint (ocr off control)",
    make: scannedTextPdf,
    name: "handout.pdf",
    type: PDF_MIME,
    expect: isZipContainer,
    want: "PPTX with the scan's picture and none of its words",
    verify: (bytes) =>
      pptxOcrVerdict(new Uint8Array(bytes), SCANNED_LINE, "pictures only"),
  },
  // A SECOND reader for the same document: the worker's own LibreOffice,
  // through Word to PDF. It is not Word (`pnpm prove:docx-opens` is), but it
  // is a real word processor laying the document out, so a picture whose
  // part or relationship it cannot resolve paints nothing here even where
  // the XML reads well (`docxRoundTripVerdict`, controls in its test).
  {
    tool: "word-to-pdf",
    label: "word-to-pdf (round-trip)",
    from: "docx-from-pdf",
    name: "doc.docx",
    type: DOCX_MIME,
    expect: isPdf,
    want: "PDF",
    verify: (bytes) => docxRoundTripVerdict(bytes),
  },
  {
    tool: "pdf-to-excel",
    make: async () =>
      Buffer.from(
        await invoicePdf(16, INVOICE_ROWS, { footer: INVOICE_FOOTER }),
      ),
    name: "invoice.pdf",
    type: PDF_MIME,
    expect: isZipContainer,
    want: "XLSX",
    // `PK` at byte 0 was true of the sheet this tool shipped, which put
    // `1,250.00` in two columns and moved every value after an empty cell
    // under the wrong header. Read every cell at its reference instead: the
    // invoice carries a thousands separator, a comma inside text, empty
    // cells, a leading-zero code and currency. And a two-run page footer a
    // blank line below the table, which until 2026-09-27 joined the table
    // and merged its first two columns; the footer's own row is not compared.
    verify: async (bytes) => {
      const sheet = await readXlsxSheet(bytes);
      const problems = [
        ...sheetGridProblems(sheet),
        ...invoiceSheetMismatches(sheet, "invoice"),
      ];
      return problems.length === 0
        ? {
            ok: true,
            detail: `${sheet.rows.length} row(s), every invoice cell at its reference`,
          }
        : {
            ok: false,
            detail: `sheet1.xml differs from the invoice in ${problems.length} place(s): ${problems.slice(0, 4).join("; ")}`,
          };
    },
  },
  // Wave 3 (2026-11-08), read from the workbook's sheet NAMES, which page's
  // words sit on which sheet, and the cell types
  // (`@/lib/workers/pdf-office-export/excel-options-proof`). The image
  // before it ignored `sheetPerPage` (one "Extracted text" sheet), `ocr`
  // (the scan fails pdf_no_text) and stored these amounts as text.
  {
    tool: "pdf-to-excel",
    label: "pdf-to-excel (ocr, sheet per page)",
    make: scannedTablePdf,
    name: "scanned-statement.pdf",
    type: PDF_MIME,
    options: { ocr: true, languages: ["eng"], sheetPerPage: true },
    expect: isZipContainer,
    want: "XLSX with Page 1 and Page 2, each its own recognised words",
    verify: (bytes, job) => ocrSheetPerPageVerdict(bytes, job.results),
  },
  {
    tool: "pdf-to-excel",
    label: "pdf-to-excel (sheet per page, blank page, number cells)",
    make: numberCellsPdf,
    name: "amounts.pdf",
    type: PDF_MIME,
    options: { sheetPerPage: true },
    expect: isZipContainer,
    want: "XLSX with Page 1-3, Page 2 empty, amounts and dates as numbers",
    verify: (bytes) => sheetPerPageVerdict(bytes),
  },
  // OCR on, `sheetPerPage` a number, on a LOCKED file: refused for the bag
  // with the parser's own sentence. Had OCR run first, the record would
  // carry OCR's refusal of the locked file — the order shows at the wire.
  {
    tool: "pdf-to-excel",
    label: "pdf-to-excel (malformed options refused before ocr)",
    make: unsupportedEncryptionPdf,
    name: "locked.pdf",
    type: PDF_MIME,
    options: { ...MALFORMED_BAG_OPTIONS },
    expectFailure: MALFORMED_BAG_FAILURE,
    expect: () => false,
    want: "invalid_request for options.sheetPerPage, before OCR",
  },
  {
    tool: "pdf-to-powerpoint",
    make: async () => Buffer.from(await pptxProofPdf()),
    name: "doc.pdf",
    type: PDF_MIME,
    expect: isZipContainer,
    want: "PPTX",
    // `PK` at byte 0 was true of every deck this tool shipped until
    // 2026-09-27, and PowerPoint refused every one of them as "corrupted and
    // unreadable": no master, layout or theme, no slide size, empty shape
    // properties. Walk the package the way PowerPoint does — the same two
    // readers the unit tests run on `main` (readPptx, and the package
    // inspector the worker runs before delivery and in its capability probe),
    // here run on the bytes the deployment returned — then read the
    // fixture's text off a slide.
    //
    // AND, since 2026-10-10, the picture. Until then this sent `textPdf` and
    // passed every deck that opened and carried the text — including the one
    // with no pictures the owner reported. The proof PDF now paints a picture
    // at a known box, and the verdict fails unless slide 1 carries it, as a
    // picture, there, at its pixel size, on a slide the page's size
    // (`deployment-proof.ts`, held to its controls by its test).
    // Keep a copy with PROOF_ARTIFACT_DIR and open it in PowerPoint with
    // `pnpm prove:pptx-opens --file`.
    verify: (bytes) => pptxDeploymentVerdict(bytes),
    keepArtifactAs: "pptx-from-pdf",
  },
  // A SECOND reader for the same deck: LibreOffice, through powerpoint-to-pdf
  // on the same worker. It is NOT the PowerPoint check and cannot stand in for
  // the verdict above: LibreOffice's importer is more forgiving than
  // PowerPoint's, and this round trip has never been shown to go red on a deck
  // PowerPoint refuses. What it adds is that a real office suite laid the deck
  // out, and since 2026-10-10 that what it laid out LOOKS like the page: the
  // PDF it returns is compared with the proof PDF by the fidelity instrument
  // (`fidelity.ts`, the bound the in-image proof holds the fixtures to). Until
  // then the verdict was "one page", which the deck with no pictures passed.
  {
    tool: "powerpoint-to-pdf",
    label: "powerpoint-to-pdf (round-trip)",
    from: "pptx-from-pdf",
    name: "doc.pptx",
    type: PPTX_MIME,
    expect: isPdf,
    want: "PDF",
    verify: async (bytes) => {
      const report = await compareFidelity(await pptxProofPdf(), bytes);
      return {
        ok: report.pass,
        detail: `LibreOffice laid the deck out as ${report.candidatePages} page(s); against the proof PDF: ${report.detail}`,
      };
    },
  },
  {
    tool: "extract-tables",
    make: async () => Buffer.from(await reportTablesPdf()),
    name: "report.pdf",
    type: PDF_MIME,
    expect: isZipContainer,
    want: "ZIP of CSV+XLSX",
    // `PK` at byte 0 was true of the ZIP this tool shipped until 2026-09-27,
    // whose one table had the title as a data row and an empty column in
    // every row. Read every CSV a user gets instead: a report page with a
    // title, a paragraph, two tables (multi-word cells, amounts set flush
    // right), a caption, a two-run note and a footer — both tables, every
    // cell, nothing else, and the workbook beside them. The same verdict runs
    // on real poppler in `table-extract/engine.poppler.test.ts`.
    verify: (bytes) => tablesProofVerdict(bytes),
  },
  // Wave 3 (2026-11-08). Each reads the property its option changes, in the
  // ZIP and on the record (`@/lib/workers/table-extract/options-proof`, held
  // to its controls by its test). The image before it ignored `ocr` (the
  // scan fails pdf_no_text) and `combine`, wrote no `results.tables`, and
  // failed a table-less PDF as unprocessable_entity — every case below
  // FAILS on it.
  {
    tool: "extract-tables",
    label: "extract-tables (ocr, combined)",
    make: scannedTablePdf,
    name: "scanned-statement.pdf",
    type: PDF_MIME,
    options: { ocr: true, languages: ["eng"], combine: true },
    expect: isZipContainer,
    want: "ZIP of tables.csv + one 'All tables' sheet, recognised",
    verify: (bytes, job) => ocrCombinedVerdict(bytes, job.results),
  },
  // The same scan, Combine off: page 2 is prose, so the record names page 1
  // of 2 — the "no table on pages …" the result card prints (the card is
  // UI; `table-extract-worker-panel.test.tsx` holds its sentence).
  {
    tool: "extract-tables",
    label: "extract-tables (ocr, page without a table)",
    make: scannedTablePdf,
    name: "scanned-statement.pdf",
    type: PDF_MIME,
    options: { ocr: true, languages: ["eng"] },
    expect: isZipContainer,
    want: "table-1.csv + 'Table 1 (p1)', recognised, page 2 none",
    verify: (bytes, job) => ocrPerTableVerdict(bytes, job.results),
  },
  // The control: OCR off, the same scan, refused for having no text. It
  // says the two passes above were OCR, not a fixture with a text layer.
  // By design it passes on the old image too — the OCR-off path did not
  // change; the cases above are the ones that cannot.
  {
    tool: "extract-tables",
    label: "extract-tables (ocr off control)",
    make: scannedTablePdf,
    name: "scanned-statement.pdf",
    type: PDF_MIME,
    expectFailure: SCAN_WITHOUT_OCR_FAILURE,
    expect: () => false,
    want: "pdf_no_text, advising OCR PDF",
  },
  {
    tool: "extract-tables",
    label: "extract-tables (combine, repeated header)",
    make: repeatedHeaderPdf,
    name: "statement.pdf",
    type: PDF_MIME,
    options: { combine: true },
    expect: isZipContainer,
    want: "the header once, pages 1+2 joined, page 4 apart",
    verify: (bytes, job) => combinedHeaderVerdict(bytes, job.results),
  },
  // Bank Statement to Excel (2026-12-26): the image before it ignored the
  // setting and returned `table-1.csv`, which this verdict refuses.
  {
    tool: "extract-tables",
    label: "extract-tables (bank statement)",
    make: async () => Buffer.from(await statementProofPdf()),
    name: "statement.pdf",
    type: PDF_MIME,
    options: { statement: true },
    expect: isZipContainer,
    want: "one sheet of 3 payments, amounts and dates as values",
    verify: (bytes, job) => statementVerdict(bytes, job.results),
  },
  // PDF to SVG (2026-12-27): no image before it has a processor for the tool.
  {
    tool: "pdf-to-svg",
    label: "pdf-to-svg (shapes)",
    make: () => svgProofPdf(),
    name: "proof.pdf",
    type: PDF_MIME,
    options: { letters: "shapes" },
    expect: (b) => b.toString("latin1", 0, 5) === "<svg ",
    want: "the word as shapes, the box, the picture the right way up",
    verify: async (bytes) => {
      const problem = svgProofProblem(bytes, "shapes");
      return { ok: problem === null, detail: problem ?? "all three are there" };
    },
  },
  {
    tool: "pdf-to-svg",
    label: "pdf-to-svg (text, two pages)",
    make: () => svgProofPdf(3),
    name: "proof.pdf",
    type: PDF_MIME,
    options: { letters: "text", pages: "1,3" },
    expect: isZipContainer,
    want: "pages 1 and 3 in a ZIP, the word as text",
    verify: async (bytes) => {
      const problem = await svgZipProblem(bytes, "text", "proof");
      return {
        ok: problem === null,
        detail: problem ?? "both pages are right",
      };
    },
  },
  // SVG to PDF (2026-12-27): no image before it has a processor for the tool.
  {
    tool: "svg-to-pdf",
    make: async () => Buffer.from(PROOF_DRAWING),
    name: "ruler.svg",
    type: "image/svg+xml",
    expect: isPdf,
    want: "a 120 x 40 mm page, a 100 mm line, the word, no linked picture",
    verify: async (bytes) => {
      const problems = proofDrawingProblems(await readDrawnPdf(bytes));
      return {
        ok: problems.length === 0,
        detail: problems.join("; ") || "all four are right",
      };
    },
  },
  {
    tool: "extract-tables",
    label: "extract-tables (no tables)",
    make: letterPdf,
    name: "letter.pdf",
    type: PDF_MIME,
    expectFailure: NO_TABLES_FAILURE,
    expect: () => false,
    want: "pdf_no_tables, final",
  },
  // Defaults: the layout every page sent before the options existed. The
  // old image's bytes cannot be compared once it is replaced, so this reads
  // the SHAPE — a CSV and a sheet per table, named by page — and the cells,
  // through the writer PDF to Excel shares.
  {
    tool: "extract-tables",
    label: "extract-tables (defaults, number cells)",
    make: numberCellsPdf,
    name: "amounts.pdf",
    type: PDF_MIME,
    expect: isZipContainer,
    want: "a CSV and a sheet per table, amounts and dates as numbers",
    verify: (bytes, job) => defaultsVerdict(bytes, job.results),
  },
  {
    tool: "request-signatures",
    make: textPdf,
    name: "agreement.pdf",
    type: PDF_MIME,
    options: {
      signers: [{ name: "Proof Signer", email: "proof@pdf.xyz" }],
      fields: [
        {
          signer: 0,
          page: 1,
          type: "signature",
          x: 0.1,
          y: 0.1,
          width: 0.3,
          height: 0.06,
          required: true,
        },
      ],
      routing: "sequential",
    },
    expect: isZipContainer,
    want: "signature-request ZIP",
  },

  // The AI tools, as values a test can run (`@/tests/ai-proof-specs`): what
  // each uploads, asks and accepts. Here they gain only the container check;
  // what each DECLARES is the browser's, added in `runSpec`.
  //
  // Each judges the PACKAGE, so each picks it by name (2026-11-15, audit #29
  // slice 2): Translate PDF can now return a reflowed PDF beside the ZIP, and
  // `artifacts[0]` was the ZIP only because the processor lists it first.
  ...AI_PROOF_SPECS.map((spec): ProofSpec => ({
    ...spec,
    type: PDF_MIME,
    expect: isZipContainer,
    artifact: isZipFilename,
  })),
  // OCR inside Translate PDF (audit translate-pdf#3), a group run by name
  // (`translate-ocr`): the scan goes undeclared, as the panel sends it, so it
  // reserves a whole run. Its verdict reads the record too (did OCR run?).
  // Never run against production by the change that added it.
  ...TRANSLATE_OCR_PROOF_SPECS.map((spec): ProofSpec => ({
    ...spec,
    type: PDF_MIME,
    expect: isZipContainer,
    artifact: isZipFilename,
    verify: (bytes, job) => spec.verify(new Uint8Array(bytes), job.results),
  })),
];

/** Worker-backed tools with no spec above — a new tool must arrive with a proof. */
function unspecifiedWorkerTools(): string[] {
  const specified = new Set(SPECS.map((s) => s.tool));
  return getAllToolSlugs().filter((slug) => {
    if (specified.has(slug)) return false;
    const tool = getToolBySlug(slug);
    return tool ? usesWorkerBackend(capabilityForMode(tool.processing)) : false;
  });
}

// ────────────────────────────────── runner ───────────────────────────────────

interface ProofResult {
  label: string;
  outcome: ProofOutcome;
  /**
   * Set on (and only on) an UNPROVEN result: which cause was OBSERVED for this
   * proof. Carried on the row rather than re-derived from `stage`, so the
   * roll-up groups by what happened instead of by how it was printed.
   */
  unprovenCause?: UnprovenCause;
  stage?: string;
  detail?: string;
  seconds?: number;
}

/** Only the response fields this probe actually reads. */
interface UploadSlot {
  url: string;
  method: string;
  headers: Record<string, string>;
  fileId: string;
}
interface ApiResponse {
  slots?: UploadSlot[];
  jobId?: string;
  id?: string;
  status?: string;
  error?: {
    code: string;
    message: string;
    retryable?: boolean;
    details?: { field?: string }[];
  };
  artifacts?: { artifactId: string; filename: string }[];
  results?: JobResults;
}

const TERMINAL_STATUSES = new Set([
  "completed",
  "failed",
  "canceled",
  "expired",
]);

const carried = new Map<string, Buffer>();

/**
 * The full result of every spec that offered an artifact under `keepArtifactAs`,
 * whatever its outcome — so a spec whose dependency is missing can say WHY
 * rather than reporting the producer's problem as its own. The 2026-08-21 run
 * printed `FAIL chat-with-pdf (follow-up) [options] no carried "chat-answer-1"`,
 * a line that read as a second defect when it was purely the first line's
 * shadow: turn one was refused by the allowance, so turn two never had an
 * artifact to build from.
 */
const producers = new Map<string, ProofResult>();

/**
 * The outcome of a spec whose input artifact never arrived. The tool was not
 * exercised, so this is never FAIL — the evidence (or the refusal) sits on the
 * producer's own line; repeating it here would double-count one cause as two
 * defects. It is always UNPROVEN, with the detail naming the producer so the
 * reader follows the arrow instead of hunting.
 */
function missingDependency(
  label: string,
  artifactKey: string,
  stage: string,
  seconds: number,
): ProofResult {
  const producer = producers.get(artifactKey);
  const detail = !producer
    ? `needs "${artifactKey}", which no spec produced in this run — select the producing spec too`
    : producer.outcome === "unproven"
      ? `needs "${artifactKey}" from "${producer.label}", which was not proven this run — nothing here is evidence about this tool`
      : `needs "${artifactKey}" from "${producer.label}", which did not pass — the defect is on that line, not this one`;
  return {
    label,
    outcome: "unproven",
    unprovenCause: "dependency",
    stage,
    seconds,
    detail,
  };
}

async function postJson(path: string, body: unknown) {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { res, body: (await res.json().catch(() => ({}))) as ApiResponse };
}

/**
 * Map a refused POST to the outcome it licenses (see proof-outcome.ts): the
 * deployment's own policy refusing the run is UNPROVEN, everything else FAIL.
 */
function refusalResult(
  label: string,
  stage: string,
  seconds: number,
  res: Response,
  body: ApiResponse,
): ProofResult {
  const verdict = refusalVerdict({
    status: res.status,
    code: body.error?.code ?? null,
    message: body.error?.message ?? null,
  });
  if (verdict.outcome === "unproven") {
    return {
      label,
      outcome: "unproven",
      unprovenCause: verdict.via,
      seconds,
      stage:
        verdict.via === "spend-ceiling" ? "spend ceiling" : "policy refusal",
      detail: verdict.reason,
    };
  }
  return {
    label,
    outcome: "failed",
    seconds,
    stage,
    detail: `HTTP ${res.status} ${JSON.stringify(body).slice(0, 240)}`,
  };
}

async function runSpec(spec: ProofSpec): Promise<ProofResult> {
  const label = spec.label ?? spec.tool;
  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 1000);
  let inputs: string[] = [];
  let inputNames: string[] | undefined;
  let aiDeclaration: AiJobDeclaration = {};

  if (!spec.url) {
    let bytes = spec.from
      ? carried.get(spec.from)
      : Buffer.from(await spec.make!());
    if (!bytes) {
      return missingDependency(label, spec.from!, "input", seconds());
    }
    if (spec.fromTransform) {
      try {
        bytes = Buffer.from(await spec.fromTransform(bytes));
      } catch (error) {
        return {
          label,
          outcome: "failed",
          stage: "input",
          seconds: seconds(),
          detail: `the carried artifact could not be made into this proof's input: ${(error as Error).message}`,
        };
      }
    }
    // Declare the characters (and, for translate, the text PAGES) the BROWSER
    // declares for this file, counted by its panel's own function
    // (`@/lib/probes/ai-proof-declaration`). Until 2026-10-09 every AI proof
    // went undeclared, so each reserved a whole run of the daily allowance
    // whatever its fixture held: one run of the AI proofs spent the day, and
    // the chat proofs were refused for it. Counted BEFORE the upload, as the
    // panel counts — a fixture the browser would refuse, or could not count,
    // is a defect in this proof, reported before anything is sent or charged.
    if (isAiSpec(spec)) {
      // A Translate job with an OCR request (audit translate-pdf#3) is what
      // the panel sends for a SCAN, undeclared: there is no text to count.
      const verdict =
        spec.tool === "translate-pdf" && spec.options?.ocr === true
          ? await browserTranslateOcrDeclaration(bytes)
          : await browserAiDeclaration(spec.tool, bytes);
      if (verdict.kind !== "declared") {
        return {
          label,
          outcome: "failed",
          stage: "declare",
          seconds: seconds(),
          detail:
            verdict.kind === "refused"
              ? `the browser would refuse this fixture before upload: ${verdict.reason}`
              : `${verdict.reason}, so it would go undeclared and reserve a whole run — fix the fixture; nothing was sent`,
        };
      }
      aiDeclaration = verdict.declaration;
    }
    // Declare what the BROWSER declares, not what this spec believes the type
    // to be. Until 2026-09-27 this sent `spec.type`, hand-typed per fixture,
    // and so reported Word, Excel, PowerPoint and HTML to PDF as PASS while
    // the browser's shared job runner declared every file `application/pdf`
    // and every real user was refused with 415. A proof that builds its own
    // request proves the request it built.
    const declared = declaredContentTypeFor(spec.name ?? "");
    if (!declared) {
      return {
        label,
        outcome: "failed",
        stage: "uploads",
        seconds: seconds(),
        detail: `the browser client would refuse "${spec.name}" locally — no declared type for its extension`,
      };
    }
    const up = await postJson("/api/uploads", {
      tool: spec.tool,
      files: [
        { filename: spec.name, contentType: declared, bytes: bytes.length },
      ],
    });
    if (!up.res.ok) {
      return refusalResult(label, "uploads", seconds(), up.res, up.body);
    }
    const slot = up.body.slots?.[0];
    if (!slot) {
      return {
        label,
        outcome: "failed",
        seconds: seconds(),
        stage: "uploads",
        detail: "the upload session returned no slot",
      };
    }
    const put = await fetch(slot.url, {
      method: slot.method,
      headers: slot.headers,
      // A Buffer view, not the Buffer itself: `fetch` takes a BodyInit.
      body: new Uint8Array(bytes),
    });
    if (!put.ok) {
      return {
        label,
        outcome: "failed",
        seconds: seconds(),
        stage: "storage PUT",
        detail: `HTTP ${put.status}`,
      };
    }
    inputs = [slot.fileId];
    inputNames = [spec.name!];
  }

  const request: Record<string, unknown> = {
    tool: spec.tool,
    inputs,
    ...(inputNames ? { inputNames } : {}),
    ...aiDeclaration,
  };
  // A URL spec's own options ride with the address — the address last, as
  // the panel's client sends it (`runWorkerWebpageToPdf`). Until 2026-10-25
  // a URL spec's `options` were dropped here, which no spec had needed.
  if (spec.url) request.options = { ...spec.options, url: spec.url };
  else if (spec.optionsFrom) {
    const prior = carried.get(spec.optionsFrom.artifact);
    if (!prior) {
      return missingDependency(
        label,
        spec.optionsFrom.artifact,
        "options",
        seconds(),
      );
    }
    try {
      request.options = await spec.optionsFrom.build(prior);
    } catch (error) {
      return {
        label,
        outcome: "failed",
        seconds: seconds(),
        stage: "options",
        detail: (error as Error).message,
      };
    }
  } else if (spec.options) request.options = spec.options;

  if (spec.refusedAtCreate) {
    const expected = expectedCreateRefusal(request);
    const created = await postJson("/api/jobs", request);
    const verdict = createRefusalVerdict(expected, {
      status: created.res.status,
      body: created.body,
    });
    return verdict.ok
      ? { label, outcome: "proven", seconds: seconds(), detail: verdict.detail }
      : {
          label,
          outcome: "failed",
          seconds: seconds(),
          stage: "create job",
          detail: verdict.detail,
        };
  }

  const created = await postJson("/api/jobs", request);
  if (!created.res.ok) {
    return refusalResult(
      label,
      "create job",
      seconds(),
      created.res,
      created.body,
    );
  }

  const jobId = created.body.jobId ?? created.body.id;
  if (!jobId) {
    return {
      label,
      outcome: "failed",
      seconds: seconds(),
      stage: "create job",
      detail: "the job was accepted but carried no id",
    };
  }
  const createdAt = Date.now();
  const deadline = createdAt + JOB_TIMEOUT_MS;
  let job = created.body;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2500));
    const poll = await fetch(`${BASE}/api/jobs/${jobId}`);
    job = (await poll.json().catch(() => ({}))) as ApiResponse;
    if (job.status && TERMINAL_STATUSES.has(job.status)) break;
  }
  // This proof waits JOB_TIMEOUT_MS; a browser waits what `jobPollFor` gives
  // its tool. A job that finished between the two was a PASS here and a
  // "still working" to every real user (CLAUDE.md rule 5: check what the
  // reader receives). Measured from creation, as the browser's wait is.
  const stoppedAt = browserStoppedWaitingAt(spec.tool, Date.now() - createdAt);
  if (stoppedAt !== null && job.status && TERMINAL_STATUSES.has(job.status)) {
    return {
      label,
      outcome: "failed",
      seconds: seconds(),
      stage: "browser wait",
      detail: `the job ended "${job.status}" after ${Math.round((Date.now() - createdAt) / 1000)}s; a browser stops waiting for ${spec.tool} at ${Math.round(stoppedAt / 1000)}s`,
    };
  }
  if (spec.refuses !== undefined) {
    const verdict = judgeExpectedRefusal(spec.refuses, job);
    return verdict.ok
      ? {
          label,
          outcome: "proven",
          seconds: seconds(),
          detail: verdict.detail,
        }
      : {
          label,
          outcome: "failed",
          seconds: seconds(),
          stage: "expected refusal",
          detail: verdict.detail,
        };
  }
  if (spec.expectFailure) {
    const want = spec.expectFailure;
    const got = job.error;
    return matchesExpectedFailure(job, want)
      ? {
          label,
          outcome: "proven",
          seconds: seconds(),
          detail: `refused as ${want.code} (retryable: ${want.retryable}) — ${spec.want}`,
        }
      : {
          label,
          outcome: "failed",
          seconds: seconds(),
          stage: `job ${job.status ?? "timeout"}`,
          detail: `wanted ${spec.want}, got ${
            got
              ? `${got.code} (retryable: ${String(got.retryable)}): ${got.message}`
              : "no error"
          }`.slice(0, 240),
        };
  }
  if (job.status !== "completed") {
    return {
      label,
      outcome: "failed",
      seconds: seconds(),
      stage: `job ${job.status ?? "timeout"}`,
      detail: job.error
        ? `${job.error.code}: ${job.error.message}`.slice(0, 240)
        : "",
    };
  }

  const artifact = spec.artifact
    ? job.artifacts?.find((a) => spec.artifact!(a.filename))
    : job.artifacts?.[0];
  if (!artifact)
    return {
      label,
      outcome: "failed",
      seconds: seconds(),
      stage: "no artifact",
      detail: spec.artifact
        ? `none of ${job.artifacts?.length ?? 0} artifact(s) is the ${spec.want}`
        : "",
    };

  const download = await fetch(`${BASE}/api/artifacts/${artifact.artifactId}`, {
    redirect: "follow",
  });
  const buf = Buffer.from(await download.arrayBuffer());
  if (!download.ok) {
    return {
      label,
      outcome: "failed",
      seconds: seconds(),
      stage: "artifact download",
      detail: `HTTP ${download.status}`,
    };
  }
  // Opt-in: keep what a user would download, for instruments this harness
  // cannot run — e.g. `pnpm prove:pptx-opens --file <dir>/pdf-to-powerpoint.pptx`
  // opens the production .pptx in PowerPoint on Windows. Generated fixtures
  // only, so nothing kept here is a user's document.
  if (ARTIFACT_DIR) {
    mkdirSync(ARTIFACT_DIR, { recursive: true });
    writeFileSync(
      path.join(
        ARTIFACT_DIR,
        `${label.replace(/[^\w.-]+/g, "-")}${path.extname(artifact.filename)}`,
      ),
      buf,
    );
  }
  if (!spec.expect(buf)) {
    return {
      label,
      outcome: "failed",
      seconds: seconds(),
      stage: "artifact shape",
      detail: `wanted ${spec.want}, got ${buf.length}B starting ${JSON.stringify(buf.subarray(0, 8).toString("latin1"))}`,
    };
  }
  // Contents, once the envelope is right. Kept separate from `expect` so a failure
  // here reads as "the tool ran but did not do the thing", not "wrong file type".
  let verified = "";
  if (spec.verify) {
    let outcome: { ok: boolean; detail: string };
    try {
      outcome = await spec.verify(buf, job);
    } catch (error) {
      outcome = { ok: false, detail: (error as Error).message };
    }
    if (!outcome.ok) {
      return {
        label,
        outcome: "failed",
        seconds: seconds(),
        stage: "artifact contents",
        detail: outcome.detail,
      };
    }
    verified = ` — ${outcome.detail}`;
  }
  if (spec.keepArtifactAs) carried.set(spec.keepArtifactAs, buf);
  return {
    label,
    outcome: "proven",
    seconds: seconds(),
    detail: `${artifact.filename} — ${buf.length}B ${spec.want}${verified}`,
  };
}

// ─────────────────────── the AI set, and the proof ledger ────────────────────

/**
 * Whether a spec's job spends the free AI allowance — the SAME predicate
 * `POST /api/jobs` applies before charging `ai.run` (`capabilityForMode(...)
 * === "ai"`), imported rather than restated as a slug list, so a tool that
 * becomes (or stops being) AI moves this harness with it. A hand-typed list
 * here would be a set that cannot see a tool it does not name.
 */
function isAiSpec(spec: ProofSpec): boolean {
  const tool = getToolBySlug(spec.tool);
  return tool ? capabilityForMode(tool.processing) === "ai" : false;
}

/**
 * Where each deployment's "last proven" record lives. Local to the operator's
 * machine on purpose: the ledger informs THIS operator's rotation and report;
 * it is not a shared claim about the deployment (a different machine proves
 * for itself). Keyed by deployment origin so proving staging never marks
 * production proven.
 */
const LEDGER_PATH = path.resolve(
  process.cwd(),
  ".worker-prove-tools-ledger.json",
);

interface LedgerFile {
  version: 1;
  deployments: Record<string, DeploymentProofLedger>;
}

/**
 * Load the ledger. A missing file is a normal first run; an unreadable one is
 * loud and makes this run NON-persisting, so a corrupt history is never
 * silently overwritten — the operator inspects or deletes it deliberately
 * (a control needs a copy, not a clobber).
 */
function loadLedger(): { file: LedgerFile; writable: boolean; note?: string } {
  if (!existsSync(LEDGER_PATH)) {
    return { file: { version: 1, deployments: {} }, writable: true };
  }
  try {
    const parsed = JSON.parse(readFileSync(LEDGER_PATH, "utf8")) as LedgerFile;
    if (parsed?.deployments && typeof parsed.deployments === "object") {
      return {
        file: { version: 1, deployments: parsed.deployments },
        writable: true,
      };
    }
  } catch {
    // fall through to the non-persisting report below
  }
  return {
    file: { version: 1, deployments: {} },
    writable: false,
    note:
      `the proof ledger at ${LEDGER_PATH} is unreadable; running WITHOUT it ` +
      `and leaving the file untouched — inspect or delete it, then rerun`,
  };
}

const OUTCOME_TOKEN: Record<ProofOutcome, string> = {
  proven: "PASS",
  failed: "FAIL",
  unproven: "UNPROVEN",
};

async function main(): Promise<number> {
  // The harness's own corpus, bounded before anything runs (a blind predicate
  // reports the strongest possible pass): the AI predicate must match some
  // spec — this product ships AI tools, and an empty match means the predicate
  // broke, not that AI left the catalog — and spec keys must be unique, or two
  // proofs would share one ledger entry and the rotation would misread both.
  const keys = SPECS.map(specKey);
  if (new Set(keys).size !== keys.length) {
    throw new Error(
      "duplicate spec keys in SPECS — give the duplicates distinct labels",
    );
  }
  if (SPECS.filter(isAiSpec).length === 0) {
    throw new Error(
      "the AI-spec predicate matched nothing — capabilityForMode or the " +
        "catalog changed shape; fix the predicate before trusting this run",
    );
  }

  const missing = unspecifiedWorkerTools();
  const selected = SPECS.filter(
    (s) =>
      ONLY.length === 0 ||
      ONLY.includes(s.tool) ||
      ONLY.includes(s.label ?? "") ||
      (s.group !== undefined && ONLY.includes(s.group)),
  );
  if (selected.length === 0) {
    console.log(`No spec matches ${ONLY.join(", ")}.`);
    return EXIT_DEFECT;
  }

  const ledgerState = loadLedger();
  const deployment = (() => {
    try {
      return new URL(BASE).origin;
    } catch {
      return BASE;
    }
  })();
  const ledger: DeploymentProofLedger =
    ledgerState.file.deployments[deployment] ?? {};
  if (ledgerState.note) console.log(`WARNING: ${ledgerState.note}\n`);

  // Least-recently-proven AI tools first, so a partial allowance is spent on
  // whatever has gone longest without proof rather than on SPECS order.
  const ordered = orderSpecsForAllowance(selected, isAiSpec, ledger);

  console.log(`Proving ${ordered.length} tool run(s) against ${BASE}\n`);
  const results: ProofResult[] = [];
  for (const spec of ordered) {
    let result: ProofResult;
    try {
      result = await runSpec(spec);
    } catch (error) {
      result = {
        label: spec.label ?? spec.tool,
        outcome: "failed",
        stage: "threw",
        detail: (error as Error).message,
      };
    }
    results.push(result);
    if (spec.keepArtifactAs) producers.set(spec.keepArtifactAs, result);
    console.log(
      `${OUTCOME_TOKEN[result.outcome].padEnd(8)}  ${result.label.padEnd(24)} ` +
        `${String(result.seconds ?? "-") + "s"}`.padStart(5) +
        `  ${
          result.outcome === "proven"
            ? result.detail
            : `[${result.stage}] ${result.detail ?? ""}`
        }`,
    );
  }

  const byOutcome = (o: ProofOutcome) => results.filter((r) => r.outcome === o);
  const proven = byOutcome("proven").length;
  const failed = byOutcome("failed").length;
  const unproven = byOutcome("unproven");

  console.log(
    `\n${proven}/${results.length} proven end to end against ${BASE}`,
  );
  if (failed > 0) console.log(`${failed} FAILED — evidence of a defect.`);
  if (unproven.length > 0) {
    // One line per cause OBSERVED, never one sentence over the union: the
    // first production run of this feature printed "5 UNPROVEN — refused by
    // the deployment's own policy … chat-with-pdf (follow-up)" when the
    // follow-up was refused by nothing and never asked. A row that carries no
    // cause would silently vanish from the grouped lines, so it is fatal
    // rather than a count that quietly shrinks.
    const unprovenRows: { label: string; cause: UnprovenCause }[] = [];
    const uncaused: string[] = [];
    for (const r of unproven) {
      if (r.unprovenCause) {
        unprovenRows.push({ label: r.label, cause: r.unprovenCause });
      } else {
        uncaused.push(r.label);
      }
    }
    if (uncaused.length > 0) {
      throw new Error(
        `UNPROVEN with no observed cause: ${uncaused.join(", ")} — every site ` +
          `that returns outcome "unproven" must set unprovenCause`,
      );
    }
    for (const line of unprovenSummaryLines(unprovenRows)) console.log(line);
  }

  // Record this run's passes for the AI rotation, then say when every AI
  // proof last passed — the harness's answer to "when was each tool last
  // proven", printed every run so staleness is visible before it matters.
  const provenNow = new Date().toISOString();
  const aiKeys = new Set(SPECS.filter(isAiSpec).map(specKey));
  for (const r of byOutcome("proven")) {
    if (aiKeys.has(r.label)) ledger[r.label] = { lastProvenAt: provenNow };
  }
  if (ledgerState.writable) {
    ledgerState.file.deployments[deployment] = ledger;
    writeFileSync(
      LEDGER_PATH,
      `${JSON.stringify(ledgerState.file, null, 2)}\n`,
    );
  }
  console.log(`\nAI proofs — last proven against ${deployment}:`);
  for (const spec of SPECS.filter(isAiSpec)) {
    const at = ledger[specKey(spec)]?.lastProvenAt;
    console.log(
      `  ${specKey(spec).padEnd(28)} ${
        at ? `${at}${at === provenNow ? "  (this run)" : ""}` : "never"
      }`,
    );
  }

  // Only meaningful on a full run — a filtered run says nothing about coverage.
  if (ONLY.length === 0 && missing.length > 0) {
    console.log(
      `\nNO PROOF SPEC for ${missing.length} worker-backed tool(s): ${missing.join(", ")}` +
        `\nAdd one to SPECS in this file — an unproven tool is one nobody has checked works.`,
    );
  }

  const code = harnessExitCode({
    outcomes: results.map((r) => r.outcome),
    unspecifiedToolCount: missing.length,
    fullRun: ONLY.length === 0,
  });
  if (code === EXIT_INCOMPLETE) {
    console.log(
      `\nExit 2: incomplete, not failing — nothing failed, but not every ` +
        `selected proof could run. Rerun after the allowance resets; the ` +
        `rotation will spend it on the stalest AI proofs first.`,
    );
  }
  return code;
}

main()
  .then((code) => process.exit(code))
  .catch((error: Error) => {
    console.error(`FATAL: ${error.message}`);
    process.exit(1);
  });
