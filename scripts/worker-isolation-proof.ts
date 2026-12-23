/**
 * `pnpm worker:isolation-proof`: a visitor's PDF is read in a process of its
 * own, inside the built worker image, on the image's own poppler, pdf.js and
 * canvas.
 *
 *  1. `isolatedReadingProblem` (the heartbeat's `isolatedReading`) finds
 *     nothing wrong: two jobs through the executor's order with their cells
 *     read back, the child's pid and environment, and a read that never
 *     yields ended while this process's timers ran. The children start from
 *     the plain JavaScript file the image's build made, and all the spares
 *     together hold no more memory than is allowed here;
 *  2. each of the four tools on generated files gives, in its own process,
 *     exactly what the engine gives in this one: every part of the file,
 *     every count, every refusal. The tools that change a PDF are asked the
 *     same through their engines, Ghostscript's date and file id aside, while
 *     this process parses none;
 *  3. no process that ended is left uncollected. The image's first process
 *     collects what is handed to it since 2026-12-23, so this now says that
 *     the two together leave none. Run the container
 *     with `--no-healthcheck`: the image's health check is a second command
 *     in it, and one that is cut off leaves processes of its own;
 *  4. how long a one-page job takes each way, alone and ten in a row, is
 *     PRINTED, never judged: a CI runner's speed is not the worker host's.
 *
 * Exit codes: 0 = proven; 1 = a check failed; 2 = an engine is not available
 * in this image. Run by `.github/workflows/container.yml`. No user document,
 * secret, queue or store.
 */
import { PDFDocument } from "pdf-lib";
import {
  isolatedReadingProblem,
  isolationProbePdf,
} from "@/lib/workers/isolate/capability";
import { runCompression } from "@/lib/workers/compression/engine";
import { nativeCompressionDeps } from "@/lib/workers/compression/native";
import {
  isolatedCompressionDeps,
  isolatedOcrSeams,
  isolatedPdfArchiveDeps,
  isolatedPdfOfficeExportDeps,
  isolatedSignatureRequestDeps,
  isolatedTableExtractDeps,
} from "@/lib/workers/isolate/deps";
import {
  editingProbePdf,
  isolatedEditingProblem,
} from "@/lib/workers/isolate/editing-capability";
import { SPARE_CHILDREN } from "@/lib/workers/isolate/limits";
import {
  helpersOf,
  residentMb,
  uncollected,
} from "@/lib/workers/isolate/procfs";
import {
  startIsolation,
  startsPlain,
  stopIsolation,
  waitingSpares,
} from "@/lib/workers/isolate/runner";
import { comparable, comparablePdf } from "@/lib/workers/isolate/same-answers";
import { runPdfToPdfA } from "@/lib/workers/pdf-archive/engine";
import { nativePdfArchiveDeps } from "@/lib/workers/pdf-archive/native";
import {
  capabilityProbePdf,
  docxProbePdf,
  docxTablesProbePdf,
} from "@/lib/workers/pdf-office-export/capability";
import {
  PDF_OFFICE_EXPORT_TOOLS,
  runPdfOfficeExport,
} from "@/lib/workers/pdf-office-export/engine";
import { pdfOfficeExportDeps } from "@/lib/workers/pdf-office-export/native";
import { signatureRequestDeps } from "@/lib/workers/request-signatures/native";
import {
  EXTRACT_TABLES_TOOL,
  runTableExtract,
} from "@/lib/workers/table-extract/engine";
import { tableExtractDeps } from "@/lib/workers/table-extract/native";
import {
  quarterlyTablePdf,
  rc4EncryptedPdf,
  twoColumnReportPdf,
} from "@/tests/pdf-office-fixtures";

const TOOLS = [...PDF_OFFICE_EXPORT_TOOLS, EXTRACT_TABLES_TOOL];
/** What the three spares held together until 2026-12-23: never more again. */
const MAX_AT_REST_MB = 700;
/** How often it is asked, 100 ms apart, whether all of them have. */
const SPARES_LOOKS = 600;
/** The spares have loaded by then. */
const SPARE_READY_MS = 4_000;

const FILES: Record<string, () => Promise<Uint8Array>> = {
  "one-page grid": isolationProbePdf,
  "three pages with a picture": capabilityProbePdf,
  "a page with a picture": docxProbePdf,
  "a ruled table": docxTablesProbePdf,
  "a quarterly table": quarterlyTablePdf,
  "two columns": twoColumnReportPdf,
  "needs a password": async () =>
    rc4EncryptedPdf({ userPassword: "open", ownerPassword: "owner" }),
  "not a PDF": async () => new TextEncoder().encode("%PDF-1.7 no more"),
};

