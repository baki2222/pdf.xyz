// @vitest-environment jsdom
/**
 * AI Data Extraction's result offers a CSV of the extracted fields (audit
 * ai-extract#3), built in the browser from the package — the headline use,
 * keying invoices into accounts payable, means a spreadsheet, and until
 * 2026-11-07 the FAQ said outright there was no CSV.
 *
 * The package is made by the REAL engine; the download is caught at
 * `URL.createObjectURL`, and the Blob read back, so the test checks the bytes
 * a reader saves, not a string the component merely computed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ExtractedPdfText } from "@/lib/pdf/text";
import { extractionOutputName } from "@/lib/jobs/ai-extract";
import { MAX_DISPLAY_FILENAME_LENGTH } from "@/lib/jobs/filenames";
import { runAiExtract } from "@/lib/workers/ai-extract/engine";
import { CSV_BOM } from "@/lib/workers/ooxml/csv";
import { AiExtractResultBody } from "./ai-extract-worker-panel";

const ZIP = extractionOutputName("invoice.pdf");

// 4000 ms: the button sits behind a lazy chunk (ai-result-views) and a
// JSZip read; the slowest CI run of this file's first test, package
// building included, was 387 ms (run 44331878323, ci-durations.tsv, 12
// passing runs of 11-18), so > 10x; and it stays under the 5 s test
// timeout, so a missing button fails with the role message.
const CSV_WAIT = { timeout: 4_000 };

async function realPackage(reply: unknown): Promise<Uint8Array> {
  const text = "Invoice INV-7, total 120.50.";
  const extracted: ExtractedPdfText = {
    pageCount: 1,
    pages: [],
    text,
    characterCount: text.length,
    hasText: true,
  };
  const run = await runAiExtract(
    new Uint8Array([1, 2, 3]),
    {
      mode: "schema",
      schema: [
        { name: "invoice_number", type: "string" },
        { name: "total", type: "number" },
      ],
    },
    {
      extract: async () => extracted,
      provider: {
        id: "anthropic",
        model: "claude-sonnet-5",
        async complete() {
          return {
            ok: true,
            text: JSON.stringify(reply),
            model: "claude-sonnet-5",
            usage: { inputTokens: 10, outputTokens: 10 },
          };
        },
      },
    },
  );
  if (!run.ok) throw new Error(`engine refused the fixture: ${run.kind}`);
  return run.output;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AI Data Extraction result — Download CSV", () => {
  it("saves the fields as a one-row CSV named after the ZIP", async () => {
    const blobs: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      blobs.push(blob as Blob);
      return "blob:test";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });

    render(
      <AiExtractResultBody
        output={await realPackage({ invoice_number: "INV-7", total: 120.5 })}
        filename={ZIP}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Download CSV" }, CSV_WAIT),
    );
    await waitFor(() => expect(blobs).toHaveLength(1));
    expect(names).toEqual(["invoice-extraction.csv"]);
    const bytes = new Uint8Array(await blobs[0]!.arrayBuffer());
    expect(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)).toBe(
      `${CSV_BOM}invoice_number,total\r\nINV-7,120.5`,
    );
    // Positive control: the ZIP is still offered beside it.
    expect(
      screen.getByRole("button", { name: `Download ${ZIP}` }),
    ).toBeTruthy();
  });

  it("a 128-character name never lands in a label that cannot wrap", async () => {
    // buttonVariants is whitespace-nowrap: a filename inside the CSV button
    // spills out of a phone-width card. The ZIP button (DownloadCta) wraps.
    const longZip = extractionOutputName(
      `${"Quarterly-financial-report-2026-final-".repeat(4)}.pdf`,
    );
    expect(longZip.length).toBe(MAX_DISPLAY_FILENAME_LENGTH);
    const stem = longZip.replace(/-extraction\.zip$/, "");
    const { container } = render(
      <AiExtractResultBody
        output={await realPackage({ invoice_number: "INV-7", total: 120.5 })}
        filename={longZip}
      />,
    );
    await screen.findByRole("button", { name: "Download CSV" }, CSV_WAIT);
    const nowrap = [...container.querySelectorAll<HTMLElement>("*")].filter(
      (el) => /(^|\s)whitespace-nowrap(\s|$)/.test(el.className),
    );
    // Health check: the scan sees the CSV button it is meant to judge.
    expect(nowrap.length).toBeGreaterThanOrEqual(1);
    for (const el of nowrap) expect(el.textContent).not.toContain(stem);
    // Positive control: the name IS on the page, on the button that wraps.
    expect(
      screen.getByRole("button", { name: `Download ${longZip}` }).className,
    ).not.toMatch(/whitespace-nowrap/);
  });

  /**
   * Nothing is drawn when the package cannot be read, so there is nothing to
   * wait for. A package that CAN be read stands beside it instead: its read
   * starts second and is the longer one, and once its button is on the page
   * the broken one has had its turn. Until 2026-12-24 the test read the same
   * bytes again and took the order of the two reads as proof that the body
   * was done; its control failed once in CI, with nothing drawn yet.
   */
  it("bytes with no extraction.json offer the ZIP only, beside a package that reads", async () => {
    const broken = new Uint8Array([9, 9, 9]);
    const whole = await realPackage({ invoice_number: "INV-7", total: 120.5 });
    render(
      <>
        <section aria-label="broken">
          <AiExtractResultBody output={broken} filename={ZIP} />
        </section>
        <section aria-label="whole">
          <AiExtractResultBody output={whole} filename={ZIP} />
        </section>
      </>,
    );
    const at = (name: string) => within(screen.getByRole("region", { name }));
    await at("whole").findByRole("button", { name: "Download CSV" }, CSV_WAIT);
    expect(
      at("broken").queryByRole("button", { name: /Download CSV/ }),
    ).toBeNull();
    at("broken").getByRole("button", { name: `Download ${ZIP}` });
    // Health: the read really finds nothing in these bytes.
    const { readExtraction } = await import("./ai-result-views");
    expect(await readExtraction(broken)).toBeNull();
  });
});
