/**
 * `pnpm worker:ocr-clean-proof`: "Clean up noisy scans" (OCRmyPDF `--clean`
 * with unpaper) through the built worker image's REAL engines, via the
 * registry's OCR processor wired as the daemon wires it. See
 * `src/lib/workers/ocr-clean-proof.ts` for what it proves and why.
 *
 * Exit codes: 0 = proven; 1 = a check failed; 2 = an engine is not available
 * in this image. Run by `.github/workflows/container.yml`; no secret, queue,
 * store, or user document is touched.
 */
import { execFile } from "node:child_process";
import { readdirSync, symlinkSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  provesOcrClean,
  UNPAPER_BINARY,
} from "@/lib/workers/ocr-clean-capability";
import { runOcrCleanProof } from "@/lib/workers/ocr-clean-proof";
import { greyOf, type EngineRun } from "@/lib/workers/ocr-deskew-proof";
import { nativeOcrDeps, resolveOnPath } from "@/lib/workers/ocr-native";
import { resolveNativePdfTextExtractor } from "@/lib/workers/pdf-text/native";
import { createProcessorRegistry } from "@/lib/workers/processor";
import { renderPdfPages } from "@/tests/pdf-render";
import { scanOfFirstPage } from "@/tests/word-ocr-proof-fixtures";

/** The scan's long side in pixels: 200 DPI on a Letter page. */
const LONG_SIDE = 2200;

/** The image's `ocrmypdf` run directly, in a temp dir removed afterwards. */
async function ocrmypdf(
  pdf: Uint8Array,
  flags: string[],
): Promise<EngineRun & { output: Uint8Array | null }> {
  const dir = await mkdtemp(path.join(tmpdir(), "pdfxyz-clean-proof-"));
  try {
    const input = path.join(dir, "in.pdf");
    const out = path.join(dir, "out.pdf");
    await writeFile(input, pdf);
    const run = await new Promise<EngineRun>((resolve) => {
      execFile(
        "ocrmypdf",
        [...flags, input, out],
        { timeout: 120_000, windowsHide: true },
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
    const output = run.code === 0 ? new Uint8Array(await readFile(out)) : null;
    return { ...run, output };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Everything on the PATH linked into one directory, unpaper left out, and
 * that directory the PATH while `body` runs: the image without the package,
 * for the programs that look for it.
 */
async function withoutUnpaper<T>(body: () => Promise<T>): Promise<T> {
  const before = process.env.PATH ?? "";
  const dir = await mkdtemp(path.join(tmpdir(), "pdfxyz-no-unpaper-"));
  try {
    const linked = new Set<string>([UNPAPER_BINARY]);
    for (const from of before.split(path.delimiter).filter(Boolean)) {
      let names: string[] = [];
      try {
        names = readdirSync(from);
      } catch {
        continue;
      }
      for (const name of names) {
        if (linked.has(name)) continue;
        linked.add(name);
        symlinkSync(path.join(from, name), path.join(dir, name));
      }
    }
    process.env.PATH = dir;
    return await body();
  } finally {
    process.env.PATH = before;
    await rm(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<number> {
  // OCR is opt-in at run time (`PDFXYZ_OCR`); the image ships the engines,
  // and this proof turns them on exactly as the deployed worker's env does.
  const env = { ...process.env, PDFXYZ_OCR: "on" };
  const ocr = createProcessorRegistry({ ocr: nativeOcrDeps(env) }).resolve(
    "ocr-pdf",
  );
  if (!ocr) {
    console.log("CANNOT CONCLUDE: the registry serves no OCR processor.");
    return 2;
  }
  const extract = resolveNativePdfTextExtractor(process.env);
  return runOcrCleanProof({
    ocr,
    scan: (typed, degrade) => scanOfFirstPage(typed, LONG_SIDE, degrade),
    // What a viewer paints (pdf.js), page 1, one pixel per scanned pixel.
    render: async (pdf) => {
      const [page] = await renderPdfPages(pdf, LONG_SIDE);
      if (!page) throw new Error("the PDF rendered no page");
      return greyOf(page);
    },
    pdfText: extract ? async (pdf) => (await extract(pdf)).text : null,
    ocrmypdf: resolveOnPath("ocrmypdf") ? ocrmypdf : null,
    unpaperPresent: () => resolveOnPath(UNPAPER_BINARY),
    startUpProof: () => provesOcrClean(),
    withoutUnpaper,
  });
}

main()
  .then((code) => process.exit(code))
  .catch((error: Error) => {
    console.error(`FATAL: ${error.message}`);
    process.exit(1);
  });
