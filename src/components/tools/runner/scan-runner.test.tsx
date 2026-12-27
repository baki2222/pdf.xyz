// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { PDFDocument } from "pdf-lib";
import { resetAnnouncer } from "@/components/a11y/live-region";
import {
  currentActivity,
  resetActivityForTests,
  subscribeActivity,
} from "@/lib/activity/bus";
import { withAppRouter } from "@/tests/app-router";
import { SCAN_RUN_LABEL, ScanRunner } from "./scan-runner";
import { IDBFactory } from "fake-indexeddb";
import {
  MAX_SCAN_PAGES,
  readScanSession,
  syncScanSession,
} from "@/lib/pdf/scan-session-store";

/*
 * jsdom has no ImageBitmap and no 2D canvas, so the browser surface Scan to
 * PDF decodes photos with is stubbed per test — globals and a prototype
 * method, restored after each, never a `vi.mock` of a module: a mocked
 * `scan-browser` would leave `scan-runner.tsx` cached bound to the stub for
 * the next file (`src/tests/mock-isolation.test.ts`). While `hold` is set, a
 * decode waits for the test to release it, so Clear can be pressed while
 * Create PDF is still running.
 */
let hold = false;
const pending: (() => void)[] = [];

beforeEach(() => {
  hold = false;
  const bitmap = () => ({ width: 4, height: 3, close() {} });
  vi.stubGlobal("createImageBitmap", () =>
    hold
      ? new Promise((_, reject) => {
          pending.push(() => reject(new Error("released by the test")));
        })
      : Promise.resolve(bitmap()),
  );
  const noop = () => {};
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () =>
      ({
        fillRect: noop,
        translate: noop,
        rotate: noop,
        drawImage: noop,
        // The run reads the drawn photo back (a blank 4 x 3 page here).
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4).fill(255),
        }),
      }) as unknown as CanvasRenderingContext2D,
  );
});

afterEach(() => {
  for (const release of pending.splice(0)) release();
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

async function mountWithPhoto(name: string): Promise<void> {
  const { container } = render(withAppRouter(<ScanRunner />));
  const file = new File([new Uint8Array(PNG_1X1)], name, {
    type: "image/png",
  });
  fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: { files: [file] },
  });
  await screen.findByText(name, undefined, { timeout: 4_000 });
}

/**
 * Audit #47 (2026-11-06), review follow-up: Clear stayed live while Create
 * PDF ran, and the photos it cleared came back as "Scan saved as PDF". The
 * shared `useAsyncRun` now drops a result that lands after a reset
 * (`use-async-run.test.tsx`); this holds the button itself, through the
 * runner, so removing its hold cannot stay green.
 */
