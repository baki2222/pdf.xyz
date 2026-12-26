// @vitest-environment jsdom
// @native-canvas
/**
 * PDF to Text on an ordinary Bangla PDF, read the way the reader gets it:
 * the .txt the Download TXT button hands the browser, and the panel above
 * it (review of audit search-demand#10, 2026-11-29).
 *
 * The fixture is three lines of Unicode Bangla printed by Chromium in Noto
 * Sans Bengali (src/tests/fixtures/bangla-text/make.mjs). pdf.js gives a
 * NUL (U+0000) for each joined letter it has no letter for, and those NULs
 * went into the downloaded file. They are dropped, and the panel says
 * letters are missing, because the file no longer shows it.
 *
 * INVERTED 2026-12-26: this file says beside its shapes what they are, and
 * that is read now, so its three lines come back whole and nothing is
 * missing. The note stays for a PDF that says nothing, which is the same
 * page with those names taken out.
 *
 * pdfjs's browser build needs DOMMatrix, which jsdom lacks; its legacy build
 * is the same parser, passed in as the reader through the runner's
 * `extract` seam, so `extractPdfText` itself is what ships.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { extractPdfText } from "@/lib/pdf/text";
import { withoutUnmappedGlyphs } from "@/lib/pdf/text-unmapped";
import printedLines from "@/tests/fixtures/bangla-text/lines.json";
import { withoutNames } from "@/tests/named-letters-page";
import { PdfToTextRunner } from "./pdf-to-text-runner";

const FIXTURE = path.resolve(
  "src/tests/fixtures/bangla-text/chromium-noto-bengali.pdf",
);
const bangla = () => new Uint8Array(readFileSync(FIXTURE));
const NUL = String.fromCharCode(0);
const WAIT_MS = 15_000;
const legacyReader = () => import("pdfjs-dist/legacy/build/pdf.mjs");
const extract = (bytes: Uint8Array) => extractPdfText(bytes, legacyReader);

afterEach(cleanup);

const router = {
  push: () => {},
  replace: () => {},
  refresh: () => {},
  back: () => {},
  forward: () => {},
  prefetch: () => {},
  hmrRefresh: () => {},
};

const nuls = (s: string) => s.split(NUL).length - 1;

async function latinPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc
    .addPage([300, 300])
    .drawText("Plain words", { x: 40, y: 200, size: 14, font });
  return doc.save();
}

/** Runs the real runner on `bytes`; returns the .txt handed over and the panel text. */
async function run(bytes: Uint8Array) {
  const { container } = render(
    <AppRouterContext.Provider value={router as never}>
      <PdfToTextRunner extract={extract} />
    </AppRouterContext.Provider>,
  );
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("no file input rendered");
  const file = new File([bytes.slice()], "doc.pdf", {
    type: "application/pdf",
  });
  fireEvent.change(input, { target: { files: [file] } });
  fireEvent.click(
    await screen.findByRole(
      "button",
      { name: /extract text/i },
      { timeout: WAIT_MS },
    ),
  );
  await screen.findByText("Text extracted", undefined, { timeout: WAIT_MS });
  const urls = URL as unknown as {
    createObjectURL?: (blob: Blob) => string;
    revokeObjectURL?: (url: string) => void;
  };
  const original = urls.createObjectURL;
  urls.revokeObjectURL ??= () => {};
  let blob: Blob | undefined;
  urls.createObjectURL = (b: Blob) => {
    blob = b;
    return "blob:pdf-to-text";
  };
  try {
    fireEvent.click(screen.getByRole("button", { name: /download txt/i }));
  } finally {
    urls.createObjectURL = original;
  }
  expect(blob, "Download TXT handed over no file").toBeDefined();
  return { txt: await blob!.text(), panel: container.textContent ?? "" };
}

describe("PDF to Text on a Bangla PDF printed by Chromium", () => {
  it("health: the extraction itself carries NULs, so the checks below can fail", async () => {
    const raw = await extract(await withoutNames(bangla()));
    expect(raw.hasText).toBe(true);
    expect(nuls(raw.text)).toBeGreaterThan(5);
    const clean = withoutUnmappedGlyphs(raw);
    expect(clean.unmapped).toBe(nuls(raw.text));
    expect(nuls(clean.text)).toBe(0);
    expect(clean.characterCount).toBe(clean.text.length);
    expect(clean.pages.map((p) => nuls(p.text))).toEqual(
      clean.pages.map(() => 0),
    );
  }, 30_000);

  it("the downloaded .txt holds every line as it was printed, and no such note is shown", async () => {
    const { txt, panel } = await run(bangla());
    const lines = txt.normalize("NFC").split("\n").filter(Boolean);
    expect(lines).toEqual(printedLines.map((line) => line.normalize("NFC")));
    expect(panel).not.toMatch(/Some letters could not be read/);
  }, 60_000);

  it("without the names: the .txt holds no NUL, and the panel says letters are missing", async () => {
    const { txt, panel } = await run(await withoutNames(bangla()));
    expect(txt.length).toBeGreaterThan(40);
    expect(nuls(txt)).toBe(0);
    expect(panel).not.toContain(NUL);
    expect(panel).toMatch(/Some letters could not be read/);
    expect(panel).toMatch(/\d+ marks? in this PDF/);
  }, 60_000);

  it("CONTROL: a PDF whose every glyph has a letter shows no such note", async () => {
    const { txt, panel } = await run(await latinPdf());
    expect(txt).toContain("Plain words");
    expect(panel).not.toMatch(/Some letters could not be read/);
  }, 60_000);
});
