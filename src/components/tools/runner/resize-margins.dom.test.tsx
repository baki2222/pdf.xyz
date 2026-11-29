// @vitest-environment jsdom
// @native-canvas
/**
 * Resize PDF's margins through the runner (audit resize-pdf#4, 2026-11-29):
 * the controls a reader presses, the real engine, the downloaded file. The
 * content's `cm` (scale and offset) is read from the saved page and must leave
 * at least the margin on every side. The engine's own geometry is held to
 * pdf.js by `src/lib/pdf/resize-margins.test.ts`; this is the composed chain.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { inflateSync } from "node:zlib";
import { PDFArray, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { countDigitalSignatures } from "@/lib/pdf/digital-signatures";
import { RESIZE_SIZES } from "@/lib/pdf/resize";
import { ResizeEditor } from "./resize-runner";

const A4 = RESIZE_SIZES.find((s) => s.id === "a4")!;
const WAIT_MS = 10_000;

let downloads: Blob[] = [];
const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;

beforeEach(() => {
  downloads = [];
  URL.createObjectURL = (obj: Blob | MediaSource) => {
    if (obj instanceof Blob) downloads.push(obj);
    return `blob:resize-margins/${downloads.length}`;
  };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  resetAnnouncer();
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
  vi.restoreAllMocks();
});

/** The first `a b c d e f cm` on page 1 of the saved file. */
async function firstCm(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(0);
  const contents = doc.context.lookup(page.node.get(PDFName.of("Contents")));
  const first =
    contents instanceof PDFArray
      ? doc.context.lookup(contents.get(0))
      : contents;
  const raw = (first as PDFRawStream).getContents();
  let text: string;
  try {
    text = inflateSync(Buffer.from(raw)).toString("latin1");
  } catch {
    text = Buffer.from(raw).toString("latin1");
  }
  const m = /([-\d.]+) 0 0 ([-\d.]+) ([-\d.]+) ([-\d.]+) cm/.exec(text);
  if (!m) throw new Error(`no cm in ${text.slice(0, 80)}`);
  return {
    scale: Number(m[1]),
    tx: Number(m[3]),
    ty: Number(m[4]),
    width: page.getWidth(),
    height: page.getHeight(),
  };
}

describe("Resize PDF · margins, read from the downloaded file", () => {
  it("Same on all sides keeps the fitted content 72 pt from every edge", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]);
    const bytes = await doc.save();
    render(
      <ResizeEditor
        pdf={{
          file: new File([new Uint8Array(bytes)], "letter.pdf", {
            type: "application/pdf",
          }),
          bytes,
          pageCount: 1,
          rotations: [0],
          digitalSignatures: countDigitalSignatures(bytes),
        }}
        onReset={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: A4.label }));
    fireEvent.click(screen.getByRole("radio", { name: "Same on all sides" }));
    fireEvent.click(screen.getByRole("radio", { name: "pt" }));
    fireEvent.change(screen.getByLabelText("Margin (pt)"), {
      target: { value: "72" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^resize pdf$/i }));
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: /download resized pdf/i },
        { timeout: WAIT_MS },
      ),
    );
    await waitFor(() => expect(downloads).toHaveLength(1), {
      timeout: WAIT_MS,
    });
    const cm = await firstCm(new Uint8Array(await downloads[0]!.arrayBuffer()));
    expect(cm.width).toBeCloseTo(A4.size.width, 1);
    const left = cm.tx;
    const bottom = cm.ty;
    const right = cm.width - (cm.tx + 612 * cm.scale);
    const top = cm.height - (cm.ty + 792 * cm.scale);
    for (const [side, room] of Object.entries({ left, right, top, bottom }))
      expect(room, side).toBeGreaterThanOrEqual(72 - 0.01);
    // It fills the room it has across: no more margin than asked there.
    expect(left).toBeCloseTo(72, 1);
  }, 30_000);

  it("refuses margins that leave no room, before the run", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]);
    const bytes = await doc.save();
    render(
      <ResizeEditor
        pdf={{
          file: new File([new Uint8Array(bytes)], "letter.pdf", {
            type: "application/pdf",
          }),
          bytes,
          pageCount: 1,
          rotations: [0],
          digitalSignatures: countDigitalSignatures(bytes),
        }}
        onReset={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("radio", { name: "Same on all sides" }));
    fireEvent.click(screen.getByRole("radio", { name: "pt" }));
    fireEvent.change(screen.getByLabelText("Margin (pt)"), {
      target: { value: "400" },
    });
    expect(
      screen
        .getByRole("button", { name: /^resize pdf$/i })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(screen.getByText(/leave less than 36 points/i)).toBeTruthy();
  });
});

/**
 * The output preview (audit resize-pdf#6): page 1 as it will come out, its
 * words and numbers from the plan the engine writes. Switching the mode
 * changes what it shows.
 */
describe("Resize PDF · the preview follows the settings", () => {
  it("shows the blank bands of fit, then what canvas cuts off", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]);
    const bytes = await doc.save();
    render(
      <ResizeEditor
        pdf={{
          file: new File([new Uint8Array(bytes)], "letter.pdf", {
            type: "application/pdf",
          }),
          bytes,
          pageCount: 1,
          rotations: [0],
          digitalSignatures: countDigitalSignatures(bytes),
        }}
        onReset={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: A4.label }));
    expect(
      await screen.findByRole(
        "img",
        { name: /scaled to fit, leaving blank space/ },
        { timeout: WAIT_MS },
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Change canvas only" }));
    // Letter is wider than A4: canvas mode hides a strip at each side.
    expect(
      await screen.findByRole(
        "img",
        { name: /falls outside the new edges and is hidden/ },
        { timeout: WAIT_MS },
      ),
    ).toBeTruthy();
  }, 30_000);
});
