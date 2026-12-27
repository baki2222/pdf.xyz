// @vitest-environment jsdom
// @native-canvas
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  screen,
  within,
} from "@testing-library/react";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { COMPARE_VERDICTS, type CompareVerdict } from "@/lib/pdf/compare-pdf";
import { MAX_DIFF_CELLS } from "@/lib/pdf/compare/diff";
import { extractPdfText, type ExtractedPdfText } from "@/lib/pdf/text";
import { getToolBySlug } from "@/lib/tools";
import { withAppRouter } from "@/tests/app-router";
import {
  ComparePdfEditor,
  ComparePdfRunner,
  OCR_TOOL_HREF,
  type CompareItem,
} from "./compare-pdf-runner";

/**
 * What a person using Compare PDF is TOLD — the rendered result panel — for
 * real PDF bytes read by the extraction code that ships. The engine can be
 * right about a scanned file (`hasComparableText: false`) while the page says
 * "Differences found" under a green check, which is what shipped: the old unit
 * test asserted the engine's fields and never the title.
 *
 * pdfjs's browser build needs DOMMatrix, which jsdom lacks; its legacy build is
 * the same parser with the polyfills, so it is passed in as the reader and
 * `extractPdfText` itself — the part that decides `hasText` — is unchanged.
 */
const legacyReader = () => import("pdfjs-dist/legacy/build/pdf.mjs");
const extract = (bytes: Uint8Array) => extractPdfText(bytes, legacyReader);

afterEach(() => {
  cleanup();
  resetAnnouncer();
});

async function textPdf(lines: string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 600]);
  lines.forEach((line, i) =>
    page.drawText(line, { x: 30, y: 560 - i * 18, size: 11, font }),
  );
  return doc.save();
}

/** An image-only page: ink, and not one character of selectable text. */
async function scanPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 600]);
  page.drawRectangle({
    x: 40,
    y: 200,
    width: 300,
    height: 300,
    color: rgb(0.2, 0.2, 0.2),
  });
  return doc.save();
}

let nextId = 0;
function item(name: string, bytes: Uint8Array): CompareItem {
  return {
    id: `t-${nextId++}`,
    name,
    size: bytes.byteLength,
    bytes,
    pageCount: 1,
  };
}

function mount(
  left: CompareItem,
  right: CompareItem,
  reader: (bytes: Uint8Array) => Promise<ExtractedPdfText> = extract,
) {
  render(
    <ComparePdfEditor
      items={[left, right]}
      loading={0}
      rejections={[]}
      onFiles={() => {}}
      onRemove={() => {}}
      onClearRejections={() => {}}
      onClear={() => {}}
      extract={reader}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /compare pdfs/i }));
}

const CLAUSES = ["Clause 1 the parties agree", "Clause 2 payment is due"];

/** One real input pair per verdict; the Record type makes it exhaustive. */
const PAIRS: Record<CompareVerdict, () => Promise<[CompareItem, CompareItem]>> =
  {
    identical: async () => [
      item("v1.pdf", await textPdf(CLAUSES)),
      item("v2.pdf", await textPdf(CLAUSES)),
    ],
    different: async () => [
      item("v1.pdf", await textPdf(CLAUSES)),
      item("v2.pdf", await textPdf([...CLAUSES, "Clause 3 added later"])),
    ],
    "no-text": async () => [
      item("scan-a.pdf", await scanPdf()),
      item("scan-b.pdf", await scanPdf()),
    ],
    "left-no-text": async () => [
      item("signed-scan.pdf", await scanPdf()),
      item("contract.pdf", await textPdf(CLAUSES)),
    ],
    "right-no-text": async () => [
      item("contract.pdf", await textPdf(CLAUSES)),
      item("signed-scan.pdf", await scanPdf()),
    ],
  };

const COMPARED = new Set<CompareVerdict>(["identical", "different"]);

