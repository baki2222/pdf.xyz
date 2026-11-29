// @vitest-environment node
/**
 * Audit wave 2 pdf-to-powerpoint#2: a long PDF that runs out of time.
 *
 * The engine already answers a scan past its deadline with a final "split
 * it" message (engine.ts, `PageScanTimeoutError`). What the page did not do
 * is tell anyone BEFORE they wait: it named no time limit and no way round
 * it. The page now states the limit, and that figure is read from
 * `PDF_READING_LIMIT_MS`, never typed.
 *
 * A constant has no relationships to constrain (house rule 3), so the
 * figure is held to the deadlines the worker actually applies, through the
 * same composition the daemon uses: `pdfOfficeExportDeps(env)` → the
 * extractor's pdftotext timeout and `limits.scanTimeoutMs`.
 *
 * HISTORY (review of 2026-11-29, finding 4). The first version stated the
 * scan's 2 minutes alone and held it to `resolveNativePdfTextConfig({})`,
 * the EMPTY env, with "production sets no override" as a comment. Two
 * defects: pdftotext runs first under its own 2 minutes, so the worst case
 * was 4; and an override set in a deployment the repo cannot see would
 * have made the page wrong with every test here green. The page now states
 * the sum, and the factory CLAMPS both deadlines to the stated figures, so
 * the tests below drive a raised override and require the bound to hold.
 */
import { describe, expect, it } from "vitest";
import { pdfOfficeExportDeps } from "./native";
import { resolveNativePdfTextConfig } from "@/lib/workers/pdf-text/native-config";
import type { PdfTextExec, PdfTextSeams } from "@/lib/workers/pdf-text/native";
import {
  PAGE_SCAN_DEADLINE_MS,
  PDF_READING_LIMIT_MS,
  PDF_TEXT_DEADLINE_MS,
} from "./scan-deadline";
import content from "@/lib/tools/content/pdf-to-powerpoint";
import {
  PDF_TO_POWERPOINT_TOOL,
  runPdfOfficeExport,
  type PdfOfficeExportDeps,
} from "./engine";
import { PageScanUnreadableError } from "./page-scan";

const PDF = new TextEncoder().encode(
  "%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n",
);

/** Deps for a file pdftotext reads but the page reader cannot read ahead. */
function damagedDeps(): PdfOfficeExportDeps {
  return {
    extract: async () => ({
      pageCount: 1,
      pages: [],
      text: "",
      characterCount: 0,
      hasText: false,
    }),
    scanPages: async () => {
      throw new PageScanUnreadableError("pdf-lib cannot load the file");
    },
  };
}

/** The factory's deps with a recording pdftotext: the timeout it is given. */
async function deadlinesFor(env: Record<string, string | undefined>) {
  const timeouts: number[] = [];
  const exec: PdfTextExec = async (_command, _args, options) => {
    timeouts.push(options.timeout);
    return "x";
  };
  const seams: PdfTextSeams = {
    resolveOnPath: () => true,
    fileExists: () => true,
    exec,
    fs: {
      mkdtemp: async (prefix) => `${prefix}x`,
      writeFile: async () => {},
      rm: async () => {},
    },
  };
  const deps = pdfOfficeExportDeps(env, {
    ...seams,
    pdfjsAvailable: () => true,
  });
  // Health: the stand-in binary was found, so the extractor exists.
  expect(deps.extract).toBeDefined();
  await deps.extract!(PDF);
  expect(timeouts).toHaveLength(1);
  return { text: timeouts[0]!, scan: deps.limits?.scanTimeoutMs };
}

