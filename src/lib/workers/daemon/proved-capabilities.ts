/**
 * The capabilities a worker PROVES by running work — and the cache that lets
 * the container HEALTHCHECK publish them without running that work again.
 *
 * ── WHY THERE IS A CACHE ────────────────────────────────────────────────────
 *
 * The Dockerfile's HEALTHCHECK runs the daemon's file with `--dry-run-status`
 * every minute under a timeout. That command used to build the heartbeat the
 * same way the long-running daemon does, awaiting every proof below — and
 * since `translatePdfLanguages` that means 21 real Chromium print jobs judged
 * by poppler (8.2 s measured with the readers stubbed; more with real ones).
 * A healthcheck that can outrun its timeout marks the container unhealthy and
 * gets the worker restarted in a loop, and it spends 21 jobs of CPU a minute
 * on the machine that is supposed to be doing the users' work.
 *
 * ── WHY "JUST SKIP THE PROOFS IN DRY-RUN" IS WRONG ──────────────────────────
 *
 * The heartbeat is ONE broker key per role (`heartbeat/redis.ts`:
 * `{prefix}:heartbeat:{role}`, written with a plain `SET`), so whichever
 * process beat last owns the record. The healthcheck's beat would overwrite
 * the daemon's with all-false proofs, the daemon's next beat would put them
 * back, and every panel that reads `translatePdfLanguages` would flap with
 * the healthcheck's cadence.
 *
 * ── THE PROPERTY ────────────────────────────────────────────────────────────
 *
 * A readiness probe publishes a proved value ONLY when it is the value THIS
 * image's code proved in THIS container run — otherwise it publishes nothing
 * and the running daemon's own beat stands. It never runs a proof itself.
 *
 * The cache key names both halves of that property:
 *   - `fingerprint` (`../build-fingerprint`) — the code that proved it;
 *   - `run` ({@link containerRunStamp}) — the container run it was proved in:
 *     the kernel boot id and PID 1's start time. A container's image cannot
 *     change under it, so "this container run" also pins the toolchain the
 *     fingerprint cannot see (Chromium, poppler, fonts — the Dockerfile is not
 *     hashed). A restart re-proves; a cache directory that outlives the
 *     container (a mounted volume) cannot carry a value across.
 * plus {@link PROOF_CACHE_VERSION}, the shape of the file itself.
 *
 * A cold probe (the daemon has not finished proving yet) publishes NOTHING
 * rather than proving or publishing a guess. Publishing nothing does not
 * flap: there is no record to overwrite yet, or the daemon's record stays.
 *
 * Since 2026-12-23 the daemon that takes jobs runs these beside them, and its
 * record says which have still to answer (`./warm-start`, which writes the
 * same cache once every one has). {@link proveCapabilities} is for the runs
 * that prove first: one job, a drain, or nothing configured.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { TRANSLATE_LANGUAGES } from "@/lib/jobs/translate-pdf";
import type { HeartbeatCapabilities } from "@/lib/workers/heartbeat";
import {
  provesChunkedTranslate,
  provesDeliveryCap,
} from "@/lib/workers/translate/capability";
import { provesOcrUnevenLight } from "@/lib/workers/ocr-light/light-capability";
import { provesPicturesKept } from "@/lib/workers/page-pictures/pictures-capability";
import { provesLettersKept } from "@/lib/workers/text-layer/letters-capability";
import { provesTranslateOcr } from "@/lib/workers/translate/ocr-capability";
import { provesTranslateReadingOrder } from "@/lib/workers/translate/reading-order-capability";
import {
  provesTranslatePageMap,
  provesTranslateZipPageHeadings,
} from "@/lib/workers/translate/page-map-capability";
import { provesTranslatePageRange } from "@/lib/workers/translate/page-range-capability";
import { provesCsvImportOptions } from "@/lib/workers/office-conversion/csv-capability";
import { provesSheetPageSetupAnyFormat } from "@/lib/workers/office-conversion/sheet-setup-capability";
import { provesOcrClean } from "@/lib/workers/ocr-clean-capability";
import { provesOcrOwnerPassword } from "@/lib/workers/ocr-owner-capability";
import { provesPdfOpenPassword } from "@/lib/workers/open-password-capability";
import { provesRequestSignatureLabels } from "@/lib/workers/request-signatures/labels-capability";
import { provesHtmlZip } from "@/lib/workers/html-render/zip-capability";
import { provesHtmlAdBlock } from "@/lib/workers/html-render/ads-capability";
import { provesHtmlPrintWait } from "@/lib/workers/html-render/wait-capability";
import { provesProtectLowPrint } from "@/lib/workers/pdf-security/low-print-capability";
import { provesPdfaUnicodeDocInfo } from "@/lib/workers/pdf-archive/docinfo-capability";
import { provesChatRetrieval } from "@/lib/workers/chat-with-pdf/retrieval-capability";
import { provesSummarizePages } from "@/lib/workers/summarize/pages-capability";
import { translatePdfLanguages } from "@/lib/workers/translate/pdf-capability";
import { provesAiReadCap } from "@/lib/workers/processor/read-cap-proof";
import {
  provesDocxPictures,
  provesDocxRunStyles,
  provesDocxTables,
  provesDocxTableWraps,
  provesDocxTextTables,
  provesDocxDrawnTables,
  provesDocxRightToLeft,
  provesDocxParagraphLayout,
  provesDocxReadingOrder,
  provesDocxTextTablesLoose,
  provesDocxTypefaces,
  provesPptxCommonSlideSize,
  provesPptxNativeShapes,
  provesPptxParagraphsAndLinks,
  provesPptxRightToLeft,
  provesPptxPictures,
  provesPptxPresentationChain,
} from "@/lib/workers/pdf-office-export/capability";
import {
  isolatedPdfOfficeExportDeps,
  isolatedPdfToSvgDeps,
  isolatedSvgToPdfDeps,
  isolatedTableExtractDeps,
} from "@/lib/workers/isolate/deps";
import { provesIndicWords } from "../pdf-text/whole-words-capability";
import {
  provesExcelRightToLeft,
  provesTablesRightToLeft,
} from "../table-extract/right-to-left-capability";
import { provesBankStatement } from "@/lib/workers/table-extract/statement-capability";
import { provesPdfToSvg } from "@/lib/workers/pdf-to-svg/capability";
import { provesSvgToPdf } from "@/lib/workers/svg-to-pdf/capability";
import { provesIsolatedReading } from "@/lib/workers/isolate/capability";
import { provesIsolatedEditing } from "@/lib/workers/isolate/editing-capability";
import { provesPptShowAndTemplateInputs } from "@/lib/workers/office-conversion/slide-inputs-capability";
import { provesPptExportOptions } from "@/lib/workers/office-conversion/slide-export-capability";
import { provesWordExportOptions } from "@/lib/workers/office-conversion/word-export-capability";
import { provesEpubAnchorLinks } from "@/lib/workers/epub/anchor-proof";
import { nativeEpubRenderDeps } from "@/lib/workers/epub/native";
import type { DaemonMode } from "./args";

type Env = Record<string, string | undefined>;

/** One proved capability: how it is proven, and how a cached value is checked. */
type ProverTable<K extends keyof HeartbeatCapabilities> = {
  readonly [P in K]: {
    readonly prove: (env: Env) => Promise<HeartbeatCapabilities[P]>;
    /** The value, or `undefined` when it is not a value this key can hold. */
    readonly parse: (value: unknown) => HeartbeatCapabilities[P] | undefined;
  };
};

