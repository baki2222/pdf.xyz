// @vitest-environment jsdom
// @native-canvas
/**
 * Audit page-numbers#5, as a person reaches it: Selected pages under Pages,
 * font and color, and {pagecount} in the format, so "Page 3 of 12" can go on
 * chosen pages of a twelve-page file. Judged on the DOWNLOADED bytes, each
 * page's text read back with pdf.js.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PDFDocument } from "pdf-lib";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { PDFJS_DOCUMENT_DEFAULTS } from "@/lib/pdf/wasm-assets";
import { PageNumbersEditor } from "./page-numbers-runner";
import type { LoadedPdf } from "./use-single-pdf";

/** How long the run's download button may take to appear, in ms. */
const RESULT_WAIT_MS = 30_000;

const router = {
  back: () => {},
  forward: () => {},
  refresh: () => {},
  push: () => {},
  replace: () => {},
  prefetch: () => {},
  hmrRefresh: () => {},
};
function Router({ children }: { children: ReactNode }) {
  return (
    <AppRouterContext.Provider value={router as never}>
      {children}
    </AppRouterContext.Provider>
  );
}

let downloads: Blob[] = [];
let pending: Blob | null = null;
const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;
beforeEach(() => {
  downloads = [];
  URL.createObjectURL = (obj: Blob | MediaSource) => {
    if (obj instanceof Blob) pending = obj;
    return "blob:page-numbers-pages";
  };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {
    if (pending) downloads.push(pending);
    pending = null;
  });
});
afterEach(() => {
  cleanup();
  resetAnnouncer();
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
  vi.restoreAllMocks();
});

async function loaded(pages: number): Promise<LoadedPdf> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) doc.addPage([300, 400]);
  const bytes = await doc.save();
  return {
    file: new File([bytes.slice()], "report.pdf", { type: "application/pdf" }),
    bytes,
    pageCount: pages,
    rotations: Array.from({ length: pages }, () => 0 as const),
    digitalSignatures: 0,
  };
}

async function pageTexts(bytes: Uint8Array): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    ...PDFJS_DOCUMENT_DEFAULTS,
  });
  const doc = await task.promise;
  try {
    const out: string[] = [];
    for (let n = 1; n <= doc.numPages; n += 1) {
      const content = await (await doc.getPage(n)).getTextContent();
      out.push(
        content.items
          .map((i) => ("str" in i ? i.str : ""))
          .join("")
          .trim(),
      );
    }
    return out;
  } finally {
    await task.destroy();
  }
}

function openMore() {
  fireEvent.click(
    screen.getByRole("button", { name: /Pages, font and color/ }),
  );
}

describe("Add Page Numbers: Selected pages and {pagecount} (audit page-numbers#5)", () => {
  it(
    "numbers only the listed pages, each reading Page n of the file's count",
    { timeout: 60_000 },
    async () => {
      render(
        <Router>
          <PageNumbersEditor pdf={await loaded(12)} onReset={() => {}} />
        </Router>,
      );
      fireEvent.change(screen.getByLabelText(/^Custom format/), {
        target: { value: "Page {n} of {pagecount}" },
      });
      openMore();
      fireEvent.click(screen.getByRole("radio", { name: "Selected pages" }));
      fireEvent.change(screen.getByLabelText(/^Pages to number \(/), {
        target: { value: "3-10, 12" },
      });
      // The preview pill shows the first listed page, with the file's count.
      expect(screen.getByText("Page 3 of 12")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: /Add page numbers/ }));
      expect(
        await screen.findByText(
          /9 pages numbered/,
          {},
          {
            timeout: RESULT_WAIT_MS,
          },
        ),
      ).toBeTruthy();
      fireEvent.click(
        screen.getByRole("button", { name: /Download numbered PDF/ }),
      );
      expect(downloads).toHaveLength(1);
      const texts = await pageTexts(
        new Uint8Array(await downloads[0]!.arrayBuffer()),
      );
      expect(texts).toEqual(
        Array.from({ length: 12 }, (_, i) =>
          [3, 4, 5, 6, 7, 8, 9, 10, 12].includes(i + 1)
            ? `Page ${i + 1} of 12`
            : "",
        ),
      );
    },
  );

  it("a list past the last page holds the run and says why", async () => {
    render(
      <Router>
        <PageNumbersEditor pdf={await loaded(4)} onReset={() => {}} />
      </Router>,
    );
    openMore();
    fireEvent.click(screen.getByRole("radio", { name: "Selected pages" }));
    fireEvent.change(screen.getByLabelText(/^Pages to number \(/), {
      target: { value: "2, 9" },
    });
    expect(
      screen.getByRole("button", { name: /Add page numbers/ }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByText("Fix the list of pages to number first."),
    ).toBeTruthy();
  });

  it("the help line promises only what holds at any Start on page", async () => {
    render(
      <Router>
        <PageNumbersEditor pdf={await loaded(4)} onReset={() => {}} />
      </Router>,
    );
    openMore();
    fireEvent.click(screen.getByRole("radio", { name: "Selected pages" }));
    // Review of fix/audit-w5-w5b (2026-12-06): "so page 5 still shows 5" is
    // false from Start on page 5, where page 5 shows 1. The claim it makes
    // now is tested in page-numbers-pages.test.ts at three settings.
    expect(screen.queryByText(/page 5 still shows 5/)).toBeNull();
    expect(
      screen.getByText(/a listed page shows the number it would have had/),
    ).toBeTruthy();
  });
});