/**
 * The report a reader downloads, read from the Blob the download button
 * hands the browser. Since 2026-11-14 the full report is no longer printed on
 * screen (the changes view is), so a test about the report reads the file.
 */
async function downloadedReport(panel: HTMLElement): Promise<string> {
  const urls = URL as unknown as {
    createObjectURL?: (blob: Blob) => string;
    revokeObjectURL?: (url: string) => void;
  };
  const original = urls.createObjectURL;
  urls.revokeObjectURL ??= () => {};
  let blob: Blob | undefined;
  urls.createObjectURL = (b: Blob) => {
    blob = b;
    return "blob:compare-report";
  };
  try {
    fireEvent.click(
      within(panel).getByRole("button", {
        name: /download comparison report/i,
      }),
    );
  } finally {
    urls.createObjectURL = original;
  }
  expect(blob, "the download button handed over no file").toBeDefined();
  return blob!.text();
}

function metric(label: string): string {
  const tile = screen.getByText(label).parentElement!;
  return tile.querySelectorAll("p")[1]!.textContent ?? "";
}

describe("Compare PDF runner — what the user is told", () => {
  it("health: there is one real input pair for every verdict the engine declares", () => {
    expect(Object.keys(PAIRS).sort()).toEqual([...COMPARE_VERDICTS].sort());
    // Both halves of the split below are populated, so neither loop is vacuous.
    expect(COMPARE_VERDICTS.filter((v) => COMPARED.has(v)).length).toBe(2);
    expect(COMPARE_VERDICTS.filter((v) => !COMPARED.has(v)).length).toBe(3);
  });

  it.each(COMPARE_VERDICTS.filter((v) => !COMPARED.has(v)))(
    "%s: a warn panel that says text is missing, points to OCR, and never says 'Differences found'",
    async (verdict) => {
      const [left, right] = await PAIRS[verdict]();
      mount(left, right);

      const panel = await screen.findByRole(
        "group",
        { name: /no text to compare|has no selectable text/i },
        { timeout: 5_000 },
      );
      // "neutral" until the merge with L06, which gave ResultPanel a `warn`
      // tone for exactly this outcome and holds every no-text branch to it
      // (no-text-note.test.tsx). Still never the green "ok".
      expect(panel).toHaveAttribute("data-tone", "warn");
      expect(within(panel).queryByText(/differences found/i)).toBeNull();
      expect(within(panel).queryByText(/selectable text matches/i)).toBeNull();

      // The one-sided verdicts name the file that needs OCR, in the title.
      if (verdict !== "no-text") {
        expect(
          within(panel).getByRole("heading", {
            name: "signed-scan.pdf has no selectable text",
          }),
        ).toBeInTheDocument();
      }

      // The link goes to a tool the catalog actually has.
      const link = within(panel).getByRole("link", { name: /ocr pdf/i });
      expect(link).toHaveAttribute("href", OCR_TOOL_HREF);
      const slug = OCR_TOOL_HREF.replace(/^\/tools\//, "");
      expect(getToolBySlug(slug)?.slug).toBe(slug);

      // No count is shown for a comparison that did not happen, and the report
      // on screen is not a diff of the other file's text.
      expect(metric("Changed lines")).toBe("Not compared");
      expect(panel.textContent).not.toMatch(/\+ Clause/);
      expect(panel.textContent).toContain("Changed lines: not compared");
    },
  );

  it.each(COMPARE_VERDICTS.filter((v) => COMPARED.has(v)))(
    "control — %s: both files have text, so the panel is a success with a count",
    async (verdict) => {
      const [left, right] = await PAIRS[verdict]();
      mount(left, right);

      const title =
        verdict === "identical"
          ? /selectable text matches/i
          : /differences found/i;
      const panel = await screen.findByRole(
        "group",
        { name: title },
        { timeout: 5_000 },
      );
      expect(panel).toHaveAttribute("data-tone", "ok");
      expect(metric("Changed lines")).toBe(verdict === "identical" ? "0" : "1");
      if (verdict === "different") {
        // INVERTED 2026-11-14 (audit compare-pdf#4), history kept: this read
        // `panel.textContent` for "+ Clause 3 added later", the report as it
        // was printed on screen. The screen shows the changes view now — the
        // added line in a row marked for screen readers as "Added:" — and
        // the "+ " line lives in the downloaded report, so both are read.
        const added = panel.querySelector('tr[data-kind="added"]');
        // CHANGED 2026-12-28 (history kept): "Added: " was text in the row,
        // which a copy of the line had too. It is said from an attribute now.
        expect(added?.textContent).toBe("+Clause 3 added later");
        expect(
          added?.querySelector("[data-said]")?.getAttribute("data-said"),
        ).toBe("Added: ");
        expect(await downloadedReport(panel)).toMatch(
          /^\+ Clause 3 added later$/m,
        );
      }
    },
  );
});

describe("Compare PDF runner — size delta", () => {
  /**
   * The signed byte count the report prints on its `Bytes:` line. Read from
   * `panel.textContent` until 2026-11-14, when the report left the screen;
   * from the downloaded report since.
   */
  async function reportDelta(panel: HTMLElement): Promise<number> {
    const match = /Bytes: \d+ vs \d+ \(([+-]?\d+)\)/.exec(
      await downloadedReport(panel),
    );
    expect(match).not.toBeNull();
    return Number(match![1]);
  }

  it("a second file that is SMALLER shows a minus sign, agreeing with the report", async () => {
    const big = await textPdf([...CLAUSES, ...Array(30).fill("padding line")]);
    const small = await textPdf(CLAUSES);
    expect(small.byteLength).toBeLessThan(big.byteLength);
    mount(item("big.pdf", big), item("small.pdf", small));

    const panel = await screen.findByRole(
      "group",
      { name: /differences found/i },
      { timeout: 5_000 },
    );
    expect(await reportDelta(panel)).toBeLessThan(0);
    expect(metric("Size delta")).toMatch(/^\u2212\d/);
  });

  it("control: a second file that is LARGER shows a plus sign", async () => {
    const small = await textPdf(CLAUSES);
    const big = await textPdf([...CLAUSES, ...Array(30).fill("padding line")]);
    mount(item("small.pdf", small), item("big.pdf", big));

    const panel = await screen.findByRole(
      "group",
      { name: /differences found/i },
      { timeout: 5_000 },
    );
    expect(await reportDelta(panel)).toBeGreaterThan(0);
    expect(metric("Size delta")).toMatch(/^\+\d/);
  });
});

describe("Compare PDF runner — documents too large to diff", () => {
  function synthetic(tag: string, lines: number): ExtractedPdfText {
    const text = Array.from({ length: lines }, (_, i) => `${tag} ${i}`).join(
      "\n",
    );
    return {
      pageCount: 1,
      pages: [{ pageNumber: 1, text, characterCount: text.length }],
      text,
      characterCount: text.length,
      hasText: true,
    };
  }

  it("two unrelated documents over the bound show a readable error, not a crash or a result", async () => {
    // Just over the bound, derived from it. A dummy byte identifies each side.
    const over = Math.floor(Math.sqrt(MAX_DIFF_CELLS)) + 1;
    const reader = async (bytes: Uint8Array) =>
      synthetic(bytes[0] === 1 ? "left" : "right", over);
    mount(
      item("a.pdf", new Uint8Array([1])),
      item("b.pdf", new Uint8Array([2])),
      reader,
    );

    const alert = await screen.findByRole("alert", {}, { timeout: 5_000 });
    expect(alert).toHaveTextContent(/too many places to compare/i);
    expect(screen.queryByRole("group")).toBeNull();
  });
});

/**
 * "Start over" leaves the result without leaving the page.
 *
 * WHAT SHIPPED: Compare's result panel reset with `window.location.reload()`.
 * It did clear the result — by throwing the page away: a full reload of the
 * document and its chunks, a second trip through any hand-off, and focus
 * dropped to the top of the page. Every other runner clears its own state.
 * Driven through the whole runner, as a user does: two PDFs into the drop
 * zone, Compare, Start over — and the runner must be back at its empty
 * state with both slots free, on the same page.
 */
describe("Compare PDF runner — Start over", () => {
  it("returns to two empty slots without reloading the page", async () => {
    const left = await textPdf(CLAUSES);
    const right = await textPdf([...CLAUSES, "Clause 3 added later"]);
    const before = window.location.href;

    render(withAppRouter(<ComparePdfRunner extract={extract} />));
    const input =
      document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, {
      target: {
        files: [
          new File([left as BlobPart], "v1.pdf", { type: "application/pdf" }),
          new File([right as BlobPart], "v2.pdf", { type: "application/pdf" }),
        ],
      },
    });
    await screen.findByText("2/2 selected", undefined, { timeout: 5_000 });
    fireEvent.click(screen.getByRole("button", { name: /compare pdfs/i }));
    await screen.findByRole(
      "group",
      { name: /differences found/i },
      { timeout: 5_000 },
    );

    fireEvent.click(screen.getByRole("button", { name: /start over/i }));

    expect(
      screen.queryByRole("group", { name: /differences found/i }),
    ).toBeNull();
    expect(screen.getByText("0/2 selected")).toBeInTheDocument();
    expect(screen.getByText("PDF 1")).toBeInTheDocument();
    expect(screen.getByText("PDF 2")).toBeInTheDocument();
    expect(window.location.href).toBe(before);
  });
});