/** Infers `K` from the table's own keys, so the set is written once. */
function defineProvers<K extends keyof HeartbeatCapabilities>(
  table: ProverTable<K>,
): ProverTable<K> {
  return table;
}

const bool = (value: unknown): boolean | undefined =>
  typeof value === "boolean" ? value : undefined;

/** Strict: every entry a Translate language, none twice. Anything else is corrupt. */
const languages = (value: unknown): readonly string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const known: ReadonlySet<string> = new Set(TRANSLATE_LANGUAGES);
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string" || !known.has(entry) || seen.has(entry))
      return undefined;
    seen.add(entry);
  }
  return [...seen];
};

/**
 * THE set of capabilities a worker proves by running work, and the one place
 * each is proven. The daemon publishes these, the cache stores these, and the
 * cache reader validates these — all by walking this table, so a proof added
 * here is cached and checked without anyone remembering to.
 *
 * `translatePdfLanguages` goes through the process-wide memo the ENGINE also
 * reads before every render (`translate/pdf-languages.ts`), so in a run-mode
 * daemon the published list is the list its jobs print.
 */
export const PROVED_CAPABILITIES = defineProvers({
  chunkedTranslate: { prove: () => provesChunkedTranslate(), parse: bool },
  deliveryCap: { prove: () => provesDeliveryCap(), parse: bool },
  aiReadCap: { prove: () => provesAiReadCap(), parse: bool },
  pptxPresentationChain: {
    prove: () => provesPptxPresentationChain(),
    parse: bool,
  },
  // In a process of its own, where the jobs run. No child can start: false.
  pptxPictures: {
    prove: async (env) => {
      const { isolated } = isolatedPdfOfficeExportDeps(env);
      return isolated ? provesPptxPictures(isolated) : false;
    },
    parse: bool,
  },
  docxPictures: {
    prove: (env) => provesDocxPictures(isolatedPdfOfficeExportDeps(env)),
    parse: bool,
  },
  docxRunStyles: {
    prove: (env) => provesDocxRunStyles(isolatedPdfOfficeExportDeps(env)),
    parse: bool,
  },
  docxTables: {
    prove: (env) => provesDocxTables(isolatedPdfOfficeExportDeps(env)),
    parse: bool,
  },
  docxTypefaces: {
    prove: (env) => provesDocxTypefaces(isolatedPdfOfficeExportDeps(env)),
    parse: bool,
  },
  docxTableWraps: {
    prove: (env) => provesDocxTableWraps(isolatedPdfOfficeExportDeps(env)),
    parse: bool,
  },
  translateOcr: { prove: () => provesTranslateOcr(), parse: bool },
  htmlZip: { prove: () => provesHtmlZip(), parse: bool },
  chatRetrieval: { prove: (env) => provesChatRetrieval(env), parse: bool },
  summarizePages: {
    prove: (env) => provesSummarizePages({ env }),
    parse: bool,
  },
  // The image's REAL Translate extractor (`-layout`, then `-bbox-layout`)
  // on a generated two-column page, through the executor's order: the
  // model and the delivered text must get the columns one after the other.
  translateReadingOrder: {
    prove: (env) => provesTranslateReadingOrder(env),
    parse: bool,
  },
  // Competitor audit #29 slice 6: four jobs on a generated five-page PDF
  // (page 1 blank) through the executor's order, with the image's REAL
  // Translate extractor, a recording provider and a recording PDF dep: chosen
  // pages 2 and 4 reach the model and pages 3 and 5 do not, the labels name
  // "Page 2", "Page 4" (or "Pages 2, 4"), and page 6 fails with no call.
  translatePageRange: {
    prove: (env) => provesTranslatePageRange(env),
    parse: bool,
  },
  // Competitor audit #18: Excel to PDF opens a .csv with the chosen
  // delimiter and character set. Jobs through the executor's order with the
  // image's own LibreOffice runner; only the soffice process is a stand-in
  // (the real LibreOffice reads the codes in `worker:office-input-proof`).
  csvImportOptions: {
    prove: (env) => provesCsvImportOptions(env),
    parse: bool,
  },
  // Competitor-audit backlog #11: OCR PDF on a restricted PDF with its owner
  // password. Jobs through the executor's order with the image's own OCR
  // and qpdf runners; only the OCRmyPDF and qpdf processes are stand-ins,
  // and qpdf must be on the host (the real qpdf and OCRmyPDF are run by
  // `worker:ocr-owner-proof` in the image).
  ocrOwnerPassword: {
    prove: (env) => provesOcrOwnerPassword(env),
    parse: bool,
  },
  // Audit wave 2 pdf-to-word#8, pdf-to-powerpoint#7, extract-tables#6: the
  // four conversions open a locked PDF with its typed password. Jobs through
  // the executor's order with the image's own qpdf runner; the processes are
  // stand-ins (`worker:open-password-proof` runs the real ones), and qpdf
  // must be on the host.
  pdfOpenPassword: {
    prove: (env) => provesPdfOpenPassword({ env }),
    parse: bool,
  },
  // Audit wave 2 ocr-pdf#7: jobs through the executor's order, OCRmyPDF a
  // recording stand-in, and unpaper on this host. The real OCRmyPDF and
  // unpaper are run by `worker:ocr-clean-proof` in the image.
  ocrClean: {
    prove: (env) => provesOcrClean({ env }),
    parse: bool,
  },
  // Request Signatures' box labels as tooltips in prepared.pdf (PR #364):
  // one real job through the executor's order with the daemon's own
  // registry and deps, prepared.pdf read back with pdf-lib. Pure pdf-lib,
  // so it runs in-process and needs no native tool.
  requestSignatureLabels: {
    prove: (env) => provesRequestSignatureLabels(env),
    parse: bool,
  },
  // Audit wave 2 webpage-to-pdf#1: "Hide common ads" reaches the renderer
  // through the daemon's own registry, and the renderer's request test and
  // slot script cover the in-house lists. A stub Chromium; pure, in-process.
  htmlAdBlock: { prove: () => provesHtmlAdBlock(), parse: bool },
  // Audit protect-pdf#4: one real job on this image's qpdf, its /P read back
  // for bit 3 on and bit 12 off.
  protectLowPrint: {
    prove: (env) => provesProtectLowPrint(env),
    parse: bool,
  },
  // Audit html-to-pdf#6: the large margin and the wait reach the renderer
  // through the daemon's own registry. A stub Chromium; pure, in-process.
  htmlPrintWait: { prove: () => provesHtmlPrintWait(), parse: bool },
  // Audit catalogue-missing-tools#11: one bank statement page through the
  // executor on the image's own extractor, its workbook read back.
  bankStatement: {
    prove: (env) => provesBankStatement(isolatedTableExtractDeps(env), env),
    parse: bool,
  },
  // Audit catalogue-missing-tools#4: one page as SVG, twice, through the
  // executor on the image's own mutool, in the child a job gets.
  pdfToSvg: {
    prove: (env) => provesPdfToSvg(isolatedPdfToSvgDeps(env), env),
    parse: bool,
  },
  // Audit catalogue-missing-tools#10: one drawing as a PDF, through the
  // executor on the image's own Chromium, joined in the child a job gets.
  svgToPdf: {
    prove: (env) => provesSvgToPdf(isolatedSvgToPdfDeps(env), env),
    parse: bool,
  },
  // Audit wave 2 pdf-to-pdfa#3: one real PDF/A job with this image's own
  // Ghostscript, its Info and XMP read back for a bracket and accents.
  pdfaUnicodeDocInfo: {
    prove: (env) => provesPdfaUnicodeDocInfo(env),
    parse: bool,
  },
  // Audit wave 2 pdf-to-word#2: the text-tables probe (a staff list with no
  // figures, a numbered list under it) through the executor on the image's
  // own extractor and page reader.
  docxTextTables: {
    prove: (env) => provesDocxTextTables(isolatedPdfOfficeExportDeps(env)),
    parse: bool,
  },
  // Audit wave 2 excel-to-pdf#1: a .csv and an .ods with page setup through
  // the executor on the daemon's registry and the image's own runner.
  sheetPageSetupAnyFormat: {
    prove: (env) => provesSheetPageSetupAnyFormat(env),
    parse: bool,
  },
  // Audit wave 2 pdf-to-powerpoint#3: a portrait cover and three wide pages
  // through the executor on the image's own extractor and page reader; the
  // deck must take the wide pages' size.
  pptxCommonSlideSize: {
    prove: (env) => provesPptxCommonSlideSize(isolatedPdfOfficeExportDeps(env)),
    parse: bool,
  },
  // Audit wave 2 pdf-to-powerpoint#5 and #8: a wrapped paragraph, two short
  // lines, two links and a title through the executor on the image's own
  // extractor and page reader.
  pptxParagraphsAndLinks: {
    prove: (env) =>
      provesPptxParagraphsAndLinks(isolatedPdfOfficeExportDeps(env)),
    parse: bool,
  },
  // PDF to PowerPoint's shapes: a page with a box, a line and a gradient, and
  // a page of one colour, through the executor on the image's own extractor and page
  // reader.
  pptxNativeShapes: {
    prove: (env) => provesPptxNativeShapes(isolatedPdfOfficeExportDeps(env)),
    parse: bool,
  },
  // Audit wave 2 translate-pdf#5: the page-map probe's two arms with no
  // renderer, on the image's own extractor; the ZIP's .md and .txt must be
  // headed page by page (arm A) and by the range (arm B).
  translateZipPageHeadings: {
    prove: (env) => provesTranslateZipPageHeadings(env),
    parse: bool,
  },
  // Audit wave 2 powerpoint-to-pdf#2: a .ppsx, .potx, .pps and .pot through
  // the executor on the daemon's registry and the image's own runner.
  pptShowAndTemplateInputs: {
    prove: (env) => provesPptShowAndTemplateInputs({ env }),
    parse: bool,
  },
  // Audit wave 2 powerpoint-to-pdf#3: .pptx jobs with and without the notes
  // and hidden-slide options through the executor on the daemon's registry
  // and the image's own runner.
  pptExportOptions: {
    prove: (env) => provesPptExportOptions({ env }),
    parse: bool,
  },
  // Audit wave 2 word-to-pdf#7: .docx jobs with each PDF type, none and an
  // unknown one, through the executor on the daemon's registry and the
  // image's own runner.
  wordExportOptions: {
    prove: (env) => provesWordExportOptions({ env }),
    parse: bool,
  },
  // Audit wave 2 epub-to-pdf#2: the anchors book on the image's Chromium,
  // through the executor; the note link and the bookmark must open their
  // target's page.
  epubAnchorLinks: {
    prove: (env) => provesEpubAnchorLinks(nativeEpubRenderDeps(env)),
    parse: bool,
  },
  // Audit wave 2 pdf-to-word#2, second slice: a three-row staff list and a
  // table with a last column of descriptions, through the executor on the
  // image's own extractor and page reader.
  docxTextTablesLoose: {
    prove: (env) => provesDocxTextTablesLoose(isolatedPdfOfficeExportDeps(env)),
    parse: bool,
  },
  // 2026-12-26: a page of paragraphs that stand in different places, through
  // the executor on the image's own extractor and page reader.
  docxParagraphLayout: {
    prove: (env) => provesDocxParagraphLayout(isolatedPdfOfficeExportDeps(env)),
    parse: bool,
  },
  // The same day: clauses with their numbers, an address and two columns
  // between a title and a caption, in the order a person reads them.
  docxReadingOrder: {
    prove: (env) => provesDocxReadingOrder(isolatedPdfOfficeExportDeps(env)),
    parse: bool,
  },
  // 2026-12-27: a drawn grid with a merged, coloured heading, and ruled prose
  // that is no table, through the executor on the image's own readers.
  docxDrawnTables: {
    prove: (env) => provesDocxDrawnTables(isolatedPdfOfficeExportDeps(env)),
    parse: bool,
  },
  // 2026-12-27: an Arabic sentence with a date, and a table whose first column
  // is the rightmost, through the executor on the image's own readers.
  docxRightToLeft: {
    prove: (env) => provesDocxRightToLeft(isolatedPdfOfficeExportDeps(env)),
    parse: bool,
  },
  // The same page through PDF to PowerPoint.
  pptxRightToLeft: {
    prove: (env) => provesPptxRightToLeft(isolatedPdfOfficeExportDeps(env)),
    parse: bool,
  },
  // The same page through PDF to Excel and Extract Tables.
  excelRightToLeft: {
    prove: (env) => provesExcelRightToLeft(isolatedPdfOfficeExportDeps(env)),
    parse: bool,
  },
  tablesRightToLeft: {
    prove: (env) => provesTablesRightToLeft(isolatedTableExtractDeps(env)),
    parse: bool,
  },
  // 2026-12-27: a small Bengali page through PDF to Word, PDF to Excel and PDF
  // to PowerPoint, its words whole by both ways this image's poppler is asked
  // and by the page reader; and a letter at the code 32 on a slide.
  indicWords: {
    prove: (env) => provesIndicWords(isolatedPdfOfficeExportDeps(env)),
    parse: bool,
  },
  // 2026-12-23: PDF to Excel and Extract Tables jobs read in a process of
  // their own, which gets the allowed environment only, and one that never
  // yields is ended while this process's timers keep running.
  isolatedReading: {
    prove: (env) => provesIsolatedReading(env),
    parse: bool,
  },
  // The same day, for the tools that read a PDF to change it: each kind of
  // read once, on the jobs' own deps.
  isolatedEditing: {
    prove: (env) => provesIsolatedEditing(env),
    parse: bool,
  },
  // 2026-12-27: Bengali, Russian and an "fi" through Compress PDF's runner
  // and a PDF to PDF/A job on this image's own Ghostscript, read back by
  // poppler.
  lettersKept: {
    prove: (env) => provesLettersKept(env),
    parse: bool,
  },
  // 2026-12-27: a picture this image's Ghostscript leaves out is seen by both
  // tools, and two good files pass.
  picturesKept: {
    prove: (env) => provesPicturesKept(env),
    parse: bool,
  },
  // 2026-12-27: a page in a shadow is read whole by this image's own OCRmyPDF,
  // and as a PNG by its Tesseract, with the step for uneven light, and is not
  // without it.
  ocrUnevenLight: {
    prove: (env) => provesOcrUnevenLight(env),
    parse: bool,
  },
  // Last, so that nothing waits for them: 21 real prints, half the time of all
  // the proofs together (measured in the image, 2026-12-23), and the one that
  // needs their answer.
  translatePdfLanguages: {
    prove: (env) => translatePdfLanguages(env),
    parse: languages,
  },
  // Two jobs on a generated three-page PDF through the executor's order,
  // with the image's REAL extractor, Chromium and pdftotext read-back (after
  // the PDF-language memo above settles): a model that keeps the page
  // markers gets "Page N" headings, one that drops them gets the range.
  translatePageMap: {
    prove: (env) => provesTranslatePageMap(env),
    parse: bool,
  },
});

