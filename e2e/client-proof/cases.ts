import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";
import JSZip from "jszip";
import { openEpub } from "../../src/lib/workers/epub/package";
import { expect, type Page } from "@playwright/test";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFString,
  StandardFonts,
  degrees,
  rgb,
} from "pdf-lib";
import { encodeBilevelPng } from "../../src/lib/pdf/png-bilevel";
import type { RunnerKind } from "../../src/lib/pdf/registry";
import {
  VIEWER_PROOF_PAGES,
  viewerProofPdf,
} from "../../src/tests/viewer-fixtures";
import { BATCH_VARIANTS } from "./batch-cases";
import { IMAGE_TEXT_BATCH_VARIANTS } from "./image-batch-cases";
import { PAGE_TOOL_VARIANTS } from "./page-tool-cases";
import {
  encodeGrayJpeg,
  jpegComponentCount,
} from "../../src/lib/pdf/gray-jpeg";
import { imagesToPdf, imagesToPdfs } from "../../src/lib/pdf/image-to-pdf";
import {
  decodeTiffPage,
  readTiffPages,
  tiffRasterRgba,
  tiffRefusal,
} from "../../src/lib/pdf/tiff";
import {
  NAME_NOTE,
  OUTCOME_LABEL,
} from "../../src/lib/pdf/signature-check/copy";
import {
  assembleTiff,
  encodeTiffBilevel,
  type EncodedTiffPage,
} from "../../src/lib/pdf/tiff-encode";
import { tiffFixture, tiffOf } from "../../src/tests/tiff-fixtures";
import {
  KB,
  MAX_LIMIT_ATTEMPTS,
  MAX_SIZE_PRESETS,
  limitOutcome,
} from "../../src/lib/pdf/image-size-limit";
import {
  IMAGE_MARGINS,
  IMAGE_PAGE_SIZES,
} from "../../src/lib/pdf/image-page-layout";
import { apply, boxOf, drawnImages } from "../../src/tests/drawn-images";
import {
  drawRasterImage,
  embedRasterImage,
} from "../../src/lib/pdf/raster-image";
import {
  createGrayscaleBuilder,
  grayscaleTitle,
} from "../../src/lib/pdf/grayscale-builder";
import {
  addDocumentStructure,
  lostStructure,
  readDocumentStructure,
} from "../../src/tests/fixtures-structured-pdf";
import {
  DEFAULT_RESOLUTION_ID,
  RASTER_MAX_DEVICE_PX,
  pageImageName,
  rasterScaleForDpi,
  resolutionById,
} from "../../src/lib/pdf/pdf-to-image";
import { DEFAULT_REDACTION_DRAFT } from "../../src/lib/pdf/redact-defaults";
import {
  REDLINE_CSP,
  escapeHtml,
} from "../../src/components/tools/runner/compare/redline-html";
import { addWatermark } from "../../src/lib/pdf/watermark";
import { addPageNumbers, batesFormat } from "../../src/lib/pdf/page-numbers";
import { mergePdfs } from "../../src/lib/pdf/engine";
import { mergeAlternating } from "../../src/lib/pdf/merge-alternate";
import {
  BLUE,
  RED,
  bmpOf,
  gifOf,
  type RGB,
} from "../../src/tests/image-format-fixtures";
import { NO_CROP, cropPdf } from "../../src/lib/pdf/crop";
import { SCAN_PAGE_SIZES, scansToPdf } from "../../src/lib/pdf/scan-to-pdf";
import { RESIZE_SIZES, resizePdf } from "../../src/lib/pdf/resize";
import { splitPagesInHalf } from "../../src/lib/pdf/split-half";
import { addToPage, annot } from "../../src/tests/annotation-fixtures";
import { markersFound } from "../../src/tests/pdf-decoded-scan";
import {
  addOutline,
  blankPages,
  fitDest,
} from "../../src/tests/bookmark-fixtures";
import {
  DEFAULT_N_UP_OPTIONS,
  N_UP_SHEETS,
  nUpPdf,
} from "../../src/lib/pdf/n-up";
import { BOOKLET_SHEETS } from "../../src/lib/pdf/booklet";
import {
  JPEG_30X20_EXIF6,
  JPEG_HEIGHT,
  JPEG_WIDTH,
} from "../../src/tests/jpeg-fixtures";
import {
  fileInput,
  placeEditorText,
  placeTypedSignature,
  waitForHydration,
} from "../helpers";
import {
  collapsedStructuredProse,
  inkBlockRect,
  makeBlankImageInPage,
  makeFormPdf,
  makeImageBearingPdf,
  makeImagePagesPdf,
  makeJpegFixtureInPage,
  makeNeutralInkJpegInPage,
  makePngFixture,
  makeRasterPageInPage,
  makeRasterizedPdf,
  makeStructuredProsePdf,
  STRUCTURED_PROSE,
  makeTextPdf,
  pageMarker,
  structuredProseProblems,
  writeTempFixture,
  type PointRect,
} from "./fixtures";
import {
  HTML_MAGIC_FAILS,
  captureNamedDownload,
  isHtmlArtifact,
  captureDownload,
  decodeEmbeddedPageImages,
  decodeImageInPage,
  decodePageRegions,
  expectMagic,
  normalizeText,
  pdfCropBoxes,
  pdfFormSnapshot,
  pdfImages,
  pdfAnnotations,
  pdfOutline,
  pdfInfo,
  pdfTextPositions,
  pdfPageCount,
  pdfPageImages,
  pdfPageTexts,
  pdfRotations,
  zipEntries,
  type ArtifactKind,
} from "./artifacts";

/**
 * One proof case per in-browser tool. The SET of tools is not defined here —
 * the spec derives it from the runner registry (the artifact the tool page
 * itself dispatches through) and fails loudly for any slug this table misses.
 *
 * Every case must satisfy three properties, enforced by the spec:
 *  1. `kind` pins the registry relationship: the case is written against a
 *     specific runner UI, so if the slug is ever re-pointed at a different
 *     runner, the proof fails instead of silently testing the wrong thing.
 *  2. `assert` inspects the DOWNLOADED bytes for content that would change if
 *     the engine were wrong — never just "no error appeared".
 *  3. `control` returns bytes the assertion MUST reject. A proof that cannot
 *     fail when the feature is removed is not a proof; this is the per-case
 *     positive control that keeps every assertion falsifiable, and it is
 *     required by the type rather than defaulted, because the obvious default
 *     (hand back the unmodified input) is the WEAKEST possible control
 *     wherever the tool changes container — a PDF fed to a "did we get a PNG"
 *     assertion is rejected by the magic bytes alone, which proves nothing
 *     about the engine. Read each case's control comment for what it varies.
 *
 * Measured 2026-08-21: with four engines neutered (merge, crop, watermark, and
 * the shared rasterizer blanked to model the pdfjs wasmUrl defect), exactly the
 * seven dependent cases went red, each on its own content assertion, and the
 * other twenty-three stayed green.
 */

export interface CaseContext {
  page: Page;
  /** Scratch shared between run/assert/control within one test. */
  data: Record<string, Buffer | string | number>;
}

export interface ToolCase {
  kind: RunnerKind;
  artifact: ArtifactKind;
  /** Drive the real UI from /tools/<slug> to the downloaded artifact bytes. */
  run: (ctx: CaseContext) => Promise<Buffer>;
  /** Content assertion over the downloaded bytes. */
  assert: (buf: Buffer, ctx: CaseContext) => Promise<void>;
  /**
   * Bytes `assert` MUST reject — one buffer, or several, each rejected on its
   * own. Required, not optional: a case without a positive control is a proof
   * that has never been shown capable of failing, and the type is the only
   * place that can make adding one unavoidable.
   *
   * Prefer a control that differs from the true artifact ONLY in the property
   * the assertion claims to check. A control of a different container type is
   * rejected by the container check alone, which proves far less — those are
   * called out case by case below. Where an assertion claims TWO independent
   * properties (grayscale: "the page was really rendered" AND "the colour was
   * removed"), return one control per property; a single control leaves the
   * other half unfalsified.
   */
  control: (ctx: CaseContext) => Promise<Buffer | Buffer[]>;
  /**
   * WHY each control must be rejected: for control N, a fragment of the
   * assertion message it must fail on. Optional, but set it wherever a case
   * returns one control per property — "rejected" alone accepts any throw,
   * including a precondition (a region that shrank to nothing, a page count)
   * that fires before the check the control exists to falsify. redact-pdf's
   * blank control was rejected exactly that way, so its "page 2 is blank"
   * check had never been shown able to fail. Share the fragment with the
   * assertion through one constant, so rewording one cannot orphan the other.
   */
  rejectsBecause?: string[];
}

/**
 * Run one control through its case's assertion and require the assertion to
 * reject it — and, where the case declares `rejectsBecause`, to reject it with
 * the message of the check that control exists for. Exported so the spec and
 * any offline replay of a case run the same verdict.
 */
export async function expectControlRejected(
  slug: string,
  proof: ToolCase,
  controls: Buffer[],
  index: number,
  ctx: CaseContext,
): Promise<void> {
  if (proof.rejectsBecause) {
    expect(
      proof.rejectsBecause.length,
      `"${slug}" declares ${proof.rejectsBecause.length} rejection reasons for ${controls.length} controls — every control needs exactly one`,
    ).toBe(controls.length);
  }
  let reason: string | null = null;
  try {
    await proof.assert(controls[index]!, ctx);
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }
  expect(
    reason,
    `the content assertion for "${slug}" ACCEPTED control #${index + 1}. It cannot distinguish a correct artifact from that one, so a green result here means nothing.`,
  ).not.toBeNull();
  const want = proof.rejectsBecause?.[index];
  if (want !== undefined) {
    expect(
      reason,
      `"${slug}" rejected control #${index + 1} for the wrong reason: the check it exists to falsify never ran, so that check has never been shown able to fail`,
    ).toContain(want);
  }
}

/* ------------------------------------------------------------------ *
 *  Shared driving helpers
 * ------------------------------------------------------------------ */

type FilePayload = { name: string; mimeType: string; buffer: Buffer };

/** Hydration-gated upload of generated bytes through the page's file picker. */
async function uploadPayloads(
  page: Page,
  files: FilePayload[] | string | string[],
): Promise<void> {
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles(files as never);
}

/** Generate a text PDF, stash its bytes in ctx, upload it, return the bytes. */
/** The grayscale proof's upload name, shared by its run and its assert. */
const GRAYSCALE_SOURCE = "colorful.pdf";

/**
 * A two-page grayscale-pdf artifact that is right in every respect but its
 * title: DeviceGray pages from the tool's own builder, with a mid-grey block
 * of ink over ~40% of each, saved as `title`.
 */
async function makeGrayArtifactTitled(
  title: string,
  [width, height]: [number, number],
): Promise<Buffer> {
  const builder = await createGrayscaleBuilder();
  for (let index = 0; index < 2; index++) {
    const plane = new Uint8Array(width * height).fill(255);
    for (let y = Math.floor(height * 0.2); y < height * 0.8; y++) {
      for (let x = Math.floor(width * 0.1); x < width * 0.8; x++) {
        plane[y * width + x] = 96;
      }
    }
    await builder.addPage(plane, {
      index,
      width,
      height,
      pageWidth: width,
      pageHeight: height,
    });
  }
  return Buffer.from(await builder.save(title));
}

async function uploadTextPdf(
  ctx: CaseContext,
  name: string,
  options: Parameters<typeof makeTextPdf>[1] = {},
): Promise<Buffer> {
  const bytes = Buffer.from(await makeTextPdf(name, options));
  ctx.data[name] = bytes;
  await uploadPayloads(ctx.page, [
    { name, mimeType: "application/pdf", buffer: bytes },
  ]);
  await expect(ctx.page.getByText(name, { exact: true })).toBeVisible();
  return bytes;
}

/** Click the run button, await the result heading, download via the CTA. */
async function runAndDownload(
  ctx: CaseContext,
  runName: RegExp,
  resultHeading: RegExp,
  ctaName: RegExp,
): Promise<Buffer> {
  const run = ctx.page.getByRole("button", { name: runName });
  await expect(run).toBeEnabled();
  // A server-rendered button is enabled before React claims it, and a press
  // in that window is dropped: Text to PDF's case filled its box (kept since
  // #213) and pressed Create before hydration, against production, and
  // waited 10 s for a result no handler was asked to make.
  await waitForHydration(run);
  await run.click();
  await expect(
    ctx.page.getByRole("heading", { name: resultHeading }),
  ).toBeVisible();
  return captureDownload(
    ctx.page,
    ctx.page.getByRole("button", { name: ctaName }),
  );
}

const input = (ctx: CaseContext, key: string): Buffer => {
  const bytes = ctx.data[key];
  if (!Buffer.isBuffer(bytes)) {
    throw new Error(`case did not stash input fixture "${key}"`);
  }
  return bytes;
};

/** Marker helper bound to a fixture file name. */
const marker = (name: string, page: number) => pageMarker(name, page);

/** The redact proof's page size, in points: makeTextPdf's default. */
const REDACT_PAGE: [number, number] = [320, 240];

/**
 * The redact proof's pixel checks, by the message each fails with. One
 * definition, read by the assertion AND by `rejectsBecause`, so each control
 * is pinned to the check it falsifies rather than to any throw.
 */
const REDACT_FAILS = {
  blankRender: "page 2 (no box) is blank — nothing was rendered",
  noInkUnderBox:
    "page 2 has no ink under the box's position — the white check on page 1 would prove nothing",
  unpainted: "the redaction box is not painted — the content under it survived",
  overpainted:
    "ink OUTSIDE the box is gone on page 1 — the redaction destroyed more than the box",
} as const;

function intersect(a: PointRect, b: PointRect): PointRect | null {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  return x1 > x0 && y1 > y0
    ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
    : null;
}

/**
 * The regions the redact proof reads, derived from the two definitions they
 * describe — the runner's default box and the fixture's ink block — so moving
 * either moves the proof. Fails LOUDLY if they stop overlapping enough for the
 * proof to mean anything, instead of letting a region shrink into a vacuous
 * "at least 98% of nothing".
 */
function redactRegions(): {
  box: PointRect;
  overBlock: PointRect;
  blockOutsideBox: PointRect;
} {
  const box: PointRect = {
    x: DEFAULT_REDACTION_DRAFT.x,
    y: DEFAULT_REDACTION_DRAFT.y,
    width: DEFAULT_REDACTION_DRAFT.width,
    height: DEFAULT_REDACTION_DRAFT.height,
  };
  const block = inkBlockRect(REDACT_PAGE);
  const overBlock = intersect(box, block);
  if (
    !overBlock ||
    overBlock.width * overBlock.height < 0.5 * box.width * box.height
  ) {
    throw new Error(
      "redact proof precondition: the default box must sit mostly over the fixture's ink block, or a white box proves nothing",
    );
  }
  // The block's band above the box: fixture ink the box must NOT touch.
  const boxTop = box.y + box.height;
  const blockTop = block.y + block.height;
  const blockOutsideBox: PointRect = {
    x: block.x,
    y: boxTop,
    width: block.width,
    height: blockTop - boxTop,
  };
  if (blockOutsideBox.height < 6) {
    throw new Error(
      "redact proof precondition: the fixture's ink block must extend above the default box, or (c) has nothing to measure",
    );
  }
  return { box, overBlock, blockOutsideBox };
}

/**
 * US Letter, in points. Several runners default to stamp sizes scaled for a
 * real page (the watermark is 60pt), and a fixture smaller than the tool's own
 * defaults fails for reasons that have nothing to do with the engine.
 */
const LETTER: [number, number] = [612, 792];

/** The raster scale the pdf-to-image runner uses at its default resolution. */
const rasterScale = (): number =>
  rasterScaleForDpi(resolutionById(DEFAULT_RESOLUTION_ID).dpi);

/**
 * Assert a rendered raster matches the source page's geometry.
 *
 * Within one pixel, not exactly equal: the renderer FLOORS the viewport
 * dimensions (`Math.max(1, Math.floor(viewport.width))`), so a 320pt page at
 * the default scale lands on 666, while `Math.round(320 * scale)` is 667. The
 * first version of this assertion recomputed the expectation with `round` and
 * failed on a perfectly correct render. Recomputing it with the engine's own
 * helper instead would have "fixed" it by agreeing with whatever the engine
 * does — so the tolerance is stated here, and the aspect ratio (which no
 * rounding can move) is pinned exactly.
 */
function expectRasterSize(
  stats: { width: number; height: number },
  pageWidthPt: number,
  pageHeightPt: number,
): void {
  const scale = rasterScale();
  expect(Math.abs(stats.width - pageWidthPt * scale)).toBeLessThanOrEqual(1);
  expect(Math.abs(stats.height - pageHeightPt * scale)).toBeLessThanOrEqual(1);
  expect(stats.width / stats.height).toBeCloseTo(pageWidthPt / pageHeightPt, 2);
}

/* ------------------------------------------------------------------ *
 *  The cases
 * ------------------------------------------------------------------ */

/** Why a mixed JPG + PNG proof rejects an artifact, shared with its controls. */
const MIXED_IMAGES_PAGES = "one page per image: the JPG and the PNG";
const MIXED_IMAGES_FIRST = "page 1 is the JPEG, DCT-coded";
const MIXED_IMAGES_SECOND = "page 2 is the PNG, Flate-coded";

/**
 * Press the A4 chip. Since audit backlog #5 (2026-11-16) Scan, Resize,
 * Multiple Pages per Sheet and Booklet start on the browser region's paper,
 * which is US Letter in this suite's en-US browser; these proofs were
 * written for an A4 page, so they now choose it, as a person would.
 */
async function pressA4(ctx: { page: Page }) {
  const a4 = ctx.page.getByRole("button", { name: "A4", exact: true });
  await waitForHydration(a4);
  await a4.click();
  await expect(a4).toHaveAttribute("aria-pressed", "true");
}

/** Why each new-tool proof rejects an artifact, shared with its controls. */
const SCAN_FAILS = {
  pages: "one page per photo: two photos, two pages",
  upright: "each photo stored upright, at its own size (EXIF applied)",
  oneBit: "Black & white pages are 1-bit DeviceGray images",
  pageSize: "A4 pages, turned to each photo's shape",
} as const;
const META_VALUES = {
  title: "E2E-TITLE-MARK",
  author: "E2E Author Mark",
} as const;
const META_FAILS = {
  title: "the saved Info title is the one typed",
  author: "the saved Info author is the one typed",
  pages: "every page kept",
} as const;
const RESIZE_FAILS = {
  size: "every page is landscape A4",
  scaled: "the content is scaled to fit and centred",
} as const;
const NUP_FAILS = {
  sheets: "four pages, two to a portrait A4 sheet",
  order: "page 1 above page 2 on sheet 1, page 3 above page 4 on sheet 2",
} as const;
/** Why the PDF Booklet Maker proof (2026-11-09) rejects an artifact. */
const BOOKLET_FAILS = {
  sides:
    "six pages become four landscape A4 sides (two sheets, two blanks added)",
  order:
    "the sides read blank|1, 2|blank, 6|3, 4|5 — booklet order, padded to 8",
} as const;
/** Why the PDF Viewer proof (2026-11-10) rejects an artifact. */
const VERIFY_FAILS = {
  outcome: "what was signed in the untouched file is said to be unchanged",
  name: "the name in the certificate is shown",
  note: "the name stands with what it is worth",
};
/** Why the Signature Maker proof (2026-12-26) rejects a picture. */
const SIGNATURE_FAILS = {
  clear: "nothing but the ink is in the picture: its corners are see-through",
  ink: "the name is written in the ink that was picked",
} as const;
const VIEWER_FAILS = {
  ink: "page 1 of the opened PDF is drawn: its canvas carries the heading's ink",
  same: "Download saves the file that was opened, byte for byte",
} as const;
/** Why the Split PDF Pages in Half proof (2026-11-01) rejects an artifact. */
const SPLIT_HALF_FAILS = {
  halves: "two 600 × 240 pages become four 300 × 240 halves",
  order: "each page's left half (its marker) comes before its right half",
} as const;

/** Why each option-wave-2 proof (2026-10-30) rejects an artifact. */
const ALTERNATE_FAILS = {
  alternated: "pages alternate between the two files",
  reversed: "the backs file's pages were taken last first",
} as const;
const ARRANGE_FAILS = {
  order: "the pages come out in the grid's order, mixing the files",
  turned: "the page turned in the grid carries /Rotate 90",
} as const;
const BATES_FAILS = {
  padded: "every page carries a zero-padded Bates number",
  start: "the numbers start at First number (124)",
} as const;
const DECODED_FAILS = {
  pages: "one page per image: a WebP, a GIF and a BMP",
  sizes: "each page holds its image at the image's own pixel size",
  firstFrame: "the GIF page is its first (red) frame",
} as const;

/** A solid-colour image the browser encodes (`image/webp` or `image/jpeg`). */
async function solidImageInPage(
  page: Page,
  mime: "image/webp" | "image/jpeg",
  width: number,
  height: number,
  [r, g, b]: RGB,
): Promise<Buffer> {
  const dataUrl = await page.evaluate(
    ([type, w, h, fill]) => {
      const canvas = document.createElement("canvas");
      canvas.width = w as number;
      canvas.height = h as number;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("2d context unavailable");
      ctx.fillStyle = fill as string;
      ctx.fillRect(0, 0, w as number, h as number);
      return canvas.toDataURL(type as string, 0.92);
    },
    [mime, width, height, `rgb(${r},${g},${b})`] as const,
  );
  if (!dataUrl.startsWith(`data:${mime}`)) {
    throw new Error(`this browser cannot encode ${mime}`);
  }
  return Buffer.from(dataUrl.split(",")[1]!, "base64");
}

/** A PDF of one JPEG per page, each page the JPEG's own size. */
async function jpegPagesPdf(jpegs: Buffer[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (const jpeg of jpegs) {
    // A copy: a pooled Buffer shares an ArrayBuffer pdf-lib reads from 0.
    // Through the one embed/draw boundary, as every other fixture here.
    const image = await embedRasterImage(doc, new Uint8Array(jpeg), "jpg");
    const page = doc.addPage([image.width, image.height]);
    await drawRasterImage(page, image, {
      x: 0,
      y: 0,
      width: image.width,
      height: image.height,
    });
  }
  return Buffer.from(await doc.save());
}

/** Why each TIFF proof (2026-11-04) rejects an artifact. */
const TIFF_FAILS = {
  pages: "four pages: both pages of each two-page TIFF, in order",
  size: "every page is 288 × 216 pt, the TIFF's 400 × 300 px at 100 dpi",
  lossless:
    "no page is a JPEG: the G4 fax pages stay 1-bit images, stored without loss",
  red: "dark text on every page, red only on the LZW file's page 2 (PDF page 4)",
  perFile: "one 2-page PDF per TIFF, named after it",
  refused:
    "an over-ceiling TIFF header is refused when added, naming the page and its size",
  oriented:
    "a TIFF stored sideways with Orientation 6 is drawn upright: an 80 × 40 pt page turned to 40 × 80, the stored top-left at the top right and the stored top-right at the bottom right, the stored pixels kept losslessly",
} as const;

/**
 * An 80 × 40 px TIFF at 72 dpi (so 80 × 40 pt) stored with Orientation
 * `orientation` (tag 274), or none.
 */
const orientedTiff = (orientation: number | null) =>
  tiffOf([
    {
      width: 80,
      height: 40,
      bits: [8, 8, 8],
      photometric: 2,
      rows: new Uint8Array(80 * 40 * 3).fill(200),
      dpi: { x: 72, y: 72 },
      ...(orientation === null
        ? {}
        : { extra: [[274, 3, [orientation]] as [number, 3, number[]]] }),
    },
  ]);

/**
 * Where the stored image's top-left and top-right corners land on the page,
 * read from the CTM the PDF paints it with (`drawnImages`): PDF image space
 * puts the first stored row at v = 1.
 */
async function storedCorners(buf: Buffer) {
  const doc = await PDFDocument.load(buf);
  const { width, height } = doc.getPage(0).getSize();
  const [drawn] = await drawnImages(new Uint8Array(buf));
  const at = (u: number, v: number) => {
    const [x, y] = apply(drawn!.ctm, u, v);
    return (y > height / 2 ? "T" : "B") + (x > width / 2 ? "R" : "L");
  };
  return {
    pages: doc.getPageCount(),
    size: [Math.round(width), Math.round(height)],
    stored: [drawn?.width, drawn?.height],
    topLeft: at(0.01, 0.99),
    topRight: at(0.99, 0.99),
  };
}

/** The setup both TIFF proofs choose: Fit to image, no margin. */
const TIFF_SETUP = {
  pageSize: "fit",
  orientation: "auto",
  margin: "none",
} as const;

const tiffInput = (name: "g4.tif" | "lzw.tif") => ({
  name,
  type: "image/tiff",
  bytes: tiffFixture(name),
});

/**
 * Each page's image, decoded HERE from the bytes the PDF stores — inflated,
 * with its own /ColorSpace, /BitsPerComponent and /Decode applied — and its
 * dark and red pixels counted. A JPEG page is left undecoded (`filter` says
 * so): the proofs reject it before they would read its pixels.
 */
async function tiffPagePixels(buf: Buffer): Promise<
  {
    filter: string;
    colorSpace: string;
    bits: number;
    dark: number;
    red: number;
    total: number;
  }[]
> {
  const doc = await PDFDocument.load(buf);
  return doc.getPages().map((page) => {
    const xobjects = page.node
      .Resources()
      ?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    const ref = [...(xobjects?.entries() ?? [])][0]?.[1];
    const stream = ref ? doc.context.lookup(ref) : undefined;
    expect(stream instanceof PDFRawStream, "every page carries one image").toBe(
      true,
    );
    const dict = (stream as PDFRawStream).dict;
    const get = (key: string) => dict.get(PDFName.of(key));
    const filter = get("Filter")?.toString() ?? "";
    const colorSpace = get("ColorSpace")?.toString() ?? "";
    const bits = Number(get("BitsPerComponent")?.toString());
    const width = Number(get("Width")?.toString());
    const height = Number(get("Height")?.toString());
    const total = width * height;
    if (filter !== "/FlateDecode")
      return { filter, colorSpace, bits, dark: 0, red: 0, total };
    const data = inflateSync((stream as PDFRawStream).getContents());
    const decode = get("Decode");
    const inverted =
      decode instanceof PDFArray &&
      Number(decode.get(0).toString()) === 1 &&
      Number(decode.get(1).toString()) === 0;
    let dark = 0;
    let red = 0;
    if (colorSpace === "/DeviceGray") {
      const rowBytes = Math.ceil((width * bits) / 8);
      const max = 2 ** bits - 1;
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const bit = x * bits;
          const raw =
            (data[y * rowBytes + (bit >> 3)]! >> (8 - bits - (bit & 7))) & max;
          const level = inverted ? 1 - raw / max : raw / max;
          if (level < 0.4) dark++;
        }
    } else if (colorSpace === "/DeviceRGB" && bits === 8) {
      for (let i = 0; i + 2 < data.length; i += 3) {
        const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!];
        if (r < 96 && g < 96 && b < 96) dark++;
        if (r > 160 && g < 96 && b < 96) red++;
      }
    } else {
      throw new Error(`a page image this reader cannot decode: ${colorSpace}`);
    }
    return { filter, colorSpace, bits, dark, red, total };
  });
}

