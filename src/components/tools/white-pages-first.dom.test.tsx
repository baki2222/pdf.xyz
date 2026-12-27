// @vitest-environment jsdom
/**
 * White pages instead of gray or yellow ones: Grayscale PDF with Black and
 * white FIRST, then OCR PDF (2026-12-27). The other order loses the searchable
 * text, because Grayscale PDF makes every page a picture.
 *
 * Two halves: the fact, on the real builder, and every place that must say the
 * order or carry the file on. Measured in the worker image: black-and-white
 * pages at 150 and 300 dpi were read as well as the scan itself on white,
 * yellow and gray paper (192 of 192 words).
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { getToolBySlug, tools } from "@/lib/tools";
import { continueTargetsFor } from "@/lib/intent/next-steps";
import { guides } from "@/lib/guides/catalog";
import { bitonalThreshold } from "@/lib/pdf/grayscale-bitonal";
import grayscale from "@/lib/tools/content/grayscale-pdf";
import ocr from "@/lib/tools/content/ocr-pdf";
import { InToolPage } from "@/tests/in-tool-page";
import { OcrWorkerPanel } from "./ocr-worker-panel";
import { grayToneLabel } from "./runner/grayscale-tone";

const GRAYSCALE = getToolBySlug("grayscale-pdf")!;
const OCR = getToolBySlug("ocr-pdf")!;
const BW = grayToneLabel("bw");

/** Does this text say: Grayscale PDF with Black and white first, then OCR? */
const saysTheOrder = (text: string) =>
  text.includes(BW) &&
  /\bfirst\b/i.test(text) &&
  /(after|other way round)[^.]*(OCR|loses|remove)[^.]*searchable text/i.test(
    text,
  );

describe("white pages first, then OCR", () => {
  it("evenly yellow or gray paper turns white, and the print on it black", () => {
    for (const [paper, ink] of [
      [214, 50],
      [165, 45],
      [250, 30],
    ] as const) {
      const page = Uint8Array.from({ length: 1000 }, (_, i) =>
        i % 12 === 0 ? ink : paper,
      );
      const cut = bitonalThreshold(page);
      expect(paper).toBeGreaterThanOrEqual(cut);
      expect(ink).toBeLessThan(cut);
    }
  });

  it("control: paper in a deep shadow can turn black, so white is not promised for it", () => {
    const page = Uint8Array.from({ length: 1000 }, (_, i) =>
      i % 12 === 0 ? 20 : i < 500 ? 80 : 240,
    );
    expect(80).toBeLessThan(bitonalThreshold(page));
  });

  it("OCR PDF says it under its boxes, with a link to the tool", async () => {
    render(
      <InToolPage tool={OCR}>
        <OcrWorkerPanel tool={OCR} />
      </InToolPage>,
    );
    const link = await screen.findByRole("link", { name: GRAYSCALE.name });
    expect(link).toHaveAttribute("href", "/tools/grayscale-pdf");
    const note = link.closest("p")!.textContent!;
    expect(saysTheOrder(note), note).toBe(true);
    expect(note.length).toBeLessThan(200);
    // Not "the paper": one level judges the whole page, so a page half in a
    // shadow can come out black there (the control below).
    expect(note).toMatch(/whitens yellow or gray paper/);
  });

  it("Grayscale PDF's result offers OCR PDF among the first two steps", () => {
    const { targets } = continueTargetsFor(GRAYSCALE, tools);
    expect(targets.slice(0, 2).map((t) => t.slug)).toContain("ocr-pdf");
  });

  it("both pages and the guide say the order", () => {
    const guide = guides.find(
      (g) => g.slug === "how-to-make-a-scanned-pdf-searchable",
    )!;
    const said = {
      ocr: ocr.useCases.map((u) => u.body),
      grayscale: grayscale.useCases.map((u) => u.body),
      guide: guide.sections.flatMap((s) => s.body),
    };
    for (const [where, texts] of Object.entries(said)) {
      expect(texts.length, where).toBeGreaterThan(3);
      expect(texts.filter(saysTheOrder), where).toHaveLength(1);
    }
  });

  it("control: a sentence without the order is not taken for one", () => {
    expect(
      saysTheOrder(`Use ${GRAYSCALE.name} with ${BW} for white pages.`),
    ).toBe(false);
  });
});
