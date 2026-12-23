/**
 * `pnpm worker:ocr-languages-proof` — every OCR language the product offers,
 * asked of the built worker image's own Tesseract, and a page in each sample
 * script typed by its Chromium, scanned, and read back through the REAL OCR
 * PDF and PDF to Word processors, wired as the daemon's registry wires them.
 * See `src/lib/workers/ocr-languages-proof.ts` for what it proves and why.
 *
 * `--candidate <code>` tries one withdrawn language instead, in an image that
 * has its pack: both engines run directly and their own words are printed
 * (`runOcrCandidateProof`). It exits 1 when the language READS.
 *
 * Exit codes: 0 = proven; 1 = a check failed; 2 = an engine is not available
 * in this image. Run by `.github/workflows/container.yml`; no secret, queue,
 * store, or user document is touched.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { nativeHtmlRenderDeps } from "@/lib/workers/html-render/native";
import { nativeOcrDeps } from "@/lib/workers/ocr-native";
import {
  runOcrCandidateProof,
  runOcrLanguagesProof,
  type CandidateRun,
} from "@/lib/workers/ocr-languages-proof";
import { pdfOfficeExportDeps } from "@/lib/workers/pdf-office-export/native";
import { readDocxParagraphs } from "@/lib/workers/pdf-office-export/docx-text";
import { resolveNativePdfTextExtractor } from "@/lib/workers/pdf-text/native";
import { createProcessorRegistry } from "@/lib/workers/processor";
import { scanOfFirstPage } from "@/tests/word-ocr-proof-fixtures";

/** `tesseract --list-langs`, both streams (versions differ in which). */
function listLangs(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "tesseract",
      ["--list-langs"],
      { timeout: 30_000, windowsHide: true },
      (error, stdout, stderr) => {
        const code = (error as { code?: unknown } | null)?.code;
        if (error && typeof code !== "number") return resolve(null);
        resolve(`${String(stdout)}\n${String(stderr)}`);
      },
    );
  });
}

/** One program in `dir`: its exit code and what it wrote to stderr. */
function run(command: string, args: string[], dir: string) {
  return new Promise<{ code: number; stderr: string }>((resolve) => {
    execFile(
      command,
      args,
      { cwd: dir, timeout: 120_000, windowsHide: true },
      (error: (Error & { code?: unknown }) | null, _out, stderr) =>
        resolve({
          code:
            error === null
              ? 0
              : typeof error.code === "number"
                ? error.code
                : -1,
          stderr: String(stderr),
        }),
    );
  });
}

/** Run `steps` over the scan in a temp dir; the text is in out.txt. */
async function candidateRun(
  scan: Uint8Array,
  steps: [string, string[]][],
): Promise<CandidateRun> {
  const dir = await mkdtemp(path.join(tmpdir(), "pdfxyz-candidate-"));
  try {
    await writeFile(path.join(dir, "in.pdf"), scan);
    let last = { code: 0, stderr: "" };
    for (const [command, args] of steps) {
      last = await run(command, args, dir);
      if (last.code !== 0) break;
    }
    const text = await readFile(path.join(dir, "out.txt"), "utf8").catch(
      () => "",
    );
    return { ...last, text };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<number> {
  const chromium = nativeHtmlRenderDeps(process.env).chromium;
  const at = process.argv.indexOf("--candidate");
  if (at > 0) {
    const code = process.argv[at + 1] ?? "";
    return runOcrCandidateProof(code, {
      listLangs,
      renderHtml: chromium ? (html) => chromium.renderHtml(html) : null,
      scan: (typed) => scanOfFirstPage(typed, 2200),
      engines: {
        tesseract: (scan) =>
          candidateRun(scan, [
            ["pdftoppm", ["-r", "200", "-png", "-singlefile", "in.pdf", "in"]],
            ["tesseract", ["in.png", "out", "-l", code]],
          ]),
        ocrmypdf: (scan) =>
          candidateRun(scan, [
            [
              "ocrmypdf",
              ["-l", code, "--sidecar", "out.txt", "in.pdf", "out.pdf"],
            ],
          ]),
      },
    });
  }
  // OCR is opt-in at run time (`PDFXYZ_OCR`); the image ships the engines,
  // and this proof turns them on exactly as the deployed worker's env does.
  const env = { ...process.env, PDFXYZ_OCR: "on" };
  const registry = createProcessorRegistry({
    ocr: nativeOcrDeps(env),
    pdfOfficeExport: pdfOfficeExportDeps(env),
  });
  const ocr = registry.resolve("ocr-pdf");
  const pdfToWord = registry.resolve("pdf-to-word");
  if (!ocr || !pdfToWord) {
    console.log(
      "CANNOT CONCLUDE — the registry serves no OCR or PDF to Word processor.",
    );
    return 2;
  }
  const extract = resolveNativePdfTextExtractor(process.env);
  return runOcrLanguagesProof({
    listLangs,
    renderHtml: chromium ? (html) => chromium.renderHtml(html) : null,
    // ~200 DPI on a Letter page's long side, as `scannedTextPdf` scans.
    scan: (typed) => scanOfFirstPage(typed, 2200),
    pdfText: extract ? async (pdf) => (await extract(pdf)).text : null,
    ocr,
    pdfToWord,
    docxText: async (docx) => (await readDocxParagraphs(docx)).join("\n"),
  });
}

main()
  .then((code) => process.exit(code))
  .catch((error: Error) => {
    console.error(`FATAL: ${error.message}`);
    process.exit(1);
  });