/** The two-TIFF proof's checks, shared by both image tools' cases. */
async function assertTiffPdf(buf: Buffer, order: "g4-first" | "lzw-first") {
  const doc = await PDFDocument.load(buf);
  expect(doc.getPageCount(), TIFF_FAILS.pages).toBe(4);
  expect(
    doc.getPages().map((p) => {
      const { width, height } = p.getSize();
      return [Math.round(width * 100) / 100, Math.round(height * 100) / 100];
    }),
    TIFF_FAILS.size,
  ).toEqual(Array(4).fill([288, 216]));
  const pages = await tiffPagePixels(buf);
  expect(
    pages.every((p) => p.filter === "/FlateDecode") &&
      pages.filter((p) => p.colorSpace === "/DeviceGray" && p.bits === 1)
        .length === 2,
    `${TIFF_FAILS.lossless}: ${pages.map((p) => `${p.filter} ${p.colorSpace} ${p.bits}`).join(", ")}`,
  ).toBe(true);
  const redPage = order === "g4-first" ? 3 : 1;
  expect(
    pages.map((p) => [p.dark > 300 && p.dark < p.total * 0.3, p.red > 300]),
    TIFF_FAILS.red,
  ).toEqual(pages.map((_, i) => [true, i === redPage]));
}

/** Edit PDF Bookmarks' proof fixture: its upload name and its titles. */
const BOOKMARKED_NAME = "handbook.pdf";
const BOOKMARK_TITLES = {
  renamedFrom: "Chapter One",
  renamedTo: "Introduction",
  deleted: "Draft-Notes-Delete-Me",
  kept: "Chapter Two",
  added: "Appendix",
};
const BOOKMARK_FAILS = {
  outline: "the outline pdf.js reads is not the edited one",
  bytes: "the deleted bookmark's title is still in the file's decoded bytes",
  api: "the page sent a request to /api/ while editing bookmarks",
};

/** Four pages: "Chapter One" p1, the to-be-deleted title p2, "Chapter Two" p3. */
async function bookmarkedForProof(): Promise<Uint8Array> {
  const doc = await blankPages(4);
  addOutline(doc, [
    { title: BOOKMARK_TITLES.renamedFrom, dest: fitDest(doc, 0) },
    { title: BOOKMARK_TITLES.deleted, dest: fitDest(doc, 1) },
    { title: BOOKMARK_TITLES.kept, dest: fitDest(doc, 2) },
  ]);
  return doc.save();
}

/** The outline the proof's edit must produce, as pdf.js lists it. */
const EDITED_OUTLINE = [
  { title: BOOKMARK_TITLES.renamedTo, page: 1 },
  {
    title: BOOKMARK_TITLES.kept,
    page: 3,
    kids: [{ title: BOOKMARK_TITLES.added, page: 4 }],
  },
];

/** Remove Annotations' proof fixture: its upload name and note author. */
const ANNOTATED_NAME = "reviewed.pdf";
const ANNOTATION_AUTHOR = "Ada Review-Proof";
const ANNOTATION_FAILS = {
  listed: "a highlight or a note is still listed on the page",
  link: "the link, which the defaults keep, is not the one annotation left",
  bytes: "the removed note's author is still in the file's decoded bytes",
};

/** One page: a highlight, a note by ANNOTATION_AUTHOR with its pop-up, a link. */
async function annotatedForProof(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const ctx = doc.context;
  const highlight = annot(
    ctx,
    page.ref,
    "Highlight",
    {
      QuadPoints: [40, 340, 140, 340, 40, 320, 140, 320],
      C: [1, 1, 0],
    },
    [40, 320],
  );
  const note = annot(
    ctx,
    page.ref,
    "Text",
    {
      T: ANNOTATION_AUTHOR,
      Contents: "Please reword this paragraph.",
    },
    [200, 320],
  );
  const popup = annot(ctx, page.ref, "Popup", { Parent: note }, [240, 260]);
  (ctx.lookup(note) as PDFDict).set(PDFName.of("Popup"), popup);
  const link = annot(
    ctx,
    page.ref,
    "Link",
    {
      A: ctx.obj({ S: "URI", URI: PDFString.of("https://example.com/") }),
    },
    [40, 200],
  );
  for (const ref of [highlight, note, popup, link]) addToPage(doc, 0, ref);
  return doc.save();
}

