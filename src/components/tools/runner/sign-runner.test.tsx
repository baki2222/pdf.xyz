// @vitest-environment jsdom
// @native-canvas
/**
 * Sign PDF's signature panel, driven the way a person drives it.
 *
 * SINCE 2026-10-24 Sign PDF opens the shared editor on its Sign tool, and the
 * signature is made in its panel (`editor/signature-panel.tsx`): the sources
 * are tabs, not radios, and the panel's "Use signature" hands the signature
 * to the page, where the form's "Sign PDF" button used to place it. The three
 * properties below are the form's, kept and driven through the panel.
 *
 * The audit (at 67e8d0f): switching from Draw to another source and back
 * remounted the signature pad empty, while the drawing it had exported stayed
 * the active signature — so the pad showed nothing, its Clear button was
 * disabled, and Run would still place the old drawing. The pad now stays
 * mounted (hidden) while another source is shown.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { withAppRouter } from "@/tests/app-router";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  PDFArray,
  PDFDocument,
  PDFName,
  PDFRawStream,
  decodePDFRawStream,
} from "pdf-lib";
import { SignRunner } from "./sign-runner";

// The router comes from its context (`withAppRouter`), not a module mock:
// under isolate:false a runner another file imported first stays cached bound
// to the real `next/navigation`, and a mock here would never reach it.

afterEach(() => {
  cleanup();
});

/**
 * Every wait here that passed none of its own: a decode across the image
 * pipeline's lazy chunks (cold per file in the native-canvas project), the
 * editor's status line, a page's pointer handling.
 *
 * CI: five wait-headroom blocks saw the two checkbox waits (:225 and :293
 * on main) take, slowest first, 1855/1826 ms (run 44931945692, main at
 * eea2c3ca), 1059/1278 (44941026100), 881/1264 (44938151052), 1097/1212
 * (44917160721) and 1101/1068 (44924793701): nearly every time past the 1 s
 * default they ran under, and 1.7x apart between consecutive runs. 5 s is
 * 2.7x the slowest, kept above 2x against that spread (review of lane 3:
 * 4 s was 2.16x from three samples), and below every test's own timeout
 * (20 s or more), so a wait that times out fails with its DOM dump, not
 * "test timed out". Re-harvest it first if these waits grow.
 */
const WAIT_MS = 5_000;
/**
 * The decode-and-encode waits, 5 s on main: the second upload's (:260 on
 * main) took 2815 ms in run 44931945692 — 56% of 5 s, under the 2x this
 * programme holds a bound to; the other four blocks did not list it, so it
 * stayed under 2.5 s there. One high sample, so 7 s (2.5x), below the
 * tests' 30 s.
 */
const ENCODE_MS = 7_000;

async function openSignRunner() {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const bytes = await doc.save();
  const file = new File([bytes.slice().buffer], "contract.pdf", {
    type: "application/pdf",
  });
  const { container } = render(withAppRouter(<SignRunner />));
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  expect(input, "the dropzone's file input").not.toBeNull();
  fireEvent.change(input!, { target: { files: [file] } });
  // The editor opens with the signature panel showing.
  await screen.findByRole("tab", { name: "Draw" }, { timeout: 8000 });
}

const source = (name: string) =>
  fireEvent.click(screen.getByRole("tab", { name }));

/** Press "Use signature": the panel's equivalent of the form's Run. */
const useSignature = () =>
  fireEvent.click(screen.getByRole("button", { name: "Use signature" }));

/** The signature is ready to place (the panel closed and says so). */
const placing = () =>
  screen.queryByText("Tap or click a page to place your signature.") !== null;

describe("Sign PDF signature panel", () => {
  it("keeps the drawing pad — and what is drawn on it — across source switches", async () => {
    await openSignRunner();
    source("Draw");
    const pad = screen.getByLabelText("Signature drawing area");
    expect(pad).toBeVisible();

    source("Type");
    // Still the same element, only hidden: its pixels (and Clear) survive.
    expect(pad.isConnected).toBe(true);
    expect(pad).not.toBeVisible();
    // jsdom's toBeVisible reads the `hidden` ATTRIBUTE; a browser applies it
    // through CSS, where a `display: flex` class on the same element competes
    // with it. The hidden wrapper carries no display class at all.
    const hiddenWrapper = pad.closest("[hidden]");
    expect(hiddenWrapper, "the pad's hidden wrapper").not.toBeNull();
    expect(hiddenWrapper!.className).not.toMatch(/\b(flex|grid|block)\b/);

    source("Draw");
    expect(screen.getByLabelText("Signature drawing area")).toBe(pad);
    expect(pad).toBeVisible();
    // openSignRunner's own wait is 8 s, past vitest's 5 s default.
  }, 20_000);
});

