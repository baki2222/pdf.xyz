// @vitest-environment node
/**
 * Audit wave 2 pdf-to-powerpoint#2: a long PDF that runs out of time.
 *
 * The engine already answers a scan past its deadline with a final "split
 * it" message (engine.ts, `PageScanTimeoutError`). What the page did not do
 * is tell anyone BEFORE they wait: it named no time limit and no way round
 * it. The page now states the limit, and that figure is read from
 * `PAGE_SCAN_DEADLINE_MS`, never typed.
 *
 * A constant has no relationships to constrain (house rule 3), so the
 * figure is held to the deadline the worker actually applies, through the
 * same composition the daemon uses: `pdfOfficeExportDeps(env)` → `limits.
 * scanTimeoutMs` → `scanOptions` deadline. If someone changes the default in
 * `pdf-text/native-config.ts`, or the factory stops passing it, this goes red
 * rather than the page quietly naming a time the worker does not keep.
 */
import { describe, expect, it } from "vitest";
import { pdfOfficeExportDeps } from "./native";
import { resolveNativePdfTextConfig } from "@/lib/workers/pdf-text/native-config";
import { PAGE_SCAN_DEADLINE_MS } from "./scan-deadline";
import content from "@/lib/tools/content/pdf-to-powerpoint";

describe("PDF to PowerPoint states the real time limit, and what to do past it", () => {
  it("the stated deadline is the one the worker's factory applies", () => {
    // No PDFXYZ_PDF_TEXT_TIMEOUT_MS: the production env sets none (a grep of
    // the repo outside tests finds only native-config.ts reading it).
    expect(resolveNativePdfTextConfig({}).timeoutMs).toBe(
      PAGE_SCAN_DEADLINE_MS,
    );
    const deps = pdfOfficeExportDeps({}, { pdfjsAvailable: () => true });
    expect(deps.limits?.scanTimeoutMs).toBe(PAGE_SCAN_DEADLINE_MS);
    // positive control: an override reaches the same field, so the equality
    // above is a reading of that field and not a coincidence of defaults
    const overridden = pdfOfficeExportDeps(
      { PDFXYZ_PDF_TEXT_TIMEOUT_MS: "7000" },
      { pdfjsAvailable: () => true },
    );
    expect(overridden.limits?.scanTimeoutMs).toBe(7000);
  });

  it("one FAQ answer names the limit in minutes, read from the constant, and says to split the PDF", () => {
    const minutes = PAGE_SCAN_DEADLINE_MS / 60_000;
    expect(Number.isInteger(minutes)).toBe(true);
    const limit = `at most ${minutes} minute${minutes === 1 ? "" : "s"} reading a PDF's pages`;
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
