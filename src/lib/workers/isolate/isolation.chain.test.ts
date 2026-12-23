// @vitest-environment node
/**
 * THE PROPERTY, through the composed chain: a file whose engine never yields,
 * and one whose engine spends its heap, go through the real daemon loop, the
 * real executor and queue and each tool's real processor. The daemon's timers
 * keep ticking, its heartbeat keeps being published, the job ends as a FINAL
 * failure in its own words, and the next job succeeds.
 *
 * RED FIRST (2026-12-23): on the plain deps the same loop runs on this
 * thread, and vitest itself never gets it back.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_RETENTION, type Job } from "@/lib/jobs";
import { createWorkerDaemon } from "../daemon/daemon";
import { createWorkerExecutor } from "../executor/executor";
import type { ExecutorStorage } from "../executor/types";
import {
  OFFICE_FAILED,
  OFFICE_OUT_OF_MEMORY,
  OFFICE_TIMEOUT,
} from "../pdf-office-export/engine";
import { COMPRESSION_STOPPED } from "../compression/engine";
import { PDFA_STOPPED } from "../pdf-archive/engine";
import { nativePdfArchiveDeps } from "../pdf-archive/native";
import { createProcessorRegistry } from "../processor";
import { SIGNING_STOPPED } from "../request-signatures/engine";
import { createLocalDevQueue } from "../queue/local-dev";
import { DevWorkerStore } from "../store";
import {
  TABLES_FAILED,
  TABLES_OUT_OF_MEMORY,
  TABLES_TIMEOUT,
} from "../table-extract/engine";
import { longestStallDuring } from "./capability";
import {
  isolatedCompressionDeps,
  isolatedGhostscriptSeams,
  isolatedOcrSeams,
  isolatedPdfOfficeExportDeps,
  isolatedSignatureRequestDeps,
  isolatedTableExtractDeps,
  type IsolationSeams,
} from "./deps";

const ENTRY = path.resolve(__dirname, "../../../tests/isolate/bad.child.ts");
const ROOT = mkdtempSync(path.join(tmpdir(), "isolation-chain-"));
let PDF: Uint8Array;
beforeAll(async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  PDF = await doc.save();
});
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

/** A real PDF that carries what the stand-in engine is to do. */
function pdfThat(what: string): Uint8Array {
  const tail = new TextEncoder().encode(`\n%JOB:${what}`);
  const out = new Uint8Array(PDF.length + tail.length);
  out.set(PDF);
  out.set(tail, PDF.length);
  return out;
}

function job(jobId: string, tool: string): Job {
  const now = Date.now();
  return {
    jobId,
    tool,
    capability: "secure-worker",
    status: "queued",
    progress: 0,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 60 * 60_000).toISOString(),
    retention: DEFAULT_RETENTION,
  };
}

const TOOLS = [
  ["pdf-to-word", OFFICE_TIMEOUT.message, OFFICE_OUT_OF_MEMORY.message],
  ["pdf-to-excel", OFFICE_TIMEOUT.message, OFFICE_OUT_OF_MEMORY.message],
  ["pdf-to-powerpoint", OFFICE_TIMEOUT.message, OFFICE_OUT_OF_MEMORY.message],
  ["extract-tables", TABLES_TIMEOUT.message, TABLES_OUT_OF_MEMORY.message],
] as const;

/** The tools that read a PDF to change it, on their first read. */
const EDITORS = [
  ["compress-pdf", COMPRESSION_STOPPED],
  ["request-signatures", SIGNING_STOPPED],
  ["pdf-to-pdfa", PDFA_STOPPED],
] as const;

const OPTIONS: Record<string, Record<string, unknown>> = {
  "compress-pdf": { profile: "lossless" },
  "request-signatures": {
    signers: [{ name: "A", email: "a@example.com" }],
    fields: [
      { signer: 0, type: "date", page: 1, x: 0, y: 0, width: 0.2, height: 0.1 },
    ],
  },
};

/** PDF to PDF/A with its reads in a child, on a host without Ghostscript. */
function pdfArchive(env: Record<string, string>, seams: IsolationSeams) {
  return nativePdfArchiveDeps(env, {
    ...isolatedGhostscriptSeams(env, seams),
    resolveOnPath: () => true,
    fileExists: () => true,
    exec: () => Promise.reject(new Error("never reached")),
  });
}