describe("PDF to PowerPoint states the real time limit, and what to do past it", () => {
  it("by default the worker's two deadlines are the stated ones", async () => {
    expect(resolveNativePdfTextConfig({}).timeoutMs).toBe(PDF_TEXT_DEADLINE_MS);
    expect(await deadlinesFor({})).toEqual({
      text: PDF_TEXT_DEADLINE_MS,
      scan: PAGE_SCAN_DEADLINE_MS,
    });
    expect(PDF_READING_LIMIT_MS).toBe(
      PDF_TEXT_DEADLINE_MS + PAGE_SCAN_DEADLINE_MS,
    );
  });

  it("a raised override cannot make the page's 'at most' false: both are clamped", async () => {
    const raised = String(10 * PDF_READING_LIMIT_MS);
    const got = await deadlinesFor({ PDFXYZ_PDF_TEXT_TIMEOUT_MS: raised });
    // Clamped to exactly the stated figures (these are configured
    // deadlines, not a measured time).
    expect(got).toEqual({
      text: PDF_TEXT_DEADLINE_MS,
      scan: PAGE_SCAN_DEADLINE_MS,
    });
  });

  it("POSITIVE CONTROL: a lowered override reaches both, so the readings above are of those fields", async () => {
    expect(await deadlinesFor({ PDFXYZ_PDF_TEXT_TIMEOUT_MS: "7000" })).toEqual({
      text: 7000,
      scan: 7000,
    });
  });

  /*
   * Verify of lane w5 (2026-11-29): the clamps above bound pdftotext and the
   * scan, but a damaged file's REBUILD (qpdf, `repairPdf`) ran between the
   * first scan and the rebuilt copy's scan under qpdf's own timeout, which
   * nothing clamped. A first scan that failed late, plus the rebuild, could
   * pass the stated "at most". The rebuild now runs inside the scan's
   * deadline: it is handed a signal that aborts when the deadline passes,
   * and a rebuild cut off that way is the timeout verdict, not "damaged".
   */
  // With and without the attempt's own signal: the daemon always passes
  // one, and the deps are then re-bound (`boundToAttempt`), the seam where
  // the deadline's signal could be dropped.
  it.each([
    ["without", undefined],
    ["with", new AbortController().signal],
  ])(
    "a damaged file's rebuild is cut off at the scan's deadline, and that is the timeout verdict (%s an attempt signal)",
    async (_label, attempt) => {
      const signals: (AbortSignal | undefined)[] = [];
      const run = await runPdfOfficeExport(
        PDF_TO_POWERPOINT_TOOL,
        PDF,
        {
          ...damagedDeps(),
          repairPdf: (_bytes, control) => {
            signals.push(control?.signal);
            const signal = control?.signal;
            // No signal means no bound: answer at once, so the defect is a
            // legible assertion rather than a hung test.
            // The attempt's signal alone is no bound either (it never aborts here).
            if (!signal || signal === attempt) return Promise.resolve(null);
            return new Promise((resolve) =>
              signal.addEventListener("abort", () => resolve(null), {
                once: true,
              }),
            );
          },
          limits: { scanTimeoutMs: 50 },
        },
        attempt,
      );
      expect(signals).toHaveLength(1);
      expect(signals[0]?.aborted).toBe(true);
      expect(run).toMatchObject({ ok: false, kind: "timeout" });
    },
  );

  it("a deadline already spent never starts the rebuild", async () => {
    let asked = 0;
    const run = await runPdfOfficeExport(PDF_TO_POWERPOINT_TOOL, PDF, {
      ...damagedDeps(),
      repairPdf: async () => {
        asked += 1;
        return null;
      },
      limits: { scanTimeoutMs: -1 },
    });
    expect(asked).toBe(0);
    expect(run).toMatchObject({ ok: false, kind: "timeout" });
  });

  it("POSITIVE CONTROL: with no deadline the same failed rebuild is the damaged refusal, so 'timeout' above comes from the deadline", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const run = await runPdfOfficeExport(PDF_TO_POWERPOINT_TOOL, PDF, {
      ...damagedDeps(),
      repairPdf: async (_bytes, control) => {
        signals.push(control?.signal);
        return null;
      },
    });
    expect(signals).toEqual([undefined]);
    expect(run).toMatchObject({ ok: false, kind: "unreadable" });
  });

  it("one FAQ answer names the limit in minutes, read from the constant, and says to split the PDF", () => {
    const minutes = PDF_READING_LIMIT_MS / 60_000;
    expect(Number.isInteger(minutes)).toBe(true);
    // Health: the sum, not the scan alone (the 2026-11-29 defect).
    expect(minutes).toBe(4);
    const limit = `at most ${minutes} minute${minutes === 1 ? "" : "s"} reading a PDF`;
    const answers = content.faqs
      .map((f) => f.a)
      .filter((a) => a.includes(limit));
    expect(answers).toHaveLength(1);
    // what to do past it, in the same answer
    expect(answers[0]).toMatch(
      /split it into smaller PDFs with Split PDF and convert each part/,
    );
  });
});
