/**
 * `pnpm worker:pdfa-proof` — convert a generated document to PDF/A with the
 * REAL Ghostscript, ICC profile and output gate, inside the built worker image.
 * See `src/lib/workers/pdf-archive/image-proof.ts` for what it proves and why.
 *
 * Exit codes: 0 = proven; 1 = a check failed; 2 = the engine is not available
 * in this image. Run by `.github/workflows/container.yml`; no secret, queue,
 * store, or user document is touched.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import {
  defaultGhostscriptExec,
  nativePdfArchiveDeps,
  type GhostscriptExec,
} from "@/lib/workers/pdf-archive/native";
import {
  pdfaProofInput,
  runPdfAImageProof,
} from "@/lib/workers/pdf-archive/image-proof";
import {
  GhostscriptRunError,
  runPdfToPdfA,
} from "@/lib/workers/pdf-archive/engine";
import { runRepair } from "@/lib/workers/pdf-structure/engine";
import { nativePdfStructureDeps } from "@/lib/workers/pdf-structure/native";
import { qpdfWroteOutput } from "@/lib/workers/qpdf-exit";
import {
  controlHolds,
  pdfaLettersProblem,
} from "@/lib/workers/text-layer/letters-capability";
import {
  NOT_SEEN,
  pdfaPicturesProblem,
} from "@/lib/workers/page-pictures/pictures-capability";
import { provesPdfaUnicodeDocInfo } from "@/lib/workers/pdf-archive/docinfo-capability";

/**
 * The proof input plus a line of standard-font text. pdf-lib does NOT embed
 * the standard 14 fonts, and PDF/A requires every font embedded — so this is
 * the ordinary case where Ghostscript has to do real work to make the file
 * conform, not just stamp a declaration on it.
 */
async function proofInputWithText(): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await pdfaProofInput(), {
    updateMetadata: false,
  });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc
    .getPage(0)
    .drawText("pdf.xyz PDF/A image proof", { x: 40, y: 220, size: 16, font });
  return doc.save();
}

