/**
 * Does THIS worker read a visitor's PDF in a process of its own, and can it
 * end one that never stops? Asked at start-up, answered by running it
 * (`isolatedReading` in the heartbeat).
 *
 * WHAT IS RUN:
 *  1. a PDF to Excel and an Extract Tables job on a generated grid, in the
 *     executor's order, on the deps the daemon's jobs get, with the cells
 *     read back. That the engine really ran in a child is read from the
 *     child itself in the next step, on the same runner;
 *  2. a child that reports its pid and the names in its environment: the pid
 *     is not this process's, and every name is on the allowlist;
 *  3. a child that never yields, with a short limit: it must end as a
 *     timeout while a timer here keeps ticking. That is the property the
 *     isolation exists for, asked of the running image. The proof runs beside
 *     jobs, and one of those can hold this thread for a second of its own, so
 *     a late timer is measured again: the child's doing would show every time.
 */
import { PDFDocument } from "pdf-lib";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";
import { proveThroughExecutorOrder } from "../capability-chain";
import { createProcessorRegistry } from "../processor";
import { isolatedPdfOfficeExportDeps, isolatedTableExtractDeps } from "./deps";
import { mayBeInChild } from "./env";
import { runIsolated } from "./runner";

type Env = Record<string, string | undefined>;

/** The probe's grid: a heading row, three rows, one column of figures. */
export const ISOLATION_PROBE_ROWS = [
  ["Item", "Count", "City"],
  ["Lamp", "14", "Dhaka"],
  ["Chair", "27", "Leeds"],
  ["Table", "35", "Turin"],
] as const;
const COLUMNS = [72, 240, 400] as const;

export async function isolationProbePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await embedDrawingFont(doc, ISOLATION_PROBE_ROWS.flat(), "sans");
  const page = doc.addPage([612, 792]);
  ISOLATION_PROBE_ROWS.forEach((row, r) =>
    row.forEach((cell, c) =>
      page.drawText(cell, { x: COLUMNS[c]!, y: 700 - r * 18, size: 11, font }),
    ),
  );
  return doc.save();
}

/** Every text part of an Office or tables ZIP, joined. */
async function partsText(zip: Uint8Array, part: RegExp): Promise<string> {
  const JSZip = (await import("jszip")).default;
  const files = Object.values((await JSZip.loadAsync(zip)).files);
  const wanted = files.filter((f) => !f.dir && part.test(f.name));
  return (await Promise.all(wanted.map((f) => f.async("string")))).join("\n");
}

/** How long the child that never yields is given. */
export const PROBE_SPIN_WALL_MS = 500;
/** The longest this process's own timer may be late while it runs. */
export const PROBE_MAX_STALL_MS = 1_000;
/** How often a late timer is measured before it is the child's doing. */
export const PROBE_STALL_TRIES = 3;

/** The longest gap between two ticks of a timer here while `work` runs. */
export async function longestStallDuring(
  work: () => Promise<unknown>,
): Promise<number> {
  let last = performance.now();
  let longest = 0;
  const tick = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  };
  const timer = setInterval(tick, 20);
  try {
    await work();
    tick();
    return longest;
  } finally {
    clearInterval(timer);
  }
}

/** Step 3: why a child that never yields is this process's problem, or null. */
export async function spinProblem(env: Env): Promise<string | null> {
  for (let tried = 0; tried < PROBE_STALL_TRIES; tried++) {
    let spun = "";
    const stall = await longestStallDuring(async () => {
      const outcome = await runIsolated(
        { task: "probe-spin", args: {} },
        null,
        { env, wallMs: PROBE_SPIN_WALL_MS },
      );
      spun = outcome.kind;
    });
    if (spun !== "timeout") return "a read that never yields was not ended";
    if (stall <= PROBE_MAX_STALL_MS) return null;
  }
  return "this process stalled with it";
}

/** Why the proof fails, or null. */
export async function isolatedReadingProblem(env: Env): Promise<string | null> {
  const bytes = await isolationProbePdf();
  const office = isolatedPdfOfficeExportDeps(env);
  const tables = isolatedTableExtractDeps(env);
  if (!office.isolated || !tables.isolated) return "no child can start";
  const registry = createProcessorRegistry({
    pdfOfficeExport: office,
    tableExtract: tables,
  });
  const input = {
    bytes,
    filename: "probe.pdf",
    contentType: "application/pdf",
  };
  const xlsx = await proveThroughExecutorOrder({
    tool: "pdf-to-excel",
    input,
    registry,
    env,
  });
  if (!xlsx) return "PDF to Excel did not deliver";
  const sheet = await partsText(
    xlsx.bytes,
    /^xl\/(worksheets\/.*|sharedStrings)\.xml$/,
  );
  const missing = ISOLATION_PROBE_ROWS.flat().find((c) => !sheet.includes(c));
  if (missing) return "a cell is missing from the sheet";
  const zip = await proveThroughExecutorOrder({
    tool: "extract-tables",
    input,
    registry,
    env,
  });
  if (!zip) return "Extract Tables did not deliver";
  const csv = await partsText(zip.bytes, /\.csv$/);
  if (!ISOLATION_PROBE_ROWS.every((row) => csv.includes(row.join(","))))
    return "a row is missing from the table";

  const told = await runIsolated({ task: "probe-env", args: {} }, null, {
    env,
  });
  const { pid, names } = (told.kind === "result" ? told.value : {}) as {
    pid?: unknown;
    names?: unknown;
  };
  if (typeof pid !== "number" || pid === process.pid)
    return "the read ran in this process";
  if (
    !Array.isArray(names) ||
    names.length === 0 ||
    !names.every((name) => mayBeInChild(String(name)))
  )
    return "the child was given more than its environment";

  return spinProblem(env);
}

export async function provesIsolatedReading(
  env: Env = process.env,
): Promise<boolean> {
  try {
    return (await isolatedReadingProblem(env)) === null;
  } catch {
    return false;
  }
}