describe("Scan to PDF · Clear", () => {
  it("is held while Create PDF runs: the photos stay", async () => {
    await mountWithPhoto("receipt.png");
    hold = true;
    fireEvent.click(screen.getByRole("button", { name: SCAN_RUN_LABEL }));
    // Health check: the run really is in flight (its hold is what is tested).
    await screen.findByText("Creating PDF…", undefined, { timeout: 4_000 });
    expect(pending.length).toBe(1);
    const clear = screen.getByRole("button", { name: "Clear" });
    expect(clear.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(clear);
    expect(screen.getByText("receipt.png")).toBeTruthy();
  });

  it("control: with no run in flight, Clear removes the photos", async () => {
    await mountWithPhoto("receipt.png");
    const clear = screen.getByRole("button", { name: "Clear" });
    expect(clear.getAttribute("aria-disabled")).toBeNull();
    await act(async () => {
      fireEvent.click(clear);
    });
    expect(screen.queryByText("receipt.png")).toBeNull();
  });
});

/**
 * Perf sweep 2026-11-18, P2: a ~30 s Create PDF on 60 photos could not be
 * stopped — no Cancel, and nothing on the run path took a signal. Cancel
 * returns to the idle runner: the photos stay, no result, no error.
 */
describe("Scan to PDF · Cancel", () => {
  it("is offered while Create PDF runs and stops it with no result and no error", async () => {
    await mountWithPhoto("receipt.png");
    hold = true;
    fireEvent.click(screen.getByRole("button", { name: SCAN_RUN_LABEL }));
    await screen.findByText("Creating PDF…", undefined, { timeout: 4_000 });
    // Health check: the run really is in flight.
    expect(pending.length).toBe(1);
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel.getAttribute("aria-disabled")).toBeNull();
    await act(async () => {
      fireEvent.click(cancel);
    });
    // The decode the run was waiting on settles after the press (here, as a
    // failure): a cancelled run reports nothing either way.
    await act(async () => {
      for (const release of pending.splice(0)) release();
    });
    await screen.findByRole("button", { name: SCAN_RUN_LABEL });
    expect(screen.queryByText("Creating PDF…")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Scan saved as PDF")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.getByText("receipt.png")).toBeTruthy();
  });

  it("control: with no run in flight there is no Cancel", async () => {
    await mountWithPhoto("receipt.png");
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });
});

/**
 * Review of the first fix (2026-11-18): a Cancel pressed while "Saving the
 * PDF…" showed was ignored — nothing checked the signal after the save, so
 * "Scan saved as PDF" was drawn anyway (12 x 12 MP photos, a Cancel in the
 * frame that showed the save: 1 result after Cancel). And once the run
 * stopped, the Cancel button the keyboard was on unmounted and focus fell
 * to the top of the page; and the stopped run told the masthead and a
 * hidden tab's title "done". Here the real run goes all the way to the save
 * on a 4 x 3 photo, and the save is held until the test lets it go.
 */
describe("Scan to PDF · Cancel while the PDF is being saved", () => {
  async function holdSave() {
    const realSave = PDFDocument.prototype.save;
    const held: { saves: number; release: () => void } = {
      saves: 0,
      release: () => {},
    };
    vi.spyOn(PDFDocument.prototype, "save").mockImplementation(function (
      this: PDFDocument,
      ...args: Parameters<PDFDocument["save"]>
    ) {
      held.saves += 1;
      return new Promise<Uint8Array>((resolve) => {
        held.release = () => resolve(realSave.apply(this, args));
      });
    });
    return held;
  }

  it("shows no result, reports no 'done', and puts the keyboard on Create PDF", async () => {
    const held = await holdSave();
    await mountWithPhoto("receipt.png");
    fireEvent.click(screen.getByRole("button", { name: SCAN_RUN_LABEL }));
    await screen.findByText("Saving the PDF…", undefined, { timeout: 4_000 });
    // Health check: the run is inside the save the test is holding.
    expect(held.saves).toBe(1);
    const cancel = screen.getByRole("button", { name: "Cancel" });
    cancel.focus();
    await act(async () => {
      fireEvent.click(cancel);
    });
    await act(async () => {
      held.release();
    });
    await waitFor(
      () => expect(screen.queryByText("Creating PDF…")).toBeNull(),
      { timeout: 4_000 },
    );
    expect(screen.queryByText("Scan saved as PDF")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(currentActivity().state).toBe("idle");
    // The focus moves in an effect, after the words have gone.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: SCAN_RUN_LABEL }),
      ),
    );
    expect(screen.getByText("receipt.png")).toBeTruthy();
  });

  it("a Cancel after the save finished but before the result is drawn: still no result", async () => {
    // Found in the browser on the fix (the reviewer's probe, 12 x 12 MP): the
    // save had finished and the run returned, but the screen still showed
    // "Saving the PDF…" and Cancel until the next render; a Cancel in that
    // frame was ignored. The run reports "done" in exactly that gap (after
    // its result is set, before React draws it), so the press goes there.
    const held = await holdSave();
    await mountWithPhoto("receipt.png");
    let pressed = 0;
    const stop = subscribeActivity((activity) => {
      if (activity.state !== "done") return;
      const cancel = screen.queryByRole("button", { name: "Cancel" });
      if (cancel) {
        pressed += 1;
        cancel.focus();
        fireEvent.click(cancel);
      }
    });
    try {
      fireEvent.click(screen.getByRole("button", { name: SCAN_RUN_LABEL }));
      await screen.findByText("Saving the PDF…", undefined, {
        timeout: 4_000,
      });
      await act(async () => {
        held.release();
      });
      await waitFor(
        () => expect(screen.queryByText("Creating PDF…")).toBeNull(),
        { timeout: 4_000 },
      );
    } finally {
      stop();
    }
    // Health check: Cancel really was pressed, in that gap.
    expect(pressed).toBe(1);
    expect(screen.queryByText("Scan saved as PDF")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: SCAN_RUN_LABEL }),
    );
    expect(screen.getByText("receipt.png")).toBeTruthy();
  });

  it("control: left alone, the same held save ends in the result", async () => {
    const held = await holdSave();
    await mountWithPhoto("receipt.png");
    fireEvent.click(screen.getByRole("button", { name: SCAN_RUN_LABEL }));
    await screen.findByText("Saving the PDF…", undefined, { timeout: 4_000 });
    expect(held.saves).toBe(1);
    await act(async () => {
      held.release();
    });
    await screen.findByText("Scan saved as PDF", undefined, {
      timeout: 4_000,
    });
    expect(currentActivity().state).toBe("done");
  });
});

