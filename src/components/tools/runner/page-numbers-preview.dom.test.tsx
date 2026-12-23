// @vitest-environment jsdom
// @native-canvas
/**
 * Audit page-numbers#7, as a person reaches it: the label drawn on a picture
 * of the first numbered page and of an even page (mirrored with Facing
 * pages), and Bold. The preview's boxes are read from what the editor
 * renders; the font is read back from the DOWNLOADED file with pdf.js.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PDFDocument } from "pdf-lib";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { PDFJS_DOCUMENT_DEFAULTS } from "@/lib/pdf/wasm-assets";
import { useNodeFontSource } from "@/tests/unicode-fonts";
import { PAGE_NUMBER_PLAIN_FACE } from "./page-numbers-preview";
import { PageNumbersEditor } from "./page-numbers-runner";
import type { LoadedPdf } from "./use-single-pdf";

/** How long the lazy preview and the run may take, in ms. */
const WAIT_MS = 30_000;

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
    return "blob:page-numbers-preview";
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
  for (let i = 0; i < pages; i += 1) doc.addPage([400, 600]);
  const bytes = await doc.save();
  return {
    file: new File([bytes.slice()], "book.pdf", { type: "application/pdf" }),
    bytes,
    pageCount: pages,
    rotations: Array.from({ length: pages }, () => 0 as const),
    digitalSignatures: 0,
  };
}

/** The text box a preview figure draws, in sheet points. */
function textBox(testId: string): {
  x: number;
  width: number;
  bold?: boolean;
  italic?: boolean;
  face?: string;
} | null {
  const canvas = screen.getByTestId(testId);
  const marks = JSON.parse(canvas.getAttribute("data-marks") ?? "[]") as {
    kind: string;
    x: number;
    width: number;
    bold?: boolean;
  }[];
  return marks.find((m) => m.kind === "text") ?? null;
}

async function fontOfPage1(bytes: Uint8Array): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    ...PDFJS_DOCUMENT_DEFAULTS,
  });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const ops = await page.getOperatorList();
    const at = ops.fnArray.indexOf(pdfjs.OPS.setFont);
    const id = (ops.argsArray[at] as [string])[0];
    return (page.commonObjs.get(id) as { name: string }).name;
  } finally {
    await task.destroy();
  }
}

