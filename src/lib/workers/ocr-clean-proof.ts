/**
 * `pnpm worker:ocr-clean-proof`: "Clean up noisy scans" (OCRmyPDF `--clean`,
 * audit ocr-pdf#7) asked of the BUILT worker image's own OCRmyPDF and
 * unpaper, and judged by what a person receives: the words of a noisy scan,
 * and the page they were scanned on.
 *
 * Every unit test of the option runs where neither program is installed: they
 * prove the flag reaches the argv, never that anything is cleaned. This runs
 * inside the image, through the registry's OCR processor, and checks:
 *
 *   1. INSTRUMENT: a generated page of known text, scanned, is read when it is
 *      clean. The noisy one is that page with {@link SPECK_SHARE} of its pixels
 *      turned to single dark specks, the dust a bad scan carries.
 *   2. CONTROL: the noisy scan with the choice OFF is read badly. Without this
 *      a pass below would say only that the page was readable anyway.
 *   3. CLEANED: the same scan with the choice ON gives the words back.
 *   4. THE PAGE IS UNTOUCHED: with the choice on, the page picture in the file
 *      a person downloads is the scan's, pixel for pixel, specks included.
 *   5. WHY NOT `--clean-final`: run directly, it changes that picture, and
 *      OCRmyPDF refuses it with `--redo-ocr`. If a newer engine ever does
 *      neither, this goes red and someone re-decides.
 *   6. BESIDE THE OTHER CHOICES: with Redo, with Straighten and with Turn
 *      upright, each job completes and the words come back.
 *   7. WITHOUT UNPAPER: the same job with the program taken off the PATH ends
 *      in the refusal that names the box, not retried, and the start-up proof
 *      (`provesOcrClean`) says no; with it there, it says yes.
 *
 * Exit codes: 0 = proven; 1 = a check failed; 2 = an engine this proof needs
 * is not in the image. No user document, secret, queue or store; the output
 * is counts and verdicts.
 */
import { PDFDocument, rgb } from "pdf-lib";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";
import { OCR_REFUSAL_MESSAGES } from "./ocr-engine-errors";
import type { EngineRun, GreyPage } from "./ocr-deskew-proof";
import type { Processor, ProcessorResult } from "./processor/types";

/** The page's lines: plain words, none twice, so a count of them means something. */
export const CLEAN_PROOF_LINES = [
  "The council met on Monday to discuss the harbour repairs",
  "Seven engineers inspected both wooden bridges before winter",
  "Local farmers delivered barley, turnips and fresh butter",
  "Please return every borrowed ladder by Thursday morning",
  "Our library opens early while the museum stays closed",
  "Heavy storms damaged eleven roofs along Station Street",
  "Children painted yellow lanterns for the summer parade",
  "A new timetable shows trains leaving at quarter past",
] as const;

const PAGE: [number, number] = [612, 792];
const SIZE = 11;

/** The typed page; the caller scans it. */
export async function cleanProofPage(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage(PAGE);
  const font = await embedDrawingFont(doc, [...CLEAN_PROOF_LINES]);
  CLEAN_PROOF_LINES.forEach((line, i) =>
    page.drawText(line, {
      x: 72,
      y: 680 - i * 34,
      size: SIZE,
      font,
      color: rgb(0, 0, 0),
    }),
  );
  return doc.save();
}

/**
 * The share of the page's pixels that become a dark speck. Chosen in a
 * throwaway container of the live worker image (2026-12-23), which has
 * OCRmyPDF and Tesseract but not unpaper, by reading this page at several
 * shares: see `SPECK_READINGS` in the test.
 */
export const SPECK_SHARE = 0.015;

/** Cover `share` of the page with dark specks two pixels square, the same ones each time. */
export function addSpecks(
  gray: Uint8Array,
  width: number,
  height: number,
  share: number = SPECK_SHARE,
): void {
  // A fixed xorshift, so the scan is the same bytes in every run.
  let x = 0x2f6e2b1;
  const next = () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x >>> 0;
  };
  const pixels = width * height;
  for (let i = Math.round((pixels * share) / 4); i > 0; i--) {
    const at = next() % pixels;
    const dark = next() % 90;
    for (const p of [at, at + 1, at + width, at + width + 1])
      if (p < pixels) gray[p] = dark;
  }
}

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length > 2);