export const CASES: Record<string, ToolCase> = {
  "merge-pdf": {
    kind: "merge",
    artifact: "pdf",
    run: async (ctx) => {
      const alpha = Buffer.from(await makeTextPdf("alpha.pdf", { pages: 2 }));
      const beta = Buffer.from(await makeTextPdf("beta.pdf", { pages: 3 }));
      ctx.data["alpha.pdf"] = alpha;
      ctx.data["beta.pdf"] = beta;
      await uploadPayloads(ctx.page, [
        { name: "alpha.pdf", mimeType: "application/pdf", buffer: alpha },
        { name: "beta.pdf", mimeType: "application/pdf", buffer: beta },
      ]);
      await expect(
        ctx.page.getByText("beta.pdf", { exact: true }),
      ).toBeVisible();
      return runAndDownload(
        ctx,
        /merge 2 pdfs/i,
        /pdfs merged/i,
        /download merged pdf/i,
      );
    },
    assert: async (buf) => {
      expect(await pdfPageCount(buf)).toBe(5);
      const texts = await pdfPageTexts(buf);
      expect(texts[0]).toContain(marker("alpha.pdf", 1));
      expect(texts[2]).toContain(marker("beta.pdf", 1));
      expect(texts[4]).toContain(marker("beta.pdf", 3));
    },
    control: async (ctx) => input(ctx, "alpha.pdf"),
  },

  "split-pdf": {
    kind: "split",
    artifact: "zip",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "quarters.pdf", { pages: 4 });
      // Default ranges for 4 pages are "1-2, 3-4" → two files → ZIP.
      return runAndDownload(
        ctx,
        /split into 2 files/i,
        /pdf split/i,
        /download zip \(2 files\)/i,
      );
    },
    assert: async (buf) => {
      const entries = await zipEntries(buf);
      expect(entries.size).toBe(2);
      const parts = [...entries.values()];
      expect(await pdfPageCount(parts[0]!)).toBe(2);
      expect(await pdfPageCount(parts[1]!)).toBe(2);
      expect((await pdfPageTexts(parts[0]!))[0]).toContain(
        marker("quarters.pdf", 1),
      );
      expect((await pdfPageTexts(parts[1]!))[0]).toContain(
        marker("quarters.pdf", 3),
      );
    },
    // A ZIP, not the input PDF: handing this assertion a PDF proves only that
    // the download was an archive. This control IS an archive — of one
    // untouched 4-page document — so the entry count and the per-part page
    // counts are what has to reject it.
    control: async (ctx) => {
      const zip = new JSZip();
      zip.file("quarters.pdf", input(ctx, "quarters.pdf"));
      return zip.generateAsync({ type: "nodebuffer" });
    },
  },

  "rotate-pdf": {
    kind: "rotate",
    artifact: "pdf",
    run: async (ctx) => {
      // A document with something to lose: bookmarks, a filled form field,
      // Title/Author, page labels, /Lang and tag markers. The plain text PDF
      // this case used to upload had none of them, so it stayed green while
      // the tool rebuilt every file and deleted all of them.
      const doc = await PDFDocument.load(
        await makeTextPdf("spin.pdf", { pages: 3 }),
      );
      await addDocumentStructure(doc);
      const bytes = Buffer.from(await doc.save());
      ctx.data["spin.pdf"] = bytes;
      await uploadPayloads(ctx.page, [
        { name: "spin.pdf", mimeType: "application/pdf", buffer: bytes },
      ]);
      await expect(
        ctx.page.getByText("spin.pdf", { exact: true }),
      ).toBeVisible();
      // All pages are selected by default; one "Right" rotates them all 90°.
      await ctx.page.getByRole("button", { name: /^right$/i }).click();
      return runAndDownload(
        ctx,
        /apply rotation/i,
        /pdf rotated/i,
        /download rotated pdf/i,
      );
    },
    assert: async (buf, ctx) => {
      expect(await pdfRotations(buf)).toEqual([90, 90, 90]);
      const before = await readDocumentStructure(input(ctx, "spin.pdf"));
      // Health check: the upload carried structure, so "nothing lost" means
      // something rather than holding over an empty walk.
      expect(before.catalog.size).toBeGreaterThanOrEqual(6);
      expect(before.fields.size).toBe(1);
      expect(
        lostStructure(before, await readDocumentStructure(buf)),
        "members of the uploaded PDF missing from the rotated download",
      ).toEqual([]);
    },
    // Two properties, two controls. The untouched input has every member but
    // no rotation. The rebuild the tool used to ship has the right rotation
    // and lost the structure — it differs from a correct artifact ONLY in
    // what it dropped, so it is what keeps the structure half falsifiable.
    //
    // That rebuild was made with the app's own organizePages(). Its plan here
    // keeps every page once, in order, and since L01 (9a4c5c26, `removesNothing`)
    // such a plan takes organizePages' IN-PLACE path: no copy at all, so the
    // "lossy" control lost nothing and the assertion ACCEPTED it (2026-10-08,
    // integration e2e). Organize's rebuild path still drops the tag tree, as its
    // page says. A control built by the engine under test moves when the engine
    // is fixed. This one is plain pdf-lib: copyPages into a fresh document,
    // which is what the old tool did and still drops every catalog, Info and
    // form member the upload carries.
    control: async (ctx) => {
      const original = input(ctx, "spin.pdf");
      const source = await PDFDocument.load(original);
      const fresh = await PDFDocument.create();
      for (const page of await fresh.copyPages(source, [0, 1, 2])) {
        page.setRotation(degrees(90));
        fresh.addPage(page);
      }
      return [original, Buffer.from(await fresh.save())];
    },
  },

  "remove-pages": {
    kind: "delete-pages",
    artifact: "pdf",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "trim.pdf", { pages: 3 });
      await ctx.page
        .getByRole("button", { name: "Page 2", exact: true })
        .click();
      return runAndDownload(
        ctx,
        /delete 1 page/i,
        /pages removed/i,
        /^download pdf$/i,
      );
    },
    assert: async (buf) => {
      expect(await pdfPageCount(buf)).toBe(2);
      const texts = await pdfPageTexts(buf);
      expect(texts[0]).toContain(marker("trim.pdf", 1));
      expect(texts[1]).toContain(marker("trim.pdf", 3));
      expect(texts.join(" ")).not.toContain(marker("trim.pdf", 2));
    },
    control: async (ctx) => input(ctx, "trim.pdf"),
  },

  "extract-pages": {
    kind: "extract-pages",
    artifact: "pdf",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "pick.pdf", { pages: 3 });
      await ctx.page
        .getByRole("button", { name: "Page 1", exact: true })
        .click();
      await ctx.page
        .getByRole("button", { name: "Page 3", exact: true })
        .click();
      return runAndDownload(
        ctx,
        /extract 2 pages/i,
        /pages extracted/i,
        /^download pdf$/i,
      );
    },
    assert: async (buf) => {
      expect(await pdfPageCount(buf)).toBe(2);
      const texts = await pdfPageTexts(buf);
      expect(texts[0]).toContain(marker("pick.pdf", 1));
      expect(texts[1]).toContain(marker("pick.pdf", 3));
    },
    control: async (ctx) => input(ctx, "pick.pdf"),
  },

  "organize-pages": {
    kind: "organize",
    artifact: "pdf",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "shuffle.pdf", { pages: 3 });
      await ctx.page.getByRole("button", { name: "Reverse" }).click();
      return runAndDownload(
        ctx,
        /apply.*export/i,
        /pages organized/i,
        /download organized pdf/i,
      );
    },
    assert: async (buf) => {
      expect(await pdfPageCount(buf)).toBe(3);
      const texts = await pdfPageTexts(buf);
      expect(texts[0]).toContain(marker("shuffle.pdf", 3));
      expect(texts[2]).toContain(marker("shuffle.pdf", 1));
    },
    control: async (ctx) => input(ctx, "shuffle.pdf"),
  },

  "compress-pdf": {
    kind: "compress",
    artifact: "pdf",
    run: async (ctx) => {
      // Saved WITHOUT object streams so the analyzer's lossless repack has a
      // real, deterministic saving to offer — otherwise the only download is
      // the file unchanged ("Download unchanged PDF").
      await uploadTextPdf(ctx, "bulky.pdf", {
        pages: 4,
        unoptimized: true,
        bodyLines: Array.from({ length: 30 }, (_, i) => {
          return `filler line ${i} — repack me repack me repack me`;
        }),
      });
      const cta = ctx.page.getByRole("button", {
        name: /download optimized pdf/i,
      });
      await expect(cta).toBeVisible();
      return captureDownload(ctx.page, cta);
    },
    assert: async (buf, ctx) => {
      expect(await pdfPageCount(buf)).toBe(4);
      expect(buf.byteLength).toBeLessThan(input(ctx, "bulky.pdf").byteLength);
      expect((await pdfPageTexts(buf))[0]).toContain(marker("bulky.pdf", 1));
    },
    control: async (ctx) => input(ctx, "bulky.pdf"),
  },

  "pdf-to-text": {
    kind: "pdf-to-text",
    artifact: "text",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "prose.pdf", { pages: 2 });
      return runAndDownload(
        ctx,
        /^extract text$/i,
        /text extracted/i,
        /download txt/i,
      );
    },
    assert: async (buf) => {
      const text = buf.toString("utf8");
      // Not a leaked container. The input PDF stores its (uncompressed)
      // content streams with these markers embedded, so the format check is
      // what makes the identity control fail — then the content check makes
      // a wrong extraction fail.
      expect(text).not.toContain("%PDF-");
      expect(text).not.toContain("endstream");
      expect(text).toContain(marker("prose.pdf", 1));
      expect(text).toContain(marker("prose.pdf", 2));
    },
    control: async (ctx) => input(ctx, "prose.pdf"),
  },

  "pdf-to-markdown": {
    kind: "pdf-to-markdown",
    artifact: "text",
    run: async (ctx) => {
      // Its own fixture, not `uploadTextPdf`: that one draws a single line per
      // page, so a converter that collapsed every page into ONE paragraph
      // passed this proof — there was no second block on the page to lose.
      const bytes = Buffer.from(
        await makeStructuredProsePdf("notes.pdf", { pages: 2 }),
      );
      ctx.data["notes.pdf"] = bytes;
      await uploadPayloads(ctx.page, [
        { name: "notes.pdf", mimeType: "application/pdf", buffer: bytes },
      ]);
      await expect(
        ctx.page.getByText("notes.pdf", { exact: true }),
      ).toBeVisible();
      return runAndDownload(
        ctx,
        /create markdown/i,
        /markdown created/i,
        /download md/i,
      );
    },
    assert: async (buf) => {
      const text = buf.toString("utf8");
      expect(text).not.toContain("%PDF-");
      expect(text).not.toContain("endstream");
      // Every heading, paragraph and list item of both pages is its own
      // block — read from the downloaded text the way a renderer splits it.
      expect(structuredProseProblems(text, "notes.pdf", 2)).toEqual([]);
    },
    // The identity control fails on the container; the collapsed control is
    // the pre-geometry output — every word present, every boundary gone —
    // and fails only on structure.
    control: async (ctx) => [
      input(ctx, "notes.pdf"),
      Buffer.from(collapsedStructuredProse("notes.pdf", 2)),
    ],
  },

  "text-to-pdf": {
    kind: "text-to-pdf",
    artifact: "pdf",
    run: async (ctx) => {
      const body = "text-to-pdf-proof :: the quick brown fox";
      ctx.data.body = body;
      await ctx.page
        .getByPlaceholder("Paste or type plain text here…")
        .fill(body);
      return runAndDownload(
        ctx,
        /create pdf/i,
        /pdf created/i,
        /^download pdf$/i,
      );
    },
    assert: async (buf, ctx) => {
      // Normalized: pdfjs returned this line as "the quick brown   fox",
      // splitting one drawn string into separate positioned runs. The claim is
      // that the typed text reached the page, not that the kerning survived.
      expect(normalizeText((await pdfPageTexts(buf)).join(" "))).toContain(
        normalizeText(String(ctx.data.body)),
      );
    },
    // No input file exists; the control is a valid PDF without the typed text.
    control: async () => Buffer.from(await makeTextPdf("unrelated.pdf")),
  },

  "markdown-to-pdf": {
    kind: "markdown-to-pdf",
    artifact: "pdf",
    run: async (ctx) => {
      const heading = "Markdown Proof Heading";
      // A snake_case word and an inline code span: the old inline stripper
      // printed this line as "markdownbodyproof MAXSIZE line". What is
      // expected is what a reader should see, not what was typed.
      const body = "markdown_body_proof `MAX_SIZE` line";
      ctx.data.heading = heading;
      ctx.data.body = "markdown_body_proof MAX_SIZE line";
      ctx.data.cellKey = "proof_cell_key";
      ctx.data.cellValue = "proof_cell_value";
      ctx.data.nested = "nested_proof_child";
      await ctx.page
        .locator("textarea")
        .fill(
          [
            `# ${heading}`,
            "",
            body,
            "",
            "| Key | Value |",
            "| --- | ----- |",
            `| ${ctx.data.cellKey} | ${ctx.data.cellValue} |`,
            "",
            "- parent_proof_item",
            `  - ${ctx.data.nested}`,
          ].join("\n"),
        );
      return runAndDownload(
        ctx,
        /create pdf/i,
        /pdf created/i,
        /^download pdf$/i,
      );
    },
    assert: async (buf, ctx) => {
      const text = normalizeText((await pdfPageTexts(buf)).join(" "));
      expect(text).toContain(normalizeText(String(ctx.data.heading)));
      expect(text).toContain(normalizeText(String(ctx.data.body)));
      expect(text).toContain(String(ctx.data.cellKey));
      expect(text).toContain(String(ctx.data.cellValue));
      expect(text).toContain(String(ctx.data.nested));
      // The table is drawn as a grid, not printed as its own syntax.
      expect(text).not.toMatch(/\|\s*-{3,}|(?:^|\s)-{3,}(?:\s|$)/);
    },
    control: async () => Buffer.from(await makeTextPdf("unrelated.pdf")),
  },

  "jpg-to-pdf": {
    kind: "image-to-pdf",
    artifact: "pdf",
    // A JPG and a PNG in ONE upload, because that is the defect this case
    // was widened for (2026-10-09): until 2026-10-08 JPG to PDF kept only
    // JPEGs, so a mixed pair came back as a 1-page PDF and the PNG was
    // dropped without a word. The PNG is a different size from the JPEG, so
    // a page holding the wrong image cannot pass on its dimensions.
    run: async (ctx) => {
      const jpeg = await makeJpegFixtureInPage(ctx.page, "photo.jpg");
      const png = makePngFixture("art.png", 240, 160);
      ctx.data["photo.jpg"] = jpeg.bytes;
      ctx.data["art.png"] = png.bytes;
      ctx.data.jpgWidth = jpeg.width;
      ctx.data.jpgHeight = jpeg.height;
      ctx.data.pngWidth = png.width;
      ctx.data.pngHeight = png.height;
      await uploadPayloads(ctx.page, [
        { name: "photo.jpg", mimeType: "image/jpeg", buffer: jpeg.bytes },
        { name: "art.png", mimeType: "image/png", buffer: png.bytes },
      ]);
      await expect(
        ctx.page.getByText("photo.jpg", { exact: true }),
      ).toBeVisible();
      await expect(
        ctx.page.getByText("art.png", { exact: true }),
      ).toBeVisible();
      return runAndDownload(
        ctx,
        /create pdf/i,
        /jpg pdf created/i,
        /^download pdf$/i,
      );
    },
    assert: async (buf, ctx) => {
      const pages = await pdfPageImages(buf);
      expect(pages.length, MIXED_IMAGES_PAGES).toBe(2);
      const [first, second] = pages.map((images) => images[0]);
      // Page 1: the JPEG stream itself, DCT-coded, at its native size.
      expect(first?.filter, MIXED_IMAGES_FIRST).toContain("DCTDecode");
      expect(first?.width).toBe(Number(ctx.data.jpgWidth));
      expect(first?.height).toBe(Number(ctx.data.jpgHeight));
      // Page 2: the PNG, Flate-coded (not re-encoded as a JPEG), native size.
      expect(second?.filter, MIXED_IMAGES_SECOND).toContain("FlateDecode");
      expect(second?.width).toBe(Number(ctx.data.pngWidth));
      expect(second?.height).toBe(Number(ctx.data.pngHeight));
    },
    // Three near misses, each differing from the true artifact in ONE way:
    //  1. the old defect — the PNG dropped, one page holding the JPEG;
    //  2. both pages DCT — the PNG re-encoded as a JPEG on the way in;
    //  3. the right images in the wrong order.
    control: async (ctx) => {
      const jpg = {
        bytes: ctx.data["photo.jpg"] as Buffer,
        format: "jpg" as const,
      };
      const png = {
        bytes: ctx.data["art.png"] as Buffer,
        format: "png" as const,
      };
      return [
        Buffer.from(await makeImagePagesPdf([jpg])),
        Buffer.from(await makeImagePagesPdf([jpg, jpg])),
        Buffer.from(await makeImagePagesPdf([png, jpg])),
      ];
    },
    rejectsBecause: [
      MIXED_IMAGES_PAGES,
      MIXED_IMAGES_SECOND,
      MIXED_IMAGES_FIRST,
    ],
  },

  "png-to-pdf": {
    kind: "image-to-pdf",
    artifact: "pdf",
    run: async (ctx) => {
      const png = makePngFixture("art.png");
      ctx.data["art.png"] = png.bytes;
      ctx.data.imageWidth = png.width;
      ctx.data.imageHeight = png.height;
      await uploadPayloads(ctx.page, [
        { name: "art.png", mimeType: "image/png", buffer: png.bytes },
      ]);
      await expect(
        ctx.page.getByText("art.png", { exact: true }),
      ).toBeVisible();
      return runAndDownload(
        ctx,
        /create pdf/i,
        /png pdf created/i,
        /^download pdf$/i,
      );
    },
    assert: async (buf, ctx) => {
      expect(await pdfPageCount(buf)).toBe(1);
      const images = await pdfImages(buf);
      expect(images.length).toBeGreaterThanOrEqual(1);
      const embedded = images[0]!;
      expect(embedded.width).toBe(Number(ctx.data.imageWidth));
      expect(embedded.height).toBe(Number(ctx.data.imageHeight));
    },
    control: async () => [
      Buffer.from(await makeTextPdf("no-image.pdf")),
      Buffer.from((await makeImageBearingPdf("other-image.pdf")).pdf),
    ],
  },

  "pdf-to-jpg": {
    kind: "pdf-to-image",
    artifact: "jpg",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "poster.pdf", { pages: 1 });
      return runAndDownload(
        ctx,
        /render 1 page/i,
        /1 jpg image ready/i,
        /^download jpg$/i,
      );
    },
    assert: async (buf, ctx) => {
      expectMagic(buf, "jpg");
      const stats = await decodeImageInPage(ctx.page, buf, "image/jpeg");
      expectRasterSize(stats, 320, 240);
      // The fixture's black rectangle covers ~17% of the page. A well-formed
      // but BLANK render (the wasmUrl defect class) fails here.
      expect(stats.inkPixels / stats.totalPixels).toBeGreaterThan(0.1);
    },
    // A blank JPEG at the RIGHT size, not the input PDF: the container check
    // would reject a PDF on its own, which would prove only that the download
    // was a JPEG. This control differs from a correct artifact in exactly one
    // property — whether the page was actually drawn.
    control: async (ctx) =>
      makeBlankImageInPage(
        ctx.page,
        "image/jpeg",
        Math.round(320 * rasterScale()),
        Math.round(240 * rasterScale()),
      ),
  },

  "pdf-to-png": {
    kind: "pdf-to-image",
    artifact: "png",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "plate.pdf", { pages: 1 });
      return runAndDownload(
        ctx,
        /render 1 page/i,
        /1 png image ready/i,
        /^download png$/i,
      );
    },
    assert: async (buf, ctx) => {
      expectMagic(buf, "png");
      const stats = await decodeImageInPage(ctx.page, buf, "image/png");
      expectRasterSize(stats, 320, 240);
      expect(stats.inkPixels / stats.totalPixels).toBeGreaterThan(0.1);
    },
    control: async (ctx) =>
      makeBlankImageInPage(
        ctx.page,
        "image/png",
        Math.round(320 * rasterScale()),
        Math.round(240 * rasterScale()),
      ),
  },

  "page-numbers": {
    kind: "page-numbers",
    artifact: "pdf",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "paged.pdf", { pages: 3 });
      // A non-default option, driven through the disclosure the page shows:
      // the cover is counted but not stamped. Until 2026-10-24 this case ran
      // the defaults only, so an option the runner dropped on the way to the
      // engine could not turn it red.
      await ctx.page
        .getByRole("button", { name: /pages, font and color/i })
        .click();
      await ctx.page
        .getByRole("checkbox", { name: /leave the cover unnumbered/i })
        .check();
      return runAndDownload(
        ctx,
        /add page numbers/i,
        /page numbers added/i,
        /download numbered pdf/i,
      );
    },
    assert: async (buf) => {
      const texts = await pdfPageTexts(buf);
      expect(texts.length).toBe(3);
      expect(normalizeText(texts[0]!), "the cover is unnumbered").not.toMatch(
        /Page \d+ of/,
      );
      expect(texts[1]).toContain("Page 2 of 3");
      expect(texts[2]).toContain("Page 3 of 3");
    },
    // The input (no numbers at all), and the DEFAULT run — numbered from the
    // cover — which differs from the right artifact only in the option this
    // case drives.
    control: async (ctx) => [
      input(ctx, "paged.pdf"),
      Buffer.from(await addPageNumbers(input(ctx, "paged.pdf"))),
    ],
    rejectsBecause: ["Page 2 of 3", "the cover is unnumbered"],
  },

  "watermark-pdf": {
    kind: "watermark",
    artifact: "pdf",
    run: async (ctx) => {
      // LETTER, not the 320x240 default. History: the runner's default
      // watermark is 60pt "CONFIDENTIAL" — about 480pt wide — and the engine
      // used to draw it at that size on any page, so on the small fixture it
      // hung off both edges and pdfjs (which omits glyphs outside the page box
      // from getTextContent) extracted "NFIDENTIAL" at tilt 45 and
      // "ONFIDENTIA" at tilt 0. This comment called that a fixture too small
      // for the defaults, not an engine defect. It WAS an engine defect — a
      // real A6 page or a long company name hit it — and the engine now
      // shrinks the text to fit each page's visible box and the result panel
      // says how many pages it shrank (src/lib/pdf/watermark.test.ts sweeps
      // every pdf-lib page size through pdfjs). LETTER stays so this proof
      // exercises the unshrunk, full-size path; asserting a truncated string
      // would still pin the wrong behaviour.
      await uploadTextPdf(ctx, "stamped.pdf", { pages: 3, size: LETTER });
      // Default watermark text is CONFIDENTIAL; the fixture never contains it.
      // Two non-default options (2026-10-24): Tile, and Selected pages 2-3,
      // so page 1 must come back clean and pages 2-3 must carry several
      // whole copies.
      await ctx.page
        .getByRole("checkbox", { name: /tile across the page/i })
        .check();
      await ctx.page.getByRole("button", { name: /pages and layer/i }).click();
      await ctx.page.getByRole("radio", { name: /selected pages/i }).click();
      await ctx.page.getByLabel(/^pages \(1–3\)/i).fill("2-3");
      return runAndDownload(
        ctx,
        /add watermark/i,
        /watermark added/i,
        /download watermarked pdf/i,
      );
    },
    assert: async (buf) => {
      const texts = await pdfPageTexts(buf);
      expect(texts.length).toBe(3);
      const copies = (text: string) =>
        normalizeText(text).split("CONFIDENTIAL").length - 1;
      expect(copies(texts[0]!), "page 1 was not listed").toBe(0);
      // Listed pages, whole word, more than once — a tile that collapsed to
      // the single centred mark, or a list that stamped page 2 only, fails.
      for (const index of [1, 2]) {
        expect(
          copies(texts[index]!),
          `tiled on page ${index + 1}`,
        ).toBeGreaterThan(1);
      }
      for (const [index, text] of texts.entries()) {
        expect(normalizeText(text)).toContain(marker("stamped.pdf", index + 1));
      }
    },
    // The input (no mark), the default run (every page, one copy each), and
    // a tiled run on every page: each differs from the right artifact in one
    // of the two options this case drives.
    control: async (ctx) => [
      input(ctx, "stamped.pdf"),
      Buffer.from(
        await addWatermark(input(ctx, "stamped.pdf"), "CONFIDENTIAL"),
      ),
      Buffer.from(
        await addWatermark(input(ctx, "stamped.pdf"), "CONFIDENTIAL", {
          position: "tile",
        }),
      ),
    ],
    rejectsBecause: [
      "tiled on page 2",
      "page 1 was not listed",
      "page 1 was not listed",
    ],
  },

  "header-footer": {
    kind: "header-footer",
    artifact: "pdf",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "framed.pdf", { pages: 2 });
      await ctx.page
        .getByLabel("Header center", { exact: true })
        .fill("E2E-HEADER-MARK");
      // Default footer stays "Page {n} of {total}".
      return runAndDownload(
        ctx,
        /add header & footer/i,
        /header & footer added/i,
        /^download pdf$/i,
      );
    },
    assert: async (buf) => {
      const texts = await pdfPageTexts(buf);
      expect(texts[0]).toContain("E2E-HEADER-MARK");
      expect(texts[0]).toContain("Page 1 of 2");
      expect(texts[1]).toContain("Page 2 of 2");
    },
    control: async (ctx) => input(ctx, "framed.pdf"),
  },

  "crop-pdf": {
    kind: "crop",
    artifact: "pdf",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "trimmed.pdf", { pages: 2 });
      // Default margins: 24pt on every side.
      return runAndDownload(
        ctx,
        /^crop pdf$/i,
        /pdf cropped/i,
        /download cropped pdf/i,
      );
    },
    assert: async (buf) => {
      const boxes = await pdfCropBoxes(buf);
      expect(boxes.length).toBe(2);
      for (const box of boxes) {
        expect(box.width).toBeCloseTo(320 - 48, 1);
        expect(box.height).toBeCloseTo(240 - 48, 1);
      }
    },
    control: async (ctx) => input(ctx, "trimmed.pdf"),
  },

  "sign-pdf": {
    kind: "sign",
    artifact: "pdf",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "contract.pdf", { pages: 1 });
      // A typed signature, so the artifact assertion can extract its text;
      // the drawn-signature path stays a named gap. Since 2026-10-24 through
      // the shared editor's signature panel and a click on the page; was the
      // form's "Your signature" field and its "Sign PDF" button.
      await placeTypedSignature(ctx.page, "Ada Sign-Proof");
      return runAndDownload(
        ctx,
        /apply & download/i,
        /pdf signed/i,
        /download signed pdf/i,
      );
    },
    assert: async (buf) => {
      expect((await pdfPageTexts(buf))[0]).toContain("Ada Sign-Proof");
    },
    control: async (ctx) => input(ctx, "contract.pdf"),
  },

  "flatten-pdf": {
    kind: "flatten",
    artifact: "pdf",
    run: async (ctx) => {
      const bytes = Buffer.from(await makeFormPdf("form.pdf"));
      ctx.data["form.pdf"] = bytes;
      await uploadPayloads(ctx.page, [
        { name: "form.pdf", mimeType: "application/pdf", buffer: bytes },
      ]);
      await expect(
        ctx.page.getByText(/found 2 fillable form fields/i),
      ).toBeVisible();
      return runAndDownload(
        ctx,
        /flatten form fields/i,
        /form fields flattened/i,
        /download flattened pdf/i,
      );
    },
    assert: async (buf) => {
      const form = await pdfFormSnapshot(buf);
      expect(form.fieldNames).toEqual([]);
      // The value is baked into static page content, not lost.
      expect((await pdfPageTexts(buf))[0]).toContain("Ada Lovelace");
    },
    control: async (ctx) => input(ctx, "form.pdf"),
  },

  "overlay-pdf": {
    kind: "overlay",
    artifact: "pdf",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "base.pdf", { pages: 2 });
      const stamp = Buffer.from(
        await makeTextPdf("letterhead.pdf", { pages: 1 }),
      );
      ctx.data["letterhead.pdf"] = stamp;
      // The base dropzone is gone once the base PDF loads; the remaining
      // picker belongs to the overlay zone.
      await uploadPayloads(ctx.page, [
        { name: "letterhead.pdf", mimeType: "application/pdf", buffer: stamp },
      ]);
      await expect(
        ctx.page.getByText("letterhead.pdf", { exact: true }),
      ).toBeVisible();
      return runAndDownload(
        ctx,
        /overlay onto 2 pages/i,
        /overlay applied/i,
        /download overlaid pdf/i,
      );
    },
    assert: async (buf) => {
      expect(await pdfPageCount(buf)).toBe(2);
      const texts = await pdfPageTexts(buf);
      expect(texts[0]).toContain(marker("base.pdf", 1));
      expect(texts[0]).toContain(marker("letterhead.pdf", 1));
      expect(texts[1]).toContain(marker("base.pdf", 2));
      expect(texts[1]).toContain(marker("letterhead.pdf", 1));
    },
    control: async (ctx) => input(ctx, "base.pdf"),
  },

  "grayscale-pdf": {
    kind: "grayscale",
    artifact: "pdf",
    run: async (ctx) => {
      // A COLOUR fixture. With the default black-ink fixture "the output has
      // no colour" is already true of the input, so the assertion would pass
      // on an engine that did nothing to the pixels.
      //
      // It carries its own /Title, so the output's title is exercised on the
      // source-title branch, read by pdf.js in the browser: the one hop of the
      // title chain the Node tests do not run in a real browser engine.
      await uploadTextPdf(ctx, GRAYSCALE_SOURCE, {
        pages: 2,
        colorful: true,
        title: "Colour Proof Sheet",
      });
      return runAndDownload(
        ctx,
        /convert to grayscale/i,
        /grayscale pdf ready/i,
        /download grayscale pdf/i,
      );
    },
    assert: async (buf, ctx) => {
      expect(await pdfPageCount(buf)).toBe(2);
      // Genuinely rasterized: page content became embedded images and the
      // input's selectable text is gone.
      const images = await pdfImages(buf);
      expect(images.length).toBeGreaterThanOrEqual(2);
      const texts = await pdfPageTexts(buf);
      expect(texts.join("").trim()).toBe("");

      // The pixels, not just the structure. "Contains images and no text" is
      // equally true of two blank white pages — which is exactly what the
      // pdfjs wasmUrl defect produced through this same rasterizer. Every page
      // image is decoded, whether it was stored as a JPEG or a Flate plane.
      const stats = await decodeEmbeddedPageImages(ctx.page, buf);
      expect(stats.length).toBeGreaterThanOrEqual(2);
      for (const page of stats) {
        // Ink: the drawn blocks cover ~35% of the page and go mid-grey.
        expect(
          (page.totalPixels - page.whitePixels) / page.totalPixels,
          "the rendered page is blank",
        ).toBeGreaterThan(0.1);
        // And it is grey: the red and blue blocks must have lost their hue.
        expect(
          (page.redPixels + page.bluePixels) / page.totalPixels,
          "saturated colour survived a grayscale conversion",
        ).toBeLessThan(0.01);
      }

      // And the file DECLARES itself grayscale. Neutral pixels in a DeviceRGB
      // image pass both checks above — that is what this tool shipped until
      // its pages became DeviceGray — and a print driver, a print shop's
      // preflight or Acrobat's Output Preview still calls that file colour.
      // Checked LAST so the two controls above still fail on their own
      // property rather than on this one.
      for (const image of images) {
        expect(image.colorSpace, "a page image is not DeviceGray").toBe(
          "/DeviceGray",
        );
        if (image.filter?.includes("DCTDecode")) {
          expect(
            jpegComponentCount(image.bytes),
            "a DeviceGray JPEG whose frame header is not one-component",
          ).toBe(1);
        }
      }

      // And it is titled after what was uploaded, not "Grayscale PDF" like
      // every output before it. Derived from the bytes this run uploaded, so
      // the expectation cannot drift from the fixture. Checked after the
      // colour-space block so the first three controls keep failing on their
      // own property.
      const source = ctx.data[GRAYSCALE_SOURCE];
      if (!Buffer.isBuffer(source))
        throw new Error("the uploaded source's bytes were not recorded");
      const sourceTitle = (await PDFDocument.load(source)).getTitle();
      expect(
        sourceTitle,
        "the source carries no /Title, so only the file-name fallback is exercised",
      ).toBeTruthy();
      const title = (await PDFDocument.load(buf)).getTitle();
      expect(title, "the output lost the source's title").toContain(
        sourceTitle,
      );
      expect(title).toBe(grayscaleTitle(sourceTitle, GRAYSCALE_SOURCE));
    },
    // Four controls, one per claimed property: a rasterized output that
    // rendered nothing, one that kept its colour, one that LOOKS grey but is a
    // three-component (DeviceRGB) image — the pre-fix pages exactly — and a
    // correct DeviceGray artifact carrying the pre-fix title.
    control: async (ctx) => {
      const size: [number, number] = [320, 240];
      const colour = await makeJpegFixtureInPage(
        ctx.page,
        "colour-control.jpg",
        320,
        240,
      );
      return [
        await makeRasterizedPdf(
          await makeBlankImageInPage(ctx.page, "image/jpeg", 320, 240),
          2,
          size,
        ),
        await makeRasterizedPdf(colour.bytes, 2, size),
        await makeRasterizedPdf(
          await makeNeutralInkJpegInPage(ctx.page, 320, 240),
          2,
          size,
        ),
        await makeGrayArtifactTitled(grayscaleTitle(null, undefined), size),
      ];
    },
  },

  "redact-pdf": {
    kind: "redact",
    artifact: "pdf",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "secret.pdf", { pages: 2, size: REDACT_PAGE });
      // WHITE, deliberately. The fixture's black block sits under most of the
      // default box, so a black fill cannot be told from a box that was never
      // painted — that is exactly how the previous version of this proof
      // passed with no paint at all. White over black can only come from the
      // paint. (The black fill's paint is pinned by
      // src/lib/pdf/redact-paint.test.ts, which reads the canvas directly.)
      const white = ctx.page
        .getByRole("radiogroup", { name: /redaction fill/i })
        .getByRole("radio", { name: /^white$/i });
      await white.click();
      await expect(white).toHaveAttribute("aria-checked", "true");
      const addArea = ctx.page.getByRole("button", { name: /add area/i });
      await expect(addArea).toBeEnabled();
      await addArea.click();
      await expect(
        ctx.page.getByRole("button", { name: /remove redaction area 1/i }),
      ).toBeVisible();
      return runAndDownload(
        ctx,
        /^redact pdf$/i,
        /redacted pdf ready/i,
        /download redacted pdf/i,
      );
    },
    assert: async (buf, ctx) => {
      expect(await pdfPageCount(buf)).toBe(2);
      // Redaction rasterizes: no selectable text may survive (that is the
      // guarantee), and each page must carry a real rendered image.
      const texts = await pdfPageTexts(buf);
      expect(texts.join("").trim()).toBe("");
      expect((await pdfImages(buf)).length).toBeGreaterThanOrEqual(2);

      // "No text and some images" also describes two blank pages, and whole-
      // page ink counts describe the FIXTURE: its own black block is 17% of
      // the page and sits under the default box, so they passed with the paint
      // deleted. Every check below is about a REGION, located from the
      // runner's own default box and the fixture's own block definition.
      const { box, overBlock, blockOutsideBox } = redactRegions();
      // Inset 8px: one JPEG block. The box borders the fixture's black block
      // on two sides, and DCT ringing stays inside the 8x8 block that holds
      // the edge — a 3px inset would let it decide the 98% verdict.
      const [first, second] = await decodePageRegions(
        ctx.page,
        buf,
        [box, overBlock, blockOutsideBox],
        8,
      );
      if (!first || !second) throw new Error("expected two decoded pages");
      const ratio = (n: number, of: { totalPixels: number }) =>
        n / of.totalPixels;

      // Page 2 has no box: it was rendered, and the fixture's ink really is
      // where the box goes. Without this, (a) could pass on a blank render.
      expect(
        ratio(
          second.whole.totalPixels - second.whole.whitePixels,
          second.whole,
        ),
        REDACT_FAILS.blankRender,
      ).toBeGreaterThan(0.1);
      expect(
        ratio(second.regions[1]!.inkPixels, second.regions[1]!),
        REDACT_FAILS.noInkUnderBox,
      ).toBeGreaterThan(0.9);

      // (a) The box: on page 1 it is the chosen fill, over ink that page 2
      //     shows is there. A no-op paint leaves it ~80% black.
      const onBox = first.regions[0]!;
      expect(
        ratio(onBox.whitePixels, onBox),
        REDACT_FAILS.unpainted,
      ).toBeGreaterThan(0.98);

      // (c) Only the box changed: the fixture's block, where it sticks out of
      //     the box, is still solid ink on page 1. Catches a paint that
      //     whitewashed the page, and a render that produced nothing.
      const outside = first.regions[2]!;
      expect(
        ratio(outside.inkPixels, outside),
        REDACT_FAILS.overpainted,
      ).toBeGreaterThan(0.9);
    },
    // One control per property, each run through the assertion above:
    //  1. a well-formed 2-page raster that rendered nothing;
    //  2. the fixture rendered faithfully with NO box painted — the output of
    //     a no-op paint, and what the old whole-page ink checks accepted;
    //  3. page 1 whitewashed entirely (box "painted" over everything), page 2
    //     faithful — (a) and page 2's checks pass, so only (c) can reject it.
    // Each carries one image PER PAGE, like the real output, at the real
    // output's px/pt scale. Both were once wrong, and both times the control
    // was still "rejected" — for a reason that says nothing about rendering:
    //  - one image shared across both pages tripped the "at least two
    //    images" check before any pixel was read;
    //  - then a 320x240 px blank for a 320x240 pt page (1 px/pt) left the
    //    12pt band of region (c) at 12 px, which the 8px inset on each side
    //    shrinks to nothing, so decodePageRegions threw "covers no pixels"
    //    and the page-2 blank check below it never ran.
    // `rejectsBecause` now pins each control to its check's message, so a
    // control that dies on a precondition is red, not "rejected".
    control: async (ctx) => {
      const scale = 150 / 72;
      const unpainted = await makeRasterPageInPage(
        ctx.page,
        REDACT_PAGE,
        scale,
        [{ rect: inkBlockRect(REDACT_PAGE), color: "#000000" }],
      );
      const whitewashed = await makeRasterPageInPage(
        ctx.page,
        REDACT_PAGE,
        scale,
        [],
      );
      // A well-formed render of nothing: the same all-white page as
      // `whitewashed`, on BOTH pages, so page 2's own checks must reject it.
      return [
        await makeRasterizedPdf([whitewashed, whitewashed], 2, REDACT_PAGE),
        await makeRasterizedPdf([unpainted, unpainted], 2, REDACT_PAGE),
        await makeRasterizedPdf([whitewashed, unpainted], 2, REDACT_PAGE),
      ];
    },
    rejectsBecause: [
      REDACT_FAILS.blankRender,
      REDACT_FAILS.unpainted,
      REDACT_FAILS.overpainted,
    ],
  },

  "fill-forms": {
    kind: "fill-forms",
    artifact: "pdf",
    run: async (ctx) => {
      const bytes = Buffer.from(await makeFormPdf("intake.pdf"));
      ctx.data["intake.pdf"] = bytes;
      await uploadPayloads(ctx.page, [
        { name: "intake.pdf", mimeType: "application/pdf", buffer: bytes },
      ]);
      await expect(ctx.page.getByText("e2e.name")).toBeVisible();
      // Overwrite the prefilled value so the artifact provably changed.
      await ctx.page
        .getByPlaceholder("Type here…")
        .first()
        .fill("Grace Hopper-E2E");
      return runAndDownload(
        ctx,
        /^fill form$/i,
        /form filled/i,
        /download filled pdf/i,
      );
    },
    assert: async (buf) => {
      const form = await pdfFormSnapshot(buf);
      expect(form.textValues["e2e.name"]).toBe("Grace Hopper-E2E");
    },
    control: async (ctx) => input(ctx, "intake.pdf"),
  },

  "create-forms": {
    kind: "create-forms",
    artifact: "pdf",
    run: async (ctx) => {
      // Tall page: the default field draft sits at y=700.
      await uploadTextPdf(ctx, "blank.pdf", { pages: 1, size: [612, 792] });
      // One text-field draft ("field_1") exists by default and validates.
      return runAndDownload(
        ctx,
        /^create form$/i,
        /fillable form ready/i,
        /download form pdf/i,
      );
    },
    assert: async (buf) => {
      const form = await pdfFormSnapshot(buf);
      expect(form.fieldNames).toContain("field_1");
    },
    control: async (ctx) => input(ctx, "blank.pdf"),
  },

  "annotate-pdf": {
    kind: "annotate",
    artifact: "pdf",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "markup.pdf", { pages: 1, size: [612, 792] });
      // The note draws TEXT, which the artifact assertion can extract.
      // Since 2026-10-24 through the shared editor (Note in its Mark up
      // group); was the form's Note radio, "Note text" and "Add markup".
      await placeEditorText(ctx.page, "E2E-NOTE-MARK", "Note");
      return runAndDownload(
        ctx,
        /apply & download/i,
        /annotated pdf ready/i,
        /download annotated pdf/i,
      );
    },
    assert: async (buf) => {
      expect((await pdfPageTexts(buf))[0]).toContain("E2E-NOTE-MARK");
    },
    control: async (ctx) => input(ctx, "markup.pdf"),
  },

  "edit-pdf": {
    kind: "edit",
    artifact: "pdf",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "revise.pdf", { pages: 1, size: [612, 792] });
      // The WYSIWYG editor (since 2026-10-24): choose Text, click on the
      // drawn page, type, leave the box. Was the coordinate form's "Text"
      // field and "Add to page".
      await ctx.page.getByRole("button", { name: "Text", exact: true }).click();
      const sheet = ctx.page.locator('[data-editor-page="0"]');
      await sheet.scrollIntoViewIfNeeded();
      const box = (await sheet.boundingBox())!;
      await ctx.page.mouse.click(box.x + box.width * 0.2, box.y + 60);
      await ctx.page.keyboard.type("E2E-EDIT-MARK");
      await ctx.page.keyboard.press("Escape");
      return runAndDownload(
        ctx,
        /apply & download/i,
        /edited pdf ready/i,
        /download edited pdf/i,
      );
    },
    assert: async (buf) => {
      expect((await pdfPageTexts(buf))[0]).toContain("E2E-EDIT-MARK");
    },
    control: async (ctx) => input(ctx, "revise.pdf"),
  },

  "pdf-to-tiff": {
    kind: "pdf-to-tiff",
    artifact: "tiff",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "plate.pdf", { pages: 2 });
      return runAndDownload(
        ctx,
        /convert 2 pages/i,
        /tiff ready, 2 pages/i,
        /^download tiff$/i,
      );
    },
    assert: async (buf) => {
      expectMagic(buf, "tiff");
      const bytes = new Uint8Array(buf);
      const pages = readTiffPages("out.tif", bytes);
      expect(pages, "one TIFF page per page").toHaveLength(2);
      for (const page of pages) {
        expect([page.width, page.height, page.dpi?.x]).toEqual([
          1333, 1000, 300,
        ]);
        const rgba = tiffRasterRgba(
          await decodeTiffPage("out.tif", bytes, page),
        );
        let ink = 0;
        for (let i = 0; i < rgba.length; i += 4) if (rgba[i]! < 128) ink++;
        expect(ink / (rgba.length / 4), PAGE_DRAWN).toBeGreaterThan(0.1);
      }
    },
    // A TIFF of one page of the two, and two pages with nothing drawn.
    control: async () => {
      const sheet = (black: boolean): EncodedTiffPage => {
        const plane = new Uint8Array(1333 * 1000).fill(255);
        if (black) plane.fill(0, 0, plane.length / 2);
        const strip = encodeTiffBilevel(plane, 1333, 1000, 128);
        return {
          mode: "bw",
          width: 1333,
          height: 1000,
          dpi: 300,
          rowsPerStrip: 1000,
          strips: [strip.byteLength],
          data: new Blob([strip as BlobPart]),
        };
      };
      const file = async (pages: EncodedTiffPage[]) =>
        Buffer.from(await assembleTiff(pages).arrayBuffer());
      return [
        await file([sheet(true)]),
        await file([sheet(false), sheet(false)]),
      ];
    },
  },

  "pdf-to-html": {
    kind: "pdf-to-html",
    artifact: "html",
    run: async (ctx) => {
      const bytes = Buffer.from(
        await makeStructuredProsePdf("leaflet.pdf", { pages: 2 }),
      );
      ctx.data["leaflet.pdf"] = bytes;
      await uploadPayloads(ctx.page, [
        { name: "leaflet.pdf", mimeType: "application/pdf", buffer: bytes },
      ]);
      await expect(
        ctx.page.getByText("leaflet.pdf", { exact: true }),
      ).toBeVisible();
      return runAndDownload(
        ctx,
        /^convert to html$/i,
        /html file ready/i,
        /^download html$/i,
      );
    },
    assert: async (buf) => {
      expectMagic(buf, "html");
      const text = buf.toString("utf8");
      const count = (part: string) => text.split(part).length - 1;
      // Two pages of the same prose, each part as its own element.
      expect(count(`>${STRUCTURED_PROSE.heading}</h1>`)).toBe(2);
      for (const { text: words } of STRUCTURED_PROSE.paragraphs)
        expect(count(`<p>${words}</p>`), words).toBe(2);
      for (const { text: words } of STRUCTURED_PROSE.bullets)
        expect(count(`<li>${words}</li>`), words).toBe(2);
      expect(count("<ul>")).toBe(2);
      expect(text).toContain(marker("leaflet.pdf", 2));
    },
    // The right words, one of the two pages.
    control: async () =>
      Buffer.from(
        `<!DOCTYPE html><html><body><h1>${STRUCTURED_PROSE.heading}</h1></body></html>`,
      ),
  },

  "pdf-to-epub": {
    kind: "pdf-to-epub",
    artifact: "zip",
    run: async (ctx) => {
      const bytes = Buffer.from(
        await makeStructuredProsePdf("novella.pdf", { pages: 2 }),
      );
      ctx.data["novella.pdf"] = bytes;
      await uploadPayloads(ctx.page, [
        { name: "novella.pdf", mimeType: "application/pdf", buffer: bytes },
      ]);
      await expect(
        ctx.page.getByText("novella.pdf", { exact: true }),
      ).toBeVisible();
      return runAndDownload(
        ctx,
        /^convert to epub$/i,
        /epub ready/i,
        /^download epub$/i,
      );
    },
    assert: async (buf) => {
      expectMagic(buf, "zip");
      expect(buf.subarray(30, 58).toString("latin1")).toBe(
        "mimetypeapplication/epub+zip",
      );
      const opened = openEpub(new Uint8Array(buf));
      if (!opened.ok) throw new Error(JSON.stringify(opened.refusal));
      const { book } = opened;
      expect(book.title).toBe("novella");
      expect(book.toc.map((entry) => entry.title)).toEqual([
        STRUCTURED_PROSE.heading,
        STRUCTURED_PROSE.heading,
      ]);
      const text = book.chapters
        .map(({ path }) => new TextDecoder().decode(book.zip.read(path)!))
        .join("\n");
      for (const { text: words } of STRUCTURED_PROSE.paragraphs)
        expect(text.split(`<p>${words}</p>`), words).toHaveLength(3);
      expect(text).toContain(marker("novella.pdf", 2));
    },
    // A ZIP that opens and is no book.
    control: async () => {
      const zip = new JSZip();
      zip.file("mimetype", "application/epub+zip");
      return zip.generateAsync({ type: "nodebuffer" });
    },
  },

  "extract-images": {
    kind: "extract-images",
    artifact: "png",
    run: async (ctx) => {
      const fixture = await makeImageBearingPdf("gallery.pdf");
      const bytes = Buffer.from(fixture.pdf);
      ctx.data["gallery.pdf"] = bytes;
      ctx.data.imageWidth = fixture.imageWidth;
      ctx.data.imageHeight = fixture.imageHeight;
      await uploadPayloads(ctx.page, [
        { name: "gallery.pdf", mimeType: "application/pdf", buffer: bytes },
      ]);
      await expect(
        ctx.page.getByText("gallery.pdf", { exact: true }),
      ).toBeVisible();
      return runAndDownload(
        ctx,
        /^extract images$/i,
        /1 image extracted/i,
        /download image/i,
      );
    },
    assert: async (buf, ctx) => {
      expectMagic(buf, "png");
      const stats = await decodeImageInPage(ctx.page, buf, "image/png");
      expect(stats.width).toBe(Number(ctx.data.imageWidth));
      expect(stats.height).toBe(Number(ctx.data.imageHeight));
      // The fixture image is a red/blue split; a decode that reaches the real
      // pixels sees both halves.
      expect(stats.redPixels / stats.totalPixels).toBeGreaterThan(0.3);
      expect(stats.bluePixels / stats.totalPixels).toBeGreaterThan(0.3);
    },
    // A PNG of the right size carrying nothing — the extracted-but-blank case.
    // The input PDF would be rejected by the PNG magic check alone.
    control: async (ctx) =>
      makeBlankImageInPage(
        ctx.page,
        "image/png",
        Number(ctx.data.imageWidth),
        Number(ctx.data.imageHeight),
      ),
  },

  "compare-pdf": {
    kind: "compare",
    artifact: "text",
    run: async (ctx) => {
      const left = Buffer.from(
        await makeTextPdf("left.pdf", { pages: 1, bodyLines: ["shared line"] }),
      );
      const right = Buffer.from(
        await makeTextPdf("right.pdf", {
          pages: 1,
          bodyLines: ["shared line", "only-in-right-line"],
        }),
      );
      ctx.data["left.pdf"] = left;
      ctx.data["right.pdf"] = right;
      await uploadPayloads(ctx.page, [
        { name: "left.pdf", mimeType: "application/pdf", buffer: left },
        { name: "right.pdf", mimeType: "application/pdf", buffer: right },
      ]);
      // In the panel: How it works quotes the same words in a step's text,
      // in the HTML (one press away) since 2026-10-23.
      await expect(
        ctx.page.locator("[data-tool-panel]").getByText("2/2 selected"),
      ).toBeVisible();
      return runAndDownload(
        ctx,
        /compare pdfs/i,
        /differences found/i,
        /download comparison report/i,
      );
    },
    assert: async (buf) => {
      const report = buf.toString("utf8");
      expect(report).not.toContain("%PDF-");
      expect(report).toContain("left.pdf");
      expect(report).toContain("right.pdf");
      // The differing line must be flagged AS AN ADDITION. Without the "+" the
      // assertion is satisfied by a report that merely echoes both documents'
      // text, which is what a diff that found nothing would also produce.
      //
      // INVERTED 2026-11-14 (audit compare-pdf#4), history kept: the report
      // used to print every line of both files under "Diff:", and this case
      // asserted only the "+" line in it. The report lists only changes now,
      // each under a page header, so the header is asserted too — and the
      // control below became the OLD full dump, which must fail on it.
      expect(report).toMatch(/^@@ Pages? \d+(-\d+)? -> pages? \d+(-\d+)? @@$/m);
      expect(report).toMatch(/^\+ .*only-in-right-line/m);
      expect(report).toContain("Selectable text identical: no");
      expect(report).not.toContain("No selectable-text differences found.");
    },
    // The report as it was until 2026-11-14: every line under "Diff:", the
    // "+" line among them, and no page header. It names both files and
    // flags the addition, so only the header assertion can fail it. (Until
    // then the control was a report that found nothing.)
    control: async () =>
      Buffer.from(
        [
          "PDF comparison: left.pdf vs right.pdf",
          "Selectable text identical: no",
          "Changed lines: 1 (1 added, 0 removed)",
          "",
          "Diff:",
          "  shared line",
          "+ only-in-right-line",
        ].join("\n"),
        "utf8",
      ),
  },

  "scan-to-pdf": {
    kind: "scan",
    artifact: "pdf",
    // Two photos in one pick: a JPEG whose pixels are stored LANDSCAPE
    // (30 × 20) with an EXIF Orientation 6 tag — a portrait phone photo, as
    // phones save one — and a wide PNG. Black & white is chosen, so each page
    // must come back as a 1-bit image, upright, filling an A4 page.
    run: async (ctx) => {
      const png = makePngFixture("page-2.png", 240, 160);
      ctx.data["page-2.png"] = png.bytes;
      await uploadPayloads(ctx.page, [
        {
          name: "page-1.jpg",
          mimeType: "image/jpeg",
          buffer: Buffer.from(JPEG_30X20_EXIF6),
        },
        { name: "page-2.png", mimeType: "image/png", buffer: png.bytes },
      ]);
      await expect(ctx.page.locator("[data-scan-page]")).toHaveCount(2);
      const bw = ctx.page.getByRole("button", { name: "Black & white" });
      await waitForHydration(bw);
      await bw.click();
      await expect(bw).toHaveAttribute("aria-pressed", "true");
      await pressA4(ctx);
      return runAndDownload(
        ctx,
        /^create pdf$/i,
        /scan saved as pdf/i,
        /^download pdf$/i,
      );
    },
    assert: async (buf) => {
      const pages = await pdfPageImages(buf);
      expect(pages.length, SCAN_FAILS.pages).toBe(2);
      const [first, second] = pages.map((images) => images[0]);
      // EXIF 6 turns the stored 30 × 20 photo into a 20 × 30 portrait one.
      expect([first?.width, first?.height], SCAN_FAILS.upright).toEqual([
        JPEG_HEIGHT,
        JPEG_WIDTH,
      ]);
      expect([second?.width, second?.height], SCAN_FAILS.upright).toEqual([
        240, 160,
      ]);
      for (const image of [first, second]) {
        expect(
          [image?.colorSpace, image?.bitsPerComponent],
          SCAN_FAILS.oneBit,
        ).toEqual(["/DeviceGray", 1]);
      }
      // …and the 1-bit stream really holds one bit per pixel.
      for (const image of await pdfImages(buf)) {
        expect(inflateSync(image.bytes).length, SCAN_FAILS.oneBit).toBe(
          Math.ceil(image.width / 8) * image.height,
        );
      }
      const doc = await PDFDocument.load(buf);
      const sizes = doc.getPages().map((p) => {
        const { width, height } = p.getSize();
        return [Math.round(width), Math.round(height)];
      });
      // A4, portrait for the portrait photo, landscape for the wide one.
      const a4 = SCAN_PAGE_SIZES.find((s) => s.id === "a4")!.size!;
      const [w, h] = [Math.round(a4.width), Math.round(a4.height)];
      expect(sizes, SCAN_FAILS.pageSize).toEqual([
        [w, h],
        [h, w],
      ]);
    },
    // Four near misses, each wrong in ONE way, built by the tool's own writer
    // so only the property under test differs:
    //  1. the EXIF tag ignored — page 1 lying on its side;
    //  2. Document (8-bit gray) where Black & white was chosen;
    //  3. the second photo dropped;
    //  4. US Letter pages instead of the default A4.
    control: async () => {
      const page = (
        width: number,
        height: number,
        enhancement: "bw" | "document" = "bw",
      ) => ({
        enhancement,
        plane: new Uint8Array(width * height).fill(255),
        width,
        height,
      });
      const upright = page(JPEG_HEIGHT, JPEG_WIDTH);
      const wide = page(240, 160);
      const build = async (
        inputs: Parameters<typeof scansToPdf>[0],
        size: Parameters<typeof scansToPdf>[1] = "a4",
      ) => Buffer.from((await scansToPdf(inputs, size)).bytes);
      return [
        await build([page(JPEG_WIDTH, JPEG_HEIGHT), wide]),
        await build([
          page(JPEG_HEIGHT, JPEG_WIDTH, "document"),
          page(240, 160, "document"),
        ]),
        await build([upright]),
        await build([upright, wide], "letter"),
      ];
    },
    rejectsBecause: [
      SCAN_FAILS.upright,
      SCAN_FAILS.oneBit,
      SCAN_FAILS.pages,
      SCAN_FAILS.pageSize,
    ],
  },

  "edit-pdf-metadata": {
    kind: "metadata",
    artifact: "pdf",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "props.pdf", {
        pages: 2,
        title: "Old fixture title",
      });
      const title = ctx.page.getByLabel("Title", { exact: true });
      // The form opens holding what the file holds.
      await expect(title).toHaveValue("Old fixture title");
      await waitForHydration(title);
      await title.fill(META_VALUES.title);
      await ctx.page
        .getByLabel("Author", { exact: true })
        .fill(META_VALUES.author);
      return runAndDownload(
        ctx,
        /^save metadata$/i,
        /metadata saved/i,
        /^download pdf$/i,
      );
    },
    assert: async (buf) => {
      const { info } = await pdfInfo(buf);
      expect(info.Title, META_FAILS.title).toBe(META_VALUES.title);
      expect(info.Author, META_FAILS.author).toBe(META_VALUES.author);
      expect(await pdfPageCount(buf), META_FAILS.pages).toBe(2);
    },
    // 1. the upload unchanged (its old title);
    // 2. the new title written but the author lost;
    // 3. both values right on a copy that dropped a page.
    control: async (ctx) => {
      const source = input(ctx, "props.pdf");
      const titled = await PDFDocument.load(source, { updateMetadata: false });
      titled.setTitle(META_VALUES.title);
      const shortened = await PDFDocument.load(source, {
        updateMetadata: false,
      });
      shortened.setTitle(META_VALUES.title);
      shortened.setAuthor(META_VALUES.author);
      shortened.removePage(1);
      return [
        source,
        Buffer.from(await titled.save()),
        Buffer.from(await shortened.save()),
      ];
    },
    rejectsBecause: [META_FAILS.title, META_FAILS.author, META_FAILS.pages],
  },

  "remove-annotations": {
    kind: "metadata",
    artifact: "pdf",
    // A highlight, a sticky note authored ANNOTATION_AUTHOR and a link, run
    // with the defaults (comments, markup, drawings, stamps and attachments
    // ticked; links not).
    run: async (ctx) => {
      const bytes = Buffer.from(await annotatedForProof());
      ctx.data[ANNOTATED_NAME] = bytes;
      await uploadPayloads(ctx.page, [
        { name: ANNOTATED_NAME, mimeType: "application/pdf", buffer: bytes },
      ]);
      await expect(
        ctx.page.getByRole("checkbox", { name: /^Highlights and text markup/ }),
      ).toBeChecked();
      await expect(
        ctx.page.getByRole("checkbox", { name: /^Links/ }),
      ).not.toBeChecked();
      return runAndDownload(
        ctx,
        /^remove 2 annotations$/i,
        /annotations removed/i,
        /^download pdf$/i,
      );
    },
    assert: async (buf) => {
      const subtypes = (await pdfAnnotations(buf)).flatMap((p) =>
        p.annots.map((a) => a.subtype),
      );
      expect(
        subtypes.filter((s) => s === "Highlight" || s === "Text"),
        ANNOTATION_FAILS.listed,
      ).toEqual([]);
      expect(subtypes, ANNOTATION_FAILS.link).toEqual(["Link"]);
      // Decoded, object streams included: the note's author is not in the
      // file at all, not merely unlisted.
      expect(
        markersFound(new Uint8Array(buf), [ANNOTATION_AUTHOR]),
        ANNOTATION_FAILS.bytes,
      ).toEqual([]);
      expect(await pdfPageCount(buf)).toBe(1);
    },
    // 1. the upload itself (every annotation listed);
    // 2. the highlight and the note UNLISTED from the page but left in the
    //    file — the "hidden, not removed" copy;
    // 3. everything removed, the link too.
    control: async (ctx) => {
      const source = input(ctx, ANNOTATED_NAME);
      const unlist = async (keep: (subtype: string) => boolean) => {
        const doc = await PDFDocument.load(source, { updateMetadata: false });
        const page = doc.getPage(0).node;
        const annots = page.lookup(PDFName.of("Annots"), PDFArray);
        const kept = annots.asArray().filter((entry) => {
          const dict = doc.context.lookup(entry) as PDFDict;
          const subtype = dict.get(PDFName.of("Subtype"))!.toString().slice(1);
          return keep(subtype);
        });
        page.set(PDFName.of("Annots"), doc.context.obj(kept));
        return Buffer.from(await doc.save());
      };
      return [
        source,
        await unlist((s) => s === "Link"),
        await unlist(() => false),
      ];
    },
    rejectsBecause: [
      ANNOTATION_FAILS.listed,
      ANNOTATION_FAILS.bytes,
      ANNOTATION_FAILS.link,
    ],
  },

  "edit-pdf-bookmarks": {
    kind: "metadata",
    artifact: "pdf",
    // Rename one bookmark, delete one, add one on page 4 and nest it under
    // the last, through the row buttons; read back by pdf.js.
    run: async (ctx) => {
      const api: string[] = [];
      ctx.page.on("request", (r) => {
        if (new URL(r.url()).pathname.startsWith("/api/")) api.push(r.url());
      });
      const bytes = Buffer.from(await bookmarkedForProof());
      ctx.data[BOOKMARKED_NAME] = bytes;
      await uploadPayloads(ctx.page, [
        { name: BOOKMARKED_NAME, mimeType: "application/pdf", buffer: bytes },
      ]);
      const page = ctx.page;
      const first = page.getByRole("textbox", {
        name: "Title, level 1, 1 of 3",
      });
      await expect(first).toHaveValue(BOOKMARK_TITLES.renamedFrom);
      await first.fill(BOOKMARK_TITLES.renamedTo);
      await page
        .getByRole("button", {
          name: `More actions for “${BOOKMARK_TITLES.deleted}”`,
        })
        .click();
      await page
        .getByRole("button", { name: `Delete: “${BOOKMARK_TITLES.deleted}”` })
        .click();
      await page.getByRole("button", { name: "Add bookmark" }).click();
      const added = page.getByRole("textbox", {
        name: "Title, level 1, 3 of 3",
      });
      await expect(added).toBeFocused();
      await added.fill(BOOKMARK_TITLES.added);
      await page
        .getByRole("textbox", { name: `Page for “${BOOKMARK_TITLES.added}”` })
        .fill("4");
      await page
        .getByRole("button", {
          name: `More actions for “${BOOKMARK_TITLES.added}”`,
        })
        .click();
      await page
        .getByRole("button", { name: `Indent: “${BOOKMARK_TITLES.added}”` })
        .click();
      await expect(
        page.getByRole("textbox", { name: "Title, level 2, 1 of 1" }),
      ).toHaveValue(BOOKMARK_TITLES.added);
      const out = await runAndDownload(
        ctx,
        /^save bookmarks$/i,
        /bookmarks saved/i,
        /^download pdf$/i,
      );
      ctx.data.apiRequests = api.length;
      return out;
    },
    assert: async (buf, ctx) => {
      expect(await pdfOutline(buf), BOOKMARK_FAILS.outline).toEqual(
        EDITED_OUTLINE,
      );
      expect(
        markersFound(new Uint8Array(buf), [
          BOOKMARK_TITLES.deleted,
          BOOKMARK_TITLES.renamedFrom,
        ]),
        BOOKMARK_FAILS.bytes,
      ).toEqual([]);
      expect(ctx.data.apiRequests ?? 0, BOOKMARK_FAILS.api).toBe(0);
      expect(await pdfPageCount(buf)).toBe(4);
    },
    // 1. the upload unchanged;
    // 2. the edited outline written over the old one, which is left in the
    //    file unlinked — the "hidden, not removed" copy;
    // 3. the edit without the nesting (Appendix at the top level).
    control: async (ctx) => {
      const source = input(ctx, BOOKMARKED_NAME);
      const rewrite = async (nested: boolean) => {
        const doc = await PDFDocument.load(source, { updateMetadata: false });
        addOutline(doc, [
          { title: BOOKMARK_TITLES.renamedTo, dest: fitDest(doc, 0) },
          {
            title: BOOKMARK_TITLES.kept,
            dest: fitDest(doc, 2),
            kids: nested
              ? [{ title: BOOKMARK_TITLES.added, dest: fitDest(doc, 3) }]
              : [],
          },
          ...(nested
            ? []
            : [{ title: BOOKMARK_TITLES.added, dest: fitDest(doc, 3) }]),
        ]);
        return Buffer.from(await doc.save());
      };
      return [source, await rewrite(true), await rewrite(false)];
    },
    rejectsBecause: [
      BOOKMARK_FAILS.outline,
      BOOKMARK_FAILS.bytes,
      BOOKMARK_FAILS.outline,
    ],
  },

  "resize-pdf": {
    kind: "resize",
    artifact: "pdf",
    // The fixture's 320 × 240 pages, resized to A4 (pressed), each page
    // keeping its own (landscape) orientation, content scaled to fit.
    run: async (ctx) => {
      await uploadTextPdf(ctx, "wide.pdf", { pages: 2 });
      await pressA4(ctx);
      return runAndDownload(
        ctx,
        /^resize pdf$/i,
        /pdf resized/i,
        /download resized pdf/i,
      );
    },
    assert: async (buf, ctx) => {
      const a4 = RESIZE_SIZES.find((s) => s.id === "a4")!.size;
      const pages = await pdfTextPositions(buf);
      expect(pages.length).toBe(2);
      const [before] = await pdfTextPositions(input(ctx, "wide.pdf"));
      const markerX = (runs: { str: string; x: number }[], n: number) =>
        runs.find((r) => r.str.includes(marker("wide.pdf", n)))?.x ?? NaN;
      // Independent oracle: scale the 320 × 240 page to fit landscape A4,
      // centre it, and the marker's left edge moves with the content.
      const [W, H] = [a4.height, a4.width];
      const scale = Math.min(W / 320, H / 240);
      const sourceX = markerX(before!.runs, 1);
      pages.forEach((page, i) => {
        expect(
          [Math.round(page.width), Math.round(page.height)],
          RESIZE_FAILS.size,
        ).toEqual([Math.round(W), Math.round(H)]);
        const want = (W - 320 * scale) / 2 + sourceX * scale;
        expect(
          Math.abs(markerX(page.runs, i + 1) - want),
          RESIZE_FAILS.scaled,
        ).toBeLessThan(1);
      });
    },
    // 1. the upload itself: still 320 × 240;
    // 2. the right page size with the content left at its own size — what
    //    "Change canvas only" makes, so the fit scale is what is checked.
    control: async (ctx) => {
      const source = input(ctx, "wide.pdf");
      const a4 = RESIZE_SIZES.find((s) => s.id === "a4")!.size;
      const canvas = await resizePdf(source, {
        ...a4,
        orientation: "match",
        mode: "canvas",
      });
      return [source, Buffer.from(canvas.bytes)];
    },
    rejectsBecause: [RESIZE_FAILS.size, RESIZE_FAILS.scaled],
  },

  "n-up-pdf": {
    kind: "n-up",
    artifact: "pdf",
    // Four landscape pages at the default two per sheet on A4 (pressed): Auto picks a
    // portrait A4 sheet with the pages stacked, so pages 1 and 2 share sheet
    // 1 (page 1 on top) and pages 3 and 4 share sheet 2.
    run: async (ctx) => {
      await uploadTextPdf(ctx, "deck.pdf", { pages: 4 });
      await pressA4(ctx);
      return runAndDownload(
        ctx,
        /^create sheets$/i,
        /sheets created/i,
        /^download pdf$/i,
      );
    },
    assert: async (buf) => {
      const sheets = await pdfTextPositions(buf);
      expect(sheets.length, NUP_FAILS.sheets).toBe(2);
      const a4 = N_UP_SHEETS.find((s) => s.id === "a4")!.size!;
      sheets.forEach((sheet, s) => {
        expect(
          [Math.round(sheet.width), Math.round(sheet.height)],
          NUP_FAILS.sheets,
        ).toEqual([Math.round(a4.width), Math.round(a4.height)]);
        const y = (n: number) =>
          sheet.runs.find((r) => r.str.includes(marker("deck.pdf", n)))?.y ??
          NaN;
        const top = y(s * 2 + 1);
        const bottom = y(s * 2 + 2);
        expect(
          Number.isFinite(top) && Number.isFinite(bottom),
          NUP_FAILS.order,
        ).toBe(true);
        expect(top, NUP_FAILS.order).toBeLessThan(bottom);
        expect(bottom, NUP_FAILS.order).toBeGreaterThan(sheet.height / 2);
      });
    },
    // 1. the upload itself — four pages, not two sheets;
    // 2. the tool's own writer on the pages in the wrong order (2, 1, 4, 3),
    //    so only which page sits on top differs.
    control: async (ctx) => {
      const source = input(ctx, "deck.pdf");
      const doc = await PDFDocument.load(source);
      const swapped = await PDFDocument.create();
      for (const page of await swapped.copyPages(doc, [1, 0, 3, 2])) {
        swapped.addPage(page);
      }
      const wrong = await nUpPdf(await swapped.save(), {
        ...DEFAULT_N_UP_OPTIONS,
      });
      return [source, Buffer.from(wrong.bytes)];
    },
    rejectsBecause: [NUP_FAILS.sheets, NUP_FAILS.order],
  },

  "booklet-pdf": {
    kind: "n-up",
    artifact: "pdf",
    // Six pages on A4 (pressed), otherwise the defaults (Left edge, Short edge, no margin):
    // padded to 8, two sheets, four sides. Each side's halves are read by
    // where each page's marker lands, left or right of the fold.
    run: async (ctx) => {
      await uploadTextPdf(ctx, "zine.pdf", { pages: 6 });
      await pressA4(ctx);
      return runAndDownload(
        ctx,
        /^create booklet$/i,
        /booklet created/i,
        /^download pdf$/i,
      );
    },
    assert: async (buf) => {
      const sides = await pdfTextPositions(buf);
      expect(sides.length, BOOKLET_FAILS.sides).toBe(4);
      const a4 = BOOKLET_SHEETS.find((s) => s.id === "a4")!.size!;
      const read = sides.map((side) => {
        expect(
          [Math.round(side.width), Math.round(side.height)],
          BOOKLET_FAILS.sides,
        ).toEqual([Math.round(a4.height), Math.round(a4.width)]);
        const half = (left: boolean) =>
          [1, 2, 3, 4, 5, 6]
            .filter((n) =>
              side.runs.some(
                (r) =>
                  r.str.includes(marker("zine.pdf", n)) &&
                  r.x < side.width / 2 === left,
              ),
            )
            .join("+") || "_";
        return `${half(true)}|${half(false)}`;
      });
      expect(read.join(" "), BOOKLET_FAILS.order).toBe("_|1 2|_ 6|3 4|5");
    },
    // Both made by Multiple Pages per Sheet's writer, two to a landscape A4
    // sheet with no margin, so the size matches and only the order differs:
    // 1. n-up order: the pages in their own order, padded to 8;
    // 2. booklet order WITHOUT the padding (6 used where 8 belongs):
    //    6|1, 2|5, 4|3, 4|3.
    control: async (ctx) => {
      const source = input(ctx, "zine.pdf");
      const doc = await PDFDocument.load(source);
      const laid = async (order: (number | null)[]) => {
        const out = await PDFDocument.create();
        for (const n of order) {
          if (n === null) out.addPage([320, 240]);
          else out.addPage((await out.copyPages(doc, [n - 1]))[0]!);
        }
        const r = await nUpPdf(await out.save(), {
          ...DEFAULT_N_UP_OPTIONS,
          perSheet: 2,
          sheet: "a4",
          orientation: "landscape",
          margin: "none",
        });
        return Buffer.from(r.bytes);
      };
      return [
        await laid([1, 2, 3, 4, 5, 6, null, null]),
        await laid([6, 1, 2, 5, 4, 3, 4, 3]),
      ];
    },
    rejectsBecause: [BOOKLET_FAILS.order, BOOKLET_FAILS.order],
  },

  "pdf-viewer": {
    kind: "view",
    artifact: "pdf",
    // The viewer writes nothing, so its artifact is what Download saves: the
    // file it opened, byte for byte. On the way, the page it shows is real:
    // "of 3", page 1's canvas carries ink, and the page field follows Next.
    // Search, links, zoom, the highlight's alignment, thumbnails, bookmarks
    // and Rotate view are proved by e2e/pdf-viewer.spec.ts.
    run: async (ctx) => {
      const bytes = Buffer.from(viewerProofPdf());
      ctx.data["proof.pdf"] = bytes;
      await uploadPayloads(ctx.page, [
        { name: "proof.pdf", mimeType: "application/pdf", buffer: bytes },
      ]);
      const page = ctx.page;
      const pageField = page.getByRole("textbox", { name: "Page number" });
      await expect(pageField).toHaveValue("1", { timeout: 30_000 });
      await expect(page.getByText(`of ${VIEWER_PROOF_PAGES}`)).toBeVisible();
      const canvas = page.locator('[data-viewer-page="1"] canvas');
      await expect(canvas).toBeAttached({ timeout: 20_000 });
      const dark = await canvas.evaluate((el) => {
        const c = el as HTMLCanvasElement;
        const d = c
          .getContext("2d")!
          .getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4)
          if (d[i]! + d[i + 1]! + d[i + 2]! < 384) n += 1;
        return n;
      });
      expect(dark, VIEWER_FAILS.ink).toBeGreaterThan(200);
      await page.getByRole("button", { name: "Next page" }).click();
      await expect(pageField).toHaveValue("2");
      return captureDownload(
        page,
        page.getByRole("button", { name: "Download PDF" }),
      );
    },
    assert: async (buf, ctx) => {
      const opened = input(ctx, "proof.pdf");
      expect(
        createHash("sha256").update(buf).digest("hex"),
        VIEWER_FAILS.same,
      ).toBe(createHash("sha256").update(opened).digest("hex"));
    },
    // 1. one byte changed inside a content stream (still a PDF, same size);
    // 2. the same document re-saved by pdf-lib (same pages, other bytes).
    control: async (ctx) => {
      const opened = input(ctx, "proof.pdf");
      const flipped = Buffer.from(opened);
      const at = flipped.indexOf("zebra");
      flipped[at] = "Z".charCodeAt(0);
      const resaved = Buffer.from(
        await (await PDFDocument.load(opened)).save(),
      );
      return [flipped, resaved];
    },
    rejectsBecause: [VIEWER_FAILS.same, VIEWER_FAILS.same],
  },

  "signature-maker": {
    kind: "signature-maker",
    artifact: "png",
    // The one tool that opens no file: a name is typed instead.
    run: async ({ page }) => {
      const name = page.getByLabel("Your name");
      await waitForHydration(name);
      await name.fill("Ada Lovelace");
      await page.getByRole("radio", { name: "Blue" }).click();
      const picture = await captureDownload(
        page,
        page.getByRole("button", { name: "Download as PNG" }),
      );
      await expect(page.getByText("Signature downloaded")).toBeVisible({
        timeout: 30_000,
      });
      return picture;
    },
    assert: async (buf, { page }) => {
      expectMagic(buf, "png");
      const stats = await decodeImageInPage(page, buf, "image/png");
      expect(
        stats.bluePixels / stats.totalPixels,
        SIGNATURE_FAILS.ink,
      ).toBeGreaterThan(0.02);
      const corners = await page.evaluate(async (b64) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const canvas = document.createElement("canvas");
        const w = (canvas.width = img.naturalWidth);
        const h = (canvas.height = img.naturalHeight);
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(img, 0, 0);
        return [
          [0, 0],
          [w - 1, 0],
          [0, h - 1],
          [w - 1, h - 1],
        ].map(([x, y]) => ctx.getImageData(x!, y!, 1, 1).data[3]);
      }, buf.toString("base64"));
      expect(corners, SIGNATURE_FAILS.clear).toEqual([0, 0, 0, 0]);
    },
    // The same writing on paper, and in black on nothing.
    control: async ({ page }) =>
      Promise.all(
        ["paper", "black"].map(async (kind) =>
          Buffer.from(
            await page.evaluate((k) => {
              const canvas = document.createElement("canvas");
              canvas.width = 600;
              canvas.height = 200;
              const ctx = canvas.getContext("2d")!;
              if (k === "paper") {
                ctx.fillStyle = "#ffffff";
                ctx.fillRect(0, 0, 600, 200);
              }
              ctx.fillStyle = k === "paper" ? "#1d4ed8" : "#111111";
              ctx.fillRect(100, 60, 400, 40);
              return canvas.toDataURL("image/png").split(",")[1]!;
            }, kind),
            "base64",
          ),
        ),
      ),
    rejectsBecause: [SIGNATURE_FAILS.clear, SIGNATURE_FAILS.ink],
  },

  "verify-pdf-signatures": {
    kind: "verify-signatures",
    artifact: "text",
    // It writes no file: what it makes is the report, so the report's own
    // words are the artifact. The altered and added-to files are in
    // e2e/verify-signatures.spec.ts.
    run: async (ctx) => {
      await uploadPayloads(ctx.page, [
        {
          name: "contract.pdf",
          mimeType: "application/pdf",
          buffer: readFileSync(
            path.join("src/tests/fixtures/signed-pdf", "rsa-sha256.pdf"),
          ),
        },
      ]);
      const card = ctx.page.getByRole("article");
      await expect(card).toHaveCount(1, { timeout: 30_000 });
      return Buffer.from(await card.innerText());
    },
    assert: async (buf) => {
      const text = buf.toString("utf8");
      expect(text, VERIFY_FAILS.outcome).toContain(OUTCOME_LABEL.intact);
      expect(text, VERIFY_FAILS.name).toContain("Rahima Akter");
      expect(text, VERIFY_FAILS.note).toContain(NAME_NOTE);
    },
    control: async () =>
      [
        `${OUTCOME_LABEL.changed} Rahima Akter ${NAME_NOTE}`,
        `${OUTCOME_LABEL.intact} ${NAME_NOTE}`,
        `${OUTCOME_LABEL.intact} Rahima Akter`,
      ].map((text) => Buffer.from(text)),
    rejectsBecause: Object.values(VERIFY_FAILS),
  },

  "split-pdf-pages-in-half": {
    kind: "split-half",
    artifact: "pdf",
    // Two 600 × 240 spreads, split with the defaults: Left and right, Left
    // page first, every page. Each page's marker sits at x = 20, in its
    // LEFT half, so it must be on output pages 1 and 3 and on neither right
    // half (pdf.js reads no text outside a page's crop box).
    run: async (ctx) => {
      await uploadTextPdf(ctx, "spread.pdf", { pages: 2, size: [600, 240] });
      return runAndDownload(
        ctx,
        /^split pages$/i,
        /pages split in half/i,
        /download split pdf/i,
      );
    },
    assert: async (buf) => {
      const pages = await pdfTextPositions(buf);
      expect(pages.length, SPLIT_HALF_FAILS.halves).toBe(4);
      for (const page of pages) {
        expect(
          [Math.round(page.width), Math.round(page.height)],
          SPLIT_HALF_FAILS.halves,
        ).toEqual([300, 240]);
      }
      const has = (i: number, n: number) =>
        pages[i]!.runs.some((r) => r.str.includes(marker("spread.pdf", n)));
      expect(
        [has(0, 1), has(1, 1), has(2, 2), has(3, 2)],
        SPLIT_HALF_FAILS.order,
      ).toEqual([true, false, true, false]);
    },
    // 1. the upload itself — two whole spreads, not four halves;
    // 2. the tool's own writer with Right page first, so only which half
    //    comes first differs.
    control: async (ctx) => {
      const source = input(ctx, "spread.pdf");
      const wrong = await splitPagesInHalf(source, {
        direction: "left-right",
        order: "right-first",
      });
      return [source, Buffer.from(wrong.bytes)];
    },
    rejectsBecause: [SPLIT_HALF_FAILS.halves, SPLIT_HALF_FAILS.order],
  },
};