/* ------------------------------------------------------------------ *
 *  An uploaded photo, through the runner's real decode and encode
 * ------------------------------------------------------------------ */

/**
 * jsdom has no image decoder and no canvas. These stand-ins serve what a
 * browser would — a phone photo's pixels at whatever size the runner asks to
 * draw it — and record what the runner decodes at and encodes. The pixel logic
 * between the two (`signature-image.ts`) runs for real.
 */
const PHOTO = { width: 8000, height: 6000 };
/** Ink as a fraction of the photo, so it lands the same at any decode size. */
const INK_FRAC = { x: 0.25, y: 0.4, width: 0.5, height: 0.1 };

function photoPixels(width: number, height: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  const x0 = Math.round(width * INK_FRAC.x);
  const x1 = Math.round(width * (INK_FRAC.x + INK_FRAC.width));
  const y0 = Math.round(height * INK_FRAC.y);
  const y1 = Math.round(height * (INK_FRAC.y + INK_FRAC.height));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const ink = x >= x0 && x < x1 && y >= y0 && y < y1;
      data.set(
        ink ? [20, 40, 160, 255] : [190, 188, 184, 255],
        (y * width + x) * 4,
      );
    }
  }
  return data;
}

class FakeImageData {
  constructor(
    public data: Uint8ClampedArray,
    public width: number,
    public height: number,
  ) {}
}

/** The photo the NEXT decode will see; a test may swap it between uploads. */
let photo = { ...PHOTO };
/** When set, decodes wait here until the test releases them. */
let held: (() => void)[] | null = null;

class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = photo.width;
  naturalHeight = photo.height;
  width = photo.width;
  height = photo.height;
  set src(_: string) {
    const load = () => this.onload?.();
    if (held) held.push(load);
    else queueMicrotask(load);
  }
}

function stubBrowserImaging() {
  const decodedAt: { width: number; height: number }[] = [];
  const encoded: { width: number; height: number; type: string }[] = [];
  vi.stubGlobal("Image", FakeImage);
  vi.stubGlobal("ImageData", FakeImageData);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:stub");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    function (this: HTMLCanvasElement) {
      return {
        drawImage: (_img: unknown, _x: number, _y: number, w = 0, h = 0) => {
          decodedAt.push({ width: w, height: h });
          expect([w, h]).toEqual([this.width, this.height]);
        },
        getImageData: () => ({
          data: photoPixels(this.width, this.height),
          width: this.width,
          height: this.height,
        }),
        putImageData: () => {},
      } as unknown as CanvasRenderingContext2D;
    } as never,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    cb: BlobCallback,
    type?: string,
  ) {
    encoded.push({
      width: this.width,
      height: this.height,
      type: type ?? "image/png",
    });
    cb(new Blob([new Uint8Array([1, 2, 3])], { type }));
  });
  return { decodedAt, encoded };
}

/** Width / height of what was encoded, for an upload of `p` (see INK_FRAC). */
const encodedAspect = (p: { width: number; height: number }) => {
  const scale = 3000 / Math.max(p.width, p.height);
  const w = p.width * scale * INK_FRAC.width;
  const h = p.height * scale * INK_FRAC.height;
  const pad = Math.max(w, h) * 0.03;
  return (w + 2 * pad) / (h + 2 * pad);
};

const uploadSignature = (name: string) => {
  const input = document.querySelector<HTMLInputElement>(
    '[aria-label="Create a signature"] input[type="file"]',
  );
  expect(input, "the signature image input").not.toBeNull();
  fireEvent.change(input!, {
    target: {
      files: [
        new File([new Uint8Array([0xff, 0xd8])], name, { type: "image/jpeg" }),
      ],
    },
  });
};