/** Each tool that changes a PDF, as the daemon runs it and as it ran before. */
function editors(env: NodeJS.ProcessEnv) {
  const compress = {
    here: nativeCompressionDeps(env),
    apart: isolatedCompressionDeps(env),
  };
  const sign = {
    here: signatureRequestDeps(),
    apart: isolatedSignatureRequestDeps(env),
  };
  const archive = {
    here: nativePdfArchiveDeps(env),
    apart: isolatedPdfArchiveDeps(env),
  };
  type Way = "here" | "apart";
  const box = { page: 1, x: 20, y: 30, width: 120, height: 24 };
  return {
    "compress-pdf, lossless": (way: Way, bytes: Uint8Array) =>
      runCompression(
        bytes,
        { profile: "lossless", targetDpi: 150 },
        compress[way],
      ),
    "compress-pdf, deep": (way: Way, bytes: Uint8Array) =>
      runCompression(
        bytes,
        { profile: "deep", targetDpi: 72, grayscale: true },
        compress[way],
      ),
    "request-signatures": async (way: Way, bytes: Uint8Array) => {
      const deps = sign[way];
      try {
        const pages = await deps.inspect!(bytes);
        const output = await deps.place!(bytes, [
          { ...box, name: "Signer1-Text-1", label: "Sign" },
        ]);
        return { ok: true as const, pages, output };
      } catch (error) {
        return { ok: false as const, kind: (error as Error).message };
      }
    },
    "pdf-to-pdfa": (way: Way, bytes: Uint8Array) =>
      runPdfToPdfA(bytes, archive[way]),
  };
}

/** An editor's answer, opened. A date can change how many bytes it takes. */
async function opened(run: { ok: boolean; output?: Uint8Array }) {
  const { output, ...rest } = run;
  return JSON.stringify(
    { ...rest, pdf: output ? await comparablePdf(output) : null },
    (key, value) =>
      /^(?:outputBytes|savedBytes|savedRatio|fingerprint)$/.test(key)
        ? "(size)"
        : value,
  );
}