/**
 * Tools with an in-browser runner that this harness does NOT prove AT ALL.
 * An entry here is a loud, reviewed exception — the spec fails if a registry
 * slug is missing from BOTH tables, and also fails if an entry goes stale
 * (names a slug the registry no longer carries).
 *
 * It is currently empty, and that is a real result rather than an omission:
 * every one of the 30 registered in-browser tools is driven end to end and
 * checked on its downloaded bytes. The gaps that DO exist are narrower than a
 * whole tool — they are input modes inside a tool that a headless run cannot
 * reach — and they are enumerated in `PROOF_LIMITS` below.
 */
/* ------------------------------------------------------------------ *
 *  Option variants: a second proof per tool, through a NON-default path
 * ------------------------------------------------------------------ */

/**
 * A proof of one tool along a path its default case does not take — an
 * option the reader must change. Same contract as {@link ToolCase} (a
 * content assertion over the downloaded bytes, and controls it must reject,
 * each for its own reason); `name` says which options it drives.
 *
 * Added 2026-10-24 with the page-setup options of JPG/PNG to PDF and the
 * page selection and grayscale of PDF to JPG/PNG. Each default case above
 * still proves the untouched path, which is the one that must not change.
 */
export interface VariantCase extends ToolCase {
  slug: string;
  name: string;
}