/**
 * Audit #25 (2026-11-06): `addFiles` counted free slots from the `items.length`
 * it closed over. A second pick that landed while the first pair was still
 * loading saw 0 items, was granted a slot, and `.slice(0, 2)` then dropped
 * whichever file finished last — measured: cards [a.pdf, c.pdf], b.pdf gone
 * and no "skipped" note. The pair, and which one is the baseline, came down
 * to load timing.
 */
describe("Compare PDF runner — a third file added while two are loading", () => {
  it("is refused with the exactly-two note, and the first pick keeps both slots in order", async () => {
    const pdf = await textPdf(CLAUSES);
    const file = (name: string) =>
      new File([pdf as BlobPart], name, { type: "application/pdf" });
    render(withAppRouter(<ComparePdfRunner extract={extract} />));
    const input =
      document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, {
      target: { files: [file("a.pdf"), file("b.pdf")] },
    });
    // Health: the second pick really lands while the first is loading.
    expect(screen.getByText(/loading 2/)).toBeInTheDocument();
    fireEvent.change(input, { target: { files: [file("c.pdf")] } });

    await screen.findByText("2/2 selected", undefined, { timeout: 5_000 });
    const cards = screen
      .getAllByRole("button", { name: /^Remove / })
      .map((b) => b.textContent);
    expect(cards).toEqual(["Remove a.pdf", "Remove b.pdf"]);
    expect(screen.getByText(/c\.pdf/)).toBeInTheDocument();
    expect(screen.getByText(/uses exactly two PDF files/i)).toBeInTheDocument();
  });

  it("a Swap control puts the other file first, so the baseline is the person's choice", async () => {
    const pdf = await textPdf(CLAUSES);
    const file = (name: string) =>
      new File([pdf as BlobPart], name, { type: "application/pdf" });
    render(withAppRouter(<ComparePdfRunner extract={extract} />));
    const input =
      document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, {
      target: { files: [file("final.pdf"), file("draft.pdf")] },
    });
    await screen.findByText("2/2 selected", undefined, { timeout: 5_000 });
    const order = () =>
      screen
        .getAllByRole("button", { name: /^Remove / })
        .map((b) => b.textContent);
    expect(order()).toEqual(["Remove final.pdf", "Remove draft.pdf"]);
    fireEvent.click(
      screen.getByRole("button", { name: /swap pdf 1 and pdf 2/i }),
    );
    expect(order()).toEqual(["Remove draft.pdf", "Remove final.pdf"]);
  });
});

