// @vitest-environment jsdom
// @native-canvas
/**
 * PDF to Text's second download, for Excel and older Windows programs (audit
 * wave 2, pdf-to-text#7): the bytes of both files, read from the Blobs the
 * two buttons hand the browser. Measured 2026-12-23: Excel 16.0 opened the
 * plain file with wrong letters for both words below, and this one right.
 */
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PDFDocument } from "pdf-lib";
import { assembleExtraction } from "@/lib/pdf/text";
import { PdfToTextRunner } from "./pdf-to-text-runner";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const nothing = () => {};
const router = {
  push: nothing,
  replace: nothing,
  refresh: nothing,
  back: nothing,
  forward: nothing,
  prefetch: nothing,
  hmrRefresh: nothing,
};

const BANGLA = String.fromCharCode(0x9ac, 0x9be, 0x982, 0x9b2, 0x9be);
const CAFE = `caf${String.fromCharCode(0xe9)}`;
const LINES = [CAFE, BANGLA];

const bytesOf = (blob: Blob) =>
  new Promise<Buffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(Buffer.from(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });

it("offers the same text with a byte order mark and Windows line ends, and leaves Download TXT as it was", async () => {
  const saved: { name: string; blob: Blob }[] = [];
  const blobs = new Map<string, Blob>();
  URL.createObjectURL = vi.fn((blob: Blob) => {
    const url = `blob:${blobs.size}`;
    blobs.set(url, blob);
    return url;
  }) as never;
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push({ name: this.download, blob: blobs.get(this.href)! });
  });

  const doc = await PDFDocument.create();
  doc.addPage([300, 300]);
  const { container } = render(
    <AppRouterContext.Provider value={router as never}>
      <PdfToTextRunner
        extract={async () =>
          assembleExtraction(1, [
            { pageNumber: 1, text: LINES.join("\n"), characterCount: 10 },
          ])
        }
      />
    </AppRouterContext.Provider>,
  );
  fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: {
      files: [
        new File([new Uint8Array(await doc.save())], "menu.pdf", {
          type: "application/pdf",
        }),
      ],
    },
  });
  fireEvent.click(
    await screen.findByRole(
      "button",
      { name: /extract text/i },
      { timeout: 10_000 },
    ),
  );
  await screen.findByText("Text extracted", undefined, { timeout: 10_000 });

  fireEvent.click(screen.getByRole("button", { name: /^Download TXT/ }));
  const windows = screen.getByRole("button", {
    name: "TXT for Excel and older Windows",
  });
  expect(windows).toHaveAccessibleDescription(/The text is the same/);
  fireEvent.click(windows);
  await waitFor(() => expect(saved).toHaveLength(2));

  expect(saved.map((s) => s.name)).toEqual([
    "menu-text.txt",
    "menu-text-windows.txt",
  ]);
  const [plain, marked] = await Promise.all(saved.map((s) => bytesOf(s.blob)));
  expect(plain).toEqual(Buffer.from(LINES.join("\n"), "utf8"));
  expect(marked).toEqual(
    Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(LINES.join("\r\n"), "utf8"),
    ]),
  );
}, 30_000);