/** Pages of three widths, so every image names its page by its pixels. */
const VARIANT_PAGE_SIZES: [number, number][] = [
  [320, 240],
  [360, 240],
  [400, 240],
];

/** A colourful PDF whose pages differ in width (red and blue blocks). */
async function makeSizedColorPdf(sizes: [number, number][]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (const [w, h] of sizes) {
    const page = doc.addPage([w, h]);
    page.drawRectangle({
      x: w * 0.1,
      y: h * 0.15,
      width: w * 0.35,
      height: h * 0.5,
      color: rgb(1, 0, 0),
    });
    page.drawRectangle({
      x: w * 0.5,
      y: h * 0.15,
      width: w * 0.35,
      height: h * 0.5,
      color: rgb(0, 0, 1),
    });
  }
  return Buffer.from(await doc.save());
}

const pxAt = (points: number) => Math.floor(points * rasterScale());

/** A one-component JPEG of `w`×`h`, inked over ~40% unless `blank`. */
function grayJpegOf(w: number, h: number, blank = false): Buffer {
  const plane = new Uint8Array(w * h).fill(255);
  if (!blank)
    for (let y = Math.floor(h * 0.2); y < h * 0.8; y++)
      plane.fill(60, y * w + Math.floor(w * 0.1), y * w + Math.floor(w * 0.8));
  return Buffer.from(encodeGrayJpeg(plane, w, h, 0.92));
}

async function zipOf(entries: [string, Uint8Array][]): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, bytes] of entries) zip.file(name, bytes);
  return zip.generateAsync({ type: "nodebuffer" });
}

/** A PNG drawn by the browser: white, with coloured blocks. */
async function makePngInPage(
  page: Page,
  width: number,
  height: number,
  fill: "color" | "gray",
): Promise<Buffer> {
  const dataUrl = await page.evaluate(
    ([w, h, mode]) => {
      const canvas = document.createElement("canvas");
      canvas.width = w as number;
      canvas.height = h as number;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("2d context unavailable");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w as number, h as number);
      ctx.fillStyle = mode === "color" ? "#ff0000" : "#4c4c4c";
      ctx.fillRect(0, 0, (w as number) / 2, h as number);
      ctx.fillStyle = mode === "color" ? "#0000ff" : "#1d1d1d";
      ctx.fillRect((w as number) / 2, 0, (w as number) / 2, h as number);
      return canvas.toDataURL("image/png");
    },
    [width, height, fill] as const,
  );
  return Buffer.from(dataUrl.split(",")[1]!, "base64");
}

/** Why the PDF to JPG variant rejects an artifact (shared with controls). */
const SELECTED_PAGES = "the ZIP holds exactly pages 1 and 3";
const ONE_COMPONENT = "a grayscale JPEG declares ONE component";
const RIGHT_PAGE = "each image is its own page's size";
const PAGE_DRAWN = "each page was really drawn";
const NO_COLOUR = "no colour survives Grayscale";
const CUSTOM_DPI_PIXELS = "the image is the page at the typed DPI";
const CUSTOM_DPI_CAPPED = "the long side stops at the pixel cap";
const BW_ONE_BIT = "Black & white PNG is 1-bit grey (IHDR 1, 0)";
const BW_ONLY = "Black & white pixels are black or white";
/**
 * How long the Black & white and Custom helpers wait for the loaded file and
 * the pressed chip (review 2026-12-06: they waited on the default, which the
 * wait-timeout reader reads as "default").
 */
const LOADED_MS = 15_000;
/** Black & white text on white, one page of `BW_PAGE` points. */
const BW_PAGE: [number, number] = [300, 200];

async function uploadBlackWhite(ctx: CaseContext, name: string) {
  const doc = await PDFDocument.create();
  const page = doc.addPage(BW_PAGE);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  for (let line = 0; line < 8; line++)
    page.drawText("Black and white text", {
      x: 12,
      y: BW_PAGE[1] - 24 - line * 22,
      size: 18,
      font,
      color: rgb(0, 0, 0),
    });
  await uploadPayloads(ctx.page, [
    {
      name,
      mimeType: "application/pdf",
      buffer: Buffer.from(await doc.save()),
    },
  ]);
  await expect(ctx.page.getByText(name, { exact: true })).toBeVisible({
    timeout: LOADED_MS,
  });
  const bw = ctx.page.getByRole("button", { name: "Black & white" });
  await waitForHydration(bw);
  await bw.click();
  await expect(bw).toHaveAttribute("aria-pressed", "true", {
    timeout: LOADED_MS,
  });
}

/** Upload a one-page colour PDF of `size` pt, press Custom, type `dpi`. */
async function uploadCustomDpi(
  ctx: CaseContext,
  name: string,
  size: [number, number],
  dpi: string,
): Promise<void> {
  const bytes = await makeSizedColorPdf([size]);
  await uploadPayloads(ctx.page, [
    { name, mimeType: "application/pdf", buffer: bytes },
  ]);
  await expect(ctx.page.getByText(name, { exact: true })).toBeVisible({
    timeout: LOADED_MS,
  });
  const custom = ctx.page.getByRole("button", { name: /^Custom/ });
  await waitForHydration(custom);
  await custom.click();
  await expect(custom).toHaveAttribute("aria-pressed", "true", {
    timeout: LOADED_MS,
  });
  await ctx.page.getByLabel(/^DPI, from 50 to 600/).fill(dpi);
}

/** Why the image-to-PDF variants reject an artifact. */
const PER_IMAGE_NAMES = "one PDF per image, named after it";
const PAGE_SETUP = "every page is A4 landscape";
const RIGHT_IMAGE = "each PDF holds its own image";
const SMALL_MARGIN = "the image's binding side sits at the Small margin";
const FIT_PAGES = "each page is its image's own size";
const NO_MARGIN = "the image fills its page: no margin";

/** Why the page-tool variants reject an artifact (added 2026-10-24). */
const ODD_TURNED = "pages 1 and 3 took the quarter turn, pages 2 and 4 did not";
const ALL_FLIPPED = "Rotate all 180° reached the unselected pages";
const INK_KEPT = "auto-crop keeps every edge outside the ink";
const WHITE_REMOVED = "auto-crop removes most of each white margin";
const BLANK_KEPT = "the blank page is left uncropped";
const THREE_PAGES = "one page was inserted";
const BLANK_SECOND = "the empty page sits between pages 1 and 2";
const SAME_SIZE = "the blank page is page 1's size";

/** Auto-crop's fixture: a 400×600 page with ink from (80,150) to (280,450). */
const AUTO_PAGE: [number, number] = [400, 600];
const AUTO_INK: [number, number, number, number] = [80, 150, 280, 450];

const A4 = IMAGE_PAGE_SIZES.find((s) => s.id === "a4")!.size!;
const SMALL_MARGIN_PT = IMAGE_MARGINS.find((m) => m.id === "small")!.points;

/** Why the Max file size variants reject an artifact (added 2026-10-31). */
const LIMIT_FITS = "the PDF is at or under the 100 KB limit";
const LIMIT_PAGES = "one page per image";
const LIMIT_DRAWN = "every page's image decodes to its colours, not blank";
const LIMIT_TOLD = "the line names this PDF's size, and it is the first fit";
const LIMIT_SMALLEST = "the PDF is the smallest one made, and the line says so";

const LIMIT_100 = MAX_SIZE_PRESETS.find((p) => p.bytes === 100 * KB)!;

/**
 * A photo-like image drawn by the browser: a red left half and a blue right
 * half, each with per-pixel grain so it does not compress to nothing. With
 * `transparentTop`, the top third is fully transparent (a PNG only).
 */
async function grainyImageInPage(
  page: Page,
  width: number,
  height: number,
  mime: "image/jpeg" | "image/png",
  grain: number,
  transparentTop = false,
): Promise<Buffer> {
  const dataUrl = await page.evaluate(
    ([w, h, type, amp, clear]) => {
      const W = w as number;
      const H = h as number;
      const canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("2d context unavailable");
      const img = ctx.createImageData(W, H);
      let seed = 12345;
      const rand = () => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return seed / 0x7fffffff;
      };
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          const n = (rand() - 0.5) * (amp as number);
          const red = x < W / 2;
          img.data[i] = red ? 220 + n : 20 + n;
          img.data[i + 1] = 30 + n;
          img.data[i + 2] = red ? 20 + n : 220 + n;
          img.data[i + 3] = clear && y < H / 3 ? 0 : 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      return canvas.toDataURL(type as string, 0.92);
    },
    [width, height, mime, grain, transparentTop] as const,
  );
  return Buffer.from(dataUrl.split(",")[1]!, "base64");
}

/**
 * The share of red-or-blue pixels in every colour image the PDF embeds:
 * JPEGs decoded by the browser under test, 8-bit Flate RGB inflated here.
 * A gray soft mask (a PNG's alpha) is not a page image and is skipped; any
 * other shape FAILS rather than being skipped.
 */
async function pageImageColour(page: Page, buf: Buffer): Promise<number[]> {
  const out: number[] = [];
  for (const image of await pdfImages(buf)) {
    if (image.filter?.includes("DCTDecode")) {
      const st = await decodeImageInPage(page, image.bytes, "image/jpeg");
      out.push((st.redPixels + st.bluePixels) / st.totalPixels);
      continue;
    }
    if (image.colorSpace === "/DeviceGray") continue;
    expect(
      [image.filter, image.colorSpace, image.bitsPerComponent],
      "an embedded image this reader cannot decode",
    ).toEqual(["/FlateDecode", "/DeviceRGB", 8]);
    const px = inflateSync(image.bytes);
    let colour = 0;
    for (let i = 0; i + 2 < px.length; i += 3) {
      const r = px[i]!;
      const b = px[i + 2]!;
      if ((r > 160 && b < 96) || (b > 160 && r < 96)) colour++;
    }
    out.push(colour / (px.length / 3));
  }
  return out;
}

/** The result line a limited run drew, as the page drew it. */
async function readLimitLine(ctx: CaseContext): Promise<void> {
  const line = ctx.page.locator("[data-limit-met]");
  await expect(line).toHaveCount(1);
  ctx.data.limitText = (await line.innerText()).trim();
  ctx.data.limitMet = (await line.getAttribute("data-limit-met")) ?? "";
  ctx.data.limitTried = (await line.getAttribute("data-limit-tried")) ?? "";
  ctx.data.limitStop = (await line.getAttribute("data-limit-stop")) ?? "";
}

const triedOf = (ctx: CaseContext): number[] =>
  String(ctx.data.limitTried).split(" ").map(Number);

/** A one-component white JPEG: an image PDF page that draws nothing. */
const blankJpeg = (w: number, h: number) => ({
  name: "blank.jpg",
  type: "image/jpeg",
  bytes: new Uint8Array(grayJpegOf(w, h, true)),
});

/** Lines no redline may let through as markup: ASCII, so WinAnsi draws them. */
const REDLINE_HOSTILE = [
  '<script>alert(1)</script> & "q"',
  "</del><img src=x onerror=alert(1)>",
];

/** One message per check of the redline variant, read by its controls too. */
const REDLINE_FAILS = {
  csp: "CSP meta missing or not the policy",
  escaped: "a hostile line became markup: a script element, or not escaped",
  wellFormed: "the redline is not well-formed XML",
  header: "no page header (h3) on a change",
  added: "the added line is not in an <ins>",
} as const;

