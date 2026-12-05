// @vitest-environment jsdom
// @native-canvas
/**
 * Audit wave 2, pdf-to-text#3, through the page's own runner: a page whose
 * text cannot be read becomes a marked line in the downloaded TXT, the other
 * pages are kept, and the result names the page.
 *
 * Why a reader that fails one page, not a damaged file: the runner opens a
 * file by walking every page with pdf.js (`readPagesWithPdfjs`), so a page
 * pdf.js cannot open is refused before extraction starts, and pdf.js 6 reads
 * a broken content stream as an empty page rather than throwing. What is
 * left to fail at extraction is `getTextContent` itself, so that is the
 * failure injected here — into pdf.js's own legacy build, with the real
 * `extractTextWithOptions` chain and the real runner, reading the TXT the
 * Download button hands the browser. The same chain over real damaged bytes
 * (a page `getPage` refuses) is `pdf-to-text-options.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { extractTextWithOptions } from "@/lib/pdf/pdf-to-text-options";
import type { PdfTextReader } from "@/lib/pdf/text";
import { PdfToTextRunner } from "./pdf-to-text-runner";

const UI_TIMEOUT = 15_000;

const router = {
  push: () => {},
  replace: () => {},
  refresh: () => {},
  back: () => {},
  forward: () => {},
  prefetch: () => {},
  hmrRefresh: () => {},
};

let downloads: { name: string; blob: Blob }[] = [];
let pending: Blob | null = null;
const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;

beforeEach(async () => {
  const worker: unknown = await import(
    // @ts-expect-error -- pdfjs-dist ships no type declarations for its worker.
    "pdfjs-dist/legacy/build/pdf.worker.mjs"
  );
  vi.stubGlobal("pdfjsWorker", worker);
  downloads = [];
  URL.createObjectURL = (obj: Blob | MediaSource) => {
    if (obj instanceof Blob) pending = obj;
    return "blob:pdf-to-text-unreadable";
  };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    if (pending) downloads.push({ name: this.download, blob: pending });
    pending = null;
  });
});
afterEach(() => {
  cleanup();
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** pdf.js's legacy build, with `getTextContent` failing on page `bad`. */
function failingReader(bad: number): PdfTextReader {
  return async () => {
    const pdfjs =
      (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as Pick<
        typeof import("pdfjs-dist"),
        "getDocument"
      >;
    return {
      getDocument: ((params: Parameters<typeof pdfjs.getDocument>[0]) => {
        const task = pdfjs.getDocument(params);
        const promise = task.promise.then((doc) => {
          const getPage = doc.getPage.bind(doc);
          doc.getPage = async (n: number) => {
            const page = await getPage(n);
            if (n === bad)
              page.getTextContent = () =>
                Promise.reject(new Error("Invalid content stream"));
            return page;
          };
          return doc;
        });
        // The task with its document wrapped; everything else is the task's own.
        return new Proxy(task, {
          get(target, key) {
            if (key === "promise") return promise;
            const value: unknown = Reflect.get(target, key, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      }) as typeof pdfjs.getDocument,
    };
  };
}

async function fourPagePdf(): Promise<File> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 4; i += 1)
    doc
      .addPage([300, 300])
      .drawText(`page ${i} words`, { x: 20, y: 200, size: 12, font });
  return new File([new Uint8Array(await doc.save())], "four.pdf", {
    type: "application/pdf",
  });
}

describe("PDF to Text: an unreadable page is marked, the rest downloads", () => {
  it(
    "the TXT holds pages 1, 3 and 4 and a line for page 2, and the result names page 2",
    { timeout: 60_000 },
    async () => {
      const reader = failingReader(2);
      const { container } = render(
        <AppRouterContext.Provider value={router as never}>
          <PdfToTextRunner
            extract={(bytes, options) =>
              extractTextWithOptions(bytes, options, reader)
            }
          />
        </AppRouterContext.Provider>,
      );
      const input =
        container.querySelector<HTMLInputElement>('input[type="file"]');
      if (!input) throw new Error("no file input rendered");
      fireEvent.change(input, { target: { files: [await fourPagePdf()] } });
      fireEvent.click(
        await screen.findByRole(
          "button",
          { name: /^extract text$/i },
          { timeout: UI_TIMEOUT },
        ),
      );
      await screen.findByText("Text extracted", undefined, {
        timeout: UI_TIMEOUT,
      });
      expect(container.textContent).toContain("Page 2 could not be read");
      fireEvent.click(screen.getByRole("button", { name: /^download txt/i }));
      await waitFor(() => expect(downloads).toHaveLength(1), {
        timeout: UI_TIMEOUT,
      });
      expect(await downloads[0]!.blob.text()).toBe(
        [
          "page 1 words",
          "--- Page 2 could not be read ---",
          "page 3 words",
          "page 4 words",
        ].join("\n\n"),
      );
    },
  );
});

/**
 * Review of lane w4: with `signal` removed from the runner, every test and
 * the served Cancel spec stayed green, because they checked only that no
 * result and no download appeared, and `reset` hides a read that runs on.
 * This counts the pages pdf.js is asked for: page 2 is held until Cancel
 * is pressed, then released; a read that was really stopped asks for no
 * page after it, and its promise rejects.
 */
describe("PDF to Text: Cancel stops the read itself", () => {
  it(
    "after Cancel, pages 3 and 4 are never read and the extraction rejects",
    { timeout: 60_000 },
    async () => {
      const asked: number[] = [];
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const reader: PdfTextReader = async () => {
        const pdfjs =
          (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as Pick<
            typeof import("pdfjs-dist"),
            "getDocument"
          >;
        return {
          getDocument: ((params: Parameters<typeof pdfjs.getDocument>[0]) => {
            const task = pdfjs.getDocument(params);
            const promise = task.promise.then((doc) => {
              const getPage = doc.getPage.bind(doc);
              doc.getPage = async (n: number) => {
                const page = await getPage(n);
                const read = page.getTextContent.bind(page);
                page.getTextContent = async (...args) => {
                  asked.push(n);
                  if (n === 2) await held;
                  return read(...args);
                };
                return page;
              };
              return doc;
            });
            return new Proxy(task, {
              get(target, key) {
                if (key === "promise") return promise;
                const value: unknown = Reflect.get(target, key, target);
                return typeof value === "function" ? value.bind(target) : value;
              },
            });
          }) as typeof pdfjs.getDocument,
        };
      };
      let running: Promise<unknown> | null = null;
      const { container } = render(
        <AppRouterContext.Provider value={router as never}>
          <PdfToTextRunner
            extract={(bytes, options) => {
              const p = extractTextWithOptions(bytes, options, reader);
              running = p;
              return p;
            }}
          />
        </AppRouterContext.Provider>,
      );
      const input =
        container.querySelector<HTMLInputElement>('input[type="file"]');
      if (!input) throw new Error("no file input rendered");
      fireEvent.change(input, { target: { files: [await fourPagePdf()] } });
      fireEvent.click(
        await screen.findByRole(
          "button",
          { name: /^extract text$/i },
          { timeout: UI_TIMEOUT },
        ),
      );
      // Health: the read has reached page 2 and is waiting there.
      await waitFor(() => expect(asked).toEqual([1, 2]), {
        timeout: UI_TIMEOUT,
      });
      fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));
      release();
      expect(running).not.toBeNull();
      await expect(running!).rejects.toThrow();
      expect(asked).toEqual([1, 2]);
      expect(screen.queryByText("Text extracted")).toBeNull();
    },
  );
});