export type ProvedKey = keyof typeof PROVED_CAPABILITIES;
export type ProvedCapabilities = Pick<HeartbeatCapabilities, ProvedKey>;
export type Provers = ProverTable<ProvedKey>;

/** Bumped when the cache FILE's shape changes. */
export const PROOF_CACHE_VERSION = 1;
export const PROOF_CACHE_FILE = "pdfxyz-worker-proofs.json";

/** What a cached value must have been proved by. See the header. */
export interface ProofCacheKey {
  readonly fingerprint: string;
  readonly run: string | null;
}

/**
 * This container run: the kernel boot id plus PID 1's start time (clock ticks
 * since boot, field 22 of `/proc/1/stat`). Null where `/proc` is not Linux's.
 */
export function containerRunStamp(
  read: (file: string) => string = (file) => readFileSync(file, "utf8"),
): string | null {
  try {
    const boot = read("/proc/sys/kernel/random/boot_id").trim();
    const stat = read("/proc/1/stat");
    // `comm` (field 2) is parenthesised and may hold spaces: count from the
    // LAST ")", after which field 3 (state) is index 0, so field 22 is 19.
    const after = stat
      .slice(stat.lastIndexOf(")") + 1)
      .trim()
      .split(/\s+/);
    const start = after[19];
    if (!boot || !start || !/^\d+$/.test(start)) return null;
    return `${boot}:${start}`;
  } catch {
    return null;
  }
}

