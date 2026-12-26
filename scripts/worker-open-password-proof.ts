/**
 * `pnpm worker:open-password-proof` — PDF to Word, PDF to Excel, PDF to
 * PowerPoint, Extract Tables and PDF to SVG on a PDF that needs a password to open, with
 * the password in the job (audit wave 2: pdf-to-word#8, pdf-to-powerpoint#7,
 * extract-tables#6), through the built worker image's REAL qpdf, poppler,
 * page reader and OCRmyPDF, wired as the daemon wires them. See
 * `src/lib/workers/open-password-proof.ts` for the checks.
 *
 * The inputs are locked HERE by the image's own qpdf: AES-256 and RC4
 * 128-bit, a password with an accent and spaces, and one with an equals sign
 * and a dash; plus an AES-256 scan converted with OCR first. All are test values.
 *
 * Exit codes: 0 = proven; 1 = a check failed; 2 = an engine is not available
 * in this image. Run by `.github/workflows/container.yml`; no secret, queue,
 * store, or user document is touched.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { nativeOcrDeps } from "@/lib/workers/ocr-native";
import { runOpenPasswordProof } from "@/lib/workers/open-password-proof";
import { pdfOfficeExportDeps } from "@/lib/workers/pdf-office-export/native";
import {
  defaultQpdfExec,
  nativePdfSecurityDeps,
  probeQpdf,
} from "@/lib/workers/pdf-security/native";
import { pdfToSvgDeps } from "@/lib/workers/pdf-to-svg/native";
import { createProcessorRegistry } from "@/lib/workers/processor";
import { tableExtractDeps } from "@/lib/workers/table-extract/native";
import { scanOfFirstPage } from "@/tests/word-ocr-proof-fixtures";

const ROWS = [
  ["Region", "Orders"],
  ["Autumn", "4120"],
  ["Winter", "5387"],
  ["Spring", "6015"],
];
const WORDS = ROWS.flat();

/** One page with a plain two-column table on it. */
async function tablePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  ROWS.forEach((row, r) =>
    row.forEach((text, c) =>
      page.drawText(text, {
        x: 72 + c * 220,
        y: 680 - r * 30,
        size: 18,
        font,
      }),
    ),
  );
  return doc.save();
}

async function lock(
  input: Uint8Array,
  open: string,
  owner: string,
  bits: "256" | "128",
): Promise<Uint8Array> {
  const dir = await mkdtemp(path.join(tmpdir(), "pdfxyz-open-proof-"));
  try {
    const inPath = path.join(dir, "in.pdf");
    const outPath = path.join(dir, "out.pdf");
    const argsPath = path.join(dir, "args");
    await writeFile(inPath, input);
    await writeFile(
      argsPath,
      [
        "--allow-weak-crypto",
        "--encrypt",
        open,
        owner,
        bits,
        ...(bits === "128" ? ["--use-aes=n"] : []),
        "--",
        inPath,
        outPath,
      ].join("\n"),
    );
    await defaultQpdfExec("qpdf", [`@${argsPath}`], {
      timeout: 60_000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    return new Uint8Array(await readFile(outPath));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<number> {
  // OCR is opt-in at run time (`PDFXYZ_OCR`); the image ships the engines,
  // and this proof turns them on exactly as the deployed worker's env does.
  const env = { ...process.env, PDFXYZ_OCR: "on" };
  if (!probeQpdf(env)) {
    console.log("CANNOT CONCLUDE — no qpdf in this image.");
    return 2;
  }
  const registry = createProcessorRegistry({
    ocr: nativeOcrDeps(env),
    pdfSecurity: nativePdfSecurityDeps(env),
    pdfOfficeExport: pdfOfficeExportDeps(env),
    tableExtract: tableExtractDeps(),
    pdfToSvg: pdfToSvgDeps(env),
  });
  const plain = await tablePdf();
  const scan = await scanOfFirstPage(plain, 2200);
  const accent = `caf${String.fromCharCode(0xe9)} ledger 2026`;
  return runOpenPasswordProof(registry, [
    {
      name: "AES-256",
      plain,
      locked: await lock(plain, accent, "owner proof 256", "256"),
      openPassword: accent,
      ownerPassword: "owner proof 256",
      words: WORDS,
    },
    {
      name: "RC4 128-bit",
      plain,
      locked: await lock(plain, "equals=and-dash", "owner-proof-128", "128"),
      openPassword: "equals=and-dash",
      ownerPassword: "owner-proof-128",
      words: WORDS,
    },
    {
      name: "AES-256 scan with OCR first",
      plain: scan,
      locked: await lock(scan, "scan-open-2026", "scan-owner-2026", "256"),
      openPassword: "scan-open-2026",
      ownerPassword: "scan-owner-2026",
      words: WORDS,
      options: { ocr: true, languages: ["eng"] },
    },
  ]);
}

main()
  .then((code) => process.exit(code))
  .catch((error: Error) => {
    console.error(`FATAL: ${error.message}`);
    process.exit(1);
  });
