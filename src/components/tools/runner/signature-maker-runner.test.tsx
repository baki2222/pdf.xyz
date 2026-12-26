// @vitest-environment jsdom
/**
 * Signature Maker (audit catalogue-missing-tools#11, 2026-12-26): Sign PDF's
 * signature panel on a page of its own, with no PDF. What the pixels of the
 * picture are is read in a real browser, e2e/signature-maker.spec.ts.
 */
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  readSavedSignatures,
  saveSignature,
} from "@/lib/pdf/editor/saved-signatures";
import { SIGNATURE_INKS } from "@/lib/pdf/editor/signature-ink";
import { SignatureMakerRunner } from "./signature-maker-runner";
import { SignaturePanel } from "./editor/signature-panel";

const WAIT = { timeout: 20_000 };
const blue = SIGNATURE_INKS.find((i) => i.id === "blue")!;
let files: { name: string; type: string }[];

beforeEach(() => {
  files = [];
  let last: Blob;
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    last = blob as Blob;
    return "blob:signature";
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    files.push({ name: this.download, type: last.type });
  });
  // A canvas with one spot of ink, whatever is drawn on it.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () =>
      ({
        measureText: () => ({ width: 300 }),
        fillText() {},
        getImageData: (_x: number, _y: number, w: number, h: number) => {
          const data = new Uint8ClampedArray(w * h * 4);
          data.set([1, 2, 3, 255], (100 * w + 100) * 4);
          return { data, width: w, height: h };
        },
        putImageData() {},
        clearRect() {},
      }) as unknown as CanvasRenderingContext2D,
  );
  vi.stubGlobal("ImageData", class {});
  // jsdom decodes no picture: this one says its size.
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 640;
      naturalHeight = 200;
      onload?: () => void;
      set src(_url: string) {
        queueMicrotask(() => this.onload?.());
      }
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
    (done, type) => done(new Blob(["png"], { type })),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const button = (name: string) => screen.getByRole("button", { name });
const nameField = () => screen.getByLabelText<HTMLInputElement>("Your name");
const typeName = (value: string) =>
  fireEvent.change(nameField(), { target: { value } });
/** Print needs no font file, which jsdom could not load. */
const pickPrint = () =>
  fireEvent.click(screen.getByRole("radio", { name: "Print" }));
const heading = () => screen.findByText("Signature downloaded", {}, WAIT);

async function make(value: string) {
  pickPrint();
  typeName(value);
  fireEvent.click(button("Download as PNG"));
  await heading();
}