/**
 * The comparison and its changes view are ONE lazy chunk (audit
 * compare-pdf#4, 2026-11-14). The press must ask for it in the same
 * Promise.all as the two extractions: an `await import()` after them adds a
 * round trip to every run, and the chained form is what a quick edit
 * produces (`lazy-chunk-waterfalls`, 2026-11-08).
 */
describe("Compare PDF runner — the comparison chunk", () => {
  it("is requested by the press before either extraction resolves", async () => {
    const left = await textPdf(CLAUSES);
    const right = await textPdf([...CLAUSES, "Clause 3 added later"]);
    const log: string[] = [];
    const held: (() => void)[] = [];
    const reader = (bytes: Uint8Array) => {
      log.push("extract");
      return new Promise<ExtractedPdfText>((resolve) =>
        held.push(() => resolve(extract(bytes))),
      );
    };
    const loader = () => {
      log.push("load");
      return import("./compare/compare-result");
    };
    render(
      <ComparePdfEditor
        items={[item("v1.pdf", left), item("v2.pdf", right)]}
        loading={0}
        rejections={[]}
        onFiles={() => {}}
        onRemove={() => {}}
        onClearRejections={() => {}}
        onClear={() => {}}
        extract={reader}
        loadResult={loader}
      />,
    );
    // Two files are in, so the chunk was already asked for on arrival.
    expect(log).toEqual(["load"]);
    log.length = 0;

    fireEvent.click(screen.getByRole("button", { name: /compare pdfs/i }));
    await Promise.resolve();
    // Both extractions are still held, and the press has asked for the chunk.
    expect(held).toHaveLength(2);
    expect([...log].sort()).toEqual(["extract", "extract", "load"]);

    for (const release of held) release();
    await screen.findByRole(
      "group",
      { name: /differences found/i },
      { timeout: 5_000 },
    );
  });

  it("an option re-compares the texts already read, with no second extraction", async () => {
    const left = await textPdf(CLAUSES);
    const right = await textPdf(CLAUSES.map((c) => c.toUpperCase()));
    let reads = 0;
    const counting = (bytes: Uint8Array) => {
      reads += 1;
      return extract(bytes);
    };
    mount(item("v1.pdf", left), item("v2.pdf", right), counting);
    await screen.findByRole(
      "group",
      { name: /differences found/i },
      { timeout: 5_000 },
    );
    expect(reads).toBe(2);

    fireEvent.click(screen.getByRole("checkbox", { name: "Ignore case" }));
    const panel = await screen.findByRole("group", {
      name: /selectable text matches/i,
    });
    expect(reads).toBe(2);
    expect(panel.textContent).toContain("ignoring case");
    expect(await downloadedReport(panel)).toMatch(/^Options: ignore case$/m);
  });
});