export const VARIANTS: readonly VariantCase[] = [
  // The settings batches (batch plan P1): a ZIP of two same-named PDFs.
  ...BATCH_VARIANTS,
  // The images and text batches (batch plan P2): a folder per input.
  ...IMAGE_TEXT_BATCH_VARIANTS,
  // The page tools' options added by the 2026-11-22 audit wave.
  ...PAGE_TOOL_VARIANTS,
  {
    slug: "pdf-to-jpg",
    name: "pages 1 and 3 only, Grayscale",
    kind: "pdf-to-image",
    artifact: "zip",
    run: async (ctx) => {
      const bytes = await makeSizedColorPdf(VARIANT_PAGE_SIZES);
      await uploadPayloads(ctx.page, [
        { name: "deck.pdf", mimeType: "application/pdf", buffer: bytes },
      ]);
      await expect(
        ctx.page.getByText("deck.pdf", { exact: true }),
      ).toBeVisible();
      await ctx.page.getByRole("button", { name: "Select pages" }).click();
      await ctx.page.getByPlaceholder("e.g. 1-3, 5").fill("1, 3");
      await ctx.page.getByRole("button", { name: "Grayscale" }).click();
      return runAndDownload(
        ctx,
        /render 2 pages/i,
        /2 jpg images ready/i,
        /download zip \(2 images\)/i,
      );
    },
    assert: async (buf, ctx) => {
      const entries = await zipEntries(buf);
      const want = [0, 2].map((i) => pageImageName("deck.pdf", i, 3, "jpg"));
      expect([...entries.keys()].sort(), SELECTED_PAGES).toEqual(want.sort());
      for (const [index, name] of [0, 2].map(
        (i) => [i, pageImageName("deck.pdf", i, 3, "jpg")] as const,
      )) {
        const jpeg = entries.get(name)!;
        expect(jpegComponentCount(jpeg), `${name}: ${ONE_COMPONENT}`).toBe(1);
        const stats = await decodeImageInPage(ctx.page, jpeg, "image/jpeg");
        const [w, h] = VARIANT_PAGE_SIZES[index]!;
        expect(
          Math.abs(stats.width - w * rasterScale()),
          `${name}: ${RIGHT_PAGE}`,
        ).toBeLessThanOrEqual(1);
        expect(Math.abs(stats.height - h * rasterScale())).toBeLessThanOrEqual(
          1,
        );
        expect(
          stats.whitePixels / stats.totalPixels,
          `${name}: ${PAGE_DRAWN}`,
        ).toBeLessThan(0.8);
      }
    },
    // Each differs from the true ZIP in one property: which pages it holds;
    // the container's component count (neutral ink in a 3-component JPEG —
    // what canvas.toBlob would have written); which page's pixels sit under
    // page 3's name; whether anything was drawn.
    control: async (ctx) => {
      const names = [0, 1, 2].map((i) =>
        pageImageName("deck.pdf", i, 3, "jpg"),
      );
      const gray = VARIANT_PAGE_SIZES.map(([w, h]) =>
        grayJpegOf(pxAt(w), pxAt(h)),
      );
      const neutral = await Promise.all(
        VARIANT_PAGE_SIZES.map(([w, h]) =>
          makeNeutralInkJpegInPage(ctx.page, pxAt(w), pxAt(h)),
        ),
      );
      const blank = VARIANT_PAGE_SIZES.map(([w, h]) =>
        grayJpegOf(pxAt(w), pxAt(h), true),
      );
      return [
        await zipOf(names.map((n, i) => [n, gray[i]!])),
        await zipOf([
          [names[0]!, neutral[0]!],
          [names[2]!, neutral[2]!],
        ]),
        await zipOf([
          [names[0]!, gray[0]!],
          [names[2]!, gray[1]!],
        ]),
        await zipOf([
          [names[0]!, blank[0]!],
          [names[2]!, blank[2]!],
        ]),
      ];
    },
    rejectsBecause: [SELECTED_PAGES, ONE_COMPONENT, RIGHT_PAGE, PAGE_DRAWN],
  },

  {
    slug: "pdf-to-png",
    name: "page 2 only, Grayscale",
    kind: "pdf-to-image",
    artifact: "png",
    run: async (ctx) => {
      const bytes = await makeSizedColorPdf(VARIANT_PAGE_SIZES);
      await uploadPayloads(ctx.page, [
        { name: "plate.pdf", mimeType: "application/pdf", buffer: bytes },
      ]);
      await expect(
        ctx.page.getByText("plate.pdf", { exact: true }),
      ).toBeVisible();
      await ctx.page.getByRole("button", { name: "Select pages" }).click();
      await ctx.page.getByPlaceholder("e.g. 1-3, 5").fill("2");
      await ctx.page.getByRole("button", { name: "Grayscale" }).click();
      return runAndDownload(
        ctx,
        /render 1 page/i,
        /1 png image ready/i,
        /^download png$/i,
      );
    },
    assert: async (buf, ctx) => {
      expectMagic(buf, "png");
      const stats = await decodeImageInPage(ctx.page, buf, "image/png");
      const [w, h] = VARIANT_PAGE_SIZES[1]!;
      expect(
        Math.abs(stats.width - w * rasterScale()),
        RIGHT_PAGE,
      ).toBeLessThanOrEqual(1);
      expect(Math.abs(stats.height - h * rasterScale())).toBeLessThanOrEqual(1);
      expect(stats.whitePixels / stats.totalPixels, PAGE_DRAWN).toBeLessThan(
        0.8,
      );
      expect(stats.redPixels + stats.bluePixels, NO_COLOUR).toBe(0);
    },
    // Page 1's size (the wrong page), a blank PNG of page 2's size, and a
    // colour render of page 2's size (Grayscale ignored).
    control: async (ctx) => {
      const [w1, h1] = VARIANT_PAGE_SIZES[0]!;
      const [w2, h2] = VARIANT_PAGE_SIZES[1]!;
      return [
        await makePngInPage(ctx.page, pxAt(w1), pxAt(h1), "gray"),
        await makeBlankImageInPage(ctx.page, "image/png", pxAt(w2), pxAt(h2)),
        await makePngInPage(ctx.page, pxAt(w2), pxAt(h2), "color"),
      ];
    },
    rejectsBecause: [RIGHT_PAGE, PAGE_DRAWN, NO_COLOUR],
  },

  // Custom DPI (audit pdf-to-jpg#4, 2026-12-06): the typed number reaches
  // the downloaded pixels, and the pixel cap still binds above it.
  {
    slug: "pdf-to-jpg",
    name: "Custom 72 DPI",
    kind: "pdf-to-image",
    artifact: "jpg",
    run: async (ctx) => {
      await uploadCustomDpi(ctx, "letter.pdf", [612, 792], "72");
      return runAndDownload(
        ctx,
        /render 1 page/i,
        /1 jpg image ready/i,
        /^download jpg$/i,
      );
    },
    assert: async (buf, ctx) => {
      expectMagic(buf, "jpg");
      const stats = await decodeImageInPage(ctx.page, buf, "image/jpeg");
      expect([stats.width, stats.height], CUSTOM_DPI_PIXELS).toEqual([
        612, 792,
      ]);
      expect(stats.whitePixels / stats.totalPixels, PAGE_DRAWN).toBeLessThan(
        0.8,
      );
    },
    // The default preset's size (the typed DPI ignored), and a blank JPEG
    // at the right size (nothing drawn).
    control: async (ctx) => [
      await makeBlankImageInPage(ctx.page, "image/jpeg", pxAt(612), pxAt(792)),
      await makeBlankImageInPage(ctx.page, "image/jpeg", 612, 792),
    ],
    rejectsBecause: [CUSTOM_DPI_PIXELS, PAGE_DRAWN],
  },

  {
    slug: "pdf-to-png",
    name: "Custom 600 DPI",
    kind: "pdf-to-image",
    artifact: "png",
    run: async (ctx) => {
      await uploadCustomDpi(ctx, "card.pdf", [360, 504], "600");
      const art = await runAndDownload(
        ctx,
        /render 1 page/i,
        /1 png image ready/i,
        /^download png$/i,
      );
      ctx.data.capNote = await ctx.page.getByText(/too large for/).count();
      return art;
    },
    assert: async (buf, ctx) => {
      expectMagic(buf, "png");
      const stats = await decodeImageInPage(ctx.page, buf, "image/png");
      expect([stats.width, stats.height], CUSTOM_DPI_PIXELS).toEqual([
        3000, 4200,
      ]);
      expect(ctx.data.capNote, "a 5 x 7 in page fits 600 DPI").toBe(0);
      expect(stats.whitePixels / stats.totalPixels, PAGE_DRAWN).toBeLessThan(
        0.8,
      );
    },
    control: async (ctx) => [
      await makePngInPage(ctx.page, 1500, 2100, "color"),
      await makeBlankImageInPage(ctx.page, "image/png", 3000, 4200),
    ],
    rejectsBecause: [CUSTOM_DPI_PIXELS, PAGE_DRAWN],
  },

  {
    slug: "pdf-to-jpg",
    name: "Custom 600 DPI on US Letter, capped",
    kind: "pdf-to-image",
    artifact: "jpg",
    run: async (ctx) => {
      await uploadCustomDpi(ctx, "letter.pdf", [612, 792], "600");
      const art = await runAndDownload(
        ctx,
        /render 1 page/i,
        /1 jpg image ready/i,
        /^download jpg$/i,
      );
      ctx.data.capNote =
        (await ctx.page.getByText(/too large for 600 DPI/).textContent()) ?? "";
      return art;
    },
    assert: async (buf, ctx) => {
      expectMagic(buf, "jpg");
      const stats = await decodeImageInPage(ctx.page, buf, "image/jpeg");
      // The cap binds the long side; the short side keeps the proportions.
      expect([stats.width, stats.height], CUSTOM_DPI_CAPPED).toEqual([
        Math.floor((612 * RASTER_MAX_DEVICE_PX) / 792),
        RASTER_MAX_DEVICE_PX,
      ]);
      expect(String(ctx.data.capNote)).toMatch(
        /^This page is too large for 600 DPI — it was rendered at 454 DPI/,
      );
      expect(stats.whitePixels / stats.totalPixels, PAGE_DRAWN).toBeLessThan(
        0.8,
      );
    },
    // 300 DPI's size (an uncapped preset render), and a blank JPEG at the
    // capped size.
    control: async (ctx) => [
      await makeBlankImageInPage(ctx.page, "image/jpeg", 2550, 3300),
      await makeBlankImageInPage(ctx.page, "image/jpeg", 3863, 5000),
    ],
    rejectsBecause: [CUSTOM_DPI_CAPPED, PAGE_DRAWN],
  },

  // Black & white (audit pdf-to-jpg#7 and pdf-to-png#3, 2026-12-06).
  {
    slug: "pdf-to-png",
    name: "Black & white",
    kind: "pdf-to-image",
    artifact: "png",
    run: async (ctx) => {
      await uploadBlackWhite(ctx, "memo.pdf");
      return runAndDownload(
        ctx,
        /render 1 page/i,
        /1 png image ready/i,
        /^download png$/i,
      );
    },
    assert: async (buf, ctx) => {
      expectMagic(buf, "png");
      expect([buf[24], buf[25]], BW_ONE_BIT).toEqual([1, 0]);
      const stats = await decodeImageInPage(ctx.page, buf, "image/png");
      expect(stats.inkPixels + stats.whitePixels, BW_ONLY).toBe(
        stats.totalPixels,
      );
      expect(stats.inkPixels / stats.totalPixels, PAGE_DRAWN).toBeGreaterThan(
        0.02,
      );
    },
    // An 8-bit colour PNG (the canvas encoder, Black & white ignored), and a
    // blank 1-bit PNG of the same size (nothing drawn).
    control: async (ctx) => {
      const [w, h] = [pxAt(BW_PAGE[0]), pxAt(BW_PAGE[1])];
      return [
        await makePngInPage(ctx.page, w, h, "gray"),
        Buffer.from(
          await encodeBilevelPng(
            new Uint8Array(((w + 7) >> 3) * h).fill(0xff),
            w,
            h,
          ),
        ),
      ];
    },
    rejectsBecause: [BW_ONE_BIT, PAGE_DRAWN],
  },

  {
    slug: "pdf-to-jpg",
    name: "Black & white",
    kind: "pdf-to-image",
    artifact: "jpg",
    run: async (ctx) => {
      await uploadBlackWhite(ctx, "memo.pdf");
      return runAndDownload(
        ctx,
        /render 1 page/i,
        /1 jpg image ready/i,
        /^download jpg$/i,
      );
    },
    assert: async (buf, ctx) => {
      expectMagic(buf, "jpg");
      expect(jpegComponentCount(buf), ONE_COMPONENT).toBe(1);
      const stats = await decodeImageInPage(ctx.page, buf, "image/jpeg");
      // JPEG rings a little by each edge; raster-bilevel.test.ts measured
      // 0.9996 to 1.0000 of pixels near black or white, 0.99 asserted.
      expect(
        (stats.inkPixels + stats.whitePixels) / stats.totalPixels,
        BW_ONLY,
      ).toBeGreaterThan(0.99);
      expect(stats.inkPixels / stats.totalPixels, PAGE_DRAWN).toBeGreaterThan(
        0.02,
      );
    },
    // Neutral ink in a 3-component JPEG; a one-component JPEG whose ink is
    // mid-grey (Grayscale's look, not black and white); a blank one.
    control: async (ctx) => {
      const [w, h] = [pxAt(BW_PAGE[0]), pxAt(BW_PAGE[1])];
      const grey = new Uint8Array(w * h).fill(255);
      for (let y = Math.floor(h * 0.2); y < h * 0.8; y++)
        grey.fill(
          180,
          y * w + Math.floor(w * 0.1),
          y * w + Math.floor(w * 0.8),
        );
      return [
        await makeNeutralInkJpegInPage(ctx.page, w, h),
        Buffer.from(encodeGrayJpeg(grey, w, h, 0.92)),
        grayJpegOf(w, h, true),
      ];
    },
    rejectsBecause: [ONE_COMPONENT, BW_ONLY, PAGE_DRAWN],
  },

  {
    slug: "jpg-to-pdf",
    name: "A4, landscape, Small margin, one PDF per image",
    kind: "image-to-pdf",
    artifact: "zip",
    run: async (ctx) => {
      // Wider than A4 landscape's margin box, so the margin binds and shows.
      const jpeg = await makeJpegFixtureInPage(
        ctx.page,
        "photo.jpg",
        2000,
        1000,
      );
      const png = makePngFixture("art.png", 240, 160);
      ctx.data["photo.jpg"] = jpeg.bytes;
      ctx.data["art.png"] = png.bytes;
      await uploadPayloads(ctx.page, [
        { name: "photo.jpg", mimeType: "image/jpeg", buffer: jpeg.bytes },
        { name: "art.png", mimeType: "image/png", buffer: png.bytes },
      ]);
      await expect(
        ctx.page.getByText("art.png", { exact: true }),
      ).toBeVisible();
      await ctx.page.getByRole("button", { name: "A4", exact: true }).click();
      await ctx.page.getByRole("button", { name: "Landscape" }).click();
      await ctx.page.getByRole("button", { name: /^Small/ }).click();
      await ctx.page
        .getByRole("button", { name: "One PDF per image (ZIP)" })
        .click();
      return runAndDownload(
        ctx,
        /create pdf/i,
        /2 jpg pdfs created/i,
        /download zip \(2 pdfs\)/i,
      );
    },
    assert: async (buf) => {
      const entries = await zipEntries(buf);
      expect([...entries.keys()].sort(), PER_IMAGE_NAMES).toEqual([
        "art.pdf",
        "photo.pdf",
      ]);
      for (const [name, bytes] of entries) {
        const doc = await PDFDocument.load(bytes);
        expect(doc.getPageCount(), `${name}: ${PER_IMAGE_NAMES}`).toBe(1);
        const { width, height } = doc.getPage(0).getSize();
        expect(
          Math.abs(width - A4.height),
          `${name}: ${PAGE_SETUP}`,
        ).toBeLessThan(0.5);
        expect(
          Math.abs(height - A4.width),
          `${name}: ${PAGE_SETUP}`,
        ).toBeLessThan(0.5);
      }
      const photo = (await pdfPageImages(entries.get("photo.pdf")!))[0]?.[0];
      const art = (await pdfPageImages(entries.get("art.pdf")!))[0]?.[0];
      expect(photo?.filter, RIGHT_IMAGE).toContain("DCTDecode");
      expect([photo?.width, photo?.height], RIGHT_IMAGE).toEqual([2000, 1000]);
      expect(art?.filter, RIGHT_IMAGE).toContain("FlateDecode");
      expect([art?.width, art?.height], RIGHT_IMAGE).toEqual([240, 160]);
      // The wide photo spans the margin box: its left edge IS the margin.
      const drawn = await drawnImages(
        new Uint8Array(entries.get("photo.pdf")!),
      );
      const box = boxOf(drawn[0]!.ctm);
      expect(Math.abs(box.x0 - SMALL_MARGIN_PT), SMALL_MARGIN).toBeLessThan(
        0.1,
      );
    },
    // Built by the engine in Node, each differing in ONE way: the old
    // default page (US Letter portrait); the images swapped between the two
    // names; the Large margin; one PDF holding both pages.
    control: async (ctx) => {
      const files = [
        {
          name: "photo.jpg",
          type: "image/jpeg",
          bytes: new Uint8Array(ctx.data["photo.jpg"] as Buffer),
        },
        {
          name: "art.png",
          type: "image/png",
          bytes: new Uint8Array(ctx.data["art.png"] as Buffer),
        },
      ];
      const setup = {
        pageSize: "a4",
        orientation: "landscape",
        margin: "small",
      } as const;
      const asZip = async (outs: { name: string; bytes: Uint8Array }[]) =>
        zipOf(outs.map((o) => [o.name, o.bytes]));
      const right = await imagesToPdfs("jpg", files, setup);
      return [
        await asZip(await imagesToPdfs("jpg", files)),
        await zipOf([
          ["photo.pdf", right[1]!.bytes],
          ["art.pdf", right[0]!.bytes],
        ]),
        await asZip(
          await imagesToPdfs("jpg", files, { ...setup, margin: "large" }),
        ),
        await zipOf([
          ["photo.pdf", await imagesToPdf("jpg", files, setup)],
          ["art.pdf", right[1]!.bytes],
        ]),
      ];
    },
    rejectsBecause: [PAGE_SETUP, RIGHT_IMAGE, SMALL_MARGIN, PER_IMAGE_NAMES],
  },

  {
    slug: "png-to-pdf",
    name: "Fit to image, no margin",
    kind: "image-to-pdf",
    artifact: "pdf",
    run: async (ctx) => {
      const art = makePngFixture("art.png", 240, 160);
      const shot = makePngFixture("shot.png", 300, 500);
      ctx.data["art.png"] = art.bytes;
      ctx.data["shot.png"] = shot.bytes;
      await uploadPayloads(ctx.page, [
        { name: "art.png", mimeType: "image/png", buffer: art.bytes },
        { name: "shot.png", mimeType: "image/png", buffer: shot.bytes },
      ]);
      await expect(
        ctx.page.getByText("shot.png", { exact: true }),
      ).toBeVisible();
      await ctx.page.getByRole("button", { name: "Fit to image" }).click();
      await ctx.page
        .getByRole("group", { name: "Margin" })
        .getByRole("button", { name: "None", exact: true })
        .click();
      return runAndDownload(
        ctx,
        /create pdf/i,
        /png pdf created/i,
        /^download pdf$/i,
      );
    },
    assert: async (buf) => {
      const doc = await PDFDocument.load(buf);
      expect(
        doc.getPages().map((p) => p.getSize()),
        FIT_PAGES,
      ).toEqual([
        { width: 240, height: 160 },
        { width: 300, height: 500 },
      ]);
      for (const { page, ctm } of await drawnImages(new Uint8Array(buf))) {
        const { width, height } = doc.getPage(page).getSize();
        const box = boxOf(ctm);
        expect(
          [box.x0, box.y0, box.x1, box.y1].map(
            (v) => Math.round(v * 100) / 100,
          ),
          `page ${page + 1}: ${NO_MARGIN}`,
        ).toEqual([0, 0, width, height]);
      }
    },
    // The default layout (US Letter, centred); and a page of the right size
    // whose image is drawn inside a margin.
    control: async (ctx) => {
      const files = ["art.png", "shot.png"].map((name) => ({
        name,
        type: "image/png",
        bytes: new Uint8Array(ctx.data[name] as Buffer),
      }));
      const inset = await PDFDocument.create();
      for (const f of files) {
        const image = await embedRasterImage(inset, f.bytes, "png");
        const page = inset.addPage([image.width, image.height]);
        await drawRasterImage(page, image, {
          x: 18,
          y: 18,
          width: image.width - 36,
          height: image.height - 36,
        });
      }
      return [
        Buffer.from(await imagesToPdf("png", files)),
        Buffer.from(await inset.save()),
      ];
    },
    rejectsBecause: [FIT_PAGES, NO_MARGIN],
  },

  // Added 2026-10-31: Max file size. The positive control of both is the PDF
  // a ladder that "returns the first attempt regardless of size" would hand
  // over — the file as made with No limit, built by the engine in Node.
  {
    slug: "jpg-to-pdf",
    name: "Max file size 100 KB, a photo and a transparent PNG",
    kind: "image-to-pdf",
    artifact: "pdf",
    run: async (ctx) => {
      const photo = await grainyImageInPage(
        ctx.page,
        2400,
        1600,
        "image/jpeg",
        60,
      );
      const logo = await grainyImageInPage(
        ctx.page,
        900,
        600,
        "image/png",
        60,
        true,
      );
      ctx.data["photo.jpg"] = photo;
      ctx.data["logo.png"] = logo;
      await uploadPayloads(ctx.page, [
        { name: "photo.jpg", mimeType: "image/jpeg", buffer: photo },
        { name: "logo.png", mimeType: "image/png", buffer: logo },
      ]);
      await expect(
        ctx.page.getByText("logo.png", { exact: true }),
      ).toBeVisible();
      await ctx.page
        .getByRole("button", { name: LIMIT_100.label, exact: true })
        .click();
      const buf = await runAndDownload(
        ctx,
        /create pdf/i,
        /jpg pdf created/i,
        /^download pdf$/i,
      );
      await readLimitLine(ctx);
      return buf;
    },
    assert: async (buf, ctx) => {
      // Health: the fixture is over the limit as made, so the ladder ran.
      const tried = triedOf(ctx);
      expect(
        tried[0],
        "the fixture fits as made: the ladder never ran",
      ).toBeGreaterThan(LIMIT_100.bytes);
      expect(buf.byteLength, LIMIT_FITS).toBeLessThanOrEqual(LIMIT_100.bytes);
      expect(await pdfPageCount(buf), LIMIT_PAGES).toBe(2);
      const colour = await pageImageColour(ctx.page, buf);
      expect(colour.length, LIMIT_DRAWN).toBe(2);
      for (const share of colour)
        expect(share, LIMIT_DRAWN).toBeGreaterThan(0.3);
      // The line is the panel's own sentence for THIS file's bytes, and the
      // file is the first attempt that fit: every one before it was over.
      expect(ctx.data.limitMet, LIMIT_TOLD).toBe("true");
      expect(ctx.data.limitText, LIMIT_TOLD).toBe(
        limitOutcome({
          limitBytes: LIMIT_100.bytes,
          outputBytes: buf.byteLength,
          reencoded: true,
          flattened: true,
          images: 2,
        }).text,
      );
      expect(tried.at(-1), LIMIT_TOLD).toBe(buf.byteLength);
      for (const t of tried.slice(0, -1))
        expect(t, LIMIT_TOLD).toBeGreaterThan(LIMIT_100.bytes);
    },
    // 1. The first attempt, whatever its size (the neutered ladder).
    // 2. Two pages under the limit that draw nothing.
    // 3. One page under the limit (an image dropped).
    // 4. Two drawn pages under the limit that are not the file the line names.
    control: async (ctx) => {
      const files = [
        {
          name: "photo.jpg",
          type: "image/jpeg",
          bytes: new Uint8Array(ctx.data["photo.jpg"] as Buffer),
        },
        {
          name: "logo.png",
          type: "image/png",
          bytes: new Uint8Array(ctx.data["logo.png"] as Buffer),
        },
      ];
      const small = makePngFixture("small.png", 240, 160);
      const smallFile = {
        name: "small.png",
        type: "image/png",
        bytes: new Uint8Array(small.bytes),
      };
      return [
        Buffer.from(await imagesToPdf("jpg", files)),
        Buffer.from(
          await imagesToPdf("jpg", [blankJpeg(400, 300), blankJpeg(400, 300)]),
        ),
        Buffer.from(await imagesToPdf("jpg", [blankJpeg(400, 300)])),
        Buffer.from(await imagesToPdf("jpg", [smallFile, smallFile])),
      ];
    },
    rejectsBecause: [LIMIT_FITS, LIMIT_DRAWN, LIMIT_PAGES, LIMIT_TOLD],
  },

  {
    slug: "png-to-pdf",
    name: "Max file size an impossible 10 KB, five grainy PNGs",
    kind: "image-to-pdf",
    artifact: "pdf",
    run: async (ctx) => {
      const names = ["one.png", "two.png", "three.png", "four.png", "five.png"];
      for (const name of names)
        ctx.data[name] = await grainyImageInPage(
          ctx.page,
          1200,
          900,
          "image/png",
          120,
        );
      await uploadPayloads(
        ctx.page,
        names.map((name) => ({
          name,
          mimeType: "image/png",
          buffer: ctx.data[name] as Buffer,
        })),
      );
      await expect(
        ctx.page.getByText("five.png", { exact: true }),
      ).toBeVisible();
      await ctx.page
        .getByRole("group", { name: "Max file size" })
        .getByRole("button", { name: "Custom", exact: true })
        .click();
      await ctx.page
        .getByRole("textbox", { name: "Custom max file size in KB" })
        .fill("10");
      const buf = await runAndDownload(
        ctx,
        /create pdf/i,
        /png pdf created/i,
        /^download pdf$/i,
      );
      await readLimitLine(ctx);
      return buf;
    },
    assert: async (buf, ctx) => {
      const tried = triedOf(ctx);
      // Every attempt ran (none fit), and the page said it was over.
      expect(ctx.data.limitMet).toBe("false");
      expect(ctx.data.limitStop).toBe("exhausted");
      expect(tried.length).toBe(MAX_LIMIT_ATTEMPTS);
      expect(await pdfPageCount(buf), LIMIT_PAGES).toBe(5);
      const colour = await pageImageColour(ctx.page, buf);
      expect(colour.length, LIMIT_DRAWN).toBe(5);
      for (const share of colour)
        expect(share, LIMIT_DRAWN).toBeGreaterThan(0.3);
      expect(buf.byteLength, LIMIT_SMALLEST).toBe(Math.min(...tried));
      expect(ctx.data.limitText, LIMIT_SMALLEST).toBe(
        limitOutcome({
          limitBytes: 10 * KB,
          outputBytes: buf.byteLength,
          reencoded: true,
          flattened: false,
          images: 5,
        }).text,
      );
    },
    // 1. The first attempt (No limit's PDF): drawn, 5 pages, not the smallest.
    // 2. Five pages that draw nothing.
    control: async (ctx) => {
      const files = [
        "one.png",
        "two.png",
        "three.png",
        "four.png",
        "five.png",
      ].map((name) => ({
        name,
        type: "image/png",
        bytes: new Uint8Array(ctx.data[name] as Buffer),
      }));
      return [
        Buffer.from(await imagesToPdf("png", files)),
        Buffer.from(
          await imagesToPdf(
            "png",
            Array.from({ length: 5 }, () => blankJpeg(400, 300)),
          ),
        ),
      ];
    },
    rejectsBecause: [LIMIT_SMALLEST, LIMIT_DRAWN],
  },

  {
    slug: "rotate-pdf",
    name: "Odd pages, Right, then Rotate all 180°",
    kind: "rotate",
    artifact: "pdf",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "duplex.pdf", { pages: 4 });
      await ctx.page.getByRole("button", { name: "Odd pages" }).click();
      await ctx.page.getByRole("button", { name: /^right$/i }).click();
      await ctx.page.getByRole("button", { name: "Rotate all 180°" }).click();
      return runAndDownload(
        ctx,
        /apply rotation/i,
        /pdf rotated/i,
        /download rotated pdf/i,
      );
    },
    assert: async (buf) => {
      const r = await pdfRotations(buf);
      expect(r.length).toBe(4);
      // Pages 1 and 3 took the quarter turn, pages 2 and 4 did not…
      expect(
        [0, 2].map((i) => (r[i]! - r[i + 1]! + 360) % 360),
        ODD_TURNED,
      ).toEqual([90, 90]);
      // …and the 180° reached every page, selected or not.
      expect([r[1], r[3]], ALL_FLIPPED).toEqual([180, 180]);
    },
    // Each differs in one property: the 180° obeyed the selection (pages 2
    // and 4 never flipped); "Odd pages" selected pages 2 and 4 instead.
    control: async (ctx) => {
      const turned = async (angles: number[]) => {
        const doc = await PDFDocument.load(input(ctx, "duplex.pdf"));
        doc.getPages().forEach((p, i) => p.setRotation(degrees(angles[i]!)));
        return Buffer.from(await doc.save());
      };
      return [await turned([90, 0, 90, 0]), await turned([180, 270, 180, 270])];
    },
    rejectsBecause: [ALL_FLIPPED, ODD_TURNED],
  },

  {
    slug: "crop-pdf",
    name: "Auto, each page its own box, with a blank page",
    kind: "crop",
    artifact: "pdf",
    run: async (ctx) => {
      const doc = await PDFDocument.create();
      const [w, h] = AUTO_PAGE;
      const [x0, y0, x1, y1] = AUTO_INK;
      doc.addPage([w, h]).drawRectangle({
        x: x0,
        y: y0,
        width: x1 - x0,
        height: y1 - y0,
        color: rgb(0, 0, 0),
      });
      doc.addPage([w, h]);
      const bytes = Buffer.from(await doc.save());
      ctx.data["margins.pdf"] = bytes;
      await uploadPayloads(ctx.page, [
        { name: "margins.pdf", mimeType: "application/pdf", buffer: bytes },
      ]);
      await expect(
        ctx.page.getByText("margins.pdf", { exact: true }),
      ).toBeVisible();
      const auto = ctx.page.getByRole("radio", { name: "Auto" });
      await waitForHydration(auto);
      await auto.click();
      await ctx.page
        .getByRole("button", { name: /find white margins/i })
        .click();
      await expect(
        ctx.page.getByText(/found the content on 1 of 2 pages/i),
      ).toBeVisible();
      await expect(
        ctx.page.getByText(/page 2 looks blank and is left uncropped/i),
      ).toBeVisible();
      return runAndDownload(
        ctx,
        /^crop pdf$/i,
        /pdf cropped/i,
        /download cropped pdf/i,
      );
    },
    assert: async (buf) => {
      const doc = await PDFDocument.load(buf);
      const [w, h] = AUTO_PAGE;
      const [x0, y0, x1, y1] = AUTO_INK;
      const boxes = doc.getPages().map((p) => p.getCropBox());
      expect(boxes.length).toBe(2);
      const b = boxes[0]!;
      const kept = [b.x, b.y, b.x + b.width, b.y + b.height];
      // Every edge stays outside the ink…
      expect(
        kept[0]! <= x0 && kept[1]! <= y0 && kept[2]! >= x1 && kept[3]! >= y1,
        `${INK_KEPT}: ${kept.join(", ")}`,
      ).toBe(true);
      // …and takes at least 80% of the white on that side.
      const removed = [kept[0]!, kept[1]!, w - kept[2]!, h - kept[3]!];
      const white = [x0, y0, w - x1, h - y1];
      expect(
        removed.every((r, i) => r >= white[i]! * 0.8),
        `${WHITE_REMOVED}: removed ${removed.join(", ")} of ${white.join(", ")}`,
      ).toBe(true);
      const blank = boxes[1]!;
      expect([blank.x, blank.y, blank.width, blank.height], BLANK_KEPT).toEqual(
        [0, 0, w, h],
      );
    },
    // Each differs in one property: the default 24 pt crop (keeps the ink,
    // takes too little white); a crop 10 pt into the ink; the right box on
    // page 1 applied to the blank page 2 as well.
    control: async (ctx) => {
      const original = input(ctx, "margins.pdf");
      const [w, h] = AUTO_PAGE;
      const [x0, y0, x1, y1] = AUTO_INK;
      const around = (into: number) => ({
        left: x0 + into,
        bottom: y0 + into,
        right: w - x1 + into,
        top: h - y1 + into,
      });
      const fair = { left: 74, bottom: 144, right: 114, top: 144 };
      return [
        Buffer.from(
          await cropPdf(original, {
            margins: { top: 24, right: 24, bottom: 24, left: 24 },
          }),
        ),
        Buffer.from(
          await cropPdf(original, {
            margins: NO_CROP,
            perPage: [around(10), null],
          }),
        ),
        Buffer.from(
          await cropPdf(original, { margins: NO_CROP, perPage: [fair, fair] }),
        ),
      ];
    },
    rejectsBecause: [WHITE_REMOVED, INK_KEPT, BLANK_KEPT],
  },

  {
    slug: "organize-pages",
    name: "Insert blank page after page 1",
    kind: "organize",
    artifact: "pdf",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "gaps.pdf", { pages: 2 });
      const insert = ctx.page.getByRole("button", {
        name: "Insert blank page after page 1",
      });
      // The button waits for the page sizes it copies.
      await expect(insert).not.toHaveAttribute("aria-disabled", "true");
      await waitForHydration(insert);
      await insert.click();
      await expect(
        ctx.page.getByText("Blank page", { exact: true }),
      ).toBeVisible();
      return runAndDownload(
        ctx,
        /apply.*export/i,
        /pages organized/i,
        /download organized pdf/i,
      );
    },
    assert: async (buf) => {
      expect(await pdfPageCount(buf), THREE_PAGES).toBe(3);
      const texts = await pdfPageTexts(buf);
      expect(
        [
          texts[0]!.includes(marker("gaps.pdf", 1)),
          texts[1]!.trim() === "",
          texts[2]!.includes(marker("gaps.pdf", 2)),
        ],
        BLANK_SECOND,
      ).toEqual([true, true, true]);
      const sizes = (await pdfCropBoxes(buf)).map((b) => [b.width, b.height]);
      expect(sizes[1], SAME_SIZE).toEqual(sizes[0]);
    },
    // Each differs in one property: no page inserted; the blank at the end
    // instead of after page 1; a blank of the wrong (turned) size.
    control: async (ctx) => {
      const original = input(ctx, "gaps.pdf");
      const withBlank = async (at: number, size?: [number, number]) => {
        const doc = await PDFDocument.load(original);
        const { width, height } = doc.getPage(0).getSize();
        doc.insertPage(at, size ?? [width, height]);
        return Buffer.from(await doc.save());
      };
      return [original, await withBlank(2), await withBlank(1, [240, 320])];
    },
    rejectsBecause: [THREE_PAGES, BLANK_SECOND, SAME_SIZE],
  },

  {
    slug: "merge-pdf",
    name: "Alternate pages, Reverse page order on the backs file",
    kind: "merge",
    artifact: "pdf",
    run: async (ctx) => {
      // A double-sided scan: fronts.pdf in sheet order, backs.pdf fed last
      // sheet first, so its page n is the back of sheet 4 - n.
      const fronts = Buffer.from(await makeTextPdf("fronts.pdf", { pages: 3 }));
      const backs = Buffer.from(await makeTextPdf("backs.pdf", { pages: 3 }));
      ctx.data["fronts.pdf"] = fronts;
      ctx.data["backs.pdf"] = backs;
      await uploadPayloads(ctx.page, [
        { name: "fronts.pdf", mimeType: "application/pdf", buffer: fronts },
        { name: "backs.pdf", mimeType: "application/pdf", buffer: backs },
      ]);
      await expect(
        ctx.page.getByText("backs.pdf", { exact: true }),
      ).toBeVisible();
      const mode = ctx.page.getByRole("radio", { name: "Alternate pages" });
      await waitForHydration(mode);
      await mode.click();
      await ctx.page
        .getByRole("checkbox", { name: "Reverse the page order of backs.pdf" })
        .check();
      return runAndDownload(
        ctx,
        /merge 2 pdfs/i,
        /pdfs merged/i,
        /download merged pdf/i,
      );
    },
    assert: async (buf) => {
      const texts = (await pdfPageTexts(buf)).map(normalizeText);
      const which = texts.map((t) =>
        t.includes("fronts.pdf::")
          ? "F"
          : t.includes("backs.pdf::")
            ? "B"
            : "?",
      );
      expect(which, ALTERNATE_FAILS.alternated).toEqual([
        "F",
        "B",
        "F",
        "B",
        "F",
        "B",
      ]);
      const backs = texts.filter((t) => t.includes("backs.pdf::"));
      expect(
        backs.map((t) => /backs\.pdf::page-(\d)/.exec(t)?.[1]),
        ALTERNATE_FAILS.reversed,
      ).toEqual(["3", "2", "1"]);
      expect(
        texts
          .filter((t) => t.includes("fronts.pdf::"))
          .map((t) => /fronts\.pdf::page-(\d)/.exec(t)?.[1]),
      ).toEqual(["1", "2", "3"]);
    },
    // Built by the engines in Node, each differing in ONE way: the default
    // merge (one file after another), and Alternate pages without Reverse.
    control: async (ctx) => {
      const files = [input(ctx, "fronts.pdf"), input(ctx, "backs.pdf")];
      return [
        Buffer.from(await mergePdfs(files)),
        Buffer.from(await mergeAlternating(files)),
      ];
    },
    rejectsBecause: [ALTERNATE_FAILS.alternated, ALTERNATE_FAILS.reversed],
  },

  {
    slug: "merge-pdf",
    name: "Arrange pages: a page of the second file between the first file's pages, turned",
    kind: "merge",
    artifact: "pdf",
    run: async (ctx) => {
      const alpha = Buffer.from(await makeTextPdf("alpha.pdf", { pages: 2 }));
      const beta = Buffer.from(await makeTextPdf("beta.pdf", { pages: 2 }));
      ctx.data["alpha.pdf"] = alpha;
      ctx.data["beta.pdf"] = beta;
      await uploadPayloads(ctx.page, [
        { name: "alpha.pdf", mimeType: "application/pdf", buffer: alpha },
        { name: "beta.pdf", mimeType: "application/pdf", buffer: beta },
      ]);
      await expect(
        ctx.page.getByText("beta.pdf", { exact: true }),
      ).toBeVisible();
      const mode = ctx.page.getByRole("radio", { name: "Arrange pages" });
      await waitForHydration(mode);
      await mode.click();
      // alpha 1, alpha 2, beta 1, beta 2 -> alpha 1, beta 1, alpha 2, beta 2.
      await ctx.page
        .getByRole("button", { name: "Move page 1 of beta.pdf earlier" })
        .click();
      await ctx.page
        .getByRole("button", { name: "Rotate page 1 of beta.pdf right" })
        .click();
      return runAndDownload(
        ctx,
        /merge 2 pdfs/i,
        /pdfs merged/i,
        /download merged pdf/i,
      );
    },
    assert: async (buf) => {
      const texts = (await pdfPageTexts(buf)).map(normalizeText);
      expect(
        texts.map((t) => /\S+::page-\d/.exec(t)?.[0] ?? "?"),
        ARRANGE_FAILS.order,
      ).toEqual([
        "alpha.pdf::page-1",
        "beta.pdf::page-1",
        "alpha.pdf::page-2",
        "beta.pdf::page-2",
      ]);
      const doc = await PDFDocument.load(buf);
      expect(
        doc.getPages().map((p) => p.getRotation().angle),
        ARRANGE_FAILS.turned,
      ).toEqual([0, 90, 0, 0]);
    },
    // Built by the engine in Node, each differing in ONE way: whole files
    // one after another, and the same order without the turn.
    control: async (ctx) => {
      const files = [input(ctx, "alpha.pdf"), input(ctx, "beta.pdf")];
      return [
        Buffer.from(await mergePdfs(files)),
        Buffer.from(
          await mergePdfs(files, {
            order: [
              { file: 0, page: 0 },
              { file: 1, page: 0 },
              { file: 0, page: 1 },
              { file: 1, page: 1 },
            ],
          }),
        ),
      ];
    },
    rejectsBecause: [ARRANGE_FAILS.order, ARRANGE_FAILS.turned],
  },

  {
    slug: "page-numbers",
    name: "Bates number, prefix ACME-, 6 digits, from 124",
    kind: "page-numbers",
    artifact: "pdf",
    run: async (ctx) => {
      await uploadTextPdf(ctx, "production.pdf", { pages: 2 });
      const style = ctx.page.getByRole("radio", { name: "Bates number" });
      await waitForHydration(style);
      await style.click();
      await ctx.page.getByLabel("Prefix").fill("ACME-");
      await ctx.page.getByLabel("First number").fill("124");
      await expect(ctx.page.getByText("ACME-000124")).toBeVisible();
      return runAndDownload(
        ctx,
        /add page numbers/i,
        /page numbers added/i,
        /download numbered pdf/i,
      );
    },
    assert: async (buf) => {
      const texts = (await pdfPageTexts(buf)).map(normalizeText);
      expect(texts.length).toBe(2);
      const numbers = texts.map((t) => /ACME-(\d+)/.exec(t)?.[1] ?? "");
      expect(
        numbers.every((n) => n.length === 6),
        `${BATES_FAILS.padded}: ${numbers.join(", ")}`,
      ).toBe(true);
      expect(numbers, BATES_FAILS.start).toEqual(["000124", "000125"]);
    },
    // Each differs in ONE way: the unpadded prefix template the page used to
    // recommend ("ACME-{n}"), and the right template from the default 1.
    control: async (ctx) => {
      const source = input(ctx, "production.pdf");
      return [
        Buffer.from(
          await addPageNumbers(source, { format: "ACME-{n}", startAt: 124 }),
        ),
        Buffer.from(
          await addPageNumbers(source, { format: batesFormat("ACME-", 6) }),
        ),
      ];
    },
    rejectsBecause: [BATES_FAILS.padded, BATES_FAILS.start],
  },

  {
    slug: "jpg-to-pdf",
    name: "a WebP, a two-frame GIF and a BMP",
    kind: "image-to-pdf",
    artifact: "pdf",
    run: async (ctx) => {
      const webp = await solidImageInPage(ctx.page, "image/webp", 40, 30, BLUE);
      const gif = gifOf(12, 8, [RED, BLUE]);
      const bmp = bmpOf(20, 10, BLUE);
      await uploadPayloads(ctx.page, [
        { name: "a.webp", mimeType: "image/webp", buffer: webp },
        { name: "b.gif", mimeType: "image/gif", buffer: gif },
        { name: "c.bmp", mimeType: "image/bmp", buffer: bmp },
      ]);
      await expect(ctx.page.getByText("c.bmp", { exact: true })).toBeVisible();
      return runAndDownload(
        ctx,
        /create pdf/i,
        /jpg pdf created/i,
        /^download pdf$/i,
      );
    },
    assert: async (buf, ctx) => {
      const pages = await pdfPageImages(buf);
      expect(pages.length, DECODED_FAILS.pages).toBe(3);
      expect(
        pages.map((p) => [p[0]?.width, p[0]?.height]),
        DECODED_FAILS.sizes,
      ).toEqual([
        [40, 30],
        [12, 8],
        [20, 10],
      ]);
      // Opaque, so each was re-encoded as a JPEG.
      expect(pages.map((p) => p[0]?.filter)).toEqual([
        "/DCTDecode",
        "/DCTDecode",
        "/DCTDecode",
      ]);
      const gif = (await pdfImages(buf)).find(
        (i) => i.width === 12 && i.height === 8,
      )!;
      const stats = await decodeImageInPage(ctx.page, gif.bytes, "image/jpeg");
      expect(
        stats.redPixels / stats.totalPixels,
        DECODED_FAILS.firstFrame,
      ).toBeGreaterThan(0.9);
    },
    // JPEG pages built in the browser and assembled by pdf-lib, each
    // differing in ONE way: the GIF page missing; the GIF page at twice its
    // size; the GIF page as its SECOND (blue) frame.
    control: async (ctx) => {
      const jpeg = (w: number, h: number, colour: RGB) =>
        solidImageInPage(ctx.page, "image/jpeg", w, h, colour);
      const webp = await jpeg(40, 30, BLUE);
      const bmp = await jpeg(20, 10, BLUE);
      return [
        await jpegPagesPdf([webp, bmp]),
        await jpegPagesPdf([webp, await jpeg(24, 16, RED), bmp]),
        await jpegPagesPdf([webp, await jpeg(12, 8, BLUE), bmp]),
      ];
    },
    rejectsBecause: [
      DECODED_FAILS.pages,
      DECODED_FAILS.sizes,
      DECODED_FAILS.firstFrame,
    ],
  },

  // Added 2026-11-04: TIFF, multi-page included (src/lib/pdf/tiff.ts). The
  // fixtures are real Ghostscript output (src/tests/tiff-fixtures.ts): two
  // pages each, 400 × 300 px at 100 dpi; page 2 says "RED" in red — in red
  // in the 24-bit LZW file, in black in the 1-bit G4 one.
  {
    slug: "jpg-to-pdf",
    name: "two 2-page TIFFs (CCITT G4 and LZW), Fit to image, no margin",
    kind: "image-to-pdf",
    artifact: "pdf",
    run: async (ctx) => {
      await uploadPayloads(ctx.page, [
        {
          name: "g4.tif",
          mimeType: "image/tiff",
          buffer: Buffer.from(tiffFixture("g4.tif")),
        },
        {
          name: "lzw.tif",
          mimeType: "image/tiff",
          buffer: Buffer.from(tiffFixture("lzw.tif")),
        },
      ]);
      // The list counts PDF pages, not files: the second TIFF fills 3–4.
      await expect(ctx.page.getByText(/^Pages 3–4/)).toBeVisible();
      await ctx.page.getByRole("button", { name: "Fit to image" }).click();
      await ctx.page
        .getByRole("group", { name: "Margin" })
        .getByRole("button", { name: "None", exact: true })
        .click();
      return runAndDownload(
        ctx,
        /create pdf/i,
        /jpg pdf created/i,
        /^download pdf$/i,
      );
    },
    assert: (buf) => assertTiffPdf(buf, "g4-first"),
    // Built by the engine in Node, each differing in ONE way: page 2 of the
    // G4 file dropped; every page at its pixel size (the resolution
    // ignored); the G4 pages saved as JPEGs; the two files in the other order.
    control: async () => {
      const files = [tiffInput("g4.tif"), tiffInput("lzw.tif")];
      const right = await imagesToPdf("jpg", files, TIFF_SETUP);
      const dropped = await PDFDocument.load(right);
      dropped.removePage(1);
      const pixelSized = await PDFDocument.load(right);
      for (const page of pixelSized.getPages()) page.setSize(400, 300);
      const jpegFax = await PDFDocument.create();
      const g4 = tiffFixture("g4.tif");
      for (const page of readTiffPages("g4.tif", g4)) {
        const rgba = tiffRasterRgba(await decodeTiffPage("g4.tif", g4, page));
        const plane = new Uint8Array(rgba.length / 4).map(
          (_, i) => rgba[i * 4]!,
        );
        const image = await embedRasterImage(
          jpegFax,
          encodeGrayJpeg(plane, page.width, page.height),
          "jpg",
        );
        await drawRasterImage(jpegFax.addPage([288, 216]), image, {
          x: 0,
          y: 0,
          width: 288,
          height: 216,
        });
      }
      const lzwOnly = await PDFDocument.load(
        await imagesToPdf("jpg", [files[1]!], TIFF_SETUP),
      );
      for (const page of await jpegFax.copyPages(lzwOnly, [0, 1]))
        jpegFax.addPage(page);
      return [
        Buffer.from(await dropped.save()),
        Buffer.from(await pixelSized.save()),
        Buffer.from(await jpegFax.save()),
        Buffer.from(
          await imagesToPdf("jpg", [files[1]!, files[0]!], TIFF_SETUP),
        ),
      ];
    },
    rejectsBecause: [
      TIFF_FAILS.pages,
      TIFF_FAILS.size,
      TIFF_FAILS.lossless,
      TIFF_FAILS.red,
    ],
  },

  {
    slug: "png-to-pdf",
    name: "two 2-page TIFFs, One PDF per image, Fit to image, no margin",
    kind: "image-to-pdf",
    artifact: "zip",
    run: async (ctx) => {
      await uploadPayloads(ctx.page, [
        {
          name: "lzw.tif",
          mimeType: "image/tiff",
          buffer: Buffer.from(tiffFixture("lzw.tif")),
        },
        {
          name: "g4.tif",
          mimeType: "image/tiff",
          buffer: Buffer.from(tiffFixture("g4.tif")),
        },
      ]);
      await expect(ctx.page.getByText(/^Pages 3–4/)).toBeVisible();
      await ctx.page.getByRole("button", { name: "Fit to image" }).click();
      await ctx.page
        .getByRole("group", { name: "Margin" })
        .getByRole("button", { name: "None", exact: true })
        .click();
      await ctx.page
        .getByRole("button", { name: "One PDF per image (ZIP)" })
        .click();
      return runAndDownload(
        ctx,
        /create pdf/i,
        /2 png pdfs created/i,
        /download zip \(2 pdfs\)/i,
      );
    },
    assert: async (buf) => {
      const entries = await zipEntries(buf);
      expect([...entries.keys()].sort(), TIFF_FAILS.perFile).toEqual([
        "g4.pdf",
        "lzw.pdf",
      ]);
      for (const [name, bytes] of entries)
        expect(
          (await PDFDocument.load(bytes)).getPageCount(),
          `${name}: ${TIFF_FAILS.perFile}`,
        ).toBe(2);
      // Joined back in the order picked, the four pages pass the same
      // checks as the one-PDF proof: LZW first, so red is PDF page 2.
      const joined = await PDFDocument.create();
      for (const name of ["lzw.pdf", "g4.pdf"]) {
        const part = await PDFDocument.load(entries.get(name)!);
        for (const page of await joined.copyPages(part, [0, 1]))
          joined.addPage(page);
      }
      await assertTiffPdf(Buffer.from(await joined.save()), "lzw-first");
    },
    // The ZIP with the two PDFs' names swapped (the G4 pages under
    // lzw.pdf), and one whose lzw.pdf lost its page 2.
    control: async () => {
      const outs = await imagesToPdfs(
        "png",
        [tiffInput("lzw.tif"), tiffInput("g4.tif")],
        TIFF_SETUP,
      );
      const short = await PDFDocument.load(outs[0]!.bytes);
      short.removePage(1);
      return [
        await zipOf([
          ["lzw.pdf", outs[1]!.bytes],
          ["g4.pdf", outs[0]!.bytes],
        ]),
        await zipOf([
          ["lzw.pdf", await short.save()],
          ["g4.pdf", outs[1]!.bytes],
        ]),
      ];
    },
    rejectsBecause: [TIFF_FAILS.red, TIFF_FAILS.perFile],
  },

  // Orientation (tag 274, 2026-11-05): a scanner that stores a page sideways
  // and says so in the tag. The page must come out turned, the stored pixels
  // untouched (the turn is the matrix the image is painted with).
  {
    slug: "jpg-to-pdf",
    name: "a TIFF stored sideways with Orientation 6, Fit to image, no margin",
    kind: "image-to-pdf",
    artifact: "pdf",
    run: async (ctx) => {
      await uploadPayloads(ctx.page, [
        {
          name: "sideways.tif",
          mimeType: "image/tiff",
          buffer: Buffer.from(orientedTiff(6)),
        },
      ]);
      await expect(ctx.page.getByText(/^Page 1/)).toBeVisible();
      await ctx.page.getByRole("button", { name: "Fit to image" }).click();
      await ctx.page
        .getByRole("group", { name: "Margin" })
        .getByRole("button", { name: "None", exact: true })
        .click();
      return runAndDownload(
        ctx,
        /create pdf/i,
        /jpg pdf created/i,
        /^download pdf$/i,
      );
    },
    assert: async (buf) => {
      expect(await storedCorners(buf), TIFF_FAILS.oriented).toEqual({
        pages: 1,
        size: [40, 80],
        stored: [80, 40],
        topLeft: "TR",
        topRight: "BR",
      });
    },
    // Built by the engine in Node from the same pixels, the tag the only
    // difference: absent (laid down as stored), 7 (turned the other way and
    // mirrored), and 5 (transposed: the top-left in place, the page turned,
    // so only the second corner tells it apart).
    control: async () =>
      Promise.all(
        [null, 7, 5].map(async (o) =>
          Buffer.from(
            await imagesToPdf(
              "jpg",
              [
                {
                  name: "sideways.tif",
                  type: "image/tiff",
                  bytes: orientedTiff(o),
                },
              ],
              TIFF_SETUP,
            ),
          ),
        ),
      ),
    rejectsBecause: [
      TIFF_FAILS.oriented,
      TIFF_FAILS.oriented,
      TIFF_FAILS.oriented,
    ],
  },

  {
    slug: "png-to-pdf",
    name: "a TIFF header claiming 60,000 × 60,000 pixels, refused when added",
    kind: "image-to-pdf",
    artifact: "text",
    run: async (ctx) => {
      // Under 1 KB, and it claims a 450 MB page.
      const huge = tiffOf([
        {
          width: 60_000,
          height: 60_000,
          bits: [1],
          photometric: 0,
          compression: 4,
          rows: new Uint8Array(16),
        },
      ]);
      await uploadPayloads(ctx.page, [
        { name: "huge.tif", mimeType: "image/tiff", buffer: Buffer.from(huge) },
      ]);
      const alert = ctx.page.getByRole("alert").filter({ hasText: "huge.tif" });
      await expect(alert).toBeVisible();
      // Refused at the door: nothing listed, nothing to run.
      // (A listed image's card shows its bare name; the alert does not.)
      await expect(ctx.page.getByText("huge.tif", { exact: true })).toHaveCount(
        0,
      );
      await expect(
        ctx.page.getByRole("button", { name: /create pdf/i }),
      ).toBeDisabled();
      return Buffer.from((await alert.innerText()).trim());
    },
    assert: async (buf) => {
      expect(buf.toString("utf8"), TIFF_FAILS.refused).toContain(
        tiffRefusal.tooLarge("huge.tif", 1, 60_000, 60_000),
      );
    },
    // What the page said of every TIFF until 2026-11-04.
    control: async () =>
      Buffer.from(
        'huge.tif: "huge.tif" is a TIFF image. Only PNG, JPG, WebP, GIF and BMP images can be converted here.',
      ),
    rejectsBecause: [TIFF_FAILS.refused],
  },
  // Compare PDF's HTML redline (S4, 2026-11-15): the second download beside
  // the .txt, with a hostile line in the second file. Parsed IN THE BROWSER
  // (`DOMParser`, as HTML and as XML) from the bytes it downloaded.
  {
    slug: "compare-pdf",
    name: "the HTML redline, a hostile line in the second file",
    kind: "compare",
    artifact: "html",
    run: async (ctx) => {
      const left = Buffer.from(
        await makeTextPdf("left.pdf", { pages: 1, bodyLines: ["shared line"] }),
      );
      const right = Buffer.from(
        await makeTextPdf("right.pdf", {
          pages: 1,
          bodyLines: ["shared line", "only-in-right-line", ...REDLINE_HOSTILE],
        }),
      );
      await uploadPayloads(ctx.page, [
        { name: "left.pdf", mimeType: "application/pdf", buffer: left },
        { name: "right.pdf", mimeType: "application/pdf", buffer: right },
      ]);
      await expect(
        ctx.page.locator("[data-tool-panel]").getByText("2/2 selected"),
      ).toBeVisible();
      const txt = await runAndDownload(
        ctx,
        /compare pdfs/i,
        /differences found/i,
        /download comparison report/i,
      );
      ctx.data.txt = txt;
      const { bytes, name } = await captureNamedDownload(
        ctx.page,
        ctx.page.getByRole("button", { name: "Download redline (HTML)" }),
      );
      ctx.data.name = name;
      ctx.data.trueHtml = bytes.toString("utf8");
      return bytes;
    },
    assert: async (buf, ctx) => {
      expect(isHtmlArtifact(buf), HTML_MAGIC_FAILS).toBe(true);
      expect(String(ctx.data.name ?? "left-vs-right-comparison.html")).toBe(
        "left-vs-right-comparison.html",
      );
      const html = buf.toString("utf8");
      const seen = await ctx.page.evaluate((source) => {
        const page = new DOMParser().parseFromString(source, "text/html");
        const xml = new DOMParser().parseFromString(source, "application/xml");
        const all = [...page.querySelectorAll("*")];
        const lineText = (row: Element) => {
          const copy = row.cloneNode(true) as Element;
          copy.querySelectorAll(".m, .sr").forEach((n) => n.remove());
          return copy.textContent ?? "";
        };
        return {
          doctype: page.doctype?.name ?? null,
          csp:
            page
              .querySelector('meta[http-equiv="Content-Security-Policy"]')
              ?.getAttribute("content") ?? null,
          forbidden: page.querySelectorAll(
            "script, img, link, iframe, object, a[href], [style]",
          ).length,
          scripts: page.querySelectorAll("script").length,
          handlers: all.flatMap((e) =>
            e
              .getAttributeNames()
              .filter(
                (a) =>
                  /^on/i.test(a) ||
                  /javascript:/i.test(e.getAttribute(a) ?? ""),
              )
              .map((a) => `${e.localName}[${a}]`),
          ),
          headers: [...page.querySelectorAll("main section h3")].map(
            (h) => h.textContent ?? "",
          ),
          insLines: [...page.querySelectorAll(".l.a")]
            .filter((r) => r.querySelector("ins"))
            .map(lineText),
          lines: [...page.querySelectorAll(".l")].map(lineText),
          xmlErrors: xml.getElementsByTagName("parsererror").length,
        };
      }, html);
      expect(seen.doctype, HTML_MAGIC_FAILS).toBe("html");
      expect(seen.csp, REDLINE_FAILS.csp).toBe(REDLINE_CSP);
      expect(seen.scripts, REDLINE_FAILS.escaped).toBe(0);
      expect(seen.forbidden, REDLINE_FAILS.escaped).toBe(0);
      expect(seen.handlers, REDLINE_FAILS.escaped).toEqual([]);
      expect(seen.xmlErrors, REDLINE_FAILS.wellFormed).toBe(0);
      expect(
        seen.headers.some((h) =>
          /^Pages? \d+(-\d+)? → pages? \d+(-\d+)?$/.test(h),
        ),
        REDLINE_FAILS.header,
      ).toBe(true);
      expect(
        seen.insLines.some((l) => l.includes("only-in-right-line")),
        REDLINE_FAILS.added,
      ).toBe(true);
      for (const hostile of REDLINE_HOSTILE)
        expect(seen.lines, REDLINE_FAILS.escaped).toContain(hostile);
    },
    // Each control differs from the true page in ONE property.
    control: async (ctx) => {
      const html = String(ctx.data.trueHtml ?? "");
      return [
        // 1. No CSP meta.
        Buffer.from(
          html.replace(
            /<meta http-equiv="Content-Security-Policy"[^>]*\/>\n/,
            "",
          ),
          "utf8",
        ),
        // 2. The escape as identity: the hostile lines go in raw.
        Buffer.from(
          REDLINE_HOSTILE.reduce(
            (h, line) => h.split(escapeHtml(line)).join(line),
            html,
          ),
          "utf8",
        ),
        // 3. Every page header gone.
        Buffer.from(html.replace(/<h3 [^>]*>[^<]*<\/h3>/g, ""), "utf8"),
        // 4. The .txt from the same run. WEAK: a different container type,
        //    rejected by the magic check alone.
        Buffer.from(ctx.data.txt as Buffer),
      ];
    },
    rejectsBecause: [
      REDLINE_FAILS.csp,
      REDLINE_FAILS.escaped,
      REDLINE_FAILS.header,
      HTML_MAGIC_FAILS,
    ],
  },
];