/** `bytes` through qpdf with `flags`, as its output file. */
async function qpdfRewrite(
  bytes: Uint8Array,
  flags: readonly string[],
): Promise<Uint8Array> {
  const dir = await mkdtemp(path.join(tmpdir(), "pdfxyz-pdfa-proof-"));
  try {
    const input = path.join(dir, "in.pdf");
    const output = path.join(dir, "out.pdf");
    await writeFile(input, bytes);
    // Resolve with qpdf's exit status instead of rejecting on any non-zero
    // one: 3 means "warnings, output written" and the file is there
    // (`qpdf-exit.ts`). A spawn failure or a timeout resolves as a failure.
    const result = await new Promise<{ code: number; timedOut: boolean }>(
      (resolve) => {
        execFile(
          "qpdf",
          [...flags, input, output],
          { timeout: 30_000, windowsHide: true },
          (error: (Error & { code?: unknown; killed?: boolean }) | null) =>
            resolve({
              code:
                error === null
                  ? 0
                  : typeof error.code === "number"
                    ? error.code
                    : -1,
              timedOut: error?.killed === true,
            }),
        );
      },
    );
    if (!qpdfWroteOutput(result)) throw new Error(`qpdf ${flags[0]} failed`);
    return new Uint8Array(await readFile(output));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Encrypt with qpdf. Fixed proof-only passwords; never a user's. */
const qpdfEncrypt = (bytes: Uint8Array, user: string, owner: string) =>
  qpdfRewrite(bytes, ["--encrypt", user, owner, "256", "--"]);

/**
 * A web-optimized (linearized) PDF cut off partway (review of pdf-to-pdfa#7,
 * 2026-12-23). It carries a `%%EOF` near its start, so "has an end marker"
 * passes it, and Ghostscript then exits 0 with one blank page. Every cut must
 * be `damaged`, the whole file must convert with every page (the control),
 * and Ghostscript handed a cut directly must be read as `no_pages`: that rests
 * on a sentence it prints, which only the real engine can confirm.
 */
async function linearizedCuts(): Promise<boolean> {
  const PAGES = 20;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= PAGES; n += 1) {
    const page = doc.addPage([600, 800]);
    for (let line = 0; line < 40; line += 1)
      page.drawText(`Page ${n}, line ${line}`, {
        x: 20,
        y: 780 - line * 18,
        size: 10,
        font,
      });
  }
  const whole = await qpdfRewrite(await doc.save({ useObjectStreams: false }), [
    "--linearize",
    "--object-streams=disable",
  ]);
  const deps = nativePdfArchiveDeps(process.env);
  const control = await runPdfToPdfA(whole, deps);
  const pages = control.ok
    ? (await PDFDocument.load(control.output)).getPageCount()
    : 0;
  const firstEnd = Buffer.from(whole).indexOf("%%EOF") + "%%EOF".length;
  const answers: string[] = [];
  // The first cut is exactly at the early marker, where the bytes alone look
  // complete and only Ghostscript can say no page was there.
  for (const at of [
    firstEnd,
    ...[0.2, 0.5, 0.8, 0.95].map((part) => Math.floor(whole.length * part)),
  ]) {
    const run = await runPdfToPdfA(whole.slice(0, at), deps);
    answers.push(run.ok ? "ok" : run.kind);
  }
  const alone = await deps
    .ghostscript!.convertToPdfA(whole.slice(0, whole.length >> 1), {
      standard: "PDF/A-2b",
    })
    .then(
      () => "a PDF",
      (error: unknown) =>
        error instanceof GhostscriptRunError ? error.reason : String(error),
    );
  const ok =
    pages === PAGES &&
    firstEnd < whole.length / 5 &&
    answers.every((answer) => answer === "damaged") &&
    alone === "no_pages";
  console.log(
    `web-optimized PDF: ${ok ? "ok" : "FAIL"}, whole: ${pages} of ${PAGES} pages; cut at 5 places: ${answers.join(", ")}; Ghostscript alone on a cut: ${alone}`,
  );
  return ok;
}

/**
 * The way on a cut-off PDF is given (audit wave 2 pdf-to-pdfa#7), end to end
 * on this image: refused as `damaged` before Ghostscript, rebuilt by Repair
 * PDF's own engine, and the rebuilt file then converts with every page.
 */
async function repairRoute(): Promise<boolean> {
  const doc = await PDFDocument.create();
  for (const n of [1, 2, 3])
    doc.addPage([300, 300]).drawSquare({ x: 20, y: 20, size: n * 40 });
  const whole = await doc.save({ useObjectStreams: false });
  const cut = whole.slice(0, Buffer.from(whole).lastIndexOf("startxref"));
  const deps = nativePdfArchiveDeps(process.env);
  const refused = await runPdfToPdfA(cut, deps);
  if (refused.ok || refused.kind !== "damaged") {
    console.log(
      `cut-off PDF: FAIL, answered ${refused.ok ? "ok" : refused.kind}`,
    );
    return false;
  }
  const repaired = await runRepair(cut, nativePdfStructureDeps(process.env));
  if (!repaired.ok) {
    console.log(`cut-off PDF: FAIL, Repair PDF answered ${repaired.kind}`);
    return false;
  }
  const converted = await runPdfToPdfA(repaired.output, deps);
  const pages = converted.ok
    ? (await PDFDocument.load(converted.output)).getPageCount()
    : 0;
  console.log(
    `cut-off PDF: ${pages === 3 ? "ok" : "FAIL"}, refused as damaged; after Repair PDF it converts with ${pages} of 3 pages`,
  );
  return pages === 3;
}

/**
 * The real runner with `-dAutoRotatePages` taken out of the argv it builds:
 * Ghostscript's default `/PageByPage`, the rotation check's positive control.
 * Only that one switch differs, so the control and the run under test are the
 * same engine, prefix and profile.
 */
const withoutAutoRotate: GhostscriptExec = (command, args, options) =>
  defaultGhostscriptExec(
    command,
    args.filter((arg) => !arg.startsWith("-dAutoRotatePages")),
    options,
  );

proofInputWithText()
  .then((input) =>
    runPdfAImageProof(nativePdfArchiveDeps(process.env), {
      encrypt: qpdfEncrypt,
      input,
      autoRotating: nativePdfArchiveDeps(process.env, {
        exec: withoutAutoRotate,
      }),
    }),
  )
  // Review of pdf-to-pdfa#3 (2026-11-28): the start-up proof that publishes
  // pdfaUnicodeDocInfo, run here on THIS image's real Ghostscript, so a
  // carried-fields rewrite that fails on the image reddens the container job
  // before the static copy (which states the wide rule) is served.
  .then(async (code) => {
    const carried = await provesPdfaUnicodeDocInfo(process.env);
    console.log(
      `carried title, author, subject and keywords (pdfaUnicodeDocInfo): ${carried ? "ok" : "FAIL"}`,
    );
    return code === 0 && !carried ? 1 : code;
  })
  // 2026-12-27: the letters of the original in the copy (lettersKept), and the
  // same page with the step taken out, where Ghostscript's own must be wrong.
  .then(async (code) => {
    const problem = await pdfaLettersProblem(process.env);
    const control = await pdfaLettersProblem(process.env, {
      pdfArchive: nativePdfArchiveDeps(process.env, {
        readLetters: async () => null,
      }),
    });
    console.log(`letters of the original: ${problem ?? "ok"}`);
    console.log(
      `CONTROL, without the step: ${controlHolds(control) ? "" : "FAIL, only "}${control ?? "nothing lost"}`,
    );
    return code === 0 && !(problem === null && controlHolds(control))
      ? 1
      : code;
  })
  // 2026-12-27: a picture Ghostscript leaves out is seen (picturesKept), and
  // the same file without the check, which must come through without it.
  .then(async (code) => {
    const problem = await pdfaPicturesProblem(process.env);
    const control = await pdfaPicturesProblem(
      process.env,
      nativePdfArchiveDeps(process.env, {
        poppler: async () => {
          throw new Error("no poppler");
        },
      }),
    );
    console.log(`pictures of the original: ${problem ?? "ok"}`);
    console.log(`CONTROL, without the check: ${control ?? "FAIL, seen"}`);
    return code === 0 && !(problem === null && control?.includes(NOT_SEEN))
      ? 1
      : code;
  })
  .then(async (code) => {
    const route = await repairRoute();
    const cuts = await linearizedCuts();
    return code === 0 && !(route && cuts) ? 1 : code;
  })
  .then((code) => process.exit(code))
  .catch((error: Error) => {
    console.error(`FATAL: ${error.message}`);
    process.exit(1);
  });
