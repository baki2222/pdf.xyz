// @vitest-environment jsdom
// @native-canvas
/**
 * PDF to TIFF from the PDF a person drops to the file the browser saves
 * (audit catalogue-missing-tools#4 and search-demand#9, 2026-12-23): the real
 * runner, the real pdf.js render onto an `@napi-rs/canvas`, the real encoder.
 * `src/lib/pdf/pdf-to-tiff.test.ts` holds the pixels; this holds the seam
 * between each control and the bytes, read back by `tiff.ts`.
 */
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import JSZip from "jszip";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PDFDocument, rgb } from "pdf-lib";
import { LiveRegion, resetAnnouncer } from "@/components/a11y/live-region";
import { currentActivity, resetActivityForTests } from "@/lib/activity/bus";
import { readTiffPages } from "@/lib/pdf/tiff";
import { PdfToTiffRunner } from "./pdf-to-tiff-runner";

const WAIT_MS = 20_000;

vi.mock("pdfjs-dist", async () => import("pdfjs-dist/legacy/build/pdf.mjs"));

const requireHere = createRequire(import.meta.url);
const napi = createRequire(requireHere.resolve("pdfjs-dist/package.json"))(
  "@napi-rs/canvas",
) as { createCanvas(width: number, height: number): HTMLCanvasElement };

let downloads: { name: string; blob: Blob }[];

beforeEach(async () => {
  window.localStorage.clear();
  const worker: unknown = await import(
    // @ts-expect-error -- pdfjs-dist ships no type declarations for its worker.
    "pdfjs-dist/legacy/build/pdf.worker.mjs"
  );
  vi.stubGlobal("pdfjsWorker", worker);
  const createElement = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((
    tag: string,
    options?: ElementCreationOptions,
  ) =>
    tag.toLowerCase() === "canvas"
      ? napi.createCanvas(1, 1)
      : createElement(tag, options)) as typeof document.createElement);
  downloads = [];
  const blobs = new Map<string, Blob>();
  let n = 0;
  URL.createObjectURL = vi.fn((blob: Blob) => {
    const url = `blob:tiff-${++n}`;
    blobs.set(url, blob);
    return url;
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push({
      name: this.download,
      blob: blobs.get(this.getAttribute("href") ?? "")!,
    });
  });
});

afterEach(() => {
  cleanup();
  resetAnnouncer();
  resetActivityForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const router = {
  back: () => {},
  forward: () => {},
  refresh: () => {},
  push: () => {},
  replace: () => {},
  prefetch: () => {},
  bfcacheId: "test",
};

/** Pages 100, 110, 120 points wide, so a page is known by its width. */
async function open(pages: number) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++)
    doc.addPage([100 + i * 10, 80]).drawRectangle({
      x: 10,
      y: 10,
      width: 40,
      height: 30,
      color: rgb(0.2, 0.4, 0.8),
    });
  await openPdf(doc);
}

async function openPdf(doc: PDFDocument) {
  const { container } = render(
    <AppRouterContext.Provider value={router}>
      <LiveRegion />
      <PdfToTiffRunner />
    </AppRouterContext.Provider>,
  );
  fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: {
      files: [
        new File([new Uint8Array(await doc.save())], "memo.pdf", {
          type: "application/pdf",
        }),
      ],
    },
  });
  await screen.findByRole("group", { name: "Colour" }, { timeout: WAIT_MS });
}

const press = (name: RegExp | string) =>
  fireEvent.click(screen.getByRole("button", { name }));

async function convert(name: RegExp) {
  press(name);
  await screen.findByRole("heading", { name: /ready/ }, { timeout: WAIT_MS });
}

async function pagesOf(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return readTiffPages("out.tif", bytes).map((p) => ({
    width: p.width,
    dpi: p.dpi?.x,
    compression: p.compression,
    bits: p.bits,
  }));
}