/** The modes that report and claim nothing — the HEALTHCHECK is one. */
export function isReadinessMode(mode: DaemonMode): boolean {
  return mode === "dry-run-status" || mode === "check";
}

/** Run every proof, in order, as the daemon always has (one at a time). */
export async function proveCapabilities(
  env: Env,
  provers: Provers = PROVED_CAPABILITIES,
): Promise<ProvedCapabilities> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(provers) as ProvedKey[]) {
    out[key] = await provers[key].prove(env);
  }
  return out as unknown as ProvedCapabilities;
}

/**
 * The cached proofs, or null: no file, unreadable, not JSON, another version,
 * another fingerprint, another container run, a key missing, or a value no
 * proof could have produced. Never throws.
 */
export function readProofCache(
  dir: string,
  key: ProofCacheKey,
  provers: Provers = PROVED_CAPABILITIES,
): ProvedCapabilities | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path.join(dir, PROOF_CACHE_FILE), "utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const file = parsed as Record<string, unknown>;
  if (
    file.v !== PROOF_CACHE_VERSION ||
    file.fingerprint !== key.fingerprint ||
    file.run !== key.run
  )
    return null;
  const caps = file.capabilities;
  if (typeof caps !== "object" || caps === null) return null;
  const out: Record<string, unknown> = {};
  for (const name of Object.keys(provers) as ProvedKey[]) {
    const value = provers[name].parse((caps as Record<string, unknown>)[name]);
    if (value === undefined) return null;
    out[name] = value;
  }
  return out as unknown as ProvedCapabilities;
}