/**
 * Audit scan-to-pdf#3 (2026-11-29): only JPG and PNG were taken, although the
 * scan path decodes every photo through the browser. A WebP, GIF or BMP is
 * now a page like any other; a file that is not a photo is still refused.
 */
describe("Scan to PDF · photo formats", () => {
  const WEBP_HEAD = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 1, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
    0x38, 0x20,
  ]);

  async function add(
    name: string,
    type: string,
    bytes: Uint8Array<ArrayBuffer>,
  ) {
    const { container } = render(withAppRouter(<ScanRunner />));
    const file = new File([bytes], name, { type });
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });
  }

  it("takes a WebP photo as a page", async () => {
    await add("receipt.webp", "image/webp", WEBP_HEAD);
    await screen.findByText("receipt.webp", undefined, { timeout: 4_000 });
    expect(screen.getByText("1 page")).toBeTruthy();
  });

  it("control: a text file is still refused, naming the formats taken", async () => {
    await add("notes.txt", "text/plain", new TextEncoder().encode("hello"));
    await screen.findByText(
      "notes.txt: Choose JPG, PNG, WebP, GIF or BMP photos.",
      undefined,
      { timeout: 4_000 },
    );
  });
});

/**
 * Audit scan-to-pdf#2 (2026-11-29): on a computer, Take photo opened only the
 * file picker. With a mouse pointer and a camera API it now asks for the
 * camera and opens a live view; when the camera is refused or missing it
 * says so plainly and offers the file picker. jsdom has neither API, so both
 * are stubbed per test (globals, never a module mock).
 */