describe("PDF to TIFF: each control reaches the file", () => {
  it("starts with every page in one colour TIFF at 300 DPI", async () => {
    await open(2);
    await convert(/^Convert 2 pages$/);
    press(/^Download TIFF$/);
    expect(downloads.map((d) => d.name)).toEqual(["memo.tif"]);
    expect(downloads[0]!.blob.type).toBe("image/tiff");
    const page = { dpi: 300, compression: 5, bits: 8 };
    expect(await pagesOf(downloads[0]!.blob)).toEqual([
      { ...page, width: 416 },
      { ...page, width: 458 },
    ]);
    const list = screen.getByRole("list", { name: "Pages in the TIFF" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(list).toHaveTextContent("1.39 × 1.11 in · 416 × 333 px · 300 DPI");
  });

  it("Black & white at Fax writes Group 4 at 200 DPI, for the pages typed", async () => {
    await open(3);
    press("Black & white");
    expect(
      screen.getByRole("button", { name: "Black & white" }),
    ).toHaveAttribute("aria-pressed", "true");
    press(/^Fax/);
    press("Select pages");
    fireEvent.change(screen.getByPlaceholderText("e.g. 1-3, 5"), {
      target: { value: "3" },
    });
    await convert(/^Convert 1 page$/);
    press(/^Download TIFF$/);
    // Page 3 of the PDF keeps its number in the name.
    expect(downloads.map((d) => d.name)).toEqual(["memo-page-3.tif"]);
    expect(await pagesOf(downloads[0]!.blob)).toEqual([
      { width: 333, dpi: 200, compression: 4, bits: 1 },
    ]);
  });

  it("One TIFF per page downloads as a ZIP of single-page TIFFs", async () => {
    await open(2);
    press("Grayscale");
    press(/^Screen/);
    press("One TIFF per page");
    await convert(/^Convert 2 pages$/);
    press(/^Download ZIP \(2 TIFFs\)$/);
    await waitFor(() => expect(downloads).toHaveLength(1), {
      timeout: WAIT_MS,
    });
    expect(downloads[0]!.name).toBe("memo-tiff.zip");
    const zip = await JSZip.loadAsync(await downloads[0]!.blob.arrayBuffer());
    expect(Object.keys(zip.files)).toEqual([
      "memo-page-1.tif",
      "memo-page-2.tif",
    ]);
    const second = await zip.file("memo-page-2.tif")!.async("blob");
    expect(await pagesOf(second)).toEqual([
      { width: 229, dpi: 150, compression: 5, bits: 8 },
    ]);
  });

  it("a page's own button saves that page alone", async () => {
    await open(2);
    await convert(/^Convert 2 pages$/);
    press("Download page 2 as its own TIFF");
    expect(downloads.map((d) => d.name)).toEqual(["memo-page-2.tif"]);
    expect((await pagesOf(downloads[0]!.blob)).map((p) => p.width)).toEqual([
      458,
    ]);
  });

  it("Black & white names the page where a highlighter turned black over its text", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 80]);
    const page = doc.addPage([300, 80]);
    page.drawRectangle({
      x: 20,
      y: 30,
      width: 200,
      height: 16,
      color: rgb(0, 1, 1),
    });
    for (let i = 0; i < 20; i++)
      page.drawRectangle({ x: 24 + i * 9, y: 34, width: 1.4, height: 8 });
    await openPdf(doc);
    press("Black & white");
    await convert(/^Convert 2 pages$/);
    expect(
      screen.getByText(
        /^A coloured or shaded area on page 2 turned black, and dark text on it cannot be read/,
      ),
    ).toHaveTextContent(/Grayscale keeps/);
  });

  it("Cancel before the first page is done puts the keyboard on Convert and says it stopped", async () => {
    await open(3);
    const run = screen.getByRole("button", { name: /^Convert 3 pages$/ });
    fireEvent.click(run);
    const cancel = await screen.findByRole("button", { name: "Cancel" });
    cancel.focus();
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    await waitFor(
      () => expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull(),
      { timeout: WAIT_MS },
    );
    // The focus moves in an effect, after the button has gone.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: /^Convert 3 pages$/ }),
      ),
    );
    await screen.findByText(
      "Converting was stopped before the first page was finished.",
    );
    // Nothing was made, so the masthead and a hidden tab do not say "done".
    expect(currentActivity().state).toBe("idle");
    expect(screen.queryByRole("heading", { name: /ready/ })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a page range past the end says so and keeps Convert off", async () => {
    await open(2);
    press("Select pages");
    fireEvent.change(screen.getByPlaceholderText("e.g. 1-3, 5"), {
      target: { value: "9" },
    });
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Convert/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});
