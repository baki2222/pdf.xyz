// @vitest-environment jsdom
/**
 * Scan to PDF's page choices (audit scan-to-pdf#5, 2026-12-06), from the
 * chips a reader presses to the PDF the browser saves: US Legal, A3 and A5
 * beside A4, US Letter and Fit to photo; a margin; Portrait or Landscape for
 * every page; and a clean-up chosen per page, with the Clean-up chips still
 * applying one choice to every page.
 *
 * Each claim is read back out of the downloaded bytes: the page's MediaBox,
 * where its image is painted (`drawnImages`, which follows the content
 * stream's `cm` operators as a viewer does) and the image's colour space.
 *
 * Stubbed as `scan-runner.test.tsx` stubs it (globals and prototype methods,
 * restored after each test, no `vi.mock` of our modules): every photo decodes
 * to a 4 x 3 bitmap, a canvas reads back white, and the colour JPEG an
 * "Original" page embeds is a real three-component file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { resetActivityForTests } from "@/lib/activity/bus";
import { withAppRouter } from "@/tests/app-router";
import { boxOf, drawnImages } from "@/tests/drawn-images";
import { JPEG_30X20 } from "@/tests/jpeg-fixtures";
import { IMAGE_PAGE_SIZES } from "@/lib/pdf/image-page-layout";
import { SCAN_RUN_LABEL, ScanRunner } from "./scan-runner";

const WAIT_MS = 4_000;

let saved: Blob[];

beforeEach(() => {
  vi.stubGlobal("createImageBitmap", () =>
    Promise.resolve({ width: 4, height: 3, close() {} }),
  );
  const noop = () => {};
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () =>
      ({
        fillRect: noop,
        translate: noop,
        rotate: noop,
        drawImage: noop,
        putImageData: noop,
        createImageData: (w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
        }),
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4).fill(255),
        }),
      }) as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    callback: BlobCallback,
  ) {
    callback(new Blob([new Uint8Array(JPEG_30X20)], { type: "image/jpeg" }));
  });
  saved = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    saved.push(blob as Blob);
    return `blob:scan-${saved.length}`;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  resetAnnouncer();
  resetActivityForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
  "base64",
);

async function mountWithPhotos(count: number): Promise<void> {
  const { container } = render(withAppRouter(<ScanRunner />));
  const files = Array.from(
    { length: count },
    (_, i) =>
      new File([new Uint8Array(PNG_1X1)], `page-${i + 1}.png`, {
        type: "image/png",
      }),
  );
  fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: { files },
  });
  await screen.findByText(`page-${count}.png`, undefined, {
    timeout: WAIT_MS,
  });
}

/** Create PDF, Download PDF, and the bytes the download carried. */
async function makePdf(): Promise<Uint8Array> {
  fireEvent.click(screen.getByRole("button", { name: SCAN_RUN_LABEL }));
  fireEvent.click(
    await screen.findByRole(
      "button",
      { name: "Download PDF" },
      { timeout: WAIT_MS },
    ),
  );
  await waitFor(() => expect(saved.length).toBeGreaterThan(0), {
    timeout: WAIT_MS,
  });
  return new Uint8Array(await saved.at(-1)!.arrayBuffer());
}

/** Each page's MediaBox and its image's colour space. */
async function pagesOf(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((page) => {
    const xobjects = page.node
      .Resources()!
      .lookup(PDFName.of("XObject"), PDFDict);
    const images = xobjects
      .keys()
      .map((key) => xobjects.lookup(key))
      .filter((o): o is PDFRawStream => o instanceof PDFRawStream);
    const box = page.getMediaBox();
    return {
      mediaBox: [box.width, box.height].map((n) => Math.round(n)),
      colorSpaces: images.map((i) =>
        i.dict.get(PDFName.of("ColorSpace"))?.toString(),
      ),
    };
  });
}

const size = (id: string) => IMAGE_PAGE_SIZES.find((s) => s.id === id)!.size!;