/** How many of the page's words (three letters or more) `text` holds. */
export function wordsRead(text: string): { read: number; of: number } {
  const have = new Set(words(text));
  const want = new Set(words(CLEAN_PROOF_LINES.join(" ")));
  return {
    read: [...want].filter((w) => have.has(w)).length,
    of: want.size,
  };
}

/** At least this share of the words is "read"; the clean page and the cleaned one. */
export const READ_SHARE = 0.9;
/** Under this share the noisy page counts as badly read (the control). */
export const BADLY_READ_SHARE = 0.6;

/** Do two rendered pages show the same picture? The largest difference of a pixel. */
export function pictureDifference(
  a: GreyPage,
  b: GreyPage,
): { max: number; changed: number } {
  if (a.width !== b.width || a.height !== b.height)
    return { max: 255, changed: a.grey.length };
  let max = 0;
  let changed = 0;
  for (let i = 0; i < a.grey.length; i++) {
    const d = Math.abs(a.grey[i]! - b.grey[i]!);
    if (d > max) max = d;
    if (d > 8) changed += 1;
  }
  return { max, changed };
}

export interface OcrCleanProofDeps {
  /** The registry's OCR processor (what `ocr-pdf` jobs reach). */
  ocr: Processor;
  /** A typed PDF → a scan of its first page, its grey pixels passed through `degrade`. */
  scan: (
    typed: Uint8Array,
    degrade?: (gray: Uint8Array, width: number, height: number) => void,
  ) => Promise<Uint8Array>;
  /** Page 1 of a PDF as a viewer paints it, in grey, at the scan's own size. */
  render: (pdf: Uint8Array) => Promise<GreyPage>;
  /** poppler's text of a PDF; null when pdftotext is absent. */
  pdfText: ((pdf: Uint8Array) => Promise<string>) | null;
  /** The image's OCRmyPDF run directly; null when it cannot be started. */
  ocrmypdf:
    | ((
        pdf: Uint8Array,
        flags: string[],
      ) => Promise<EngineRun & { output: Uint8Array | null }>)
    | null;
  /** Is unpaper on the PATH? */
  unpaperPresent: () => boolean;
  /** The heartbeat's start-up proof, run here. */
  startUpProof: () => Promise<boolean>;
  /** Run `body` with unpaper off the PATH and everything else on it. */
  withoutUnpaper: <T>(body: () => Promise<T>) => Promise<T>;
  log?: (line: string) => void;
}

const PDF = "application/pdf";

const job = (bytes: Uint8Array, choices: Record<string, unknown>) => ({
  tool: "ocr-pdf",
  options: {
    languages: ["eng"],
    outputMode: "searchable-pdf",
    ...choices,
  } as Record<string, unknown>,
  inputs: [{ fileId: "proof", filename: "noisy.pdf", contentType: PDF, bytes }],
});

const pdfOf = (result: ProcessorResult): Uint8Array | null =>
  result.ok
    ? (result.artifacts.find((a) => a.contentType === PDF)?.bytes ?? null)
    : null;

const why = (result: ProcessorResult) =>
  result.ok
    ? "no PDF artifact"
    : `${result.error.code}: ${result.error.message}`;

