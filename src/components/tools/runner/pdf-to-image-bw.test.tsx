// @vitest-environment jsdom
// @native-canvas
/**
 * PDF to JPG's and PDF to PNG's "Black & white" (audit pdf-to-jpg#7 and
 * pdf-to-png#3), from the PDF a person drops to the file the browser saves:
 * the REAL runner, the real pdf.js render onto an `@napi-rs/canvas`, the real
 * encoders. `raster-bilevel.test.ts` holds the encoders; this holds the seam
 * between the chip and them — that pressing Black & white is what reaches
 * the bytes, on both slugs, and that the PNG background choice cannot make a
 * 1-bit page black where the page is empty.
 *
 * Stubbed on globals, restored after each test, no `vi.mock` of our modules
 * (the suite shares one module cache): canvases are napi's, downloads are
 * captured at the anchor, and pdfjs runs its worker in-thread.
 */
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { decodePng } from "@/lib/png-probe";
import {
  BLACK_WHITE_HINT,
  RASTER_BACKGROUND_LABEL,
} from "@/lib/pdf/pdf-to-image";
import { PdfToImageRunner } from "./pdf-to-image-runner";

/** Every wait here: cold lazy chunks and a real render (CI-flake lane 3). */
const WAIT_MS = 20_000;

vi.mock("pdfjs-dist", async () => import("pdfjs-dist/legacy/build/pdf.mjs"));

const requireHere = createRequire(import.meta.url);
const napi = createRequire(requireHere.resolve("pdfjs-dist/package.json"))(
  "@napi-rs/canvas",
) as {
  createCanvas(width: number, height: number): HTMLCanvasElement;
  loadImage(src: Buffer): Promise<{ width: number; height: number }>;
};

let downloads: { name: string; blob: Blob | undefined }[];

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
  ) => {
    if (tag.toLowerCase() !== "canvas") return createElement(tag, options);
    return napi.createCanvas(1, 1);
  }) as typeof document.createElement);
  downloads = [];
  const blobs = new Map<string, Blob>();
  let n = 0;
  URL.createObjectURL = vi.fn((blob: Blob) => {
    const url = `blob:bw-${++n}`;
    blobs.set(url, blob);
    return url;
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push({
      name: this.download,
      blob: blobs.get(this.getAttribute("href") ?? ""),
    });
  });
});

afterEach(() => {
  cleanup();
  resetAnnouncer();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * A 200 x 150 pt page: black text on white, and the rest left unpainted.
 *
 * Under each line, a black bar, and one mid-grey bar. ADDED 2026-12-06 after
 * CI (ubuntu) read the page as blank: "ink" 0 of the page and Grayscale's
 * JPEG "with grey edges" 1.00 near black or white, both red, while Windows
 * was green. Helvetica is not embedded, so pdf.js in Node draws it with a
 * system font, and the CI runner's canvas had none to draw with. The bars
 * are paths, drawn the same on every machine; the text stays, as the job
 * this page stands for. The grey bar (luminance 128) is below the 170 cut,
 * so Black & white makes it black, and Grayscale keeps it grey.
 */
async function textPdf(): Promise<File> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 150]);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  for (let line = 0; line < 6; line++) {
    page.drawText("Black and white", {
      x: 10,
      y: 130 - line * 20,
      size: 16,
      font,
      color: rgb(0, 0, 0),
    });
    page.drawRectangle({
      x: 10.3,
      y: 124.6 - line * 20,
      width: 150,
      height: 4.5,
      color: line === 5 ? rgb(0.5, 0.5, 0.5) : rgb(0, 0, 0),
    });
  }
  return new File([new Uint8Array(await doc.save())], "memo.pdf", {
    type: "application/pdf",
  });
}