describe("Scan to PDF · webcam", () => {
  function desktopWith(getUserMedia: () => Promise<unknown>) {
    vi.stubGlobal(
      "matchMedia",
      (query: string) =>
        ({
          matches: query === "(pointer: fine)",
          media: query,
          addEventListener() {},
          removeEventListener() {},
        }) as unknown as MediaQueryList,
    );
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn(getUserMedia) },
    });
  }
  afterEach(() => {
    Reflect.deleteProperty(navigator, "mediaDevices");
  });

  it("opens a live camera view when the camera is allowed", async () => {
    const stop = vi.fn();
    desktopWith(() => Promise.resolve({ getTracks: () => [{ stop }] }));
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    render(withAppRouter(<ScanRunner />));
    fireEvent.click(screen.getByRole("button", { name: "Take photo" }));
    await screen.findByRole("group", { name: "Camera" }, { timeout: 4_000 });
    expect(screen.getByRole("button", { name: "Capture page" })).toBeTruthy();
    expect(
      (navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>).mock
        .calls[0]![0],
    ).toMatchObject({ audio: false });
    // Done closes the view and turns the camera off.
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(stop).toHaveBeenCalled(), { timeout: 4_000 });
    expect(screen.queryByRole("group", { name: "Camera" })).toBeNull();
  });

  it("falls back to the file picker, saying why, when the camera is refused", async () => {
    desktopWith(() =>
      Promise.reject(new DOMException("denied", "NotAllowedError")),
    );
    const { container } = render(withAppRouter(<ScanRunner />));
    const picker = container.querySelector<HTMLInputElement>(
      "input[data-scan-camera]",
    )!;
    const opened = vi.spyOn(picker, "click");
    fireEvent.click(screen.getByRole("button", { name: "Take photo" }));
    const alert = await screen.findByRole("alert", undefined, {
      timeout: 4_000,
    });
    expect(alert.textContent).toContain("The camera was not allowed");
    fireEvent.click(
      screen.getByRole("button", { name: "Choose photos instead" }),
    );
    expect(opened).toHaveBeenCalledTimes(1);
  });

  /*
   * Review of lane w1 (2026-11-29), finding 9: Permissions-Policy is fixed
   * when a document loads, so a visit that reached the scan page by an
   * in-site link kept camera=() from the first page, and the page told the
   * reader to change their browser's site settings — which cannot help. A
   * document whose policy turns the camera off now says something true.
   */
  it("says the page could not use the camera when the document's policy turns it off", async () => {
    desktopWith(() =>
      Promise.reject(new DOMException("policy", "NotAllowedError")),
    );
    Object.defineProperty(document, "featurePolicy", {
      configurable: true,
      value: { allowsFeature: (f: string) => f !== "camera" },
    });
    try {
      render(withAppRouter(<ScanRunner />));
      fireEvent.click(screen.getByRole("button", { name: "Take photo" }));
      const alert = await screen.findByRole("alert", undefined, {
        timeout: 4_000,
      });
      expect(alert.textContent).toContain(
        "This page could not use the camera. Reload the page",
      );
      expect(alert.textContent).not.toContain("site settings");
    } finally {
      Reflect.deleteProperty(document, "featurePolicy");
    }
  });

  /*
   * Finding 11: the live view ignored the run's hold. Before the webcam, the
   * camera button was held while Create PDF ran; "Capture page" was not, so
   * a page captured mid-run joined the list but not the PDF the run had
   * already read, and Download then deleted it from the kept session.
   */
  it("holds Capture page while Create PDF runs", async () => {
    desktopWith(() => Promise.resolve({ getTracks: () => [{ stop() {} }] }));
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(
      4,
    );
    vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(
      3,
    );
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
      function (callback: BlobCallback) {
        callback(new Blob([new Uint8Array(PNG_1X1)], { type: "image/jpeg" }));
      },
    );
    await mountWithPhoto("receipt.png");
    fireEvent.click(screen.getByRole("button", { name: /^Take photo/ }));
    const camera = await screen.findByRole(
      "group",
      { name: "Camera" },
      { timeout: 4_000 },
    );
    fireEvent.loadedData(camera.querySelector("video")!);
    const capture = screen.getByRole("button", { name: "Capture page" });
    expect(capture.getAttribute("aria-disabled")).toBeNull();
    hold = true;
    fireEvent.click(screen.getByRole("button", { name: SCAN_RUN_LABEL }));
    await screen.findByText("Creating PDF…", undefined, { timeout: 4_000 });
    expect(capture.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      fireEvent.click(capture);
    });
    // Nothing was captured: no photo is being read, and the list is one page.
    expect(screen.queryByText(/^Reading \d+ photo/)).toBeNull();
    expect(document.querySelectorAll("[data-scan-page]")).toHaveLength(1);
  });

  it("control: on a touch phone the button opens the file input directly", async () => {
    vi.stubGlobal(
      "matchMedia",
      () => ({ matches: false }) as unknown as MediaQueryList,
    );
    const { container } = render(withAppRouter(<ScanRunner />));
    const picker = container.querySelector<HTMLInputElement>(
      "input[data-scan-camera]",
    )!;
    const opened = vi.spyOn(picker, "click");
    fireEvent.click(screen.getByRole("button", { name: "Take photo" }));
    expect(opened).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("group", { name: "Camera" })).toBeNull();
  });
});

/**
 * Audit scan-to-pdf#4 (2026-11-29): no page ceiling, and the photos lived
 * only in React state, so a reload or a crashed tab lost the scan. A real
 * (fake) IndexedDB is installed as this test's global; the jsdom default has
 * none, which is the private-window case every other test here runs in.
 */