/** Drain `first` then `second` through one daemon, and report what was seen. */
async function drain(first: [string, string], second: [string, string]) {
  const store = new DevWorkerStore(() => Date.now());
  const queue = createLocalDevQueue({ store, now: () => Date.now() });
  const files = new Map<string, Uint8Array>();
  for (const [i, [tool, what]] of [first, second].entries()) {
    const file = `f_isolation000${i}`;
    files.set(file, pdfThat(what));
    const submitted = await queue.submit({
      job: job(`job_isolation0${i}`, tool),
      inputs: [file],
      options: OPTIONS[tool] ?? {},
    });
    expect(submitted.ok).toBe(true);
  }
  const storage: ExecutorStorage = {
    async readInput(fileId) {
      const bytes = files.get(fileId);
      return bytes
        ? {
            fileId,
            filename: "in.pdf",
            contentType: "application/pdf",
            bytes,
          }
        : null;
    },
    async writeArtifact(input) {
      return {
        artifactId: "art_isolation01",
        filename: input.filename,
        contentType: input.contentType,
        bytes: input.bytes.byteLength,
        url: "/api/artifacts/local/art_isolation01",
        expiresAt: new Date(0).toISOString(),
      };
    },
    async deleteInput() {},
    async deleteArtifact() {},
  };
  const env = { PDFXYZ_PDF_TEXT_TMPDIR: ROOT };
  // Time for the heap to be spent, so its case can only end as memory.
  const wallMs = first[1] === "spin" ? 1_500 : 40_000;
  const seams = { entry: ENTRY, wallMs, heapMb: 128 };
  let beats = 0;
  const outcomes: (string | undefined)[] = [];
  const daemon = createWorkerDaemon({
    executor: createWorkerExecutor({
      queue,
      storage,
      registry: createProcessorRegistry({
        pdfOfficeExport: isolatedPdfOfficeExportDeps(env, seams),
        tableExtract: isolatedTableExtractDeps(env, seams),
        compression: isolatedCompressionDeps(env, seams),
        requestSignatures: isolatedSignatureRequestDeps(env, seams),
        pdfArchive: pdfArchive(env, seams),
      }),
      leaseMs: 30_000,
    }),
    heartbeat: () => {
      beats += 1;
    },
    busyBeatMs: 50,
    log: (event) => {
      if (event.event === "tick") outcomes.push(event.outcome);
    },
  });
  const stall = await longestStallDuring(() => daemon.run({ mode: "drain" }));
  const status = await queue.status("job_isolation00");
  if (!status.ok) throw new Error("the first job is gone");
  return { outcomes, beats, stall, error: status.value.error };
}

describe("a file the engine never finishes with", () => {
  for (const [tool, timeout, memory] of [
    ...TOOLS,
    ...EDITORS.map(
      ([name, said]) => [name, said.timeout, said.out_of_memory] as const,
    ),
  ])
    it.each([
      ["spin", timeout],
      ["heap", memory],
    ])(
      `${tool}: %s ends its own job and nothing else`,
      async (what, message) => {
        const seen = await drain([tool, what], ["pdf-to-excel", "sheet"]);
        // Failed at the first attempt, not requeued; then the next job, and
        // then the queue is empty.
        expect(seen.outcomes).toEqual(["failed", "completed", "idle"]);
        expect(seen.error).toMatchObject({
          code: "unprocessable_entity",
          message,
          retryable: false,
        });
        expect(seen.stall).toBeLessThan(1_000);
        // Between ticks alone it would beat four times: at the start and
        // before each of the three.
        expect(seen.beats).toBeGreaterThan(8);
        expect(readdirSync(ROOT)).toEqual([]);
      },
      60_000,
    );

  it("a crash is retried, in the words it always had", async () => {
    const seen = await drain(
      ["pdf-to-word", "exit"],
      ["pdf-to-excel", "sheet"],
    );
    expect(seen.outcomes.slice(0, 2)).toEqual(["requeued", "completed"]);
  }, 60_000);

  it("a temp folder that cannot be written is the tools' own retryable failure", async () => {
    // A throw here passes the processor and leaves the job claimed until its
    // lease ends; the visitor then reads the queue's words, not the tool's.
    const env = { PDFXYZ_PDF_TEXT_TMPDIR: path.join(ROOT, "not", "there") };
    const registry = createProcessorRegistry({
      pdfOfficeExport: isolatedPdfOfficeExportDeps(env, { entry: ENTRY }),
      tableExtract: isolatedTableExtractDeps(env, { entry: ENTRY }),
    });
    for (const [tool] of TOOLS) {
      const result = await registry.resolve(tool)!.process({
        tool,
        options: {},
        inputs: [
          {
            fileId: "f_nofolder0001",
            filename: "in.pdf",
            contentType: "application/pdf",
            bytes: PDF,
          },
        ],
      });
      expect(result).toMatchObject({
        ok: false,
        error: {
          message: (tool === "extract-tables" ? TABLES_FAILED : OFFICE_FAILED)
            .message,
          retryable: true,
        },
      });
    }
    // OCR has succeeded by the time its page count is asked.
    expect(await isolatedOcrSeams(env).countPages(PDF)).toBeNull();
  }, 60_000);

  it("the two sentences are two: memory is not time", () => {
    for (const [timeout, memory] of [
      ...TOOLS.map(([, ...both]) => both),
      ...EDITORS.map(([, said]) => [said.timeout, said.out_of_memory]),
    ]) {
      expect(timeout).toMatch(/took too long/);
      expect(memory).toMatch(/more memory/);
      expect(memory).not.toMatch(/\btime\b|\blong\b/);
      expect(timeout).not.toMatch(/memory/);
    }
  });
});
