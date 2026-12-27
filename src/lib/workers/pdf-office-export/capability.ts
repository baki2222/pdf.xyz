/**
 * Does THIS worker image write a .pptx with the chain PowerPoint needs?
 *
 * ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
 *
 * When this was written (2026-09-27) the web tier auto-deployed from `main`
 * and the worker image was built by hand. `publish.yml` now deploys both tiers
 * on every push to main, but merging is still not shipping: a publish can
 * fail (#167's did, on 2026-10-09) and leave production's worker behind main.
 * The fix that gave PDF to PowerPoint its slide master, layout and theme
 * changes nothing a user downloads until an image carrying it is running, and
 * nothing on the web tier could tell whether one is. The catalogue
 * promised "an editable PowerPoint slide" per page until 2026-10-09 (it now
 * says "its own slide in a .pptx file": nobody has edited one), so the
 * question is the 2026-08-21 one again (`translate/capability.ts`): does the
 * running image do what the copy says?
 *
 * ── WHAT IT RUNS ─────────────────────────────────────────────────────────────
 *
 * The real `runPdfOfficeExport`, the function the processor calls, then
 * `inspectPptxPackage` over the bytes it returned. It reads the engine's
 * OUTPUT, not the generator's source, so an engine that stopped writing a part
 * fails here however its code is arranged. Since 2026-10-09 the engine also
 * runs that inspector itself and refuses to deliver a deck that fails it, so
 * `false` here means the same thing whether the probe or the engine saw the
 * problem first.
 *
 * Until 2026-10-10 the input was a 4-byte stand-in and a synthetic three-page
 * extraction, which was all the engine read. Since then PDF to PowerPoint
 * reads the PAGES (`./page-scan`), and answers `unsupported` without that
 * reader, so the probe would have reported `false` on a healthy image. It now
 * generates a real three-page PDF (text, a blank page, text and a picture) and
 * runs it through the real page reader; only pdftotext, which the engine runs
 * to classify a refusal, is stood in for. An image without the page reader
 * publishes `false`.
 *
 * ── WHAT A PASS DOES AND DOES NOT MEAN ──────────────────────────────────────
 *
 * A pass means this image's engine writes the structural chain, one slide per
 * page, and every relationship in it resolves. It does NOT mean PowerPoint
 * opens the file; there is no PowerPoint on a Linux worker. That property was
 * measured on Windows with `scripts/prove-pptx-opens.ts`: on 2026-09-27 for
 * the writer of that day, and again on 2026-10-09 for the one that replaced it
 * (`./pptx-package`, behind the engine's delivery inspection). PowerPoint 16.0
 * build 20430 opened a real 3-page job as 3 slides with 1 master and read
 * every page's text back, reopened a deck it saved itself, and refused the
 * pre-fix package (0x80070570). The extractor on that host was Xpdf 4.00's
 * `pdftotext`, not the worker's poppler; the writer is the same either way.
 * The writer of 2026-10-10, with pictures, has been through the same COM open
 * (see the content docblock), not through a double-click.
 *
 * This probe says whether the running image's engine writes decks that pass
 * the inspection the measured one passed. It cannot tell two such writers
 * apart, and the name, `pptxPresentationChain`, promises no more than that.
 * Whether the deck carries the page's PICTURES is `provesPptxPictures`, a
 * separate key with a separate promise.
 *
 * An image built before this module publishes no such key, the reader parses
 * the absence as `false`, and the old image does not have to cooperate.
 *
 * Since 2026-10-17 the same question is asked of PDF to Word: does the
 * running image's .docx carry a page's picture, as a picture, between the
 * lines around it (`provesDocxPictures`, at the end of this file; the key
 * `docxPictures`)?
 */

import {
  clip,
  endPath,
  PDFDocument,
  PDFName,
  PDFOperator,
  PDFOperatorNames,
  PDFString,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
} from "pdf-lib";
import { drawRasterImage, embedRasterImage } from "@/lib/pdf/raster-image";
import { decodePng } from "@/lib/png-probe";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";
import {
  proveThroughExecutorOrder,
  type ExecutorOrderJob,
} from "../capability-chain";
import { createProcessorRegistry } from "../processor";
import { createPdfOfficeExportProcessor } from "../processor/pdf-office-export";
import { ProcessorRegistry } from "../processor/registry";
import { readDocxBody } from "./docx-read";
import {
  asXmlCarries,
  docxLayoutProblems,
  docxPageTexts,
  docxStructureProblems,
  readDocxStructure,
  type DocxReadRun,
} from "./docx-structure";
import { flowPageText } from "../pdf-text/flow";
import {
  docxPlacementProbePdf,
  docxPlacementProblem,
} from "./docx-placement-probe";
import {
  docxDrawnTablesProbePdf,
  docxDrawnTablesProblem,
} from "./drawn-tables-probe";
import {
  addOtherScriptsPage,
  otherScriptsProblem,
} from "./other-scripts-probe";
import {
  docxRightToLeftProbePdf,
  docxRightToLeftProblem,
} from "./right-to-left-probe";
import { runPdfOfficeExport, type PdfOfficeExportDeps } from "./engine";
import { scanPdfPages, type PdfPageScanner } from "./page-scan";
import {
  docxReadingOrderProbePdf,
  docxReadingOrderProblem,
} from "./reading-order-probe";
import { inspectPptxPackage } from "./pptx-inspect";
import { pptxRightToLeftProblem } from "./pptx-right-to-left-probe";
import { encodePngImage } from "./png-encode";

const PROOF_LINES = [["Capability probe", "First page"], [], ["Third page"]];

/** The probe's picture: 40 × 30 pixels, two flat colours, left and right. */
const PROOF_PICTURE = {
  width: 40,
  height: 30,
  left: [200, 40, 40],
  right: [40, 80, 200],
} as const;

/** The probe's PDF, generated here: no file ships with the image for it. */
export async function capabilityProbePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await embedDrawingFont(doc, PROOF_LINES.flat());
  const { width, height } = PROOF_PICTURE;
  const pixels = new Uint8Array(width * height * 3);
  for (let p = 0; p < width * height; p++) {
    const left = p % width < width / 2;
    pixels.set(left ? PROOF_PICTURE.left : PROOF_PICTURE.right, p * 3);
  }
  const picture = await embedRasterImage(
    doc,
    encodePngImage(width, height, "rgb8", pixels),
    "png",
  );
  for (const [index, lines] of PROOF_LINES.entries()) {
    const page = doc.addPage([612, 792]);
    lines.forEach((text, k) =>
      page.drawText(text, { x: 72, y: 700 - k * 28, size: 16, font }),
    );
    if (index === 0)
      await drawRasterImage(page, picture, {
        x: 72,
        y: 500,
        width: 160,
        height: 120,
      });
  }
  return doc.save();
}

/** What pdftotext would report for the probe PDF; the engine only opens with it. */
function probeExtraction() {
  const pages = PROOF_LINES.map((lines, index) => {
    const text = lines.join("\n");
    return { pageNumber: index + 1, text, characterCount: text.length };
  });
  const text = pages.map((page) => page.text).join("\n\n");
  return {
    pageCount: pages.length,
    pages,
    text,
    characterCount: text.length,
    hasText: true,
  };
}

/**
 * Does this image's PDF to PowerPoint engine write a package whose master →
 * layout → theme chain is present and resolves, one slide per page?
 *
 * `run` and `scanPages` are injectable so the negative controls can hand it
 * the package the engine wrote before the fix, or a reader that loses a page;
 * the daemon always uses the real ones.
 */
export async function provesPptxPresentationChain(
  run: typeof runPdfOfficeExport = runPdfOfficeExport,
  scanPages: PdfPageScanner = scanPdfPages,
): Promise<boolean> {
  try {
    const result = await run("pdf-to-powerpoint", await capabilityProbePdf(), {
      extract: async () => probeExtraction(),
      scanPages,
    });
    if (!result.ok) return false;
    const { problems, counts } = await inspectPptxPackage(result.output);
    return (
      problems.length === 0 &&
      counts.slides === PROOF_LINES.length &&
      counts.masters >= 1 &&
      counts.layouts >= 1 &&
      counts.themes >= 1
    );
  } catch {
    // A throw is an answer: this image cannot do it.
    return false;
  }
}

/**
 * Is `png` the probe's picture: its size, and each half's colour (opaque,
 * within 12 levels a channel) at the half's centre?
 */
function showsProofPicture(png: Uint8Array): boolean {
  try {
    const { width, height, data } = decodePng(png);
    if (width !== PROOF_PICTURE.width || height !== PROOF_PICTURE.height)
      return false;
    const at = (x: number, y: number, want: readonly number[]) => {
      const i = (y * width + x) * 4;
      return (
        data[i + 3] === 255 &&
        want.every((c, k) => Math.abs(data[i + k]! - c) <= 12)
      );
    };
    const y = Math.floor(height / 2);
    return (
      at(Math.floor(width / 4), y, PROOF_PICTURE.left) &&
      at(Math.floor((width * 3) / 4), y, PROOF_PICTURE.right)
    );
  } catch {
    return false;
  }
}

/** The probe picture's placement on its slide, in EMU (12,700 a point). */
const PROOF_PICTURE_EMU = {
  // Drawn at x 72 pt, from y 500 pt (bottom edge) up 120 pt, on a 792 pt
  // page: its top is 792 - 500 - 120 = 172 pt from the top. Every page is
  // that size, so it sets the slide size and sits on its slide at scale 1.
  x: 72 * 12_700,
  y: 172 * 12_700,
  cx: 160 * 12_700,
  cy: 120 * 12_700,
} as const;

