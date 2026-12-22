// @vitest-environment jsdom
/**
 * Scan to PDF's corner editor, from the tile a reader presses to the page in
 * the PDF (audit scan-to-pdf#1, 2026-12-23): keyboard moves, moves that would
 * cross the page, Apply, Use whole photo, the kept session, and a page left
 * alone. The pixels themselves are proven on a real perspective photo in
 * `src/lib/pdf/scan-perspective.test.ts` and, through a real browser's canvas,
 * in `e2e/scan-corners.spec.ts`; here every photo decodes to a white
 * 400 x 300 bitmap, so what is read is the size the page comes out at.
 *
 * Globals and prototype methods are stubbed and restored per test, never one
 * of our modules (`src/tests/mock-isolation.test.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { resetActivityForTests } from "@/lib/activity/bus";
import { readScanSession } from "@/lib/pdf/scan-session-store";
import { withAppRouter } from "@/tests/app-router";
import {
  CORNERS_APPLY_LABEL,
  CORNERS_KEPT,
  CORNERS_NOT_FOUND,
  CORNERS_REFUSED,
  CORNERS_WHOLE_LABEL,
  CORNER_NAMES,
} from "./scan-corners-copy";
import { SCAN_RUN_LABEL, ScanRunner } from "./scan-runner";

const WAIT = { timeout: 8_000 };
let saved: Blob[];

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("createImageBitmap", (from: unknown) =>
    Promise.resolve(
      from instanceof HTMLCanvasElement
        ? { width: from.width, height: from.height, close() {} }
        : { width: 400, height: 300, close() {} },
    ),
  );
  const noop = () => {};
  const pixels = (w: number, h: number) => ({
    data: new Uint8ClampedArray(w * h * 4).fill(255),
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () =>
      ({
        fillRect: noop,
        translate: noop,
        rotate: noop,
        drawImage: noop,
        putImageData: noop,
        createImageData: pixels,
        getImageData: (_x: number, _y: number, w: number, h: number) =>
          pixels(w, h),
      }) as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
    "data:image/jpeg;base64,",
  );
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

async function mountWithPhotos(count: number) {
  const { container } = render(withAppRouter(<ScanRunner />));
  fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: {
      files: Array.from(
        { length: count },
        (_, i) =>
          new File([new Uint8Array(PNG_1X1)], `page-${i + 1}.png`, {
            type: "image/png",
          }),
      ),
    },
  });
  await screen.findByText(`page-${count}.png`, undefined, WAIT);
}

async function openEditor(page: number) {
  fireEvent.click(
    screen.getByRole("button", { name: `Crop and straighten page ${page}` }),
  );
  const dialog = await screen.findByRole("dialog", undefined, WAIT);
  await within(dialog).findByRole("button", { name: CORNER_NAMES[0] }, WAIT);
  return dialog;
}

const corner = (index: number) =>
  screen.getByRole("button", { name: CORNER_NAMES[index]! });
const press = (index: number, key: string, times: number) => {
  for (let i = 0; i < times; i += 1)
    fireEvent.keyDown(corner(index), { key, shiftKey: true });
};
const apply = () =>
  fireEvent.click(screen.getByRole("button", { name: CORNERS_APPLY_LABEL }));

/** Create PDF, Download PDF, and each page's image size. */
async function pageImages() {
  fireEvent.click(screen.getByRole("button", { name: SCAN_RUN_LABEL }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Download PDF" }, WAIT),
  );
  await waitFor(() => expect(saved.length).toBeGreaterThan(0), WAIT);
  const doc = await PDFDocument.load(await saved.at(-1)!.arrayBuffer());
  return doc.getPages().map((page) => {
    const images = page.node
      .Resources()!
      .lookup(PDFName.of("XObject"), PDFDict);
    const image = images.lookup(images.keys()[0]!) as PDFRawStream;
    return ["Width", "Height"].map((k) =>
      Number(String(image.dict.get(PDFName.of(k)))),
    );
  });
}

describe("Scan to PDF: crop and straighten", () => {
  it("corners moved by keyboard crop that page in the PDF, and only that page", async () => {
    await mountWithPhotos(2);
    const dialog = await openEditor(2);
    expect(within(dialog).getByRole("heading").textContent).toBe(
      "Crop and straighten page 2",
    );
    // A white photo has no edge to suggest: it opens on the whole photo.
    expect(within(dialog).getByRole("status").textContent).toBe(
      CORNERS_NOT_FOUND,
    );
    // Both left corners in by a tenth: ten Shift presses of 2%... five each.
    press(0, "ArrowRight", 5);
    press(3, "ArrowRight", 5);
    expect(within(dialog).getByRole("status").textContent).toBe(
      "Bottom left corner: 10% from the left, 100% from the top.",
    );
    apply();
    expect(screen.queryByRole("dialog")).toBeNull();
    const tiles = document.querySelectorAll("[data-scan-page]");
    expect(tiles[0]!.textContent).not.toContain("cropped");
    expect(tiles[1]!.textContent).toContain("cropped");
    expect(await pageImages()).toEqual([
      [400, 300],
      [360, 300],
    ]);
  });

  it("corners set on a turned page stay on the part of the photo they were set on", async () => {
    await mountWithPhotos(1);
    fireEvent.click(screen.getByRole("button", { name: "Rotate page 1" }));
    await openEditor(1);
    // Seen turned, the page is 300 x 400; take a fifth off its top.
    press(0, "ArrowDown", 10);
    press(1, "ArrowDown", 10);
    apply();
    // The photo's left side was at the top: it is the photo's width that went.
    await waitFor(async () => {
      const [photo] = await readScanSession();
      expect(
        photo?.corners?.map((p) => [
          Math.round(p.x * 100),
          Math.round(p.y * 100),
        ]),
      ).toEqual([
        [20, 0],
        [100, 0],
        [100, 100],
        [20, 100],
      ]);
    }, WAIT);
    expect(await pageImages()).toEqual([[300, 320]]);
  });

  it("a reload brings the corners back with the photo", async () => {
    await mountWithPhotos(1);
    await openEditor(1);
    press(0, "ArrowRight", 5);
    press(3, "ArrowRight", 5);
    apply();
    await waitFor(
      async () => expect((await readScanSession())[0]?.corners).toBeDefined(),
      WAIT,
    );
    cleanup();
    render(withAppRouter(<ScanRunner />));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restore 1 photo" }, WAIT),
    );
    await screen.findByText("page-1.png", undefined, WAIT);
    const dialog = await openEditor(1);
    expect(within(dialog).getByRole("status").textContent).toBe(CORNERS_KEPT);
    expect(corner(0).style.left).toBe("10%");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(await pageImages()).toEqual([[360, 300]]);
  });

  it("Create PDF pressed before the editor has loaded: it does not open later by itself", async () => {
    await mountWithPhotos(1);
    // Both in one go: the editor's code has not arrived in between.
    fireEvent.click(
      screen.getByRole("button", { name: "Crop and straighten page 1" }),
    );
    fireEvent.click(screen.getByRole("button", { name: SCAN_RUN_LABEL }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Back to adjust" }, WAIT),
    );
    await screen.findByText("page-1.png", undefined, WAIT);
    expect(screen.queryByRole("dialog")).toBeNull();
    // Asked for again, it opens.
    await openEditor(1);
  });

  it("a move that would cross the page is not made, and says so", async () => {
    await mountWithPhotos(1);
    const dialog = await openEditor(1);
    press(0, "ArrowDown", 60);
    expect(within(dialog).getByRole("status").textContent).toBe(
      CORNERS_REFUSED,
    );
    // Held above the bottom left corner, which is at 100%.
    expect(Number.parseFloat(corner(0).style.top)).toBeLessThan(100);
  });

  it("a drag moves the corner by as far as the pointer went", async () => {
    await mountWithPhotos(1);
    const dialog = await openEditor(1);
    vi.spyOn(corner(0).parentElement!, "getBoundingClientRect").mockReturnValue(
      new DOMRect(50, 50, 200, 100),
    );
    // Pressed 9 px off the corner itself: the corner does not jump.
    fireEvent.pointerDown(corner(0), { clientX: 59, clientY: 59 });
    fireEvent.pointerMove(corner(0), { clientX: 79, clientY: 69 });
    fireEvent.pointerUp(corner(0));
    fireEvent.pointerMove(corner(0), { clientX: 150, clientY: 100 });
    expect(Number.parseFloat(corner(0).style.left)).toBeCloseTo(10);
    expect(Number.parseFloat(corner(0).style.top)).toBeCloseTo(10);
    expect(within(dialog).getByRole("status").textContent).toBe("");
  });

  it("Use whole photo takes the crop off, and Close keeps what there was", async () => {
    await mountWithPhotos(1);
    await openEditor(1);
    press(0, "ArrowRight", 5);
    press(3, "ArrowRight", 5);
    apply();
    const tile = document.querySelector("[data-scan-page]")!;
    expect(tile.textContent).toContain("cropped");
    await openEditor(1);
    fireEvent.click(screen.getByRole("button", { name: CORNERS_WHOLE_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(tile.textContent).toContain("cropped");
    await openEditor(1);
    fireEvent.click(screen.getByRole("button", { name: CORNERS_WHOLE_LABEL }));
    apply();
    expect(tile.textContent).not.toContain("cropped");
    expect(await pageImages()).toEqual([[400, 300]]);
  });
});
