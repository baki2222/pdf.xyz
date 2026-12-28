// @vitest-environment jsdom
// @native-canvas
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { countDigitalSignatures } from "@/lib/pdf/digital-signatures";
import {
  DEFAULT_TEXT_ROTATION,
  TILE_FONT_SIZE,
  watermarkPdf,
  type WatermarkTiling,
} from "@/lib/pdf/watermark";
import { PDFJS_DOCUMENT_DEFAULTS } from "@/lib/pdf/wasm-assets";
import { WatermarkEditor } from "./watermark-runner";
import { WatermarkBatch } from "./batch/watermark-batch";

/**
 * Tile spacing and Tile rows, wired to what a person sees and gets (review
 * of fix/audit-w5-w5b, 2026-12-06). The first tests of the options drove the
 * run and called the preview's layout function directly, so two one-line
 * mutants stayed green: the preview component dropping `tiling` (it showed
 * Normal while the file was drawn Tight) and the batch dropping it (its
 * controls did nothing). Each is read here at the consumer: the copies the
 * preview DRAWS, and the copies in the file the batch DOWNLOADS. And the two
 * controls carry a label a sighted reader can see, since the tool's steps
 * name them.
 */

/** How long a preview redraw may take to show, in ms. */
const PREVIEW_WAIT_MS = 5_000;
/** How long a batch run may take to finish, in ms. */
const BATCH_WAIT_MS = 30_000;
/** How long the download may take after Download all, in ms. */
const DOWNLOAD_WAIT_MS = 5_000;

const router = {
  back: () => {},
  forward: () => {},
  refresh: () => {},
  push: () => {},
  replace: () => {},
  prefetch: () => {},
  hmrRefresh: () => {},
};
function Router({ children }: { children: ReactNode }) {
  return (
    <AppRouterContext.Provider value={router as never}>
      {children}
    </AppRouterContext.Provider>
  );
}

let downloads: Blob[] = [];
let pending: Blob | null = null;
const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;
beforeEach(() => {
  downloads = [];
  URL.createObjectURL = (obj: Blob | MediaSource) => {
    if (obj instanceof Blob) pending = obj;
    return "blob:watermark-tiling-wiring";
  };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {
    if (pending) downloads.push(pending);
    pending = null;
  });
});
afterEach(() => {
  cleanup();
  resetAnnouncer();
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
  vi.restoreAllMocks();
});

async function page(size: [number, number]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage(size);
  return doc.save();
}

const LETTER: [number, number] = [612, 792];
const A4: [number, number] = [595.28, 841.89];
const TIGHT_STRAIGHT: WatermarkTiling = { spacing: "tight", rows: "straight" };

/** The copies of `text` drawn on page 1, counted from the content stream. */
async function copiesOf(bytes: Uint8Array, text: string): Promise<number> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    ...PDFJS_DOCUMENT_DEFAULTS,
  });
  const doc = await task.promise;
  try {
    const ops = await (await doc.getPage(1)).getOperatorList();
    let n = 0;
    ops.fnArray.forEach((fn, i) => {
      if (fn !== pdfjs.OPS.showText) return;
      const glyphs = (ops.argsArray[i] as unknown[])[0] as (
        { unicode?: string } | number | null
      )[];
      const shown = glyphs
        .map((g) => (g && typeof g === "object" ? (g.unicode ?? "") : ""))
        .join("");
      if (shown === text) n += 1;
    });
    return n;
  } finally {
    await task.destroy();
  }
}

const previewMarks = () =>
  document.querySelectorAll("[data-watermark-mark]").length;

function renderEditor(bytes: Uint8Array) {
  const file = new File([new Uint8Array(bytes)], "doc.pdf", {
    type: "application/pdf",
  });
  render(
    <Router>
      <WatermarkEditor
        pdf={{
          file,
          bytes,
          pageCount: 1,
          rotations: [0],
          digitalSignatures: countDigitalSignatures(bytes),
        }}
        onReset={() => {}}
      />
    </Router>,
  );
}

function renderBatch(bytes: Uint8Array) {
  const files = ["a.pdf", "b.pdf"].map(
    (name) => new File([bytes.slice()], name, { type: "application/pdf" }),
  );
  render(
    <Router>
      <WatermarkBatch
        files={files}
        onReset={() => {}}
        onSingle={() => {}}
        arrival={null}
      />
    </Router>,
  );
}