describe("Sign PDF, uploading a phone photo of a signature", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    photo = { ...PHOTO };
    held = null;
  });

  // Its own waits are bounded at 5 s each (four of them), so vitest's 5 s
  // default for the whole test could not hold them: on CI's loaded runner it
  // timed out three times in a week (2026-10-24 to 10-30, PRs #211 #225),
  // always at the test level, never at a wait. 30 s, as #189 gave its peers.
  it("a second upload replaces the first — even if the paper toggle moves while it decodes", async () => {
    await openSignRunner();
    const { encoded } = stubBrowserImaging();
    source("Upload");
    uploadSignature("first.jpg");
    const keep = await screen.findByRole(
      "checkbox",
      {
        name: "Remove paper background",
      },
      { timeout: WAIT_MS },
    );
    await vi.waitFor(() => expect(encoded.length).toBe(1), {
      timeout: ENCODE_MS,
    });
    expect(encoded[0]!.width / encoded[0]!.height).toBeCloseTo(
      encodedAspect(PHOTO),
      1,
    );
    // WAS: the form's "Sign PDF" button, blocked by aria-disabled until a
    // signature existed. Now "Use signature" refuses with a message when there
    // is no prepared picture — read before pressing it for real, below.

    // A different photo, whose decode the test holds open.
    const second = { width: 4000, height: 4000 };
    expect(encodedAspect(second)).not.toBeCloseTo(encodedAspect(PHOTO), 1);
    photo = second;
    held = [];
    uploadSignature("second.jpg");

    // While it decodes, the FIRST signature must not be the one used.
    await vi.waitFor(() => expect(held!.length).toBe(1), {
      timeout: ENCODE_MS,
    });
    useSignature();
    expect(
      await screen.findByText(
        "Choose a picture of your signature first.",
        {},
        { timeout: WAIT_MS },
      ),
      "the previous file would have been used",
    ).toBeInTheDocument();
    expect(placing()).toBe(false);

    // The person keeps the paper while the new file is still decoding.
    fireEvent.click(keep);
    const release = held!;
    held = null;
    release.forEach((load) => load());

    // The second file lands, honouring the toggle; the first is not re-encoded.
    await vi.waitFor(() => expect(encoded.length).toBe(2), {
      timeout: ENCODE_MS,
    });
    expect(
      encoded.slice(1).map((e) => ({
        type: e.type,
        aspect: Number((e.width / e.height).toFixed(1)),
      })),
    ).toEqual([
      { type: "image/jpeg", aspect: Number(encodedAspect(second).toFixed(1)) },
    ]);
    // Positive control: once its preview shows, it is the one used.
    await screen.findByAltText("Signature preview", {}, { timeout: WAIT_MS });
    useSignature();
    await vi.waitFor(() => expect(placing()).toBe(true), {
      timeout: ENCODE_MS,
    });
  }, 30_000);

  it("decodes at a bounded size, crops to the ink, and keys out the paper — or keeps it as a JPEG", async () => {
    await openSignRunner();
    const { decodedAt, encoded } = stubBrowserImaging();
    source("Upload");
    const input = document.querySelector<HTMLInputElement>(
      '[aria-label="Create a signature"] input[type="file"]',
    );
    expect(input, "the signature image input").not.toBeNull();
    fireEvent.change(input!, {
      target: {
        files: [
          new File([new Uint8Array([0xff, 0xd8])], "sig.jpg", {
            type: "image/jpeg",
          }),
        ],
      },
    });

    const keep = await screen.findByRole(
      "checkbox",
      {
        name: "Remove paper background",
      },
      { timeout: WAIT_MS },
    );
    expect(keep).toBeChecked();

    // Decoded at 3000 px on the long side, not the photo's 8000.
    expect(decodedAt).toEqual([{ width: 3000, height: 2250 }]);

    // Encoded: the ink (1500 × 225 at that size) plus 3 % of 1500 = 45 px on
    // each side, bounded to 1200 px — as a PNG, because the paper is now
    // transparent. The whole photo would have been 3000 × 2250.
    await vi.waitFor(() => expect(encoded.length).toBe(1), {
      timeout: ENCODE_MS,
    });
    const keyed = encoded[0]!;
    expect(keyed.type).toBe("image/png");
    expect(keyed.width).toBe(1200);
    expect(keyed.width / keyed.height).toBeCloseTo((1500 + 90) / (225 + 90), 1);

    // Paper kept: still cropped and bounded, but a JPEG — not a lossless PNG
    // of a photograph.
    fireEvent.click(keep);
    await vi.waitFor(() => expect(encoded.length).toBe(2), {
      timeout: ENCODE_MS,
    });
    expect(encoded[1]).toEqual({ ...keyed, type: "image/jpeg" });
    expect(screen.getByAltText("Signature preview")).toBeInTheDocument();
    // Budget, not assertion (2026-10-30): up to 3.4 s on CI's slower 4-vCPU
    // runners in the full unit run (26 logs, 10-24..10-30), against vitest's
    // 5-second default. The work is the same; the runner is not.
    // `src/tests/timeout-headroom.ts` names the next test past half its budget
    // on every CI run.
  }, 30_000);
});