export async function runOcrCleanProof(
  deps: OcrCleanProofDeps,
): Promise<0 | 1 | 2> {
  const log = deps.log ?? ((line: string) => console.log(line));
  let failed = 0;
  const check = (ok: boolean, name: string, detail: string) => {
    log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
    if (!ok) failed += 1;
  };
  const { pdfText, ocrmypdf } = deps;
  if (!deps.ocr.capability().ready || !pdfText || !ocrmypdf) {
    log(
      `MISSING ${!deps.ocr.capability().ready ? "a ready OCR engine" : !pdfText ? "pdftotext" : "ocrmypdf"}: the clean-up proof cannot run in this image.`,
    );
    return 2;
  }
  check(
    deps.unpaperPresent(),
    "unpaper is installed",
    deps.unpaperPresent() ? "on the PATH" : "not on the PATH",
  );

  const typed = await cleanProofPage();
  const clean = await deps.scan(typed);
  const noisy = await deps.scan(typed, addSpecks);
  const leftover = (await pdfText(noisy)).trim();
  check(
    leftover.length === 0,
    "the noisy page is a scan (no text layer)",
    `${leftover.length} characters`,
  );

  /** Run a job and count the page's words in the delivered PDF. */
  const read = async (
    name: string,
    scan: Uint8Array,
    choices: Record<string, unknown>,
    passes: (share: number) => boolean,
  ): Promise<Uint8Array | null> => {
    const result = await deps.ocr.process(job(scan, choices));
    const pdf = pdfOf(result);
    if (!pdf) {
      check(false, name, why(result));
      return null;
    }
    const got = wordsRead(await pdfText(pdf));
    check(
      passes(got.read / got.of),
      name,
      `${got.read} of ${got.of} words in the text layer`,
    );
    return pdf;
  };
  const well = (share: number) => share >= READ_SHARE;

  // ── 1-3 ────────────────────────────────────────────────────────────────
  await read("instrument: the clean page is read", clean, {}, well);
  const off = await read(
    "CONTROL: the noisy page with the choice off is read badly",
    noisy,
    {},
    (share) => share < BADLY_READ_SHARE,
  );
  const on = await read(
    "the noisy page with the choice on is read",
    noisy,
    { cleanScan: true },
    well,
  );

  // ── 4. the page a person gets ──────────────────────────────────────────
  const before = await deps.render(noisy);
  const versusClean = pictureDifference(before, await deps.render(clean));
  check(
    versusClean.changed > before.grey.length / 1000,
    "instrument: the comparison sees the specks",
    `${versusClean.changed} pixels differ between the noisy and the clean scan`,
  );
  for (const [name, pdf] of [
    ["choice off", off],
    ["choice on", on],
  ] as const) {
    if (!pdf) continue;
    const d = pictureDifference(before, await deps.render(pdf));
    check(
      d.max <= 1,
      `${name}: the page picture is the scan's, specks included`,
      `largest pixel difference ${d.max}, ${d.changed} pixels changed`,
    );
  }

  // ── 5. why not --clean-final ───────────────────────────────────────────
  const final = await ocrmypdf(noisy, [
    "--output-type",
    "pdf",
    "--skip-text",
    "--clean-final",
  ]);
  if (final.output) {
    const d = pictureDifference(before, await deps.render(final.output));
    check(
      d.changed > before.grey.length / 1000,
      "--clean-final changes the page picture (why it is not used)",
      `${d.changed} pixels changed`,
    );
  } else
    check(
      false,
      "--clean-final changes the page picture (why it is not used)",
      `exit ${final.code}, no output`,
    );
  const pair = await ocrmypdf(noisy, ["--redo-ocr", "--clean-final"]);
  const refused =
    pair.code !== 0 &&
    /redo-ocr/.test(pair.stderr) &&
    /clean-final/.test(pair.stderr);
  check(
    refused,
    "OCRmyPDF refuses --redo-ocr with --clean-final",
    refused ? `exit ${pair.code}, naming both flags` : `exit ${pair.code}`,
  );

  // ── 6. beside the other choices ────────────────────────────────────────
  for (const [name, choices] of [
    ["with Redo existing OCR", { redoOcr: true }],
    ["with Straighten crooked pages", { deskew: true }],
    ["with Turn pages upright", { rotatePages: true }],
    [
      "with Straighten and Turn upright together",
      { deskew: true, rotatePages: true },
    ],
  ] as const)
    await read(
      `the choice ${name}`,
      noisy,
      { cleanScan: true, ...choices },
      well,
    );

  // ── 7. without unpaper ─────────────────────────────────────────────────
  check(
    await deps.startUpProof(),
    "the start-up proof says this image can clean up",
    "provesOcrClean",
  );
  await deps.withoutUnpaper(async () => {
    const gone = !deps.unpaperPresent();
    check(gone, "unpaper is off the PATH for the next checks", String(gone));
    const result = await deps.ocr.process(job(noisy, { cleanScan: true }));
    check(
      !result.ok &&
        !result.error.retryable &&
        result.error.message === OCR_REFUSAL_MESSAGES["clean-unavailable"],
      "WITHOUT UNPAPER: the job is refused, naming the box, and not retried",
      result.ok ? "it was delivered" : why(result),
    );
    const plain = await deps.ocr.process(job(clean, {}));
    check(
      plain.ok,
      "WITHOUT UNPAPER: a job without the choice still runs",
      plain.ok ? "delivered" : why(plain),
    );
    const claimed = await deps.startUpProof();
    check(
      !claimed,
      "WITHOUT UNPAPER: the start-up proof says no",
      String(claimed),
    );
  });

  log(
    failed === 0
      ? "PROVEN: a noisy scan is read once it is cleaned, and the page itself is not changed."
      : `NOT PROVEN: ${failed} check(s) failed.`,
  );
  return failed === 0 ? 0 : 1;
}