/**
 * Does THIS worker image put a page's picture on its slide AS a picture,
 * where the page paints it?
 *
 * The question the owner's report of 2026-10-10 asked of production — the
 * deck had no pictures — asked of the running image rather than of `main`.
 * The probe PDF's first page paints one 40 × 30 picture at a known box; the
 * deck must carry, on slide 1, a `p:pic` at that box (to a twentieth of a
 * point) whose blip resolves to a PNG of those pixel dimensions AND those
 * pixels — decoded (`@/lib/png-probe`, a reader that shares nothing with the
 * writer) and sampled in each half, opaque and within a few levels of the
 * probe's two colours — in a package the delivery inspector passes. A
 * text-only deck, a picture flattened into a page-sized background, one moved
 * or rescaled, or one of the right size with the wrong pixels (blank,
 * transparent, black), all answer `false`. Until 2026-10-11 the pixels were
 * not read: a deck whose every picture was transparent black passed.
 *
 * It does not say every PDF's pictures come through: the round trip
 * (`./fidelity`, `pnpm worker:pptx-fidelity-proof`) is the measure of how
 * closely a deck looks like its pages, on more than one picture.
 */
export async function provesPptxPictures(
  run: typeof runPdfOfficeExport = runPdfOfficeExport,
  scanPages: PdfPageScanner = scanPdfPages,
): Promise<boolean> {
  try {
    const result = await run("pdf-to-powerpoint", await capabilityProbePdf(), {
      extract: async () => probeExtraction(),
      scanPages,
    });
    if (!result.ok) return false;
    const { problems, counts } = await inspectPptxPackage(result.output);
    if (problems.length > 0 || counts.pictures < 1) return false;
    const JSZip = (await import("jszip")).default;
    const zip = await JSZip.loadAsync(result.output);
    const slide = await zip.file("ppt/slides/slide1.xml")?.async("string");
    const rels = await zip
      .file("ppt/slides/_rels/slide1.xml.rels")
      ?.async("string");
    if (!slide || !rels) return false;
    const tolerance = 635; // a twentieth of a point
    for (const pic of slide.match(/<p:pic>[\s\S]*?<\/p:pic>/g) ?? []) {
      const off = /<a:off x="(\d+)" y="(\d+)"\/>/.exec(pic);
      const ext = /<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(pic);
      const embed = /<a:blip r:embed="([^"]+)"/.exec(pic)?.[1];
      if (!off || !ext || !embed) continue;
      const box = [off[1], off[2], ext[1], ext[2]].map(Number);
      const want = [
        PROOF_PICTURE_EMU.x,
        PROOF_PICTURE_EMU.y,
        PROOF_PICTURE_EMU.cx,
        PROOF_PICTURE_EMU.cy,
      ];
      if (box.some((v, i) => Math.abs(v - want[i]!) > tolerance)) continue;
      const rel = (rels.match(/<Relationship [^>]*>/g) ?? []).find((r) =>
        r.includes(`Id="${embed}"`),
      );
      const target = rel?.split('Target="../media/')[1]?.split('"')[0];
      const media = target
        ? await zip.file(`ppt/media/${target}`)?.async("uint8array")
        : undefined;
      if (!media || media[0] !== 0x89 || media[1] !== 0x50) continue;
      if (showsProofPicture(media)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 *  Word: does THIS image's PDF to Word keep the picture, in its place?
 * ------------------------------------------------------------------ */

/** The Word probe's words: a line above the picture, one below, a page 2. */
export const DOCX_PROBE_TEXT = {
  above: "Word capability probe",
  below: "The line under the picture",
  second: "The second page",
} as const;
/** Where the Word probe's picture is shown: points, top-left origin. */
const DOCX_PROBE_BOX = { x: 72, y: 150, width: 160, height: 120 } as const;

/**
 * The Word probe's PDF, generated here: on a US Letter page, a line, the
 * probe's picture under it, a line under that; and a second page with a
 * line. Letter's text area is 468 points wide, so the picture needs no
 * fitting and must keep its 160 × 120 points.
 */
export async function docxProbePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const words = Object.values(DOCX_PROBE_TEXT);
  const font = await embedDrawingFont(doc, words);
  const { width, height } = PROOF_PICTURE;
  const pixels = new Uint8Array(width * height * 3);
  for (let p = 0; p < width * height; p++) {
    const left = p % width < width / 2;
    pixels.set(left ? PROOF_PICTURE.left : PROOF_PICTURE.right, p * 3);
  }
  const picture = await embedRasterImage(
    doc,
    encodePngImage(width, height, "rgb8", pixels),
    "png",
  );
  const first = doc.addPage([612, 792]);
  first.drawText(DOCX_PROBE_TEXT.above, {
    x: 72,
    y: 792 - 120,
    size: 16,
    font,
  });
  const box = DOCX_PROBE_BOX;
  await drawRasterImage(first, picture, {
    x: box.x,
    y: 792 - box.y - box.height,
    width: box.width,
    height: box.height,
  });
  first.drawText(DOCX_PROBE_TEXT.below, {
    x: 72,
    y: 792 - 300,
    size: 16,
    font,
  });
  const second = doc.addPage([612, 792]);
  second.drawText(DOCX_PROBE_TEXT.second, {
    x: 72,
    y: 792 - 120,
    size: 16,
    font,
  });
  return doc.save();
}

/** The executor's gates and registry a probe meets; each defaults to the daemon's. */
export type ProbeGates = Partial<
  Pick<ExecutorOrderJob, "soundness" | "manifest" | "registry">
>;

/**
 * The registry a PDF to Word probe's job is routed through: the one the
 * daemon builds (`createProcessorRegistry`) on the job's deps — or, for a
 * negative control that hands in an engine that regressed, the same
 * processor around that engine.
 */
function wordRegistry(
  deps: PdfOfficeExportDeps,
  run: typeof runPdfOfficeExport | undefined,
): ProcessorRegistry {
  if (!run) return createProcessorRegistry({ pdfOfficeExport: deps });
  return new ProcessorRegistry().register(
    createPdfOfficeExportProcessor(deps, { run }),
  );
}

/**
 * The .docx a real PDF to Word job on `pdf` would deliver, run in the
 * executor's order (`../capability-chain`: soundness gate, processor,
 * artifact-manifest gate on the processor's own content type and name) — or
 * null wherever the executor would have failed the job. Added 2026-11-15:
 * until then the Word probe called the engine directly, the shape the
 * 2026-11-14 HTML to PDF probe was caught in.
 */
async function wordThroughExecutor(
  pdf: Uint8Array,
  deps: PdfOfficeExportDeps,
  run: typeof runPdfOfficeExport | undefined,
  gates: ProbeGates,
): Promise<Uint8Array | null> {
  const artifact = await proveThroughExecutorOrder({
    tool: "pdf-to-word",
    input: {
      bytes: pdf,
      filename: "probe.pdf",
      contentType: "application/pdf",
    },
    registry: gates.registry ?? wordRegistry(deps, run),
    ...(gates.soundness ? { soundness: gates.soundness } : {}),
    ...(gates.manifest ? { manifest: gates.manifest } : {}),
  });
  return artifact?.bytes ?? null;
}

/**
 * Does THIS worker image's PDF to Word put a page's picture in the .docx AS
 * that picture, between the line above it and the line below it, at the
 * size the page shows it?
 *
 * The question production answered "no" to on 2026-10-17 — the owner's
 * tutorial came back with none of its 37 pictures — asked of the running
 * image rather than of `main`. The probe PDF ({@link docxProbePdf}) goes
 * through the real engine on the deps the image's JOBS run on
 * (`isolatedPdfOfficeExportDeps(env)`, whole): its own text extractor (poppler's
 * `-bbox-layout` on the worker: the order of a picture among the paragraphs
 * depends on poppler's frame and pdf.js's agreeing, so a stand-in would
 * prove the wrong thing), its page reader, its limits. Until the review of
 * 2026-10-17 it took the extractor alone and ran this module's page reader
 * with no limits, so it could answer for a job the image does not run. The
 * .docx is read
 * back by `./docx-read`, which shares nothing with the writer: page 1's body
 * must hold the line above, then exactly one picture, then the line below;
 * the picture's extent must be 160 × 120 points (to a twentieth); its media
 * must decode (`@/lib/png-probe`) to the probe's 40 × 30 pixels with its two
 * colours; and the second page's line must follow a page break. A text-only
 * document, a picture moved below its caption, rescaled, or swapped for
 * other pixels, all answer `false`, and so does an image without the
 * extractor or the page reader.
 *
 * An image built before this key publishes nothing, and the reader parses the
 * absence as `false`.
 *
 * Since 2026-11-15 the job runs in the EXECUTOR's order
 * ({@link wordThroughExecutor}): the soundness gate, the processor the
 * daemon's registry resolves, and the artifact-manifest gate on the
 * processor's own content type and name — so an image whose real jobs a gate
 * refuses answers `false` here too. `run` still stands in for the engine
 * (behind that processor), for the negative controls.
 */
export async function provesDocxPictures(
  deps: PdfOfficeExportDeps,
  run?: typeof runPdfOfficeExport,
  gates: ProbeGates = {},
): Promise<boolean> {
  try {
    if (!deps.extractFlow || !deps.scanPages) return false;
    const docx = await wordThroughExecutor(
      await docxProbePdf(),
      deps,
      run,
      gates,
    );
    if (!docx) return false;
    const body = await readDocxBody(docx);
    const at = (text: string) =>
      body.paragraphs.findIndex((p) => p.text.includes(text));
    const above = at(DOCX_PROBE_TEXT.above);
    const below = at(DOCX_PROBE_TEXT.below);
    const second = at(DOCX_PROBE_TEXT.second);
    if (above < 0 || below < 0 || second < 0) return false;
    const onPage = body.pictures.filter((p) => p.segment === 0);
    if (onPage.length !== 1 || body.pictures.length !== 1) return false;
    const [pic] = onPage;
    const tolerance = 0.05;
    return (
      body.paragraphs[above]!.segment === 0 &&
      body.paragraphs[below]!.segment === 0 &&
      body.paragraphs[second]!.segment === 1 &&
      above < pic!.paragraph &&
      pic!.paragraph < below &&
      Math.abs(pic!.width - DOCX_PROBE_BOX.width) <= tolerance &&
      Math.abs(pic!.height - DOCX_PROBE_BOX.height) <= tolerance &&
      pic!.bytes !== null &&
      showsProofPicture(pic!.bytes)
    );
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 *  Word: does THIS image's PDF to Word keep each word's formatting?
 * ------------------------------------------------------------------ */

/**
 * The run-styles probe's words, each drawn in its own way on ONE baseline,
 * then a plain line under them. Standard fonts, none embedded: the probe
 * asks whether the image labels poppler's words with pdf.js's runs, not
 * whether a font embeds.
 */
export const DOCX_RUN_STYLES_PROBE = {
  plain: "Plain",
  bold: "bold",
  italic: "italic",
  red: "RED",
  big: "BIG",
  second: "Second plain line",
} as const;

/**
 * The run-styles probe's PDF: on a US Letter page, "Plain" (Helvetica 12),
 * "bold" (Helvetica-Bold 12), "italic" (Helvetica-Oblique 12), "RED"
 * (Helvetica 12 in pure red) and "BIG" (Helvetica 18) on one baseline, and a
 * plain 12-point line under them.
 */
export async function docxRunStylesProbePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const regular = await embedDrawingFont(
    doc,
    Object.values(DOCX_RUN_STYLES_PROBE),
    "sans",
  );
  const bold = await embedDrawingFont(
    doc,
    Object.values(DOCX_RUN_STYLES_PROBE),
    "sans-bold",
  );
  const italic = await embedDrawingFont(
    doc,
    Object.values(DOCX_RUN_STYLES_PROBE),
    "sans-oblique",
  );
  const page = doc.addPage([612, 792]);
  const words = DOCX_RUN_STYLES_PROBE;
  const line: [string, typeof regular, number, ReturnType<typeof rgb>][] = [
    [words.plain, regular, 12, rgb(0, 0, 0)],
    [words.bold, bold, 12, rgb(0, 0, 0)],
    [words.italic, italic, 12, rgb(0, 0, 0)],
    [words.red, regular, 12, rgb(1, 0, 0)],
    [words.big, regular, 18, rgb(0, 0, 0)],
  ];
  let x = 72;
  for (const [text, font, size, color] of line) {
    page.drawText(text, { x, y: 792 - 120, size, font, color });
    x += font.widthOfTextAtSize(`${text} `, size);
  }
  page.drawText(words.second, {
    x: 72,
    y: 792 - 160,
    size: 12,
    font: regular,
  });
  return doc.save();
}

/** Each word of the body's paragraphs, with the run it is in. */
function wordRuns(runs: readonly DocxReadRun[]): Map<string, DocxReadRun[]> {
  const out = new Map<string, DocxReadRun[]>();
  for (const run of runs)
    for (const word of run.text.split(/\s+/).filter(Boolean))
      out.set(word, [...(out.get(word) ?? []), run]);
  return out;
}

/**
 * Does THIS worker image's PDF to Word keep each word's bold, italics, size
 * and colour — on that word, and not on the words beside it?
 *
 * The probe PDF ({@link docxRunStylesProbePdf}) runs as a real job would, in
 * the executor's order (`../capability-chain`), on the deps the image's jobs
 * run on (`isolatedPdfOfficeExportDeps(env)`: poppler for the words, the page reader
 * for their formatting). The .docx is read back by `./docx-structure`, which
 * shares nothing with the writer, and a pass needs every one of:
 *   - "Plain" and the line under it: 12 points (`w:sz` 24), not bold, not
 *     italic, no colour;
 *   - "bold": `w:b` and `w:bCs`, not italic; "italic": `w:i` and `w:iCs`,
 *     not bold; "RED": colour FF0000; "BIG": 18 points (`w:sz` and `w:szCs`
 *     36);
 *   - the text read back, page by page, is EXACTLY the image's poppler text
 *     for the PDF (`flowPageText`), so no word was lost or doubled by the
 *     split into runs;
 *   - nothing in the file Word could refuse (`docxStructureProblems`).
 * A writer that drops the formatting, puts it on the whole paragraph, or
 * doubles a word answers `false`; so does an image without the extractor or
 * the page reader. An image built before this key publishes nothing, and the
 * reader parses the absence as `false`.
 */
export async function provesDocxRunStyles(
  deps: PdfOfficeExportDeps,
  run?: typeof runPdfOfficeExport,
  gates: ProbeGates = {},
): Promise<boolean> {
  try {
    if (!deps.extractFlow || !deps.scanPages) return false;
    const pdf = await docxRunStylesProbePdf();
    const docx = await wordThroughExecutor(pdf, deps, run, gates);
    if (!docx) return false;
    if ((await docxStructureProblems(docx)).length > 0) return false;
    const body = await readDocxStructure(docx);
    const flow = await deps.extractFlow(pdf);
    const want = flow.pages.map((p) => asXmlCarries(flowPageText(p)));
    const read = docxPageTexts(body).map(asXmlCarries);
    if (read.length !== want.length || read.some((t, k) => t !== want[k]))
      return false;
    const runs = body.blocks.flatMap((b) => (b.kind === "p" ? b.runs : []));
    const byWord = wordRuns(runs);
    const one = (word: string) => {
      const found = byWord.get(word) ?? [];
      return found.length === 1 ? found[0]! : null;
    };
    const w = DOCX_RUN_STYLES_PROBE;
    const plainAt = (r: DocxReadRun | null, sz: number) =>
      r !== null &&
      r.sz === sz &&
      r.szCs === sz &&
      !r.b &&
      !r.bCs &&
      !r.i &&
      !r.iCs &&
      r.color === undefined;
    const plain = one(w.plain);
    const bold = one(w.bold);
    const italic = one(w.italic);
    const red = one(w.red);
    const big = one(w.big);
    const second = w.second.split(" ").map(one);
    return (
      plainAt(plain, 24) &&
      second.every((r) => plainAt(r, 24)) &&
      bold !== null &&
      bold.b === true &&
      bold.bCs === true &&
      !bold.i &&
      bold.sz === 24 &&
      italic !== null &&
      italic.i === true &&
      italic.iCs === true &&
      !italic.b &&
      italic.sz === 24 &&
      red !== null &&
      red.color === "FF0000" &&
      !red.b &&
      !red.i &&
      big !== null &&
      big.sz === 36 &&
      big.szCs === 36 &&
      !big.b &&
      !big.i &&
      big.color === undefined
    );
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 *  Word: does THIS image's PDF to Word write a table as a Word table?
 * ------------------------------------------------------------------ */

/**
 * The tables probe's page (#28 slice 2): a wide-gapped line, a short
 * separator line, then a four-row table — a bold header and three rows, the
 * middle row with NO quantity — its columns left-aligned at 72, 300 and 420
 * points. The separator has under four words: a longer line in the header's
 * block would trim the header out of the table (flow.ts rule 5).
 */
export const DOCX_TABLES_PROBE = {
  lone: ["Invoice 1042", "Due in 30 days"],
  separator: "Order details",
  rows: [
    ["Item", "Qty", "Price"],
    ["Widget", "2", "9.50"],
    ["Gadget", "", "12.00"],
    ["Gizmo", "5", "3.25"],
  ],
  columns: [72, 300, 420],
} as const;

/**
 * The tables probe's PDF: on a US Letter page, the wide-gapped line at
 * y = 720 ("Invoice 1042" at 72, "Due in 30 days" at 300), the separator at
 * 690, the header (Helvetica-Bold 11) at 660, and the rows (Helvetica 11)
 * 16 points apart below it.
 */
export async function docxTablesProbePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p = DOCX_TABLES_PROBE;
  const texts = [...p.lone, p.separator, ...p.rows.flat()].filter(Boolean);
  const regular = await embedDrawingFont(doc, texts, "sans");
  const bold = await embedDrawingFont(doc, texts, "sans-bold");
  const page = doc.addPage([612, 792]);
  page.drawText(p.lone[0], { x: 72, y: 720, size: 11, font: regular });
  page.drawText(p.lone[1], { x: 300, y: 720, size: 11, font: regular });
  page.drawText(p.separator, { x: 72, y: 690, size: 11, font: regular });
  p.rows.forEach((row, r) =>
    row.forEach((cell, c) => {
      if (cell)
        page.drawText(cell, {
          x: p.columns[c]!,
          y: 660 - r * 16,
          size: 11,
          font: r === 0 ? bold : regular,
        });
    }),
  );
  return doc.save();
}

/**
 * #28 slice 3 (wraps): the wrapped-cells probe's table — Item / Description
 * / Amount, a bold header and four rows, two of whose descriptions continue
 * onto the lines below them, then a total alone under Amount one row pitch
 * below the last row. Row 2's continuation starts in lower case after a
 * four-word line (flow.ts rule 4 reads that as wrapped TEXT unless the line
 * is absorbed); row 3's two continuations are capitalised (no rule sees
 * them). No cell ends a sentence, so `wordTableDoubt` does not call the
 * table prose; Item and Amount are columns of figures.
 *
 * Geometry (size 10, Helvetica): a continuation sits one LINE pitch (12)
 * under the line above it; a row's first line sits one ROW pitch (18) under
 * the last line of the row above. Top-to-top gaps are then 18, 18, 30, 42
 * (median 18), so a segment rule measured from each row's first line splits
 * the table before C-300 (30 > 1.3 x 18). Confirmed against the worker
 * image's poppler by the capture `IMAGE_DOCX_TABLE_WRAPS_PROBE_BBOX`
 * (`src/tests/poppler-samples-image.ts`).
 */
export const DOCX_TABLE_WRAPS_PROBE = {
  rows: [
    ["Item", "Description", "Amount"],
    ["A-100", "Filter cartridge", "12.50"],
    ["B-200", "Replacement pump and housing", "48.00"],
    ["C-300", "Service visit", "95.00"],
    ["D-400", "Gasket", "3.25"],
  ],
  wraps: {
    2: ["assembly for model X"],
    3: ["Labour and parts", "Callout fee included"],
  },
  total: "158.75",
  columns: [72, 160, 460],
  size: 10,
  linePitch: 12,
  rowPitch: 18,
  top: 660,
} as const;

/**
 * The wrapped-cells probe's PDF: {@link DOCX_TABLE_WRAPS_PROBE} on a US
 * Letter page, every cell flush left at its column, the header in
 * Helvetica-Bold and everything else in Helvetica, each row's continuations
 * under its Description.
 */
export async function docxTableWrapsProbePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p = DOCX_TABLE_WRAPS_PROBE;
  const wraps: Readonly<Record<number, readonly string[]>> = p.wraps;
  const texts = [...p.rows.flat(), ...Object.values(wraps).flat(), p.total];
  const regular = await embedDrawingFont(doc, texts, "sans");
  const bold = await embedDrawingFont(doc, texts, "sans-bold");
  const page = doc.addPage([612, 792]);
  let y: number = p.top;
  p.rows.forEach((row, r) => {
    const font = r === 0 ? bold : regular;
    row.forEach((cell, c) =>
      page.drawText(cell, { x: p.columns[c]!, y, size: p.size, font }),
    );
    (wraps[r] ?? []).forEach((line, k) =>
      page.drawText(line, {
        x: p.columns[1],
        y: y - (k + 1) * p.linePitch,
        size: p.size,
        font,
      }),
    );
    y -= (wraps[r]?.length ?? 0) * p.linePitch + p.rowPitch;
  });
  page.drawText(p.total, { x: p.columns[2], y, size: p.size, font: regular });
  return doc.save();
}

type ReadTable = Extract<
  Awaited<ReturnType<typeof readDocxStructure>>["blocks"][number],
  { kind: "tbl" }
>;

/**
 * Why `docx` is NOT what the tables probe expects, or null when it is — the
 * checks {@link provesDocxTables} makes after the job, one reason each, so
 * every negative control can be shown failing on its OWN check:
 *   2. "structure": something Word could refuse (`docxStructureProblems`);
 *   3. "text": the text read back is not poppler's, page by page;
 *   4. "shape": not exactly one top-level table of 3 grid columns and 4
 *      rows, each of 3 cells spanning 1. Its "exactly one" cannot fail ON
 *      ITS OWN (review round 2, 2026-11-15: `!== 1` mutated to `< 1` left
 *      every negative green): a second table either changes the text read
 *      back, even an empty one (an empty row reads as an empty line, and
 *      the engine refused that job), or stands before the probe's and
 *      fails the grid. Kept as the plain statement of what is expected;
 *      not counted as a check of its own;
 *   5. "cells": a cell's text is not the page's, or the middle row's
 *      quantity is not an EMPTY cell (no run at all);
 *   6. "layout" (since 2026-12-23): a column too narrow for its figures, a
 *      table without cell margins or past the page's margin, or a paragraph
 *      nobody reads that takes a line (`docxLayoutProblems`);
 *   7. "bold": a header run without `w:b` and `w:bCs`, or a body-row run
 *      with `w:b`.
 * There is no check on the wide-gapped line's FORM. Whether poppler keeps
 * its two halves on one `<line>` (one tabbed paragraph) or splits them into
 * two flows (two paragraphs) is poppler's to decide, the stand-in always
 * joins them, and no capture of THIS probe from the worker image's poppler
 * exists (the 2026-11-16 captures in `@/tests/poppler-samples-image` are of
 * slice 3's probe and its fixtures, not of this page); a check on either
 * form could certify a grouping the image never makes. That
 * the line stays OUT of the table is not a separate check either: with the
 * text conserved (3) and the one table exactly the probe's twelve cells
 * (4, 5), every other word is outside it — a check that cannot fail alone
 * would be decoration.
 */
export async function docxTablesProblem(
  docx: Uint8Array,
  flowText: string[],
): Promise<string | null> {
  if ((await docxStructureProblems(docx)).length > 0) return "structure";
  const body = await readDocxStructure(docx);
  const want = flowText.map(asXmlCarries);
  const read = docxPageTexts(body).map(asXmlCarries);
  if (read.length !== want.length || read.some((t, k) => t !== want[k]))
    return "text";
  const tables = body.blocks.filter((b): b is ReadTable => b.kind === "tbl");
  const p = DOCX_TABLES_PROBE;
  const [tbl] = tables;
  if (
    tables.length !== 1 ||
    tbl!.gridCols.length !== 3 ||
    tbl!.rows.length !== p.rows.length ||
    tbl!.rows.some(
      (r) => r.cells.length !== 3 || r.cells.some((c) => c.span !== 1),
    )
  )
    return "shape";
  const runsOf = (
    blocks: ReadTable["rows"][number]["cells"][number]["blocks"],
  ) => blocks.flatMap((b) => (b.kind === "p" ? b.runs : []));
  const textOf = (
    blocks: ReadTable["rows"][number]["cells"][number]["blocks"],
  ) =>
    runsOf(blocks)
      .map((r) => r.text)
      .join("");
  const cellsOk = p.rows.every((row, r) =>
    row.every((cell, c) => {
      const blocks = tbl!.rows[r]!.cells[c]!.blocks;
      return cell === ""
        ? runsOf(blocks).length === 0
        : textOf(blocks) === cell;
    }),
  );
  if (!cellsOk) return "cells";
  if (docxLayoutProblems(body).length > 0) return "layout";
  const header = tbl!.rows[0]!.cells.flatMap((c) => runsOf(c.blocks));
  const rest = tbl!.rows
    .slice(1)
    .flatMap((r) => r.cells.flatMap((c) => runsOf(c.blocks)));
  if (
    header.length === 0 ||
    !header.every((r) => r.b && r.bCs) ||
    rest.some((r) => r.b)
  )
    return "bold";
  return null;
}

/**
 * Does THIS worker image's PDF to Word write a table whose cells each fit on
 * one line as a Word table — each value in its column, an empty cell left
 * empty, the words keeping their run styles (#28 slice 2, key `docxTables`)?
 *
 * The probe PDF ({@link docxTablesProbePdf}) runs as a real job would, in
 * the executor's order (`../capability-chain`: soundness gate, the
 * processor the daemon's registry resolves, the artifact-manifest gate), on
 * the deps the image's jobs run on (`isolatedPdfOfficeExportDeps(env)`). The .docx
 * is read back by `./docx-structure`, which shares nothing with the writer,
 * and a pass needs every check of {@link docxTablesProblem}. A writer that
 * writes tabbed paragraphs, drops the empty cell and shifts the price left,
 * places cells by index, strips the header's bold, collapses the grid to one
 * column, or puts the wide-gapped line in the table as a row answers
 * `false`; so
 * does an image without the extractor or the page reader, and one whose
 * real jobs a gate refuses. Wrapped-cell tables are NOT covered here: they
 * are covered by `docxTableWraps` ({@link provesDocxTableWraps}) since
 * 2026-11-16 (#28 slice 3). An image built before this key publishes nothing, and
 * the reader parses the absence as `false`.
 */
export async function provesDocxTables(
  deps: PdfOfficeExportDeps,
  run?: typeof runPdfOfficeExport,
  gates: ProbeGates = {},
): Promise<boolean> {
  try {
    if (!deps.extractFlow || !deps.scanPages) return false;
    const pdf = await docxTablesProbePdf();
    const docx = await wordThroughExecutor(pdf, deps, run, gates);
    if (!docx) return false;
    const flow = await deps.extractFlow(pdf);
    return (
      (await docxTablesProblem(docx, flow.pages.map(flowPageText))) === null
    );
  } catch {
    return false;
  }
}

/**
 * Audit wave 2 pdf-to-word#2 (2026-11-28): the text-tables probe's page — a
 * staff list with NO column of figures (a bold header and four rows of
 * names, departments and offices, every cell three words or fewer), then a
 * heading, then a numbered list of four short steps. The staff list must
 * come through as one Word table of 5 rows and 3 columns; the list must
 * not (`isTextTable` refuses a column of list numbering), nor the heading.
 */
export const DOCX_TEXT_TABLES_PROBE = {
  rows: [
    ["Name", "Department", "Office"],
    ["Rahim Uddin", "Accounts", "Dhaka"],
    ["Salma Begum", "Design", "Chittagong"],
    ["Jane Doe", "Legal", "London"],
    ["Sam Lee", "Support", "Sylhet"],
  ],
  columns: [72, 240, 400],
  sentence: "Steps to follow",
  steps: ["Open the file", "Choose a page", "Press Save", "Close it"],
  stepColumns: [72, 130],
} as const;

/**
 * The text-tables probe's PDF: {@link DOCX_TEXT_TABLES_PROBE} on a US Letter
 * page, the header in Helvetica-Bold 11 at y = 700 and the rows 16 points
 * apart below it, the heading at 600, and the steps ("1." at 72, the step
 * at 130, two line heights clear of it, so each step is a row of two
 * cells) 16 points apart from 570.
 */
export async function docxTextTablesProbePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p = DOCX_TEXT_TABLES_PROBE;
  const marks = p.steps.map((_, k) => `${k + 1}.`);
  const texts = [...p.rows.flat(), p.sentence, ...p.steps, ...marks];
  const regular = await embedDrawingFont(doc, texts, "sans");
  const bold = await embedDrawingFont(doc, texts, "sans-bold");
  const page = doc.addPage([612, 792]);
  p.rows.forEach((row, r) =>
    row.forEach((cell, c) =>
      page.drawText(cell, {
        x: p.columns[c]!,
        y: 700 - r * 16,
        size: 11,
        font: r === 0 ? bold : regular,
      }),
    ),
  );
  page.drawText(p.sentence, { x: 72, y: 600, size: 11, font: regular });
  p.steps.forEach((step, k) => {
    const y = 570 - k * 16;
    page.drawText(marks[k]!, {
      x: p.stepColumns[0],
      y,
      size: 11,
      font: regular,
    });
    page.drawText(step, { x: p.stepColumns[1], y, size: 11, font: regular });
  });
  return doc.save();
}

/**
 * Why `docx` is NOT what the text-tables probe expects, or null when it is:
 *   "structure": something Word could refuse (`docxStructureProblems`);
 *   "text": the text read back is not poppler's, page by page — so no word
 *     of the heading or the list is lost or moved into the table;
 *   "shape": not exactly one top-level table of 3 grid columns and 5 rows,
 *     each of 3 cells spanning 1 — the list as a second table fails here;
 *   "cells": a cell's text is not the page's.
 */
export async function docxTextTablesProblem(
  docx: Uint8Array,
  flowText: string[],
): Promise<string | null> {
  if ((await docxStructureProblems(docx)).length > 0) return "structure";
  const body = await readDocxStructure(docx);
  const want = flowText.map(asXmlCarries);
  const read = docxPageTexts(body).map(asXmlCarries);
  if (read.length !== want.length || read.some((t, k) => t !== want[k]))
    return "text";
  const tables = body.blocks.filter((b): b is ReadTable => b.kind === "tbl");
  const p = DOCX_TEXT_TABLES_PROBE;
  const [tbl] = tables;
  if (
    tables.length !== 1 ||
    tbl!.gridCols.length !== 3 ||
    tbl!.rows.length !== p.rows.length ||
    tbl!.rows.some(
      (r) => r.cells.length !== 3 || r.cells.some((c) => c.span !== 1),
    )
  )
    return "shape";
  const textOf = (
    blocks: ReadTable["rows"][number]["cells"][number]["blocks"],
  ) =>
    blocks
      .flatMap((b) => (b.kind === "p" ? b.runs : []))
      .map((r) => r.text)
      .join("");
  const cellsOk = p.rows.every((row, r) =>
    row.every((cell, c) => textOf(tbl!.rows[r]!.cells[c]!.blocks) === cell),
  );
  return cellsOk ? null : "cells";
}

/**
 * Does THIS worker image's PDF to Word write a table with no column of
 * figures, of four or more rows of short entries, as a Word table — and
 * keep a numbered list of short steps out of any table (audit wave 2
 * pdf-to-word#2, key `docxTextTables`)?
 *
 * The probe PDF ({@link docxTextTablesProbePdf}) runs as a real job would,
 * in the executor's order, on the deps the image's jobs run on, read back
 * by `./docx-structure`; a pass needs every check of
 * {@link docxTextTablesProblem}. An image before this key writes the staff
 * list as tabbed rows ("shape": no table) and answers `false`; so does one
 * without the extractor or the page reader. An image built before this key
 * publishes nothing, and the reader parses the absence as `false`.
 */
export async function provesDocxTextTables(
  deps: PdfOfficeExportDeps,
  run?: typeof runPdfOfficeExport,
  gates: ProbeGates = {},
): Promise<boolean> {
  try {
    if (!deps.extractFlow || !deps.scanPages) return false;
    const pdf = await docxTextTablesProbePdf();
    const docx = await wordThroughExecutor(pdf, deps, run, gates);
    if (!docx) return false;
    const flow = await deps.extractFlow(pdf);
    return (
      (await docxTextTablesProblem(docx, flow.pages.map(flowPageText))) === null
    );
  } catch {
    return false;
  }
}

/**
 * #28 slice 3 (wraps): the probe's own words, split on whitespace — the
 * rows, the continuations and the total, as drawn. Check 6 ("source") of
 * {@link docxTableWrapsProblem} compares the .docx with THESE, not with
 * the flow: the second, independent bound (CLAUDE.md rule 3).
 */
export function docxTableWrapsSourceWords(): string[] {
  const p = DOCX_TABLE_WRAPS_PROBE;
  const wraps: Readonly<Record<number, readonly string[]>> = p.wraps;
  return [...p.rows.flat(), ...Object.values(wraps).flat(), p.total]
    .join(" ")
    .split(/\s+/)
    .filter(Boolean);
}

/** The probe's cell (r, c) as the .docx must hold it: a Description followed by its continuations, joined as a paragraph's lines are. */
export function docxTableWrapsCell(r: number, c: number): string {
  const p = DOCX_TABLE_WRAPS_PROBE;
  const wraps: Readonly<Record<number, readonly string[]>> = p.wraps;
  const cell = p.rows[r]![c]!;
  return c === 1 ? [cell, ...(wraps[r] ?? [])].join(" ") : cell;
}

const multisetKey = (words: readonly string[]) =>
  [...words].sort().join("\u0000");

/**
 * Why `docx` is NOT what the wrapped-cells probe expects (#28 slice 3), or
 * null when it is — one reason per check, so every negative control fails
 * on its OWN check:
 *   1. "structure": something Word could refuse (`docxStructureProblems`);
 *   2. "text": the text read back is not the flow's, page by page (both
 *      through `asXmlCarries`) — the engine's own conservation, re-read;
 *   3. "shape": not exactly one top-level table of 3 grid columns and FIVE
 *      rows (not 8: continuations written as rows of their own fail here),
 *      each of 3 cells spanning 1;
 *   4. "cells": a cell's text is not the probe's — (2,1) must read
 *      "Replacement pump and housing assembly for model X" and (3,1)
 *      "Service visit Labour and parts Callout fee included", each as
 *      EXACTLY ONE `w:p` (decision D1), and (4,2) "3.25", not the total;
 *   5. "bold": a header run without `w:b` and `w:bCs`, or a body run with
 *      `w:b` (absorbed words included);
 *   6. "source": the multiset of whitespace-separated words across all
 *      `docxPageTexts` is not the probe's OWN words
 *      ({@link docxTableWrapsSourceWords}). Check 2 compares the .docx with
 *      `flowPageText`, and both come from one `flowText` result, so a word
 *      flow doubled (an absorbed line also emitted as prose) or lost (the
 *      total dropped) moves both sides together and passes checks 1-5.
 *      Only a comparison with the PDF's source words sees it (audit
 *      2026-11-16; the struck-out argument that "text conserved" put the
 *      total outside the table was wrong for exactly this reason).
 */
export async function docxTableWrapsProblem(
  docx: Uint8Array,
  flowText: string[],
): Promise<string | null> {
  if ((await docxStructureProblems(docx)).length > 0) return "structure";
  const body = await readDocxStructure(docx);
  const want = flowText.map(asXmlCarries);
  const pages = docxPageTexts(body);
  const read = pages.map(asXmlCarries);
  if (read.length !== want.length || read.some((t, k) => t !== want[k]))
    return "text";
  const tables = body.blocks.filter((b): b is ReadTable => b.kind === "tbl");
  const p = DOCX_TABLE_WRAPS_PROBE;
  const [tbl] = tables;
  if (
    tables.length !== 1 ||
    tbl!.gridCols.length !== 3 ||
    tbl!.rows.length !== p.rows.length ||
    tbl!.rows.some(
      (r) => r.cells.length !== 3 || r.cells.some((c) => c.span !== 1),
    )
  )
    return "shape";
  type Blocks = ReadTable["rows"][number]["cells"][number]["blocks"];
  const paragraphsOf = (blocks: Blocks) =>
    blocks.filter(
      (b): b is Extract<Blocks[number], { kind: "p" }> => b.kind === "p",
    );
  const runsOf = (blocks: Blocks) =>
    paragraphsOf(blocks).flatMap((b) => b.runs);
  // A cell's paragraphs are joined with a SPACE here, not "\n": joined with
  // "\n" a cell split into a paragraph per line could never match the
  // probe's text, so the one-paragraph test below could not fail on its own
  // (mutated to `true` on 2026-11-16, every negative stayed green). Joined
  // with a space, the split cell reads as the probe's text and only the
  // paragraph count refuses it (negative (e)).
  const textOf = (blocks: Blocks) =>
    paragraphsOf(blocks)
      .map((b) => b.runs.map((r) => r.text).join(""))
      .join(" ");
  const wraps: Readonly<Record<number, readonly string[]>> = p.wraps;
  const cellsOk = p.rows.every((row, r) =>
    row.every((_, c) => {
      const blocks = tbl!.rows[r]!.cells[c]!.blocks;
      if (textOf(blocks) !== docxTableWrapsCell(r, c)) return false;
      return !(c === 1 && wraps[r]) || paragraphsOf(blocks).length === 1;
    }),
  );
  if (!cellsOk) return "cells";
  const header = tbl!.rows[0]!.cells.flatMap((c) => runsOf(c.blocks));
  const rest = tbl!.rows
    .slice(1)
    .flatMap((r) => r.cells.flatMap((c) => runsOf(c.blocks)));
  if (
    header.length === 0 ||
    !header.every((r) => r.b && r.bCs) ||
    rest.some((r) => r.b)
  )
    return "bold";
  const words = pages.join("\n").split(/\s+/).filter(Boolean);
  if (multisetKey(words) !== multisetKey(docxTableWrapsSourceWords()))
    return "source";
  return null;
}

/**
 * Does THIS worker image's PDF to Word keep a table cell whose text
 * continues onto the lines below it, in a column of text other than the
 * first, in its row as one paragraph (#28 slice 3, key `docxTableWraps`)?
 *
 * The probe PDF ({@link docxTableWrapsProbePdf}) runs as a real job would,
 * in the executor's order (`../capability-chain`: soundness gate, the
 * processor the daemon's registry resolves, the artifact-manifest gate), on
 * the deps the image's jobs run on (`isolatedPdfOfficeExportDeps(env)`), exactly as
 * {@link provesDocxTables} does. The .docx is read back by
 * `./docx-structure`, which shares nothing with the writer, and a pass needs
 * every check of {@link docxTableWrapsProblem}: continuations written as
 * rows of their own or left outside the table as lines, a continuation in
 * the row below, the total taken into the last row, an absorbed cell split
 * into a paragraph per line, the header's bold stripped, or a word that
 * flow doubled or lost all answer `false`; so does an image without the
 * extractor or the page reader, and one whose real jobs a gate refuses.
 *
 * NOT covered (the engine's stated limits): first-column wraps, a lone
 * figure under a table, any wrap under a column of figures below the
 * header, two cells wrapping on one baseline, tables whose wrapped lines
 * outnumber their rows, and header lines that sit above the row. An image
 * built before this key publishes nothing, and the reader parses the
 * absence as `false`.
 */
export async function provesDocxTableWraps(
  deps: PdfOfficeExportDeps,
  run?: typeof runPdfOfficeExport,
  gates: ProbeGates = {},
): Promise<boolean> {
  try {
    if (!deps.extractFlow || !deps.scanPages) return false;
    const pdf = await docxTableWrapsProbePdf();
    const docx = await wordThroughExecutor(pdf, deps, run, gates);
    if (!docx) return false;
    const flow = await deps.extractFlow(pdf);
    return (
      (await docxTableWrapsProblem(docx, flow.pages.map(flowPageText))) === null
    );
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 *  Word: does THIS image's PDF to Word set each word in its typeface?
 * ------------------------------------------------------------------ */

/**
 * The typefaces probe's lines (#28 slice 4, 2026-11-15), one per kind of
 * font, each in a PDF standard font: none of those names is an Office
 * family, so each must be written as the Office face cut to its widths.
 * No word is in two lines: each word is read back on its own, and a word
 * shared by two lines (the plan's "Serif line set in Times" and "Mono line
 * set in Courier" share three) would hold two faces and prove nothing.
 */
export const DOCX_TYPEFACES_PROBE = {
  serif: "Serif sample drawn with Times",
  mono: "Mono specimen typed in Courier",
  sans: "Sans example lettered by Helvetica",
} as const;

/** What each line's words must read back as: deterministic aliases. */
const DOCX_TYPEFACES_EXPECTED = {
  serif: "Times New Roman",
  mono: "Courier New",
  sans: "Arial",
} as const;

/**
 * The typefaces probe's PDF: on a US Letter page at x = 72, the serif line
 * (Times-Roman 12) at y = 720, the mono line (Courier 12) at 690 and the
 * sans line (Helvetica 12) at 660. All WinAnsi, so all three are the
 * standard 14 fonts and none is embedded. Since 2026-12-27 a second page has
 * a Russian, a Hebrew and a Bengali line (`./other-scripts-probe`).
 */
export async function docxTypefacesProbePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p = DOCX_TYPEFACES_PROBE;
  const texts = Object.values(p);
  const page = doc.addPage([612, 792]);
  const lines = [
    [p.serif, "serif", 720],
    [p.mono, "mono", 690],
    [p.sans, "sans", 660],
  ] as const;
  for (const [text, face, y] of lines)
    page.drawText(text, {
      x: 72,
      y,
      size: 12,
      font: await embedDrawingFont(doc, texts, face),
    });
  addOtherScriptsPage(doc);
  return doc.save();
}

/**
 * Why `docx` is NOT what the typefaces probe expects, or null when it is —
 * the checks {@link provesDocxTypefaces} makes after the job, one reason
 * each, so every negative control is seen failing on its OWN check:
 *   1. "structure": something Word could refuse (`docxStructureProblems`;
 *      `w:rFonts` anywhere but first in `w:rPr` is one);
 *   2. "text": the text read back is not poppler's, page by page;
 *   3. "serif": a run holding a word of the serif line does not read
 *      Times New Roman in ALL of `w:ascii`, `w:hAnsi` and `w:cs`;
 *   4. "mono": the same, Courier New;
 *   5. "sans": the same, Arial;
 *   6. "eastAsia": any run anywhere carries `w:eastAsia`.
 *   7. "russian": the same, Arial, on the second page; "hebrew": Times New
 *      Roman; "bengali": a run holding a letter of it names a typeface.
 * The three names are pinned exactly: the standard-14 aliases
 * (`./typeface`) are deterministic, and these three are also the faces cut
 * to Times', Courier's and Helvetica's widths, an independent second bound.
 */
export async function docxTypefacesProblem(
  docx: Uint8Array,
  flowText: string[],
): Promise<string | null> {
  if ((await docxStructureProblems(docx)).length > 0) return "structure";
  const body = await readDocxStructure(docx);
  const want = flowText.map(asXmlCarries);
  const read = docxPageTexts(body).map(asXmlCarries);
  if (read.length !== want.length || read.some((t, k) => t !== want[k]))
    return "text";
  const runs = body.blocks.flatMap((b) => (b.kind === "p" ? b.runs : []));
  const byWord = wordRuns(runs);
  for (const kind of ["serif", "mono", "sans"] as const) {
    const family = DOCX_TYPEFACES_EXPECTED[kind];
    for (const word of DOCX_TYPEFACES_PROBE[kind].split(" ")) {
      const found = byWord.get(word) ?? [];
      if (
        found.length === 0 ||
        !found.every(
          (r) =>
            r.fonts === family &&
            r.fontsHAnsi === family &&
            r.fontsCs === family,
        )
      )
        return kind;
    }
  }
  if (runs.some((r) => r.fontsEastAsia !== undefined)) return "eastAsia";
  return otherScriptsProblem(runs);
}

/**
 * Does THIS worker image's PDF to Word set each word in an Office family of
 * the kind the PDF's font is — Times New Roman for Times, Courier New for
 * Courier, Arial for Helvetica — in `w:ascii`, `w:hAnsi` and `w:cs`, never
 * `w:eastAsia` (#28 slice 4, key `docxTypefaces`)?
 *
 * The probe PDF ({@link docxTypefacesProbePdf}) runs as a real job would,
 * in the executor's order (`../capability-chain`: soundness gate, the
 * processor the daemon's registry resolves, the artifact-manifest gate), on
 * the deps the image's jobs run on (`isolatedPdfOfficeExportDeps(env)`). The .docx
 * is read back by `./docx-structure`, which shares nothing with the writer,
 * and a pass needs every check of {@link docxTypefacesProblem}. A writer
 * that drops the typefaces, swaps them, writes one attribute differently,
 * adds `w:eastAsia`, or puts `w:rFonts` out of order answers `false`; so
 * does an image without the extractor or the page reader, one whose page
 * reader reads no text, and one whose real jobs a gate refuses. It does NOT
 * prove anything about embedding (nothing is embedded), the PDF's own font
 * (only a substitute name is written), or a Chinese, Japanese or Korean word
 * (`w:eastAsia`). An image built before this key publishes nothing, and the
 * reader parses the absence as `false`. One built before 2026-12-27 answers
 * `true` by its own probe, and gives no typeface to a Russian or Hebrew word.
 */
export async function provesDocxTypefaces(
  deps: PdfOfficeExportDeps,
  run?: typeof runPdfOfficeExport,
  gates: ProbeGates = {},
): Promise<boolean> {
  try {
    if (!deps.extractFlow || !deps.scanPages) return false;
    const pdf = await docxTypefacesProbePdf();
    const docx = await wordThroughExecutor(pdf, deps, run, gates);
    if (!docx) return false;
    const flow = await deps.extractFlow(pdf);
    return (
      (await docxTypefacesProblem(docx, flow.pages.map(flowPageText))) === null
    );
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 *  PowerPoint: does THIS image size the deck from the pages most of
 *  them share (audit wave 2 pdf-to-powerpoint#3, `pptxCommonSlideSize`)?
 * ------------------------------------------------------------------ */

/**
 * The slide-size probe: a US Letter portrait cover, then three 960 × 540
 * point (16:9) pages, each with one line of text drawn at x = 50 points,
 * 60 points below the top.
 */
export const PPTX_SLIDE_SIZE_PROBE = {
  pages: [
    [612, 792],
    [960, 540],
    [960, 540],
    [960, 540],
  ],
  lines: [
    "Slide size probe cover",
    "Wide page one",
    "Wide page two",
    "Wide page three",
  ],
  x: 50,
  fromTop: 60,
} as const;

/** The slide-size probe's PDF ({@link PPTX_SLIDE_SIZE_PROBE}). */
export async function pptxSlideSizeProbePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p = PPTX_SLIDE_SIZE_PROBE;
  const font = await embedDrawingFont(doc, [...p.lines], "sans");
  p.pages.forEach(([w, h], k) => {
    const page = doc.addPage([w, h]);
    page.drawText(p.lines[k]!, {
      x: p.x,
      y: h - p.fromTop,
      size: 14,
      font,
    });
  });
  return doc.save();
}

/**
 * Why `pptx` is NOT what the slide-size probe expects, or null when it is:
 *   "structure": the delivery inspector finds a problem, or not one slide
 *     per page;
 *   "size": `p:sldSz` is not the wide pages' 960 × 540 points (a deck
 *     sized from the portrait cover fails here);
 *   "place": slide 2's text box does not start at x = 50 points (to a
 *     twentieth of a point), i.e. the wide page was scaled or moved.
 */
export async function pptxSlideSizeProblem(
  pptx: Uint8Array,
): Promise<string | null> {
  const p = PPTX_SLIDE_SIZE_PROBE;
  const { problems, counts } = await inspectPptxPackage(pptx);
  if (problems.length > 0 || counts.slides !== p.pages.length)
    return "structure";
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(pptx);
  const presentation = await zip.file("ppt/presentation.xml")?.async("string");
  const size = presentation
    ? /<p:sldSz cx="(\d+)" cy="(\d+)"\/>/.exec(presentation)
    : null;
  const [, [wide, tall]] = p.pages;
  if (
    !size ||
    Number(size[1]) !== wide * 12_700 ||
    Number(size[2]) !== tall * 12_700
  )
    return "size";
  const slide = await zip.file("ppt/slides/slide2.xml")?.async("string");
  const sp = slide ? /<p:sp>[\s\S]*?<\/p:sp>/.exec(slide)?.[0] : undefined;
  const off = sp ? /<a:off x="(-?\d+)" y="(-?\d+)"\/>/.exec(sp) : null;
  if (!off || Math.abs(Number(off[1]) - p.x * 12_700) > 635) return "place";
  return null;
}

/**
 * Does THIS worker image's PDF to PowerPoint give a deck the size most of
 * its pages share, so the wide pages after a portrait cover fill their
 * slides (audit wave 2 pdf-to-powerpoint#3, key `pptxCommonSlideSize`)?
 *
 * The probe PDF ({@link pptxSlideSizeProbePdf}) runs as a real job would,
 * in the executor's order, on the deps the image's jobs run on; a pass
 * needs every check of {@link pptxSlideSizeProblem}. An image before this
 * key sizes the deck from the cover ("size") and answers `false`; so does
 * one without the page reader. An image built before this key publishes
 * nothing, and the reader parses the absence as `false`.
 */
export async function provesPptxCommonSlideSize(
  deps: PdfOfficeExportDeps,
  gates: ProbeGates = {},
): Promise<boolean> {
  try {
    if (!deps.extract || !deps.scanPages) return false;
    const artifact = await proveThroughExecutorOrder({
      tool: "pdf-to-powerpoint",
      input: {
        bytes: await pptxSlideSizeProbePdf(),
        filename: "probe.pdf",
        contentType: "application/pdf",
      },
      registry:
        gates.registry ?? createProcessorRegistry({ pdfOfficeExport: deps }),
      ...(gates.soundness ? { soundness: gates.soundness } : {}),
      ...(gates.manifest ? { manifest: gates.manifest } : {}),
    });
    if (!artifact) return false;
    return (await pptxSlideSizeProblem(artifact.bytes)) === null;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 *  Word: three-row tables and a last column of descriptions (audit wave 2
 *  pdf-to-word#2, second slice, `docxTextTablesLoose`).
 * ------------------------------------------------------------------ */

/**
 * The loose text-tables probe: a staff list of a heading row and two people
 * (three rows, no figures), a heading, then a table whose last column holds
 * short descriptions. Both must come through as Word tables with their
 * cells; the heading between them must not.
 */
export const DOCX_LOOSE_TEXT_TABLES_PROBE = {
  short: [
    ["Name", "City", "Role"],
    ["Ada Byron", "London", "Engineer"],
    ["Grace Hopper", "Arlington", "Admiral"],
  ],
  shortColumns: [72, 240, 400],
  sentence: "Teams and what they do",
  described: [
    ["Lead", "Team", "What it does"],
    ["Rahim", "Accounts", "Pays suppliers and sends every invoice"],
    ["Salma", "Design", "Draws the packaging and the shop signs"],
    ["Jamal", "Support", "Answers customer calls on weekdays"],
  ],
  describedColumns: [72, 180, 300],
} as const;

/** The loose text-tables probe's PDF, on a US Letter page. */
export async function docxLooseTextTablesProbePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p = DOCX_LOOSE_TEXT_TABLES_PROBE;
  const texts = [...p.short.flat(), p.sentence, ...p.described.flat()];
  const regular = await embedDrawingFont(doc, texts, "sans");
  const bold = await embedDrawingFont(doc, texts, "sans-bold");
  const page = doc.addPage([612, 792]);
  const draw = (
    rows: readonly (readonly string[])[],
    columns: readonly number[],
    top: number,
  ) =>
    rows.forEach((row, r) =>
      row.forEach((cell, c) =>
        page.drawText(cell, {
          x: columns[c]!,
          y: top - r * 16,
          size: 11,
          font: r === 0 ? bold : regular,
        }),
      ),
    );
  draw(p.short, p.shortColumns, 700);
  page.drawText(p.sentence, { x: 72, y: 620, size: 11, font: regular });
  draw(p.described, p.describedColumns, 590);
  return doc.save();
}

/**
 * Why `docx` is NOT what the loose probe expects, or null when it is:
 * "structure" (Word could refuse it), "text" (the read-back text is not
 * poppler's), "shape" (not exactly two top-level tables of 3 and 4 rows of 3
 * cells), "cells" (a cell's text is not the page's).
 */
export async function docxLooseTextTablesProblem(
  docx: Uint8Array,
  flowText: string[],
): Promise<string | null> {
  if ((await docxStructureProblems(docx)).length > 0) return "structure";
  const body = await readDocxStructure(docx);
  const want = flowText.map(asXmlCarries);
  const read = docxPageTexts(body).map(asXmlCarries);
  if (read.length !== want.length || read.some((t, k) => t !== want[k]))
    return "text";
  const p = DOCX_LOOSE_TEXT_TABLES_PROBE;
  const tables = body.blocks.filter((b): b is ReadTable => b.kind === "tbl");
  const expected = [p.short, p.described];
  if (
    tables.length !== 2 ||
    tables.some(
      (t, i) =>
        t.gridCols.length !== 3 ||
        t.rows.length !== expected[i]!.length ||
        t.rows.some((r) => r.cells.length !== 3),
    )
  )
    return "shape";
  const textOf = (
    blocks: ReadTable["rows"][number]["cells"][number]["blocks"],
  ) =>
    blocks
      .flatMap((b) => (b.kind === "p" ? b.runs : []))
      .map((r) => r.text)
      .join("");
  const ok = expected.every((rows, i) =>
    rows.every((row, r) =>
      row.every(
        (cell, c) => textOf(tables[i]!.rows[r]!.cells[c]!.blocks) === cell,
      ),
    ),
  );
  return ok ? null : "cells";
}

/**
 * Does THIS worker image's PDF to Word write a three-row table of short
 * entries, and a table whose last column holds short descriptions, as Word
 * tables (audit wave 2 pdf-to-word#2, second slice, key
 * `docxTextTablesLoose`)? The probe PDF runs as a real job would, in the
 * executor's order, on the deps the image's jobs run on; a pass needs every
 * check of {@link docxLooseTextTablesProblem}. An image before this key
 * writes both as tabbed rows ("shape") and answers `false`.
 */
export async function provesDocxTextTablesLoose(
  deps: PdfOfficeExportDeps,
  run?: typeof runPdfOfficeExport,
  gates: ProbeGates = {},
): Promise<boolean> {
  try {
    if (!deps.extractFlow || !deps.scanPages) return false;
    const pdf = await docxLooseTextTablesProbePdf();
    const docx = await wordThroughExecutor(pdf, deps, run, gates);
    if (!docx) return false;
    const flow = await deps.extractFlow(pdf);
    return (
      (await docxLooseTextTablesProblem(docx, flow.pages.map(flowPageText))) ===
      null
    );
  } catch {
    return false;
  }
}

/**
 * Does THIS worker image's PDF to Word put each paragraph where the PDF has
 * it (wave 10, 2026-12-26, key `docxParagraphLayout`)? The placement probe
 * (`./docx-placement-probe`: a centred title, two halves of a line, a label and its answer, a
 * justified paragraph with its first line set in, a list, white above the
 * last line) runs as a real job would, in the executor's order, on the deps
 * the image's jobs run on: its poppler says where the words are. An image
 * before this key starts every paragraph an inch from the edge, "place".
 */
export async function provesDocxParagraphLayout(
  deps: PdfOfficeExportDeps,
  run?: typeof runPdfOfficeExport,
  gates: ProbeGates = {},
): Promise<boolean> {
  try {
    if (!deps.extractFlow || !deps.scanPages) return false;
    const { pdf, pieces } = await docxPlacementProbePdf();
    const docx = await wordThroughExecutor(pdf, deps, run, gates);
    if (!docx) return false;
    const flow = await deps.extractFlow(pdf);
    return (
      (await docxPlacementProblem(
        docx,
        flow.pages.map(flowPageText),
        pieces,
      )) === null
    );
  } catch {
    return false;
  }
}

/**
 * Does THIS worker image's PDF to Word read a page in its writer's order (key
 * `docxReadingOrder`; `./reading-order-probe`)? As a real job would run, in
 * the executor's order, on the deps the image's jobs run on.
 */
export async function provesDocxReadingOrder(
  deps: PdfOfficeExportDeps,
  run?: typeof runPdfOfficeExport,
  gates: ProbeGates = {},
): Promise<boolean> {
  try {
    if (!deps.extractFlow || !deps.scanPages) return false;
    const pdf = await docxReadingOrderProbePdf();
    const docx = await wordThroughExecutor(pdf, deps, run, gates);
    return docx !== null && (await docxReadingOrderProblem(docx)) === null;
  } catch {
    return false;
  }
}

/**
 * Does THIS worker image's PDF to Word make a Word table of a table the page
 * draws, with its merged cells, lines and colours, and leave ruled prose alone
 * (key `docxDrawnTables`; `./drawn-tables-probe`)? As a real job would run,
 * in the executor's order, on the deps the image's jobs run on.
 */
export async function provesDocxDrawnTables(
  deps: PdfOfficeExportDeps,
  run?: typeof runPdfOfficeExport,
  gates: ProbeGates = {},
): Promise<boolean> {
  try {
    if (!deps.extractFlow || !deps.scanPages) return false;
    const pdf = await docxDrawnTablesProbePdf();
    const docx = await wordThroughExecutor(pdf, deps, run, gates);
    return docx !== null && (await docxDrawnTablesProblem(docx)) === null;
  } catch {
    return false;
  }
}

/**
 * Does THIS worker image's PDF to Word read a page of Arabic in order, and
 * tell Word which paragraphs, words and tables run from the right (key
 * `docxRightToLeft`; `./right-to-left-probe`)? As a real job would run, in the
 * executor's order, on the deps the image's jobs run on.
 */
export async function provesDocxRightToLeft(
  deps: PdfOfficeExportDeps,
  run?: typeof runPdfOfficeExport,
  gates: ProbeGates = {},
): Promise<boolean> {
  try {
    if (!deps.extractFlow || !deps.scanPages) return false;
    const pdf = await docxRightToLeftProbePdf();
    const docx = await wordThroughExecutor(pdf, deps, run, gates);
    return docx !== null && (await docxRightToLeftProblem(docx)) === null;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 *  PowerPoint: does THIS image write a paragraph as one text box, and
 *  keep links and the title (`pptxParagraphsAndLinks`)?
 * ------------------------------------------------------------------ */

/**
 * The paragraphs probe: three lines of one paragraph, then two short lines
 * that are not one, a web link over the paragraph's first words, a script link
 * over the short lines, and a title and author.
 */
export const PPTX_PARAGRAPHS_PROBE = {
  title: "Paragraph probe & title",
  author: "Probe author",
  paragraph: [
    "This paragraph was wrapped by the program that made the PDF, so its",
    "three lines belong together and a slide should hold them in a single",
    "text box.",
  ],
  short: ["First label", "Second label"],
  link: "https://example.com/probe?a=1&b=2",
  refused: "javascript:void(0)",
} as const;

/** The paragraphs probe's PDF ({@link PPTX_PARAGRAPHS_PROBE}). */
export async function pptxParagraphsProbePdf(): Promise<Uint8Array> {
  const p = PPTX_PARAGRAPHS_PROBE;
  const doc = await PDFDocument.create();
  doc.setTitle(p.title);
  doc.setAuthor(p.author);
  const font = await embedDrawingFont(
    doc,
    [...p.paragraph, ...p.short],
    "sans",
  );
  const page = doc.addPage([612, 792]);
  const draw = (lines: readonly string[], top: number) =>
    lines.forEach((line, i) =>
      page.drawText(line, { x: 72, y: top - i * 15, size: 12, font }),
    );
  draw(p.paragraph, 700);
  draw(p.short, 600);
  const link = (rect: number[], uri: string) =>
    page.node.addAnnot(
      doc.context.register(
        doc.context.obj({
          Type: "Annot",
          Subtype: "Link",
          Rect: rect,
          Border: [0, 0, 0],
          A: { Type: "Action", S: "URI", URI: PDFString.of(uri) },
        }),
      ),
    );
  link([70, 696, 160, 712], p.link);
  link([70, 580, 160, 612], p.refused);
  return doc.save();
}

/**
 * Why `pptx` is NOT what the paragraphs probe expects, or null when it is:
 *   "structure": the delivery inspector finds a problem, or not one slide;
 *   "paragraph": the three lines are not one text box that wraps;
 *   "joined": the two short lines are not a box each;
 *   "link": the web address is not the slide's one link;
 *   "title": the title or author is not in the file's properties.
 */
export async function pptxParagraphsProblem(
  pptx: Uint8Array,
): Promise<string | null> {
  const p = PPTX_PARAGRAPHS_PROBE;
  const { problems, counts } = await inspectPptxPackage(pptx);
  if (problems.length > 0 || counts.slides !== 1) return "structure";
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(pptx);
  const read = async (part: string) =>
    (await zip.file(part)?.async("string")) ?? "";
  const boxes = (
    (await read("ppt/slides/slide1.xml")).match(/<p:sp>[\s\S]*?<\/p:sp>/g) ?? []
  ).map((sp) => ({
    wraps: /<a:bodyPr\b[^>]* wrap="square"/.test(sp),
    text: [...sp.matchAll(/<a:t(?: [^>]*)?>([^<]*)<\/a:t>/g)]
      .map((m) => m[1])
      .join(""),
  }));
  if (!boxes.some((b) => b.wraps && b.text === p.paragraph.join(" ")))
    return "paragraph";
  if (!p.short.every((line) => boxes.some((b) => b.text === line)))
    return "joined";
  const escaped = (text: string) => text.replace(/&/g, "&amp;");
  const rels = await read("ppt/slides/_rels/slide1.xml.rels");
  if (
    counts.links !== 1 ||
    !rels.includes(`Target="${escaped(p.link)}"`) ||
    /javascript/i.test(rels)
  )
    return "link";
  const core = await read("docProps/core.xml");
  if (
    !core.includes(`>${escaped(p.title)}<`) ||
    !core.includes(`>${p.author}<`)
  )
    return "title";
  return null;
}

/**
 * Does THIS worker image's PDF to PowerPoint write a paragraph as one text
 * box, keep web links and carry the title and author (audit wave 2
 * pdf-to-powerpoint#5 and #8, key `pptxParagraphsAndLinks`)? The probe PDF
 * runs in the executor's order on the deps the image's jobs run on; an image
 * before this key answers "paragraph", so `false`.
 */
export async function provesPptxParagraphsAndLinks(
  deps: PdfOfficeExportDeps,
  gates: ProbeGates = {},
): Promise<boolean> {
  try {
    if (!deps.extract || !deps.scanPages) return false;
    const artifact = await proveThroughExecutorOrder({
      tool: "pdf-to-powerpoint",
      input: {
        bytes: await pptxParagraphsProbePdf(),
        filename: "probe.pdf",
        contentType: "application/pdf",
      },
      registry:
        gates.registry ?? createProcessorRegistry({ pdfOfficeExport: deps }),
      ...(gates.soundness ? { soundness: gates.soundness } : {}),
      ...(gates.manifest ? { manifest: gates.manifest } : {}),
    });
    if (!artifact) return false;
    return (await pptxParagraphsProblem(artifact.bytes)) === null;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 *  PowerPoint: does THIS image make shapes of plain drawing
 *  (`pptxNativeShapes`)?
 * ------------------------------------------------------------------ */

/** What the shapes probe must come out as, each once. */
export const PPTX_SHAPES_PROBE = {
  pictures: 1,
  shapes: 1,
  connectors: 1,
  backgrounds: 1,
} as const;

/** A page with a box, a line and a gradient, and a page of one colour. */
export async function pptxShapesProbePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await embedDrawingFont(doc, ["Shapes"], "sans");
  const page = doc.addPage([480, 270]);
  page.drawRectangle({
    ...{ x: 40, y: 150, width: 160, height: 80 },
    color: rgb(0.2, 0.4, 0.8),
    borderColor: rgb(0.1, 0.1, 0.3),
    borderWidth: 2,
  });
  page.drawLine({
    start: { x: 40, y: 40 },
    end: { x: 200, y: 120 },
    thickness: 3,
    color: rgb(0.8, 0.2, 0.1),
  });
  page.drawText("Shapes", { x: 60, y: 185, size: 18, font });
  page.node.normalizedEntries().Resources.set(
    PDFName.of("Shading"),
    doc.context.obj({
      Fade: {
        ShadingType: 2,
        ColorSpace: "DeviceRGB",
        Coords: [260, 0, 440, 0],
        Function: {
          FunctionType: 2,
          Domain: [0, 1],
          C0: [1, 0.8, 0],
          C1: [0.6, 0, 0.4],
          N: 1,
        },
      },
    }),
  );
  page.pushOperators(
    pushGraphicsState(),
    rectangle(260, 40, 180, 180),
    clip(),
    endPath(),
    PDFOperator.of(PDFOperatorNames.ShadingFill, [PDFName.of("Fade")]),
    popGraphicsState(),
  );
  doc.addPage([480, 270]).drawRectangle({
    ...{ x: 0, y: 0, width: 480, height: 270 },
    color: rgb(0.9, 0.95, 0.9),
  });
  return doc.save();
}

/** The first count a deck of the probe PDF has wrong; null when none. */
export async function pptxShapesProblem(
  bytes: Uint8Array,
): Promise<keyof typeof PPTX_SHAPES_PROBE | "package" | null> {
  const { problems, counts } = await inspectPptxPackage(bytes);
  if (problems.length > 0) return "package";
  const parts = Object.keys(
    PPTX_SHAPES_PROBE,
  ) as (keyof typeof PPTX_SHAPES_PROBE)[];
  return parts.find((p) => counts[p] !== PPTX_SHAPES_PROBE[p]) ?? null;
}

/**
 * Does THIS worker image's PDF to PowerPoint make shapes of plain drawing, and
 * keep as a picture what is not (key `pptxNativeShapes`)? The probe PDF runs
 * in the executor's order on the deps the image's jobs run on; an image before
 * this key answers "pictures" or "shapes", so `false`.
 */
export async function provesPptxNativeShapes(
  deps: PdfOfficeExportDeps,
  gates: ProbeGates = {},
): Promise<boolean> {
  try {
    if (!deps.extract || !deps.scanPages) return false;
    const artifact = await proveThroughExecutorOrder({
      tool: "pdf-to-powerpoint",
      input: {
        bytes: await pptxShapesProbePdf(),
        filename: "probe.pdf",
        contentType: "application/pdf",
      },
      registry:
        gates.registry ?? createProcessorRegistry({ pdfOfficeExport: deps }),
      ...(gates.soundness ? { soundness: gates.soundness } : {}),
      ...(gates.manifest ? { manifest: gates.manifest } : {}),
    });
    if (!artifact) return false;
    return (await pptxShapesProblem(artifact.bytes)) === null;
  } catch {
    return false;
  }
}

/**
 * Does THIS worker image's PDF to PowerPoint have Arabic in reading order, held
 * at the right, with a date in it that is not turned round (key
 * `pptxRightToLeft`; `./pptx-right-to-left-probe`)? In the executor's order on
 * the deps the image's jobs run on.
 */
export async function provesPptxRightToLeft(
  deps: PdfOfficeExportDeps,
  gates: ProbeGates = {},
): Promise<boolean> {
  try {
    if (!deps.extract || !deps.scanPages) return false;
    const artifact = await proveThroughExecutorOrder({
      tool: "pdf-to-powerpoint",
      input: {
        bytes: await docxRightToLeftProbePdf(),
        filename: "probe.pdf",
        contentType: "application/pdf",
      },
      registry:
        gates.registry ?? createProcessorRegistry({ pdfOfficeExport: deps }),
      ...(gates.soundness ? { soundness: gates.soundness } : {}),
      ...(gates.manifest ? { manifest: gates.manifest } : {}),
    });
    if (!artifact) return false;
    return (await pptxRightToLeftProblem(artifact.bytes)) === null;
  } catch {
    return false;
  }
}