/**
 * Audit #50 (sign-pdf, 2026-11-06): "Save for next time" with a browser that
 * refuses to store it. The panel closes on "Use signature", so the editor's
 * status line is the only place the reader can learn the signature was NOT
 * kept. The panel's own test pins what it hands `onReady`; this pins what the
 * editor then says — the half a revert could take away with every unit green.
 */
describe("Sign PDF says when 'Save for next time' could not save", () => {
  const editorSaid = () =>
    screen
      .getAllByRole("status")
      .map((node) => node.textContent ?? "")
      .find((text) => text.startsWith("Signature ready"));

  async function typeAndUse() {
    await openSignRunner();
    source("Type");
    fireEvent.change(screen.getByLabelText("Your name"), {
      target: { value: "Ada Lovelace" },
    });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Save for next time" }),
    );
    // "Use signature", pressed directly: the file's `useSignature` helper is
    // a hook by name to the linter when called from another helper.
    fireEvent.click(screen.getByRole("button", { name: "Use signature" }));
    await vi.waitFor(() => expect(editorSaid()).toBeDefined(), {
      timeout: WAIT_MS,
    });
    return editorSaid()!;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    try {
      localStorage.clear();
    } catch {
      // nothing to clear
    }
  });

  it("storage that throws on save: the status line says it was not saved", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    const said = await typeAndUse();
    expect(said).toMatch(/^Signature ready: tap or click a page to place it\./);
    expect(said).toMatch(/couldn.t be saved for next time/);
    expect(said).toMatch(/storage is full or blocked/);
  }, 20_000);

  it("CONTROL: storage that keeps it — no notice", async () => {
    const said = await typeAndUse();
    // The way on by keyboard is part of it since wave 14, forms-5: this line is
    // what a screen reader says, and it named only a tap or a click.
    expect(said).toBe(
      "Signature ready: tap or click a page to place it. Or press Enter, then move it with the arrow keys.",
    );
    // Health check: the save really happened, so the control is not vacuous.
    expect(localStorage.length).toBeGreaterThan(0);
  }, 20_000);
});

/*
 * Audit sign-pdf#6 and #2 (2026-11-06), driven through the real runner: a
 * typed signature in blue, placed once, repeated on all pages with "Repeat
 * on", applied — and read back out of the file Apply & download writes.
 */