/**
 * Write the proofs atomically (a temp file renamed over the old one), so a
 * probe reading mid-write sees the old file or the new one, never half. A
 * failure to write is not fatal to the daemon: the probe just stays cold.
 */
export function writeProofCache(
  dir: string,
  key: ProofCacheKey,
  proved: ProvedCapabilities,
): boolean {
  const target = path.join(dir, PROOF_CACHE_FILE);
  const temp = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(
      temp,
      JSON.stringify({
        v: PROOF_CACHE_VERSION,
        fingerprint: key.fingerprint,
        run: key.run,
        capabilities: proved,
      }),
    );
    renameSync(temp, target);
    return true;
  } catch {
    return false;
  }
}

/** Where the proofs came from in this process. */
export type ProvedSource = "proved" | "cache" | "none";

export interface ResolvedProofs {
  readonly source: ProvedSource;
  /** Null only when `source` is "none": publish nothing. */
  readonly capabilities: ProvedCapabilities | null;
  /** Run modes: whether the cache was written for the probes to read. */
  readonly cacheWritten?: boolean;
}

export interface ResolveProofsOptions {
  readonly mode: DaemonMode;
  readonly env: Env;
  /** Null when the image has no fingerprint: nothing can be keyed. */
  readonly key: ProofCacheKey | null;
  readonly dir?: string;
  readonly provers?: Provers;
}

/**
 * A run mode PROVES and writes the cache; a readiness mode READS it and never
 * proves. See the header for why a cold readiness probe answers "none".
 */
export async function resolveProvedCapabilities(
  opts: ResolveProofsOptions,
): Promise<ResolvedProofs> {
  const dir = opts.dir ?? os.tmpdir();
  const provers = opts.provers ?? PROVED_CAPABILITIES;
  if (isReadinessMode(opts.mode)) {
    const cached = opts.key ? readProofCache(dir, opts.key, provers) : null;
    return cached
      ? { source: "cache", capabilities: cached }
      : { source: "none", capabilities: null };
  }
  const proved = await proveCapabilities(opts.env, provers);
  const cacheWritten = opts.key
    ? writeProofCache(dir, opts.key, proved)
    : false;
  return { source: "proved", capabilities: proved, cacheWritten };
}