describe("SignatureMakerRunner", () => {
  it("is Sign PDF's panel with one action: nothing to place, nothing to close", () => {
    render(<SignatureMakerRunner />);
    expect(screen.getByRole("region", { name: "Create a signature" }));
    expect(button("Download as PNG").hasAttribute("data-run-trigger")).toBe(
      true,
    );
    const absent = ["Use signature", "Close signature panel"];
    for (const name of absent)
      expect(screen.queryByRole("button", { name })).toBeNull();
    cleanup();
    // CONTROL: in Sign PDF both are there.
    render(<SignaturePanel onReady={() => {}} onClose={() => {}} />);
    for (const name of absent) expect(button(name)).toBeTruthy();
  });

  it("nothing made yet: says what is missing, saves nothing, keeps the panel", () => {
    render(<SignatureMakerRunner />);
    fireEvent.click(button("Download as PNG"));
    expect(screen.getByRole("alert").textContent).toBe("Type your name first.");
    fireEvent.click(screen.getByRole("tab", { name: "Draw" }));
    fireEvent.click(button("Download as PNG"));
    expect(screen.getByRole("alert").textContent).toBe(
      "Draw your signature first.",
    );
    expect(files).toEqual([]);
  });

  it("downloads once, then shows the picture, its size and the way to Sign PDF", async () => {
    render(<SignatureMakerRunner />);
    await make("Ada Lovelace");
    expect(files).toEqual([{ name: "signature.png", type: "image/png" }]);
    expect(document.body.textContent).toContain(
      "signature.png · 640 × 200 pixels · transparent background",
    );
    const picture = screen.getByAltText<HTMLImageElement>("Your signature");
    expect(picture.src).toMatch(/^data:image\/png;base64,/);
    // Dark ink on a dark page: the picture stands on white in both schemes.
    expect(picture.style.backgroundColor).toBe("rgb(255, 255, 255)");
    const link = screen.getByRole("link", { name: "Sign PDF" });
    expect(link.getAttribute("href")).toBe("/tools/sign-pdf");
    expect(link.parentElement!.textContent).toContain("choose Upload");
    // Above the buttons: Share, on a phone, comes right after Download.
    const again = button("Download again");
    expect(
      link.compareDocumentPosition(again) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(again.nextElementSibling?.textContent).toBe("Back to adjust");
    expect(readSavedSignatures()).toEqual([]);

    fireEvent.click(button("Download again"));
    expect(files).toHaveLength(2);
    expect(files[1]).toEqual(files[0]);
  });

  it("the result has the focus the pressed button had, before the button hides", async () => {
    render(<SignatureMakerRunner />);
    pickPrint();
    typeName("Ada Lovelace");
    button("Download as PNG").focus();
    fireEvent.click(button("Download as PNG"));
    const title = await heading();
    await waitFor(
      () => expect(document.activeElement!.contains(title)).toBe(true),
      WAIT,
    );
    // CONTROL: not the page, which holds the title as well.
    expect(document.activeElement).not.toBe(document.body);
  });

  it("Back to adjust keeps what was made; Start over begins with an empty panel", async () => {
    render(<SignatureMakerRunner />);
    await make("Ada Lovelace");
    fireEvent.click(button("Back to adjust"));
    expect(nameField().value).toBe("Ada Lovelace");
    fireEvent.click(button("Download as PNG"));
    await heading();
    button("Start over").focus();
    fireEvent.click(button("Start over"));
    expect(nameField().value).toBe("");
    // The pressed button is gone; the focus goes to the new panel's tabs.
    await waitFor(
      () => expect(document.activeElement?.getAttribute("role")).toBe("tab"),
      WAIT,
    );
  });

  it("Save for next time keeps it as it is downloaded, for Sign PDF too, and says so", async () => {
    render(<SignatureMakerRunner />);
    fireEvent.click(screen.getByRole("radio", { name: blue.label }));
    fireEvent.click(screen.getByLabelText("Save for next time"));
    await make(" Ada Lovelace ");
    expect(readSavedSignatures()).toMatchObject([
      { kind: "typed", text: "Ada Lovelace", style: "print", color: blue.hex },
    ]);
    expect(
      screen.getByRole("link", { name: "Sign PDF" }).parentElement!.textContent,
    ).toContain("Saved on this device");
  });

  it("a browser that refuses to keep it says so, and the picture is still downloaded", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota exceeded", "QuotaExceededError");
    });
    render(<SignatureMakerRunner />);
    fireEvent.click(screen.getByLabelText("Save for next time"));
    await make("Ada Lovelace");
    expect(files).toHaveLength(1);
    expect(document.body.textContent).toMatch(/couldn.t be saved/i);
    expect(
      screen.getByRole("link", { name: "Sign PDF" }).parentElement!.textContent,
    ).toContain("choose Upload");
  });

  it("a saved signature opens in the panel, as it was made", () => {
    saveSignature({
      kind: "typed",
      text: "Grace Hopper",
      style: "print",
      color: blue.hex,
    });
    render(<SignatureMakerRunner />);
    fireEvent.click(button("Use saved signature “Grace Hopper”"));
    expect(nameField().value).toBe("Grace Hopper");
    const checked = (name: string) =>
      screen.getByRole("radio", { name }).getAttribute("aria-checked");
    expect(checked("Print")).toBe("true");
    expect(checked(blue.label)).toBe("true");
    expect(files).toEqual([]);
  });

  it("a saved picture opens under Upload and downloads as it is", async () => {
    saveSignature({
      kind: "image",
      sig: { kind: "image", format: "png", bytes: new Uint8Array([1, 2, 3]) },
    });
    render(<SignatureMakerRunner />);
    fireEvent.click(button("Use saved signature"));
    expect(
      screen.getByRole("tab", { name: "Upload" }).getAttribute("aria-selected"),
    ).toBe("true");
    fireEvent.click(button("Download as PNG"));
    await heading();
    expect(screen.getByAltText<HTMLImageElement>("Your signature").src).toBe(
      "data:image/png;base64,AQID",
    );
  });

  it("the server's page has no saved signature in it: the browser's list comes after", async () => {
    saveSignature({
      kind: "typed",
      text: "Grace Hopper",
      style: "print",
      color: blue.hex,
    });
    // CONTROL: the browser does have one to show.
    expect(readSavedSignatures()).toHaveLength(1);
    const html = renderToString(<SignatureMakerRunner />);
    expect(html).toContain("Your name");
    expect(html).not.toContain("Saved on this device");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const at = document.createElement("div");
    document.body.append(at);
    at.innerHTML = html;
    render(<SignatureMakerRunner />, { container: at, hydrate: true });
    await waitFor(() =>
      expect(at.textContent).toContain("Saved on this device"),
    );
    expect(errors.mock.calls.map((c) => String(c[0]))).toEqual([]);
  });
});