describe("Tile spacing and Tile rows reach the preview and the batch", () => {
  // Both views, each read separately: the batch's labels were untested and
  // deleting one stayed green (verify of lane w5b, 2026-12-06).
  it.each(["the single-file editor", "the batch"] as const)(
    "both controls have a label on screen in %s, not only for a screen reader",
    async (view) => {
      const bytes = await page(LETTER);
      if (view === "the batch") renderBatch(bytes);
      else renderEditor(bytes);
      fireEvent.click(screen.getByLabelText(/tile across the page/i));
      // Visible text, outside the radiogroup's own aria-label.
      for (const name of ["Tile spacing", "Tile rows"]) {
        const shown = screen
          .getAllByText(name)
          .filter((el) => el.getAttribute("role") !== "radiogroup");
        expect(shown, `${view}: ${name}`).toHaveLength(1);
      }
    },
  );

  it("positive control: the batch helper renders the batch, not the editor", async () => {
    renderBatch(await page(LETTER));
    expect(
      screen.getByRole("button", { name: "Watermark 2 PDFs" }),
    ).toBeTruthy();
  });

  it("the preview draws the engine's copies for Tight and Straight, not Normal's", async () => {
    const bytes = await page(LETTER);
    const options = {
      // The size the slider starts at when Tile is ticked; it stayed at the
      // single mark's 60 until 2026-12-28, one or two copies to a page.
      fontSize: TILE_FONT_SIZE,
      rotation: DEFAULT_TEXT_ROTATION,
      opacity: 0.18,
      position: "tile" as const,
    };
    const normal = await watermarkPdf(bytes, "DRAFT", options);
    const tight = await watermarkPdf(bytes, "DRAFT", {
      ...options,
      tiling: TIGHT_STRAIGHT,
    });
    // Health: the fixture tells the two layouts apart.
    expect(tight.placements).toBeGreaterThan(normal.placements);

    renderEditor(bytes);
    fireEvent.change(screen.getByLabelText(/^text$/i), {
      target: { value: "DRAFT" },
    });
    fireEvent.click(screen.getByLabelText(/tile across the page/i));
    await waitFor(() => expect(previewMarks()).toBe(normal.placements), {
      timeout: PREVIEW_WAIT_MS,
    });
    fireEvent.click(screen.getByRole("radio", { name: "Tight" }));
    fireEvent.click(screen.getByRole("radio", { name: "Straight rows" }));
    await waitFor(() => expect(previewMarks()).toBe(tight.placements), {
      timeout: PREVIEW_WAIT_MS,
    });
  });

  describe("the size Tile starts at", () => {
    const size = () => screen.getByLabelText("Max font size");
    const tile = () =>
      fireEvent.click(screen.getByLabelText(/tile across the page/i));

    it("an untouched size goes down for rows and comes back for one mark", async () => {
      renderEditor(await page(A4));
      expect(size()).toHaveProperty("value", "60");
      tile();
      expect(size()).toHaveProperty("value", String(TILE_FONT_SIZE));
      tile();
      expect(size()).toHaveProperty("value", "60");
    });

    it("a size the visitor set stays, set before Tile or after", async () => {
      renderEditor(await page(A4));
      fireEvent.change(size(), { target: { value: "72" } });
      tile();
      expect(size()).toHaveProperty("value", "72");
      fireEvent.change(size(), { target: { value: "20" } });
      tile();
      expect(size()).toHaveProperty("value", "20");
    });

    it("tiles an A4 page with the word the tool starts with, at a size to read", async () => {
      const bytes = await page(A4);
      const at = async (fontSize: number) =>
        (
          await watermarkPdf(bytes, "CONFIDENTIAL", {
            fontSize,
            rotation: DEFAULT_TEXT_ROTATION,
            position: "tile",
          })
        ).placements;
      expect(await at(60)).toBeLessThan(4);
      const copies = await at(TILE_FONT_SIZE);
      expect(copies).toBeGreaterThanOrEqual(8);
      renderEditor(bytes);
      tile();
      await waitFor(() => expect(previewMarks()).toBe(copies), {
        timeout: PREVIEW_WAIT_MS,
      });
    });
  });

  it(
    "the batch draws Tight and Straight in every file it downloads",
    { timeout: 60_000 },
    async () => {
      const bytes = await page([600, 800]);
      const base = {
        opacity: 0.18,
        rotation: DEFAULT_TEXT_ROTATION,
        fontSize: TILE_FONT_SIZE,
        position: "tile" as const,
        fields: { file: "a" },
      };
      const normal = await watermarkPdf(bytes, "CONFIDENTIAL", base);
      const tight = await watermarkPdf(bytes, "CONFIDENTIAL", {
        ...base,
        tiling: TIGHT_STRAIGHT,
      });
      // Health: the fixture tells the two layouts apart.
      expect(tight.placements).toBeGreaterThan(normal.placements);

      const files = ["a.pdf", "b.pdf"].map(
        (name) => new File([bytes.slice()], name, { type: "application/pdf" }),
      );
      render(
        <Router>
          <WatermarkBatch
            files={files}
            onReset={() => {}}
            onSingle={() => {}}
            arrival={null}
          />
        </Router>,
      );
      fireEvent.click(screen.getByLabelText(/tile across the page/i));
      fireEvent.click(screen.getByRole("radio", { name: "Tight" }));
      fireEvent.click(screen.getByRole("radio", { name: "Straight rows" }));
      fireEvent.click(screen.getByRole("button", { name: "Watermark 2 PDFs" }));
      await screen.findByRole(
        "heading",
        { name: /Batch complete\. 2 done/ },
        { timeout: BATCH_WAIT_MS },
      );
      fireEvent.click(screen.getByRole("button", { name: "Download all (2)" }));
      await waitFor(() => expect(downloads).toHaveLength(1), {
        timeout: DOWNLOAD_WAIT_MS,
      });
      const zip = await JSZip.loadAsync(await downloads[0]!.arrayBuffer());
      const names = Object.keys(zip.files);
      expect(names).toHaveLength(2);
      for (const name of names) {
        const out = await zip.file(name)!.async("uint8array");
        expect(await copiesOf(out, "CONFIDENTIAL"), name).toBe(
          tight.placements,
        );
      }
    },
  );
});