const page = isolationProbePdf;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<number> {
  const env = process.env;
  const plain = {
    office: pdfOfficeExportDeps(env),
    tables: tableExtractDeps(env),
  };
  if (!plain.office.extractFlow || !plain.office.scanPages) {
    console.log(
      `CANNOT CONCLUDE: ${!plain.office.extractFlow ? "pdftotext" : "the page reader (pdf.js and its canvas)"} is not available in this image.`,
    );
    return 2;
  }
  const before = await uncollected();
  let ok = await startIsolation({ keepSpare: true });
  console.log(`a child can start: ${ok}`);
  console.log(
    `it starts from: ${startsPlain() ? "the image's plain file" : "TypeScript"}`,
  );
  ok &&= startsPlain();
  const office = isolatedPdfOfficeExportDeps(env);
  const tables = isolatedTableExtractDeps(env);
  if (!office.isolated || !tables.isolated) {
    console.log("FAIL: the isolated engines are not wired");
    return 1;
  }
  const problem = await isolatedReadingProblem(env);
  console.log(`isolatedReading: ${problem ?? "proven"}`);
  ok &&= problem === null;
  const editing = await isolatedEditingProblem(env);
  console.log(`isolatedEditing: ${editing ?? "proven"}`);
  ok &&= editing === null;

  const here = (tool: string, bytes: Uint8Array) =>
    tool === EXTRACT_TABLES_TOOL
      ? runTableExtract(bytes, plain.tables)
      : runPdfOfficeExport(tool as never, bytes, plain.office);
  const apart = (tool: string, bytes: Uint8Array) =>
    tool === EXTRACT_TABLES_TOOL
      ? tables.isolated!(bytes, tables)
      : office.isolated!(tool as never, bytes, office);

  let delivered = 0;
  for (const [name, make] of Object.entries(FILES)) {
    const bytes = await make();
    for (const tool of TOOLS) {
      const [a, b] = [await here(tool, bytes), await apart(tool, bytes)];
      const same =
        JSON.stringify(await comparable(a)) ===
        JSON.stringify(await comparable(b));
      if (a.ok) delivered += 1;
      console.log(
        `${same ? "same" : "DIFFERENT"}: ${tool} on ${name} (${a.ok ? "delivered" : a.kind})`,
      );
      ok &&= same;
    }
  }
  // Two refusals compared are not two files compared.
  console.log(`files compared: ${delivered}`);
  ok &&= delivered >= 16;

  // Every parse this process makes, by whichever way.
  let parsed = 0;
  const load = PDFDocument.load;
  PDFDocument.load = (...args) => {
    parsed += 1;
    return load.apply(PDFDocument, args);
  };
  const parses = { here: 0, apart: 0 };
  let edited = 0;
  const tools = editors(env);
  // The title of the last has brackets, so PDF to PDF/A writes it again.
  const files = { ...FILES, "a title in brackets": editingProbePdf };
  for (const [name, make] of Object.entries(files)) {
    const bytes = await make();
    for (const [tool, runs] of Object.entries(tools)) {
      const answers: string[] = [];
      let outcome = "";
      for (const way of ["here", "apart"] as const) {
        const from = parsed;
        const answer = await runs(way, bytes);
        parses[way] += parsed - from;
        outcome = answer.ok ? "delivered" : answer.kind;
        answers.push(await opened(answer));
      }
      const alike = answers[0] === answers[1];
      if (outcome === "delivered") edited += 1;
      console.log(
        `${alike ? "same" : "DIFFERENT"}: ${tool} on ${name} (${outcome})`,
      );
      ok &&= alike;
    }
  }
  PDFDocument.load = load;
  console.log(
    `changed files compared: ${edited}; parses in this process: ${parses.here} by the plain engines, ${parses.apart} as the daemon runs them`,
  );
  ok &&= edited >= 24;
  ok &&= parses.here >= 20 && parses.apart === 0;

  const { countPages } = isolatedOcrSeams(env);
  const counts = [];
  for (let i = 0; i < 3; i++) counts.push(await countPages(await page()));
  console.log(`pages counted, OCR's way: ${counts.join(" ")}`);
  ok &&= counts.every((count) => count === 1);
  const left = (await uncollected()).filter((one) => !before.includes(one));
  console.log(
    `ended processes left uncollected: ${[left.length, ...left].join(" ")}`,
  );
  ok &&= left.length === 0;

  const all = SPARE_CHILDREN["pdf-lib"] + SPARE_CHILDREN.pdfjs;
  let waiting = waitingSpares();
  for (let i = 0; i < SPARES_LOOKS; i++) {
    waiting = waitingSpares().filter((one) => one.loaded);
    if (waiting.length === all) break;
    await pause(100);
  }
  const held: number[] = [];
  for (const { pid } of waiting)
    held.push(await residentMb([pid, ...(await helpersOf(pid))]));
  const atRest = Math.round(held.reduce((sum, mb) => sum + mb, 0));
  console.log(
    `spares at rest: ${waiting.map(({ preload }, i) => `${preload} ${Math.round(held[i]!)} MB`).join(", ")}; ${atRest} MB together`,
  );
  ok &&= waiting.length === all && held.every((mb) => mb > 0);
  ok &&= atRest <= MAX_AT_REST_MB;

  const bytes = await page();
  // Two that rebuild a file, and two that change one: one process a job, and two.
  type Runs = (way: "here" | "apart") => Promise<unknown>;
  const timed: Record<string, Runs> = {
    "pdf-to-word": (way) =>
      way === "here" ? here("pdf-to-word", bytes) : apart("pdf-to-word", bytes),
    "extract-tables": (way) =>
      way === "here"
        ? here(EXTRACT_TABLES_TOOL, bytes)
        : apart(EXTRACT_TABLES_TOOL, bytes),
    "compress-pdf, lossless": (way) =>
      tools["compress-pdf, lossless"](way, bytes),
    "request-signatures": (way) => tools["request-signatures"](way, bytes),
  };
  for (const [tool, runs] of Object.entries(timed)) {
    const took = { here: [] as number[], apart: [] as number[] };
    for (let i = 0; i < 3; i++) {
      let from = performance.now();
      await runs("here");
      took.here.push(performance.now() - from);
      await pause(SPARE_READY_MS);
      from = performance.now();
      await runs("apart");
      took.apart.push(performance.now() - from);
    }
    const mid = (ms: number[]) => Math.round(ms.sort((x, y) => x - y)[1]!);
    console.log(
      `one page, ${tool}: ${mid(took.here)} ms in this process, ${mid(took.apart)} ms in its own`,
    );
  }
  for (const tool of ["pdf-to-word", "compress-pdf, lossless"]) {
    await pause(SPARE_READY_MS);
    const from = performance.now();
    const each: number[] = [];
    for (let i = 0; i < 10; i++) {
      const start = performance.now();
      await timed[tool]!("apart");
      each.push(Math.round(performance.now() - start));
    }
    console.log(
      `ten in a row, ${tool}: ${Math.round(performance.now() - from)} ms (${each.join(" ")})`,
    );
  }
  await stopIsolation();
  console.log(ok ? "PROVEN" : "FAIL");
  return ok ? 0 : 1;
}

// Until `main` has answered. A process that runs out of work inside an await
// exits with this, and 0 would read as proven.
process.exitCode = 1;
main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.log(`FAIL: ${(error as Error).message.split("\n")[0]}`);
    process.exit(1);
  },
);
