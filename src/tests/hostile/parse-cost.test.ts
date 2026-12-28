// @vitest-environment node
/**
 * GUARD: reading a visitor's file, or what an engine printed about it, takes work
 * in proportion to its size, whatever it holds.
 *
 * `src/lib/workers/regex-cost.guard.test.ts` asks that of every regular
 * expression. This one asks it of the code around them: a scan that starts again
 * from every opening, a list searched once per line, an end tag that walks the
 * whole stack. Each reader is given hostile texts at two sizes, four times apart,
 * and the steps are COUNTED (`../step-meter`), so a busy machine reads the same as
 * an idle one: work in proportion grows four times, the faults of 2026-12-23 grew
 * sixteen.
 *
 * The readers are written down, in ./parse-cost.child.ts, because how each is
 * called cannot be derived. What keeps the list honest is derived: every module
 * the worker reaches that scans by hand must have been RUN by one of them, or be
 * named below with the reason it need not be.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { discoverWorkerSpawnSites, rel } from "../spawn-sites";
import { runBounded } from "./bounded";

const CHILD = "src/tests/hostile/parse-cost.child.ts";
const KILL_MS = 120_000;

/** Scans by hand, and no entry point here runs it: why it need not be. */
const PDF =
  "reads a PDF in the child process that has its own limits (`./isolate`)";
const HEADER = "reads a header of our own storage's answer, a few KB at most";
const REPLY = "reads a model's answer, at most one call's output";
const NOT_RUN_HERE: Readonly<Record<string, string>> = {
  // Reached since 2026-12-26 through the two proofs of a bank statement.
  "src/lib/workers/ooxml/sheet-read.ts":
    "reads the workbook our own start-up proof made",
  // Its `indexOf` runs over one row's few columns.
  "src/lib/workers/table-extract/statement.ts": PDF,
  // Its text is sent to the page; nothing of it runs in our own process.
  "src/lib/workers/svg-to-pdf/page-script.ts":
    "reads the drawing inside the browser, within the job's time limit",
  // Each turns one Arabic digit at a time into ours.
  "src/lib/workers/ooxml/sheet-cells.ts": PDF,
  "src/lib/workers/pdf-office-export/docx-run-style.ts": PDF,
  "src/lib/workers/pdf-office-export/docx-structure.ts": PDF,
  "src/lib/workers/pdf-office-export/png-encode.ts": PDF,
  "src/lib/workers/pdf-security/permission-bits.ts":
    "reads qpdf's one-page report on a file's permissions",
  "src/lib/workers/scanner/clamav-protocol.ts":
    "writes the scanner's messages and reads its one-line answer",
  "src/lib/workers/storage/s3-lifecycle-metadata.ts": HEADER,
  "src/lib/workers/storage/s3-manifest-metadata.ts": HEADER,
  "src/lib/workers/storage/s3-metadata.ts": HEADER,
  "src/lib/workers/storage/s3-signer.ts": "signs our own request",
  "src/lib/workers/translate/page-map.ts": REPLY,
  "src/lib/workers/translate/page-markers.ts": REPLY,
  "src/lib/workers/translate/pdf-readers.ts":
    "reads a PDF the worker itself printed",
};

interface Report {
  tooMuch: Record<string, string[]>;
  readings: number;
  ran: string[];
  controls: Record<string, number>;
  once: number;
  most: number;
}

let report: Report;
beforeAll(async () => {
  const outcome = await runBounded(CHILD, [], KILL_MS);
  expect(outcome).toMatchObject({ kind: "settled" });
  report = (outcome as unknown as { value: Report }).value;
}, KILL_MS + 10_000);

describe("reading a file takes work in proportion to its size", () => {
  it("for every reader, on every hostile text", () => {
    expect(
      Object.entries(report.tooMuch).filter(([, found]) => found.length > 0),
      "[reader, texts on which its work grew much faster than its input]",
    ).toEqual([]);
  });

  it("asks many readers about many texts", () => {
    // Measured 2026-12-23: 24 readers, 1,400 or so texts.
    expect(Object.keys(report.tooMuch).length).toBeGreaterThan(20);
    expect(report.readings).toBeGreaterThan(1_000);
  });

  it("every module of the worker that scans by hand was run by one of them", () => {
    const scans = discoverWorkerSpawnSites()
      .graph.filter((file) =>
        /\.charCodeAt\(|\.lastIndex\b|\.indexOf\([^()]*(?:\([^()]*\)[^()]*)*,/.test(
          readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, ""),
        ),
      )
      .map((file) => rel(file))
      // A capability module reads our own proof's output, at start-up.
      .filter((f) => f.startsWith("src/lib/workers/"))
      .filter((f) => !f.endsWith("-capability.ts"));
    expect(scans.length).toBeGreaterThan(15);
    const missing = scans.filter((f) => !report.ran.includes(f));
    expect(missing.sort()).toEqual(Object.keys(NOT_RUN_HERE).sort());
  });
});

describe("the count itself", () => {
  it("sees the kinds of fault that were here", () => {
    expect(Object.keys(report.controls)).toHaveLength(4);
    for (const [fault, grew] of Object.entries(report.controls))
      expect(grew, fault).toBeGreaterThan(report.most);
  });

  it("does not see one in a single pass", () => {
    expect(report.once).toBeLessThan(report.most);
  });
});