/**
 * The HTML redline (S4, 2026-11-15): a second download beside the .txt,
 * built in its own chunk from the result ON SCREEN. Read from the Blob the
 * button hands the browser, never from the function that builds it, so a
 * button that downloads the wrong result (the run's, not the adjusted one)
 * is caught here.
 */
async function downloadedRedline(
  panel: HTMLElement,
): Promise<{ name: string; type: string; text: string }> {
  const urls = URL as unknown as {
    createObjectURL?: (blob: Blob) => string;
    revokeObjectURL?: (url: string) => void;
  };
  const original = urls.createObjectURL;
  const click = HTMLAnchorElement.prototype.click;
  urls.revokeObjectURL ??= () => {};
  let blob: Blob | undefined;
  let name = "";
  urls.createObjectURL = (b: Blob) => {
    blob = b;
    return "blob:compare-redline";
  };
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    name = this.download;
  };
  try {
    fireEvent.click(
      within(panel).getByRole("button", { name: "Download redline (HTML)" }),
    );
    await waitFor(() => expect(blob).toBeDefined(), { timeout: 5_000 });
  } finally {
    urls.createObjectURL = original;
    HTMLAnchorElement.prototype.click = click;
  }
  return { name, type: blob!.type, text: await blob!.text() };
}

describe("Compare PDF runner — the HTML redline", () => {
  it.each(COMPARE_VERDICTS)(
    "%s: the redline is offered, and its download is an HTML file named after both PDFs",
    async (verdict) => {
      const [left, right] = await PAIRS[verdict]();
      mount(left, right);
      const panel = await screen.findByRole(
        "group",
        {
          name: /differences found|selectable text matches|no text to compare|has no selectable text/i,
        },
        { timeout: 5_000 },
      );
      const got = await downloadedRedline(panel);
      const base = (n: string) => n.replace(/\.pdf$/, "");
      expect(got.name).toBe(
        `${base(left.name)}-vs-${base(right.name)}-comparison.html`,
      );
      expect(got.type).toBe("text/html;charset=utf-8");
      expect(got.text.startsWith("<!DOCTYPE html>")).toBe(true);
      // The .txt is still the report, and still its own button.
      expect(await downloadedReport(panel)).toMatch(/^PDF comparison: /);
    },
  );

  it("follows an option toggle exactly as the report does", async () => {
    const left = await textPdf(CLAUSES);
    const right = await textPdf(CLAUSES.map((c) => c.toUpperCase()));
    mount(item("v1.pdf", left), item("v2.pdf", right));
    const before = await screen.findByRole(
      "group",
      { name: /differences found/i },
      { timeout: 5_000 },
    );
    const first = new DOMParser().parseFromString(
      (await downloadedRedline(before)).text,
      "text/html",
    );
    expect(first.querySelectorAll("main section").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("checkbox", { name: "Ignore case" }));
    const panel = await screen.findByRole("group", {
      name: /selectable text matches/i,
    });
    const after = new DOMParser().parseFromString(
      (await downloadedRedline(panel)).text,
      "text/html",
    );
    expect(after.querySelectorAll("main section")).toHaveLength(0);
    const options = [...after.querySelectorAll("dt")].find(
      (dt) => dt.textContent === "Options",
    )?.nextElementSibling?.textContent;
    expect(options).toBe("ignore case");
    expect(after.querySelector("main > p")?.textContent).toBe(
      "No selectable-text differences found (ignoring case).",
    );
  });

  it("a failed chunk fetch says so, and the next press tries again", async () => {
    const left = await textPdf(CLAUSES);
    const right = await textPdf([...CLAUSES, "Clause 3 added later"]);
    const real = await import("./compare/compare-result");
    let fails = 1;
    let asked = 0;
    const loader = async () => ({
      ...real,
      loadCompareRedline: () => {
        asked += 1;
        if (fails > 0) {
          fails -= 1;
          return Promise.reject(new Error("Loading chunk 9999 failed."));
        }
        return real.loadCompareRedline();
      },
    });
    render(
      <ComparePdfEditor
        items={[item("v1.pdf", left), item("v2.pdf", right)]}
        loading={0}
        rejections={[]}
        onFiles={() => {}}
        onRemove={() => {}}
        onClearRejections={() => {}}
        onClear={() => {}}
        extract={extract}
        loadResult={loader}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /compare pdfs/i }));
    const panel = await screen.findByRole(
      "group",
      { name: /differences found/i },
      { timeout: 5_000 },
    );
    fireEvent.click(
      within(panel).getByRole("button", { name: "Download redline (HTML)" }),
    );
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toMatch(/redline/i);
    const got = await downloadedRedline(panel);
    expect(got.text.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(asked).toBeGreaterThanOrEqual(2);
    expect(within(panel).queryByRole("alert")).toBeNull();
  });
});