function readBlob(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

const router = {
  back: () => {},
  forward: () => {},
  refresh: () => {},
  push: () => {},
  replace: () => {},
  prefetch: () => {},
  bfcacheId: "test",
};

/** Drop the PDF, press `colour` (and `background`), render, download. */
async function convert(
  slug: "pdf-to-png" | "pdf-to-jpg",
  colour: string,
  background?: string,
) {
  const { container } = render(
    <AppRouterContext.Provider value={router}>
      <PdfToImageRunner slug={slug} />
    </AppRouterContext.Provider>,
  );
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  fireEvent.change(input!, { target: { files: [await textPdf()] } });
  const run = await screen.findByRole(
    "button",
    { name: /render 1 page/i },
    { timeout: WAIT_MS },
  );
  if (background)
    fireEvent.click(screen.getByRole("button", { name: background }));
  fireEvent.click(screen.getByRole("button", { name: colour }));
  fireEvent.click(run);
  const download = await screen.findByRole(
    "button",
    { name: slug === "pdf-to-png" ? /download png/i : /download jpg/i },
    { timeout: WAIT_MS },
  );
  const summary = document.body.textContent ?? "";
  fireEvent.click(download);
  await waitFor(() => expect(downloads).toHaveLength(1), {
    timeout: WAIT_MS,
  });
  return { bytes: await readBlob(downloads[0]!.blob!), summary };
}

const ihdr = (png: Uint8Array) => ({ bitDepth: png[24], colorType: png[25] });

/** Components in a JPEG's SOF0 marker. */
function jpegComponents(jpeg: Uint8Array): number {
  for (let i = 2; i + 9 < jpeg.length;) {
    if (jpeg[i] !== 0xff) throw new Error("not a JPEG marker");
    const marker = jpeg[i + 1]!;
    if (marker >= 0xc0 && marker <= 0xc2) return jpeg[i + 9]!;
    i += 2 + ((jpeg[i + 2]! << 8) | jpeg[i + 3]!);
  }
  throw new Error("no SOF marker");
}

describe("PDF to PNG — Black & white is a real 1-bit PNG", () => {
  it("the downloaded PNG is 1-bit grey, only black and white, with ink", async () => {
    const { bytes, summary } = await convert("pdf-to-png", "Black & white");
    expect(ihdr(bytes)).toEqual({ bitDepth: 1, colorType: 0 });
    const png = decodePng(bytes);
    let black = 0;
    for (let p = 0; p < png.width * png.height; p++) {
      const v = png.data[p * 4]!;
      expect(v === 0 || v === 255).toBe(true);
      if (v === 0) black++;
    }
    expect(black / (png.width * png.height)).toBeGreaterThan(0.05);
    expect(summary).toContain("Black & white");
  }, 60_000);

  it("Transparent chosen first still gives white paper, not black (1-bit has no alpha)", async () => {
    const { bytes } = await convert(
      "pdf-to-png",
      "Black & white",
      "Transparent",
    );
    const png = decodePng(bytes);
    // The top-left corner is unpainted page.
    expect(png.data[0]).toBe(255);
    expect(ihdr(bytes).bitDepth).toBe(1);
  }, 60_000);

  it("Black & white hides the Background choice and says what it makes", async () => {
    render(
      <AppRouterContext.Provider value={router}>
        <PdfToImageRunner slug="pdf-to-png" />
      </AppRouterContext.Provider>,
    );
    const input =
      document.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(input!, { target: { files: [await textPdf()] } });
    await screen.findByRole(
      "button",
      { name: /render 1 page/i },
      { timeout: WAIT_MS },
    );
    expect(
      screen.getByRole("group", { name: RASTER_BACKGROUND_LABEL }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Black & white" }));
    expect(
      screen.queryByRole("group", { name: RASTER_BACKGROUND_LABEL }),
    ).toBeNull();
    expect(screen.getByText(BLACK_WHITE_HINT.png)).toBeTruthy();
  }, 60_000);

  it("control: Colour is still an 8-bit RGB(A) PNG", async () => {
    const { bytes } = await convert("pdf-to-png", "Colour");
    expect(ihdr(bytes).bitDepth).toBe(8);
    expect([2, 6]).toContain(ihdr(bytes).colorType);
  }, 60_000);
});

describe("PDF to JPG — Black & white is a one-component JPEG of black and white", () => {
  it("one component, and its pixels sit near 0 or 255", async () => {
    const { bytes, summary } = await convert("pdf-to-jpg", "Black & white");
    expect(jpegComponents(bytes)).toBe(1);
    const image = await napi.loadImage(Buffer.from(bytes));
    const canvas = napi.createCanvas(image.width, image.height);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image as never, 0, 0);
    const { data } = ctx.getImageData(0, 0, image.width, image.height);
    let near = 0;
    for (let i = 0; i < data.length; i += 4)
      if (data[i]! <= 32 || data[i]! >= 223) near++;
    // raster-bilevel.test.ts measured 0.9996 to 1.0000; 0.99 asserted.
    expect(near / (data.length / 4)).toBeGreaterThan(0.99);
    expect(summary).toContain("Black & white");
  }, 60_000);

  it("control: Grayscale's JPEG is one component too, with grey edges", async () => {
    const { bytes } = await convert("pdf-to-jpg", "Grayscale");
    expect(jpegComponents(bytes)).toBe(1);
    const image = await napi.loadImage(Buffer.from(bytes));
    const canvas = napi.createCanvas(image.width, image.height);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image as never, 0, 0);
    const { data } = ctx.getImageData(0, 0, image.width, image.height);
    let near = 0;
    for (let i = 0; i < data.length; i += 4)
      if (data[i]! <= 32 || data[i]! >= 223) near++;
    expect(near / (data.length / 4)).toBeLessThan(0.99);
  }, 60_000);
});
