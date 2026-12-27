/**
 * `pnpm worker:compress-kept` — what Compress PDF's deep step keeps, measured
 * with the REAL Ghostscript inside the built worker image, through the job
 * processor the daemon runs. Prints the reading of the fixture and of the
 * file a person would download, as JSON, to be committed as
 * `src/lib/pdf/compress-deep-kept.json`. The words on the pages are read by
 * poppler, not by the reader that counts the rest. No secret, queue, store or
 * user document is touched. Whether the letters of the original come back
 * (`lettersKept`) is said on stderr, with the step and without it, which must
 * lose one on each page Ghostscript breaks; and so is whether a picture that
 * Ghostscript leaves out is seen (`picturesKept`). Exit 1 when any of them
 * fails, 2 without Ghostscript.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createProcessorRegistry } from "@/lib/workers/processor";
import { proveThroughExecutorOrder } from "@/lib/workers/capability-chain";
import { nativeCompressionDeps } from "@/lib/workers/compression/native";
import {
  compressLettersProblem,
  controlHolds,
} from "@/lib/workers/text-layer/letters-capability";
import {
  compressPicturesProblem,
  NOT_SEEN,
} from "@/lib/workers/page-pictures/pictures-capability";
import { deepKeptFixture, readDeepKept } from "@/tests/deep-kept-pdf";

/** The page's words as poppler reads them, one entry a line. */
function wordsOf(bytes: Uint8Array): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), "pdfxyz-kept-"));
  try {
    const file = path.join(dir, "in.pdf");
    writeFileSync(file, bytes);
    return execFileSync("pdftotext", ["-layout", file, "-"], {
      encoding: "utf8",
    })
      .split(/[\n\f]/)
      .map((line) => line.trim())
      .filter(Boolean);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The check of the pictures, taken out: nothing can be drawn. */
const noPoppler = async () => {
  throw new Error("no poppler");
};

async function main(): Promise<number> {
  const compression = nativeCompressionDeps(process.env);
  if (!compression.tools.ghostscript) return 2;
  const bytes = await deepKeptFixture();
  const artifact = await proveThroughExecutorOrder({
    tool: "compress-pdf",
    input: { bytes, filename: "kept.pdf", contentType: "application/pdf" },
    options: { profile: "deep" },
    registry: createProcessorRegistry({ compression }),
  });
  if (!artifact) return 1;
  const reading = async (file: Uint8Array) => ({
    bytes: file.length,
    ...(await readDeepKept(file)),
    words: wordsOf(file),
  });
  console.log(
    JSON.stringify(
      { before: await reading(bytes), after: await reading(artifact.bytes) },
      null,
      2,
    ),
  );
  const problem = await compressLettersProblem(process.env);
  const control = await compressLettersProblem(process.env, {
    compression: nativeCompressionDeps(process.env, {
      readLetters: async () => null,
    }),
  });
  console.error(`letters of the original: ${problem ?? "ok"}`);
  console.error(
    `CONTROL, without the step: ${controlHolds(control) ? "" : "FAIL, only "}${control ?? "nothing lost"}`,
  );
  const picture = await compressPicturesProblem(process.env);
  const unseen = await compressPicturesProblem(
    process.env,
    nativeCompressionDeps(process.env, { poppler: noPoppler }),
  );
  console.error(`pictures of the original: ${picture ?? "ok"}`);
  console.error(`CONTROL, without the check: ${unseen ?? "FAIL, seen"}`);
  return problem === null &&
    controlHolds(control) &&
    picture === null &&
    unseen?.includes(NOT_SEEN)
    ? 0
    : 1;
}

void main().then((code) => process.exit(code));