describe("Add Page Numbers: page preview and Bold (audit page-numbers#7)", () => {
  it(
    "draws the label on the first page and an even page, mirrored with Facing pages",
    { timeout: 60_000 },
    async () => {
      render(
        <Router>
          <PageNumbersEditor pdf={await loaded(4)} onReset={() => {}} />
        </Router>,
      );
      // Bottom right, so facing pages moves it on the even page.
      fireEvent.click(screen.getByRole("radio", { name: /bottom right/i }));
      await waitFor(
        () => expect(textBox("page-numbers-preview-first")).not.toBeNull(),
        { timeout: WAIT_MS },
      );
      expect(screen.getByTestId("page-numbers-preview-even")).toBeTruthy();
      const first = textBox("page-numbers-preview-first")!;
      expect(first.x).toBeGreaterThan(200);
      await waitFor(
        () =>
          expect(textBox("page-numbers-preview-even")!.x).toBeGreaterThan(200),
        { timeout: WAIT_MS },
      );
      fireEvent.click(
        screen.getByRole("button", { name: /Pages, font and color/ }),
      );
      fireEvent.click(screen.getByRole("checkbox", { name: /Facing pages/ }));
      await waitFor(
        () => expect(textBox("page-numbers-preview-even")!.x).toBeLessThan(100),
        { timeout: WAIT_MS },
      );
      expect(textBox("page-numbers-preview-first")!.x).toBeGreaterThan(200);
    },
  );

  it(
    "Bold reaches the download: the label is set in Helvetica-Bold",
    { timeout: 60_000 },
    async () => {
      render(
        <Router>
          <PageNumbersEditor pdf={await loaded(2)} onReset={() => {}} />
        </Router>,
      );
      fireEvent.click(
        screen.getByRole("button", { name: /Pages, font and color/ }),
      );
      // The preview draws regular first, then bold once Bold is ticked
      // (review of fix/audit-w5-w5b: dropping the preview's bold mark
      // stayed green while only the file was checked).
      await waitFor(
        () => expect(textBox("page-numbers-preview-first")).not.toBeNull(),
        { timeout: WAIT_MS },
      );
      expect(textBox("page-numbers-preview-first")!.bold).toBeUndefined();
      fireEvent.click(screen.getByRole("checkbox", { name: /^Bold/ }));
      await waitFor(
        () => expect(textBox("page-numbers-preview-first")!.bold).toBe(true),
        { timeout: WAIT_MS },
      );
      fireEvent.click(screen.getByRole("button", { name: /Add page numbers/ }));
      fireEvent.click(
        await screen.findByRole(
          "button",
          { name: /Download numbered PDF/ },
          { timeout: WAIT_MS },
        ),
      );
      expect(downloads).toHaveLength(1);
      expect(
        await fontOfPage1(new Uint8Array(await downloads[0]!.arrayBuffer())),
      ).toBe("Helvetica-Bold");
    },
  );

  // INVERTED 2026-12-23: this file used to hold that no Italic is offered,
  // "since no stamp face has one". The PDF format's own Helvetica, Times and
  // Courier do have one, and Italic is now a choice.
  it(
    "says a label prints upright when its own font has no italic, and only then",
    { timeout: 60_000 },
    async () => {
      const restore = useNodeFontSource();
      try {
        render(
          <Router>
            <PageNumbersEditor pdf={await loaded(1)} onReset={() => {}} />
          </Router>,
        );
        const format = screen.getByLabelText(/^Custom format/);
        fireEvent.click(
          screen.getByRole("button", { name: /Pages, font and color/ }),
        );
        fireEvent.click(screen.getByRole("checkbox", { name: /^Italic/ }));
        await waitFor(
          () =>
            expect(textBox("page-numbers-preview-first")?.italic).toBe(true),
          { timeout: WAIT_MS },
        );
        expect(screen.queryByText(PAGE_NUMBER_PLAIN_FACE)).toBeNull();
        fireEvent.change(format, {
          target: { value: "\u09aa\u09c3\u09b7\u09cd\u09a0\u09be {n}" },
        });
        expect(
          await screen.findByText(
            PAGE_NUMBER_PLAIN_FACE,
            {},
            { timeout: WAIT_MS },
          ),
        ).toBeInTheDocument();
        expect(textBox("page-numbers-preview-first")?.italic).toBeUndefined();
      } finally {
        restore();
      }
    },
  );

  it(
    "Italic reaches the preview and the download: Times becomes Times-Italic",
    { timeout: 60_000 },
    async () => {
      render(
        <Router>
          <PageNumbersEditor pdf={await loaded(2)} onReset={() => {}} />
        </Router>,
      );
      fireEvent.click(
        screen.getByRole("button", { name: /Pages, font and color/ }),
      );
      fireEvent.click(screen.getByRole("radio", { name: "Times" }));
      fireEvent.click(screen.getByRole("checkbox", { name: /^Italic/ }));
      await waitFor(
        () =>
          expect(textBox("page-numbers-preview-first")).toMatchObject({
            italic: true,
            face: expect.stringMatching(/^Times/),
          }),
        { timeout: WAIT_MS },
      );
      fireEvent.click(screen.getByRole("button", { name: /Add page numbers/ }));
      fireEvent.click(
        await screen.findByRole(
          "button",
          { name: /Download numbered PDF/ },
          { timeout: WAIT_MS },
        ),
      );
      expect(
        await fontOfPage1(new Uint8Array(await downloads[0]!.arrayBuffer())),
      ).toBe("Times-Italic");
    },
  );
});