describe("Scan to PDF · page size, margin and orientation reach the PDF", () => {
  it("US Legal, Landscape, Small margin: every page is landscape Legal with the photo inside 18 pt", async () => {
    await mountWithPhotos(2);
    fireEvent.click(screen.getByRole("button", { name: "US Legal" }));
    fireEvent.click(screen.getByRole("button", { name: "Landscape" }));
    fireEvent.click(screen.getByRole("button", { name: "Small" }));
    const bytes = await makePdf();
    const legal = size("legal");
    const pages = await pagesOf(bytes);
    expect(pages.map((p) => p.mediaBox)).toEqual([
      [legal.height, legal.width],
      [legal.height, legal.width],
    ]);
    // The 4 x 3 photo is height-bound on a 1008 x 612 page: it spans the
    // margin box's height exactly, centred across.
    for (const drawn of await drawnImages(bytes)) {
      const box = boxOf(drawn.ctm);
      expect(box.y0).toBeCloseTo(18, 1);
      expect(box.y1).toBeCloseTo(legal.width - 18, 1);
      expect(box.x0).toBeGreaterThan(18);
      expect((box.x0 + box.x1) / 2).toBeCloseTo(legal.height / 2, 1);
    }
  });

  it("A3 and A5 are on offer and become the page size", async () => {
    for (const [label, id] of [
      ["A3", "a3"],
      ["A5", "a5"],
    ] as const) {
      await mountWithPhotos(1);
      fireEvent.click(screen.getByRole("button", { name: label }));
      fireEvent.click(screen.getByRole("button", { name: "Portrait" }));
      fireEvent.click(screen.getByRole("button", { name: "Large" }));
      const bytes = await makePdf();
      const { width, height } = size(id);
      const [page] = await pagesOf(bytes);
      expect(page!.mediaBox).toEqual([Math.round(width), Math.round(height)]);
      // The wide photo on a portrait page is width-bound: 36 pt either side.
      const box = boxOf((await drawnImages(bytes))[0]!.ctm);
      expect(box.x0).toBeCloseTo(36, 1);
      expect(box.x1).toBeCloseTo(width - 36, 1);
      cleanup();
      saved = [];
    }
  });

  it("control: left alone, a wide photo gets a landscape page with no margin, as before", async () => {
    await mountWithPhotos(1);
    fireEvent.click(screen.getByRole("button", { name: "A4" }));
    const bytes = await makePdf();
    const a4 = size("a4");
    const [page] = await pagesOf(bytes);
    expect(page!.mediaBox).toEqual([
      Math.round(a4.height),
      Math.round(a4.width),
    ]);
    const box = boxOf((await drawnImages(bytes))[0]!.ctm);
    expect(box.y0).toBeCloseTo(0, 1);
    expect(box.y1).toBeCloseTo(a4.width, 1);
  });
});

describe("Scan to PDF · a clean-up per page, and one for all", () => {
  it("page 2 set to Original stays colour (DeviceRGB); the Document pages are DeviceGray", async () => {
    await mountWithPhotos(3);
    fireEvent.change(
      screen.getByRole("combobox", { name: "Clean-up for page 2" }),
      { target: { value: "original" } },
    );
    const pages = await pagesOf(await makePdf());
    expect(pages.map((p) => p.colorSpaces)).toEqual([
      ["/DeviceGray"],
      ["/DeviceRGB"],
      ["/DeviceGray"],
    ]);
  });

  it("a Clean-up chip applies to every page, the one set by hand included", async () => {
    await mountWithPhotos(2);
    const page2 = screen.getByRole("combobox", { name: "Clean-up for page 2" });
    fireEvent.change(page2, { target: { value: "original" } });
    expect((page2 as HTMLSelectElement).value).toBe("original");
    fireEvent.click(screen.getByRole("button", { name: "Black & white" }));
    expect((page2 as HTMLSelectElement).value).toBe("bw");
    const pages = await pagesOf(await makePdf());
    expect(pages.map((p) => p.colorSpaces)).toEqual([
      ["/DeviceGray"],
      ["/DeviceGray"],
    ]);
  });

  it("control: with nothing chosen per page, Original for all is colour on every page", async () => {
    await mountWithPhotos(2);
    fireEvent.click(screen.getByRole("button", { name: "Original" }));
    const pages = await pagesOf(await makePdf());
    expect(pages.map((p) => p.colorSpaces)).toEqual([
      ["/DeviceRGB"],
      ["/DeviceRGB"],
    ]);
  });
});
