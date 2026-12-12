// @vitest-environment jsdom
// @native-canvas
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PDFDocument, PageSizes } from "pdf-lib";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { countDigitalSignatures } from "@/lib/pdf/digital-signatures";
import { watermarkPdf } from "@/lib/pdf/watermark";
import {
  MIN_READABLE_WATERMARK_PT,
  watermarkPtLabel,
} from "@/lib/tools/watermark-readability";
import { WatermarkEditor } from "./watermark-runner";
import { watermarkOneFile } from "./batch/watermark-batch";

/**
 * The size a shrunk watermark was actually drawn at (audit watermark-pdf#5,
 * 2026-11-06). The engine has always shrunk a mark too wide for the page,
 * with no lower floor, and reported the smallest size it drew; the result
 * said only on how many pages it shrank. A long disclaimer on a small page
 * came out a few points high, faint, and unreadable, under a success panel.
 *
 * Read from the panel a person sees, against the engine's own figure, with a
 * positive control: a short word that fits says neither.
 */

/** How long the run's result may take to appear, in ms. */
const RESULT_WAIT_MS = 20_000;

const DISCLAIMER =
  "This copy is provided for review only and may not be shared, copied or printed without written permission";

afterEach(() => {
  cleanup();
  resetAnnouncer();
});

async function a6(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage(PageSizes.A6);
  return doc.save();
}

async function runWith(bytes: Uint8Array, text: string) {
  const file = new File([new Uint8Array(bytes)], "doc.pdf", {
    type: "application/pdf",
  });
  render(
    <WatermarkEditor
      pdf={{
        file,
        bytes,
        pageCount: 1,
        rotations: [0],
        digitalSignatures: countDigitalSignatures(bytes),
      }}
      onReset={() => {}}
    />,
  );
  fireEvent.change(screen.getByLabelText(/^text$/i), {
    target: { value: text },
  });
  fireEvent.click(screen.getByRole("button", { name: /add watermark/i }));
  return screen.findByRole(
    "group",
    { name: /watermark added/i },
    { timeout: RESULT_WAIT_MS },
  );
}

describe("Add Watermark: the size actually drawn, and when it is too small", () => {
  it("a long disclaimer on A6 says the size it shrank to and warns it may be unreadable", async () => {
    const bytes = await a6();
    const report = await watermarkPdf(bytes, DISCLAIMER, {
      fontSize: 60,
      rotation: 45,
      opacity: 0.18,
    });
    // Health: the fixture really lands under the readable size.
    expect(report.smallestFontSize).toBeLessThan(MIN_READABLE_WATERMARK_PT);

    const panel = await runWith(bytes, DISCLAIMER);
    const pt = watermarkPtLabel(report.smallestFontSize);
    expect(panel).toHaveTextContent(
      `Shrunk to fit on 1 of 1 page, down to ${pt}`,
    );
    expect(panel).toHaveTextContent(
      new RegExp(
        `At ${pt.replace(".", "\\.")} the watermark may be too small to read`,
      ),
    );
  });

  it("positive control: a short word that fits says no size and no warning", async () => {
    const doc = await PDFDocument.create();
    doc.addPage(PageSizes.A3);
    const panel = await runWith(await doc.save(), "DRAFT");
    expect(panel).not.toHaveTextContent(/shrunk|down to|too small/i);
  });

  it("a shrink that stays readable names the size and does not warn", async () => {
    const bytes = await a6();
    const text = "CONFIDENTIAL";
    const report = await watermarkPdf(bytes, text, {
      fontSize: 60,
      rotation: 45,
      opacity: 0.18,
    });
    expect(report.shrunkPages).toBe(1);
    expect(report.smallestFontSize).toBeGreaterThanOrEqual(
      MIN_READABLE_WATERMARK_PT,
    );
    const panel = await runWith(bytes, text);
    expect(panel).toHaveTextContent(
      `down to ${watermarkPtLabel(report.smallestFontSize)}`,
    );
    expect(panel).not.toHaveTextContent(/too small/i);
  });
});

describe("Add Watermark's batch: the same words in each file's row", () => {
  it("a file whose mark shrank under the readable size says so in its note", async () => {
    const bytes = await a6();
    const file = new File([new Uint8Array(bytes)], "doc.pdf", {
      type: "application/pdf",
    });
    const report = await watermarkPdf(bytes, DISCLAIMER, {});
    const pt = watermarkPtLabel(report.smallestFontSize);
    const out = await watermarkOneFile(
      { file, bytes } as Parameters<typeof watermarkOneFile>[0],
      { text: DISCLAIMER },
      {},
    );
    expect(out.note).toBe(
      `Shrunk to fit on 1 of 1 page, down to ${pt}. At ${pt} the watermark may be too small to read. Shorten the text so it can be drawn larger.`,
    );
    // Positive control: a word that fits has no note at all.
    const a3 = await PDFDocument.create();
    a3.addPage(PageSizes.A3);
    const big = await a3.save();
    const fits = await watermarkOneFile(
      { file, bytes: big } as Parameters<typeof watermarkOneFile>[0],
      { text: "DRAFT" },
      {},
    );
    expect(fits.note).toBeUndefined();
  });
});
