/**
 * `pnpm worker:isolation-proof`: a visitor's PDF is read in a process of its
 * own, inside the built worker image, on the image's own poppler, pdf.js and
 * canvas.
 *
 *  1. `isolatedReadingProblem` (the heartbeat's `isolatedReading`) finds
 *     nothing wrong: two jobs through the executor's order with their cells
 *     read back, the child's pid and environment, and a read that never
 *     yields ended while this process's timers ran;
 *  2. each of the four tools on generated files gives, in its own process,
 *     exactly what the engine gives in this one: every part of the file,
 *     every count, every refusal;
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
import {
  isolatedReadingProblem,
  isolationProbePdf,
} from "@/lib/workers/isolate/capability";
import {
  isolatedOcrSeams,
  isolatedPdfOfficeExportDeps,
  isolatedTableExtractDeps,
} from "@/lib/workers/isolate/deps";
import { uncollected } from "@/lib/workers/isolate/procfs";
import { startIsolation, stopIsolation } from "@/lib/workers/isolate/runner";
import { comparable } from "@/lib/workers/isolate/same-answers";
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
  const office = isolatedPdfOfficeExportDeps(env);
  const tables = isolatedTableExtractDeps(env);
  if (!office.isolated || !tables.isolated) {
    console.log("FAIL: the isolated engines are not wired");
    return 1;
  }
  const problem = await isolatedReadingProblem(env);
  console.log(`isolatedReading: ${problem ?? "proven"}`);
  ok &&= problem === null;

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

  const bytes = await page();
  for (const tool of TOOLS) {
    const took = { here: [] as number[], apart: [] as number[] };
    for (let i = 0; i < 3; i++) {
      let from = performance.now();
      await here(tool, bytes);
      took.here.push(performance.now() - from);
      await pause(SPARE_READY_MS);
      from = performance.now();
      await apart(tool, bytes);
      took.apart.push(performance.now() - from);
    }
    const mid = (ms: number[]) => Math.round(ms.sort((x, y) => x - y)[1]!);
    console.log(
      `one page, ${tool}: ${mid(took.here)} ms in this process, ${mid(took.apart)} ms in its own`,
    );
  }
  for (const tool of TOOLS) {
    await pause(SPARE_READY_MS);
    const from = performance.now();
    const each: number[] = [];
    for (let i = 0; i < 10; i++) {
      const start = performance.now();
      await apart(tool, bytes);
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