export const UNPROVEN: Record<string, string> = {
  // (empty) — every registered in-browser tool currently has a proof case.
};

/**
 * What the proofs above do NOT cover, per tool.
 *
 * An empty `UNPROVEN` would otherwise read as "30/30, everything is proven",
 * and that would be the same presence-only claim this whole suite exists to
 * stop making: each case proves ONE path through a runner that often offers
 * several. Every entry here is a mode a green tick above does not cover.
 *
 * These are not TODOs to be silently closed. A pointer-driven mode reached
 * through a real drag is worth adding; deleting the line because the tool "is
 * tested" is the failure this table prevents. The spec fails if an entry names
 * a slug that has no proof case, so the list cannot outlive its subject.
 */
export const PROOF_LIMITS: Record<string, string> = {
  "scan-to-pdf":
    "Two photos picked through the page's drop sheet (a JPEG carrying EXIF Orientation 6 and a wide PNG) with Black & white on the default A4 pages. The phone's camera input is driven only by e2e/scan-to-pdf.mobile.spec.ts, at 375 px, through setInputFiles, and the computer's webcam view by e2e/scan-camera.spec.ts with Chromium's fake camera: no real camera is opened in any test. Crop and straighten, with Original clean-up and Rotate, is driven by e2e/scan-corners.spec.ts (the grid measured on the downloaded pages) and by touch in e2e/scan-corners.mobile.spec.ts; both photos are drawn, not taken. Document clean-up, Fit to photo and US Letter, reordering and removing a page are not exercised in a real browser; the clean-up filters' pixels and the page layout are proven in Node by src/lib/pdf/scan-to-pdf.test.ts.",
  "edit-pdf-metadata":
    "Only Edit values, changing the title and the author of a file with no XMP packet. Remove all metadata, the date fields, and the XMP rewrite are proven in Node only, by src/lib/pdf/metadata.test.ts, which reads every output back with pdf-lib and pdf.js.",
  "edit-pdf-bookmarks":
    "Only rename, delete, add and indent through the row buttons, on a flat three-bookmark outline of explicit page destinations. Move up and down, outdent, the open and closed state, undo and redo, page bookmarks from page numbers, named destinations, URL and viewer-action bookmarks, the bookmarks-panel checkbox and every hostile outline (cycles, a lying /Count, 100,000 items, broken destinations, bad title encodings) are proven in Node only, by src/lib/pdf/bookmarks.test.ts, src/lib/pdf/bookmarks.pdfjs.test.ts and src/components/tools/runner/bookmarks-editor.test.tsx (jsdom).",
  "remove-annotations":
    "Only the defaults, on a highlight, a sticky note with its pop-up and a link. Every other group alone, form fields (/CO, /AcroForm, hybrid XFA), signature fields kept under every choice, attachments and their payloads, shared and hostile objects (cycles, deep field trees, 10,000 references to one annotation), and the byte-level absence of appearance streams and rich text are proven in Node only, by src/lib/pdf/remove-annotations.test.ts and src/lib/pdf/remove-annotations.pdfjs.test.ts, which read every output with pdf-lib, pdf.js and a reader that decodes every stream.",
  "resize-pdf":
    "Only the defaults: A4, Match each page, Scale content to fit, all pages. Change canvas only, custom sizes and units, selected pages, pages carrying /Rotate or an inset CropBox, and links moved with the content are proven in Node by src/lib/pdf/resize.test.ts, through pdf.js, not in a real browser.",
  "n-up-pdf":
    "Only the defaults: 2 per sheet, A4, Auto (portrait here), Across, then down, Small margin, no borders. Every other count per sheet, Down, then across, US Letter, borders and /Rotate pages are proven in Node by src/lib/pdf/n-up.test.ts, through pdf.js, not in a real browser.",
  "booklet-pdf":
    "Only the defaults: A4, Left edge, Short edge, no margin, back cover off, on six unrotated pages. Long edge (backs turned 180°), the right-edge binding, the back cover, Two pages at full size, margins, /Rotate pages, an inset CropBox and the 1-to-17-page orders are proven in Node by src/lib/pdf/booklet.test.ts, which reads every output side back with pdf.js, not in a real browser.",
  "pdf-viewer":
    "Opens one three-page PDF, reads page 1's ink and the page count, steps to page 2 and downloads: the download must be the opened file's bytes. Search with its highlight over the word's ink (at 100%, at 150% and after Rotate view), the page and web links, the dropped script link, thumbnails, bookmarks and the keys are proved through the page by e2e/pdf-viewer.spec.ts. Print opens the browser's dialog, which no test drives: its page plan is proved in Node by src/lib/pdf/viewer-geometry.test.ts, and the images it prints are drawn by the same pdf.js render as the pages. Full screen is not exercised.",
  "signature-maker":
    "A typed name in the style it opens on, in blue. The drawn and the photographed signature, Undo, the kept paper (a JPEG) and Save for next time are proved through the page by e2e/signature-maker.spec.ts, and a finger on the pad by e2e/signature-maker.mobile.spec.ts.",
  "verify-pdf-signatures":
    "One signed file that nobody touched, and the text of its card. The other outcomes, the password field, a PDF with no signature and the requests the page makes are proved through the page by e2e/verify-signatures.spec.ts, and every signed file in src/tests/fixtures/signed-pdf in Node by src/lib/pdf/signature-check/check.test.ts.",
  "split-pdf-pages-in-half":
    "The defaults (Left and right, Left page first, every page, on unrotated pages), and three option variants (VARIANTS: the cut moved to 40%, Booklet scan order, Only split pages wider than tall on a page carrying /Rotate 90). Right page first, Top and bottom, Selected pages, the two cover checkboxes and an existing CropBox are proven in Node by src/lib/pdf/split-half.test.ts, which renders every output half through pdf.js against the source page's own render, not in a real browser. The cut line dragged by pointer is proven only in jsdom, by src/components/tools/runner/split-half-runner.test.tsx, with synthetic pointer events and a sheet box given by the test; no real browser drags it.",
  "sign-pdf":
    "Only the TYPED signature source is exercised. The drawn-signature path (signature-pad.tsx) needs real pointer strokes on a canvas, and the uploaded-image source is untested.",
  // WAS "added through the form controls … (There is no freehand or
  // drag-to-place canvas: markups are placed by numeric coordinates.)" — true
  // of the coordinate form, false from 2026-10-24, when Annotate PDF began
  // mounting the shared editor; corrected 2026-11-01.
  "annotate-pdf":
    "Only one Note, placed by clicking on page 1 of an unrotated PDF in the shared editor and typed into, saved with the default Flatten into the page. Highlight, Whiteout, Redact, Draw, the shapes and placement accuracy are not exercised here; e2e/editor-comments.spec.ts saves a highlight and a note as comments through the page, and src/lib/pdf/editor-export.test.ts proves every object kind's position through pdf.js in Node.",
  "edit-pdf":
    "Only one text box, placed by clicking on page 1 of an unrotated PDF and typed into. Shapes, images, signatures, highlights, drawing, notes, drag, resize, undo/redo and placement accuracy are not exercised here; e2e/editor-wysiwyg.spec.ts proves text placement (±1 pt, on a /Rotate 90 page too), drag, rectangle resize and undo/redo through the page, and src/lib/pdf/editor-export.test.ts proves every object kind's position through pdf.js in Node.",
  "redact-pdf":
    "Proves, on the decoded page images, that the default area added via the Add area button is painted with the WHITE fill over the fixture's ink on page 1, that the same spot on page 2 (no box) keeps its ink, and that fixture ink outside the box survives — sampled only in the fixture block's band ABOVE the box, so white paint spilling left of or below the box is not seen here (the unit test's outside-the-box tally covers that). Only the White fill is proven here: the fixture's black block sits under the default box, so a Black fill cannot be told from an unpainted one in this browser proof, and its paint is pinned only by the unit test src/lib/pdf/redact-paint.test.ts. Areas drawn by dragging on the page are not exercised, so the mapping from a dragged rectangle to page coordinates is unproven, and rotated (/Rotate 90) pages are not exercised.",
  "fill-forms":
    "Only a text field is written. Checkboxes, radio groups, dropdowns and the appearance-stream regeneration those need are not exercised.",
  "create-forms":
    "Only the default single text-field draft. e2e/create-forms-preview.spec.ts adds a radio group on a turned, cropped page 2, places both fields by clicking the page preview, drags one, nudges one with the keyboard and reads the downloaded widgets' rectangles back with pdfjs; e2e/create-forms-preview.mobile.spec.ts places one with a tap at 375 px. Checkbox, Dropdown and List fields, and their options, are not exercised in a real browser.",
  "rotate-pdf":
    "Every page turned Right (the default case), and the option variant (VARIANTS: Odd pages, Right, then Rotate all 180°). Even pages, Invert, Clear, shift-click ranges and the per-tile arrows are not exercised in a real browser; Even pages with Left is downloaded through the runner in src/components/tools/runner/rotate-runner.test.tsx, in jsdom.",
  "crop-pdf":
    "The default uniform margins applied to every page of an unrotated PDF, and two option variants (VARIANTS: Auto, each page its own box, on a two-page file whose second page is blank; Per side, 395 pt off the right of an A4 page). Auto's Same box on every page, millimetre and inch units, other per-side margins, pages carrying /Rotate, page selection and the schematic preview are not exercised end to end; Same box and units are proved through the runner in src/components/tools/runner/crop-runner.test.tsx and src/lib/pdf/auto-crop.test.ts, in jsdom and Node with pdfjs's legacy build. Per-side margins on every /Rotate are proved by pdfjs reading the saved file in src/lib/pdf/crop.test.ts, and the Uniform/Per side switch and the rotated preview by src/components/tools/runner/crop-runner.test.tsx; neither runs in a real browser.",
  "compare-pdf": `Both documents are uploaded through the same multi-file picker, which is the flow the runner offers. Only the default options are run here (neither ignore box ticked). The "Ignore case" and "Ignore page headers and numbers" boxes, "Next change" and the word marks are exercised at 375 px in e2e/compare-pdf.mobile.spec.ts, and so is the changes bar at 1280 px; the row budget and the spoken word marks are exercised only in jsdom (src/components/tools/runner/compare/compare-result.test.tsx). The no-text verdicts — neither PDF, or only ONE of them, has selectable text — are not exercised here; src/components/tools/runner/compare-pdf-runner.test.tsx renders them from real PDF bytes in jsdom, but reads them with pdfjs's legacy build, not the browser build a user runs. The too-large-to-diff error is likewise covered only there, with synthetic text. The page view is exercised in e2e/compare-viewer.spec.ts: "Show changes on the pages", "Original", "Revised" and "Scroll both files together". The HTML redline variant (2026-11-15) proves the downloaded page's doctype, its CSP meta byte for byte, no script, image, link, frame, object, link with an address or style attribute, no event-handler attribute, well-formed XML, a page-headed change, the added line in an <ins> and two hostile lines recovered as text, on default options only; the redline under the ignore options, its agreement with the .txt row by row, and the no-text verdicts' redline are proven only in jsdom (redline-html.test.ts, compare-pdf-runner.test.tsx), and that it loads nothing and is styled when opened from disk is e2e/compare-redline.spec.ts.`,
  "compress-pdf":
    "Only the in-browser lossless repack, on a fixture built to be repackable. The hybrid secure-server step this tool offers is a server path and is covered by worker:prove-tools, not here.",
  "split-pdf":
    "This case proves only the default even split into two ranges. e2e/merge-tool.spec.ts adds By bookmarks, By file size (every part under the target) and custom ranges merged into one file (the single-output, no-ZIP branch), each read from the downloaded bytes. Every N pages, Each page, and By file size's oversized-single-page notice are not exercised in a browser; that notice's engine half is pinned in src/lib/pdf/merge-split-options.test.ts.",
  "organize-pages":
    "The Reverse bulk action, and the option variant (VARIANTS: Insert blank page after page 1). Insert blank page before, a blank beside a turned page, drag reordering, duplication and per-page rotation inside the organizer are not exercised; a blank beside a turned page is downloaded through the runner in src/components/tools/runner/runner-flows.test.tsx, in jsdom.",
  "pdf-to-jpg":
    "Only the default resolution. The default case renders a single page; the option variant (VARIANTS: pages 1 and 3 of 3, Grayscale) renders a two-image ZIP of one-component JPEGs. Other DPI presets, and colour JPEGs in a ZIP, are not exercised in a real browser. src/components/tools/runner/pdf-to-image-chain.test.tsx drives the same runner and the real rasterizePdf at Print in jsdom, but for PNG output only, so the JPEG encoder at those presets is not exercised anywhere.",
  "pdf-to-png":
    "Only the default resolution, single page — the option variant (VARIANTS: page 2 of 3, Grayscale) is a single page too. Other DPI presets and the multi-page ZIP branch are not exercised in a real browser. src/components/tools/runner/pdf-to-image-chain.test.tsx covers Print in jsdom through the real rasterizePdf: an A2 page and an ARCH D page are capped at 5,000 px and the note names the DPI of the downloaded pixels, while Letter stays at 2550 x 3300 with no note, both as a single PNG and as a ZIP. It uses pdfjs's legacy build, a render that paints nothing, and a stub encoder that writes the canvas size, so it proves pixel dimensions and the note, not pixel content.",
  "pdf-to-tiff":
    "Colour at the default resolution, two pages of blocks and text in one TIFF. e2e/pdf-to-tiff.spec.ts compares every pixel of colour, Grayscale and Black & white with the PNG of the same page (text, a photo, a turned page, a cropped page, a wider page), and reads the ZIP of one TIFF per page. Fine and Finest, and a page over the pixel limit, are not exercised in a real browser there.",
  "pdf-to-html":
    "Headings, paragraphs and one kind of list, with the default options. e2e/pdf-to-html.spec.ts adds a table, links, pictures, both options and a hostile PDF, and opens the saved file in a browser with no network.",
  "pdf-to-epub":
    "Headings, paragraphs and one kind of list, with the default options. e2e/pdf-to-epub.spec.ts adds bookmarks, a typed title, links, pictures and a hostile PDF. No e-reader is run.",
  "extract-images":
    "Only a single opaque Flate-coded RGB image. JPEG 2000, JBIG2, CCITT, CMYK and 16-bit images, with a JPEG control, are proven through the served page, on downloaded pixels, in e2e/extract-images-codecs.spec.ts. Transparency (/SMask, /Mask, the PNG's alpha), palette (Indexed) images, inline-image disclosure and the saved-without-transparency caveat are covered only by unit tests — src/lib/pdf/extract-images.test.ts and src/components/tools/runner/extract-images-runner.test.tsx — not by this browser proof.",
  "grayscale-pdf":
    "Only the default DPI preset. The screen/print preset difference is not exercised. The fixture's pages are flat blocks and text, which the tool stores as lossless Flate DeviceGray planes; the one-component JPEG branch it picks for photographic pages is proven in Node (src/lib/pdf/grayscale-output.test.ts, decoded by pdf.js), not in a browser here.",
  "watermark-pdf":
    "Only the default text, size, tilt and opacity on a Letter page. Note that the tool's own 60pt default overflows a small page and pdfjs then omits the off-page glyphs from extraction — so a watermark's VISUAL placement is not what this proof checks.",
};

/** Where a temp file is still needed (upload via path), reuse this. */
export { writeTempFixture };
