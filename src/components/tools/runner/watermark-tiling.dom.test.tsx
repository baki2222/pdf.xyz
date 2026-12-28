// @vitest-environment jsdom
// @native-canvas
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { PDFDocument } from "pdf-lib";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { countDigitalSignatures } from "@/lib/pdf/digital-signatures";
import { TILE_FONT_SIZE, watermarkPdf } from "@/lib/pdf/watermark";
import { WatermarkEditor } from "./watermark-runner";

/**
 * Tile spacing and rows through the editor (audit watermark-pdf#4): the
 * choices appear with Tile across the page, and what the run draws is the
 * engine's count for those choices, not the old fixed layout.
 */

/** How long the run's result may take to appear, in ms. */
const RESULT_WAIT_MS = 20_000;

afterEach(() => {
  cleanup();
  resetAnnouncer();
});

async function letter(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return doc.save();
}

function renderEditor(bytes: Uint8Array) {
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
}

describe("Add Watermark: tile spacing and rows", () => {
  it("offers spacing and rows only once Tile across the page is ticked", async () => {
    renderEditor(await letter());
    expect(screen.queryByRole("radiogroup", { name: "Tile spacing" })).toBe(
      null,
    );
    fireEvent.click(screen.getByLabelText(/tile across the page/i));
    const spacing = screen.getByRole("radiogroup", { name: "Tile spacing" });
    expect(
      within(spacing)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["Tight", "Normal", "Loose"]);
    expect(
      within(spacing).getByRole("radio", { name: "Normal" }),
    ).toHaveAttribute("aria-checked", "true");
    const rows = screen.getByRole("radiogroup", { name: "Tile rows" });
    expect(
      within(rows).getByRole("radio", { name: "Offset rows" }),
    ).toHaveAttribute("aria-checked", "true");
  });

  it("Tight and Straight draw the engine's count for them, more than Normal", async () => {
    const bytes = await letter();
    const options = {
      // Was the single mark's 60 until 2026-12-28.
      fontSize: TILE_FONT_SIZE,
      rotation: 45,
      opacity: 0.18,
      position: "tile" as const,
    };
    const normal = await watermarkPdf(bytes, "DRAFT", options);
    const tight = await watermarkPdf(bytes, "DRAFT", {
      ...options,
      tiling: { spacing: "tight", rows: "straight" },
    });
    // Health: the fixture tells the two layouts apart.
    expect(tight.placements).toBeGreaterThan(normal.placements);

    renderEditor(bytes);
    fireEvent.change(screen.getByLabelText(/^text$/i), {
      target: { value: "DRAFT" },
    });
    fireEvent.click(screen.getByLabelText(/tile across the page/i));
    fireEvent.click(screen.getByRole("radio", { name: "Tight" }));
    fireEvent.click(screen.getByRole("radio", { name: "Straight rows" }));
    fireEvent.click(screen.getByRole("button", { name: /add watermark/i }));
    const panel = await screen.findByRole(
      "group",
      { name: /watermark added/i },
      { timeout: RESULT_WAIT_MS },
    );
    expect(panel).toHaveTextContent(`${tight.placements} marks in all`);
  });
});