describe("Sign PDF repeats a signature on every page", () => {
  afterEach(() => vi.restoreAllMocks());

  it("one placement + Repeat on All pages draws it on each page, in the chosen ink", async () => {
    const doc = await PDFDocument.create();
    for (let i = 0; i < 3; i += 1) doc.addPage([612, 792]);
    const file = new File([(await doc.save()).slice().buffer], "lease.pdf", {
      type: "application/pdf",
    });
    const blobs: Blob[] = [];
    const realCreate = URL.createObjectURL;
    vi.spyOn(URL, "createObjectURL").mockImplementation((b) => {
      if (b instanceof Blob && b.type === "application/pdf") blobs.push(b);
      return realCreate ? realCreate.call(URL, b) : "blob:mock";
    });
    const { container } = render(withAppRouter(<SignRunner />));
    const input =
      container.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(input!, { target: { files: [file] } });
    await screen.findByRole("tab", { name: "Draw" }, { timeout: 8000 });

    source("Type");
    fireEvent.change(screen.getByLabelText("Your name"), {
      target: { value: "Ada Lovelace" },
    });
    fireEvent.click(screen.getByRole("radio", { name: "Blue" }));
    fireEvent.click(screen.getByRole("button", { name: "Use signature" }));
    const page1 = await screen.findByRole(
      "group",
      { name: "Page 1 of 3" },
      { timeout: 8000 },
    );
    await vi.waitFor(
      () => {
        fireEvent.pointerDown(page1, { button: 0, clientX: 5, clientY: 5 });
        expect(screen.getByLabelText("Repeat on")).toBeTruthy();
      },
      { timeout: WAIT_MS },
    );
    fireEvent.click(screen.getByRole("button", { name: "Repeat" }));
    fireEvent.click(screen.getByRole("button", { name: /Apply & download/ }));
    await vi.waitFor(() => expect(blobs.length).toBeGreaterThan(0), {
      timeout: 15000,
    });

    const out = await PDFDocument.load(
      new Uint8Array(await blobs.at(-1)!.arrayBuffer()),
    );
    const texts = out.getPages().map((p) => {
      const c = p.node.get(PDFName.of("Contents"));
      const refs = c instanceof PDFArray ? c.asArray() : c ? [c] : [];
      return refs
        .map((r) =>
          new TextDecoder("latin1").decode(
            decodePDFRawStream(out.context.lookup(r) as PDFRawStream).decode(),
          ),
        )
        .join("\n");
    });
    // Each page shows the name, filled blue (#1d4ed8 = .1137 .3059 .8471).
    for (const [i, t] of texts.entries()) {
      expect(t, `page ${i + 1}`).toMatch(/\bTj\b|\bTJ\b/);
      expect(t, `page ${i + 1}`).toMatch(/0?\.11\d* 0?\.30\d* 0?\.84\d* rg/);
    }
  }, 60_000);
});

/*
 * Audit sign-pdf#5 (2026-11-06), driven through the real runner: a PDF the
 * other party signed with a certificate, countersigned here. The download
 * must keep every byte their signature covers — the edit is appended.
 */