describe("Scan to PDF · kept session and page ceiling", () => {
  const png = (name: string) =>
    new File([new Uint8Array(PNG_1X1)], name, { type: "image/png" });

  it("offers an unfinished scan back, in its order, and Discard deletes it", async () => {
    const factory = new IDBFactory();
    vi.stubGlobal("indexedDB", factory);
    await syncScanSession(
      [
        { id: "p1", file: png("first.png"), turns: 0 },
        { id: "p2", file: png("second.png"), turns: 1 },
      ],
      new Set(),
      factory,
    );
    render(withAppRouter(<ScanRunner />));
    const restore = await screen.findByRole(
      "button",
      { name: "Restore 2 photos" },
      { timeout: 4_000 },
    );
    fireEvent.click(restore);
    await screen.findByText("second.png", undefined, { timeout: 4_000 });
    const names = [...document.querySelectorAll("[data-scan-page]")].map(
      (li) => li.textContent,
    );
    expect(names[0]).toContain("first.png");
    expect(names[1]).toContain("second.png");
    cleanup();

    // A second visit: offered again (nothing downloaded), then discarded.
    render(withAppRouter(<ScanRunner />));
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "Discard" },
        { timeout: 4_000 },
      ),
    );
    await waitFor(
      async () => expect(await readScanSession(factory)).toEqual([]),
      { timeout: 4_000 },
    );
  });

  it("deletes the kept photos once the PDF is downloaded", async () => {
    const factory = new IDBFactory();
    vi.stubGlobal("indexedDB", factory);
    // The download's object URL (jsdom has none): spied, restored after.
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:scan-download");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    await mountWithPhoto("receipt.png");
    await waitFor(
      async () => expect(await readScanSession(factory)).toHaveLength(1),
      { timeout: 4_000 },
    );
    fireEvent.click(screen.getByRole("button", { name: SCAN_RUN_LABEL }));
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "Download PDF" },
        { timeout: 4_000 },
      ),
    );
    await waitFor(
      async () => expect(await readScanSession(factory)).toEqual([]),
      { timeout: 4_000 },
    );
  });

  /*
   * Review of lane w1 (2026-11-29), finding 2: only the Download button
   * deleted the kept photos, so a reader who pressed "Continue with" (OCR,
   * Compress, ...) was offered the finished scan back as unfinished on the
   * next visit. They are deleted once the PDF is made, whatever happens next;
   * going Back to adjust keeps them again, since the scan is open once more.
   */
  it("deletes the kept photos once the PDF is made, and keeps them again on Back to adjust", async () => {
    const factory = new IDBFactory();
    vi.stubGlobal("indexedDB", factory);
    await mountWithPhoto("receipt.png");
    await waitFor(
      async () => expect(await readScanSession(factory)).toHaveLength(1),
      { timeout: 4_000 },
    );
    fireEvent.click(screen.getByRole("button", { name: SCAN_RUN_LABEL }));
    await screen.findByText("Scan saved as PDF", undefined, { timeout: 4_000 });
    // No Download pressed: a carry to the next tool leaves the same way.
    await waitFor(
      async () => expect(await readScanSession(factory)).toEqual([]),
      { timeout: 4_000 },
    );
    fireEvent.click(screen.getByRole("button", { name: "Back to adjust" }));
    await waitFor(
      async () => expect(await readScanSession(factory)).toHaveLength(1),
      { timeout: 4_000 },
    );
  });

  /*
   * Findings 4 and 13: while the Restore offer was unanswered nothing was
   * written, so new photos were lost on the next reload (the crash the
   * feature exists for) — and the comment that said the old photos were
   * protected had no test: removing the hold stayed green, and then a new
   * photo overwrote the old scan. Now the new photos are kept WITH the old
   * ones, and the next offer counts both.
   */
  it("keeps photos added while the offer is unanswered, beside the old scan", async () => {
    const factory = new IDBFactory();
    vi.stubGlobal("indexedDB", factory);
    await syncScanSession(
      [
        { id: "p1", file: png("first.png"), turns: 0 },
        { id: "p2", file: png("second.png"), turns: 0 },
      ],
      new Set(),
      factory,
    );
    const { container } = render(withAppRouter(<ScanRunner />));
    await screen.findByRole(
      "button",
      { name: "Restore 2 photos" },
      { timeout: 4_000 },
    );
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [png("new-a.png"), png("new-b.png")] },
    });
    await screen.findByText("new-b.png", undefined, { timeout: 4_000 });
    await waitFor(
      async () =>
        expect(
          (await readScanSession(factory)).map((p) => p.file.name),
        ).toEqual(["first.png", "second.png", "new-a.png", "new-b.png"]),
      { timeout: 4_000 },
    );
    cleanup();
    // The reload: the offer counts all four, and Restore brings them back.
    render(withAppRouter(<ScanRunner />));
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "Restore 4 photos" },
        { timeout: 4_000 },
      ),
    );
    await screen.findByText("new-b.png", undefined, { timeout: 4_000 });
    expect(document.querySelectorAll("[data-scan-page]")).toHaveLength(4);
  });

  it("control: Restore after adding photos puts the old scan first, each page once", async () => {
    const factory = new IDBFactory();
    vi.stubGlobal("indexedDB", factory);
    await syncScanSession(
      [{ id: "p1", file: png("first.png"), turns: 0 }],
      new Set(),
      factory,
    );
    const { container } = render(withAppRouter(<ScanRunner />));
    const restore = await screen.findByRole(
      "button",
      { name: "Restore 1 photo" },
      { timeout: 4_000 },
    );
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [png("new-a.png")] },
    });
    await screen.findByText("new-a.png", undefined, { timeout: 4_000 });
    fireEvent.click(restore);
    await screen.findByText("first.png", undefined, { timeout: 4_000 });
    const names = [...document.querySelectorAll("[data-scan-page]")].map(
      (li) => li.textContent ?? "",
    );
    expect(names).toHaveLength(2);
    expect(names[0]).toContain("first.png");
    expect(names[1]).toContain("new-a.png");
    await waitFor(
      async () =>
        expect(
          (await readScanSession(factory)).map((p) => p.file.name),
        ).toEqual(["first.png", "new-a.png"]),
      { timeout: 4_000 },
    );
  });

  /*
   * Finding 10: the room was worked out from committed pages only, so two
   * picks that overlapped (a second drop while the first was still being
   * read) both saw the full room: 60 + 60 gave 120 pages. Photos still being
   * read now hold their place.
   */
  it("holds the ceiling across two picks that overlap", async () => {
    const { container } = render(withAppRouter(<ScanRunner />));
    const input = container.querySelector('input[type="file"]')!;
    const batch = (tag: string) =>
      Array.from({ length: 60 }, (_, i) => png(`${tag}${i + 1}.png`));
    fireEvent.change(input, { target: { files: batch("a") } });
    fireEvent.change(input, { target: { files: batch("b") } });
    await screen.findByText("a60.png", undefined, { timeout: 10_000 });
    await screen.findByText("b40.png", undefined, { timeout: 10_000 });
    await waitFor(
      () => expect(screen.queryByText(/^Reading \d+ photo/)).toBeNull(),
      { timeout: 10_000 },
    );
    expect(document.querySelectorAll("[data-scan-page]")).toHaveLength(
      MAX_SCAN_PAGES,
    );
    // The 20 turned away are named.
    expect(
      screen.getByText((text) =>
        text.includes("b41.png: This scan already has"),
      ),
    ).toBeTruthy();
  }, 30_000);

  it("warns near the ceiling and turns away photos past it", async () => {
    const { container } = render(withAppRouter(<ScanRunner />));
    const files = Array.from({ length: MAX_SCAN_PAGES + 1 }, (_, i) =>
      png(`p${i + 1}.png`),
    );
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files },
    });
    await screen.findByText(`p${MAX_SCAN_PAGES}.png`, undefined, {
      timeout: 10_000,
    });
    expect(document.querySelectorAll("[data-scan-page]")).toHaveLength(
      MAX_SCAN_PAGES,
    );
    expect(
      screen.getByText((text) =>
        text.includes(`p${MAX_SCAN_PAGES + 1}.png: This scan already has`),
      ),
    ).toBeTruthy();
    expect(
      document.querySelector("[data-scan-ceiling]")?.textContent,
    ).toContain(`the most one scan holds`);
  }, 30_000);
});