describe("Sign PDF countersigns without breaking an earlier signature", () => {
  afterEach(() => vi.restoreAllMocks());

  it("Apply & download appends to a signed file: its signed bytes survive", async () => {
    const { signedPdf, signedRanges, hashedBytes } =
      await import("@/tests/signed-pdf");
    const original = await signedPdf({ signatures: 1 });
    const file = new File([original.slice().buffer], "nda.pdf", {
      type: "application/pdf",
    });
    const blobs: Blob[] = [];
    const realCreate = URL.createObjectURL;
    vi.spyOn(URL, "createObjectURL").mockImplementation((b) => {
      if (b instanceof Blob && b.type === "application/pdf") blobs.push(b);
      return realCreate ? realCreate.call(URL, b) : "blob:mock";
    });
    const { container } = render(withAppRouter(<SignRunner />));
    fireEvent.change(
      container.querySelector<HTMLInputElement>('input[type="file"]')!,
      { target: { files: [file] } },
    );
    await screen.findByRole("tab", { name: "Draw" }, { timeout: 8000 });
    expect(
      container.querySelector('[data-signed-input-notice="appended"]'),
    ).not.toBeNull();

    source("Type");
    fireEvent.change(screen.getByLabelText("Your name"), {
      target: { value: "Ada Lovelace" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Use signature" }));
    const page1 = await screen.findByRole(
      "group",
      { name: "Page 1 of 1" },
      { timeout: 8000 },
    );
    const apply = () =>
      screen.getByRole("button", { name: /Apply & download/ });
    await vi.waitFor(
      () => {
        if (
          apply().hasAttribute("disabled") ||
          apply().getAttribute("aria-disabled") === "true"
        )
          fireEvent.pointerDown(page1, { button: 0, clientX: 5, clientY: 5 });
        expect(apply().hasAttribute("disabled")).toBe(false);
        expect(apply().getAttribute("aria-disabled")).not.toBe("true");
      },
      { timeout: WAIT_MS },
    );
    fireEvent.click(apply());
    await vi.waitFor(() => expect(blobs.length).toBeGreaterThan(0), {
      timeout: 15000,
    });
    const out = new Uint8Array(await blobs.at(-1)!.arrayBuffer());

    expect(out.length).toBeGreaterThan(original.length);
    expect(
      out.subarray(0, original.length).every((v, i) => v === original[i]),
    ).toBe(true);
    for (const r of signedRanges(original)) {
      const a = hashedBytes(out, r);
      const b = hashedBytes(original, r);
      expect(a.length === b.length && a.every((v, i) => v === b[i])).toBe(true);
    }
    // The countersignature is in the file, and the result says what it kept.
    const doc = await PDFDocument.load(out);
    const c = doc.getPage(0).node.get(PDFName.of("Contents"));
    const refs = c instanceof PDFArray ? c.asArray() : c ? [c] : [];
    const text = refs
      .map((r) =>
        new TextDecoder("latin1").decode(
          decodePDFRawStream(doc.context.lookup(r) as PDFRawStream).decode(),
        ),
      )
      .join("\n");
    expect(text).toMatch(/\bTj\b|\bTJ\b/);
    expect(
      await screen.findByText(
        /1 existing signature left intact/,
        {},
        { timeout: WAIT_MS },
      ),
    ).toBeTruthy();
  }, 60_000);
});

/*
 * Review of sign-pdf#5 (2026-11-08), through the real runner: an edit of a
 * signed file that takes something OUT is not appended (the earlier
 * revision would still hold what was removed). The note beside Apply says
 * so before the click, the download is one revision, and the result line
 * is read from the output: the signature is not "left intact".
 */
describe("A redaction on a signed PDF rewrites it, and says so", () => {
  afterEach(() => vi.restoreAllMocks());

  it("Apply with a redaction box: one revision out, signature reported lost", async () => {
    const { EditorRunner } = await import("./editor/editor-session");
    const { signedPdf } = await import("@/tests/signed-pdf");
    const original = await signedPdf({ signatures: 1, text: "SECRET" });
    const file = new File([original.slice().buffer], "nda.pdf", {
      type: "application/pdf",
    });
    const blobs: Blob[] = [];
    const realCreate = URL.createObjectURL;
    vi.spyOn(URL, "createObjectURL").mockImplementation((b) => {
      if (b instanceof Blob && b.type === "application/pdf") blobs.push(b);
      return realCreate ? realCreate.call(URL, b) : "blob:mock";
    });
    const { container } = render(
      withAppRouter(
        <EditorRunner
          slug="edit-pdf"
          toolName="Edit PDF"
          hint="One PDF"
          initialTool="redact"
          emptyReason="Change something first."
          resultTitle="Edited PDF ready"
          downloadLabel="Download edited PDF"
          outputName={(n) => n}
          footer={null}
        />,
      ),
    );
    fireEvent.change(
      container.querySelector<HTMLInputElement>('input[type="file"]')!,
      { target: { files: [file] } },
    );
    const page1 = await screen.findByRole(
      "group",
      { name: "Page 1 of 1" },
      { timeout: 8000 },
    );
    expect(container.querySelector("[data-signed-rewrite]")).toBeNull();
    await vi.waitFor(
      () => {
        if (!container.querySelector("[data-signed-rewrite]")) {
          fireEvent.pointerDown(page1, { button: 0, clientX: 40, clientY: 40 });
          fireEvent.pointerUp(window, { button: 0, clientX: 40, clientY: 40 });
        }
        expect(container.querySelector("[data-signed-rewrite]")).not.toBeNull();
      },
      { timeout: WAIT_MS },
    );
    expect(
      container.querySelector("[data-signed-rewrite]")!.textContent,
    ).toMatch(/a redaction.*will no longer verify/s);
    fireEvent.click(screen.getByRole("button", { name: /Apply & download/ }));
    await vi.waitFor(() => expect(blobs.length).toBeGreaterThan(0), {
      timeout: 15000,
    });
    const out = new Uint8Array(await blobs.at(-1)!.arrayBuffer());
    // A rewrite: one revision, and the original is not its prefix.
    const text = new TextDecoder("latin1").decode(out);
    expect(text.match(/%%EOF/g)).toHaveLength(1);
    expect(
      out.length >= original.length &&
        out.subarray(0, original.length).every((v, i) => v === original[i]),
    ).toBe(false);
    expect(
      await screen.findByText(
        /1 existing signature no longer verifies/,
        {},
        { timeout: WAIT_MS },
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/left intact/)).toBeNull();
  }, 60_000);
});
