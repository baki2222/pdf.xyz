// @vitest-environment jsdom
// @native-canvas
/**
 * Redact PDF's "Whole pages" field (audit redact-pdf#5, 2026-11-06): a page
 * list adds one page-sized area per page, the list says so, and pressing
 * Redact PDF hands the engine exactly those boxes — the chain from the field
 * to the engine's input, not the helper alone (`redact-whole-pages.test.ts`
 * runs the engine on them).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { PDFDocument } from "pdf-lib";
import { resetAnnouncer } from "@/components/a11y/live-region";
import type { RedactionRect } from "@/lib/pdf/redact";
import { withAppRouter } from "@/tests/app-router";
import { RedactEditor, redactRunnerDeps } from "./redact-runner";

const engine = {
  rects: null as RedactionRect[] | null,
  onlyMarked: undefined as boolean | undefined,
};

const realRedact = redactRunnerDeps.redact;

beforeEach(() => {
  engine.rects = null;
  engine.onlyMarked = undefined;
  // The redaction engine needs a canvas jsdom lacks; record what it is handed.
  redactRunnerDeps.redact = async (bytes, options) => {
    engine.rects = options.rects;
    engine.onlyMarked = options.onlyMarkedPages;
    return {
      bytes,
      pageCount: 3,
      redactionCount: options.rects.length,
      totalImageBytes: 0,
      flattenedPages: options.onlyMarkedPages
        ? [...new Set(options.rects.map((r) => r.page))]
        : [1, 2, 3],
      undecodedImages: 0,
    };
  };
  URL.createObjectURL = vi.fn(() => "blob:redact-test");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  redactRunnerDeps.redact = realRedact;
  cleanup();
  resetAnnouncer();
  vi.restoreAllMocks();
});

/** Three pages; the second is landscape, so a size typed for one page misfits it. */
async function threePages(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  doc.addPage([842, 595]);
  doc.addPage([612, 792]);
  return doc.save();
}

async function renderEditor() {
  const bytes = await threePages();
  const file = new File([new Uint8Array(bytes)], "id-scan.pdf", {
    type: "application/pdf",
  });
  render(
    withAppRouter(
      <RedactEditor
        pdf={{
          file,
          bytes,
          pageCount: 3,
          rotations: [0, 0, 0],
          digitalSignatures: 0,
        }}
        onReset={() => {}}
      />,
    ),
  );
  // Page sizes are read asynchronously; the builder waits on them.
  await screen.findByText(/^Page 1 is 612 × 792 pt$/);
}

describe("Redact PDF: whole pages", () => {
  it("has a labelled page-list field and an add button", async () => {
    await renderEditor();
    expect(screen.getByLabelText("Whole pages")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Add whole pages" }),
    ).toBeTruthy();
  });

  it("adds one page-sized area per listed page, and Redact PDF sends exactly those", async () => {
    await renderEditor();
    fireEvent.change(screen.getByLabelText("Whole pages"), {
      target: { value: "2-3" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add whole pages" }));

    const list = await screen.findByRole("list", { name: "Redaction areas" });
    const items = within(list).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual([
      expect.stringContaining("Page 2 · whole page"),
      expect.stringContaining("Page 3 · whole page"),
    ]);

    fireEvent.click(screen.getByRole("button", { name: /Redact PDF/ }));
    await waitFor(() => expect(engine.rects).not.toBeNull());
    // Literal, not the helper's output: a helper that sized every box from
    // page 1 would agree with itself and cover only part of landscape page 2.
    expect(engine.rects).toEqual([
      { page: 2, x: 0, y: 0, width: 842, height: 595 },
      { page: 3, x: 0, y: 0, width: 612, height: 792 },
    ]);
  });

  it("a page already added is not added twice", async () => {
    await renderEditor();
    const add = (value: string) => {
      fireEvent.change(screen.getByLabelText("Whole pages"), {
        target: { value },
      });
      fireEvent.click(screen.getByRole("button", { name: "Add whole pages" }));
    };
    add("2");
    add("2");
    add("1-2");
    const list = await screen.findByRole("list", { name: "Redaction areas" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => /Page \d+ · whole page/.exec(li.textContent ?? "")?.[0]),
    ).toEqual(["Page 2 · whole page", "Page 1 · whole page"]);
  });

  it("pressing Enter in the field adds the pages, as the button does", async () => {
    await renderEditor();
    const field = screen.getByLabelText("Whole pages");
    fireEvent.change(field, { target: { value: "3" } });
    fireEvent.keyDown(field, { key: "Enter", code: "Enter" });
    const list = await screen.findByRole("list", { name: "Redaction areas" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([expect.stringContaining("Page 3 · whole page")]);
  });

  it("a page past the end is refused in words, and adds nothing", async () => {
    await renderEditor();
    fireEvent.change(screen.getByLabelText("Whole pages"), {
      target: { value: "5" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add whole pages" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      expect.stringMatching(/5/),
    );
    expect(screen.queryByRole("list", { name: "Redaction areas" })).toBeNull();
  });
});

describe("Redact PDF: flatten only pages with boxes (audit redact-pdf#6)", () => {
  it("off by default; ticked, the engine is asked for marked pages only and the result says how many", async () => {
    await renderEditor();
    // Its own chunk (see redact-marked-option.tsx): it arrives after the page.
    const box = (await screen.findByRole(
      "checkbox",
      { name: /Flatten only pages with boxes/ },
      { timeout: 10_000 },
    )) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getByText(/Output is rasterized\./)).toBeTruthy();
    fireEvent.click(box);
    expect(screen.getByText(/Pages with a box are rasterized\./)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Whole pages"), {
      target: { value: "2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add whole pages" }));
    fireEvent.click(screen.getByRole("button", { name: /Redact PDF/ }));
    await waitFor(() => expect(engine.onlyMarked).toBe(true), {
      timeout: 5_000,
    });
    expect(
      await screen.findByText(/\(1 of 3 pages\)/, {}, { timeout: 5_000 }),
    ).toBeTruthy();
  });

  it("names what couldn't be drawn into the pages without a box (verifier finding, 2026-11-29)", async () => {
    const stub = redactRunnerDeps.redact;
    redactRunnerDeps.redact = async (bytes, options) => ({
      ...(await stub(bytes, options)),
      notDrawn: ["the field “city” on page 1", "a sticky note on page 3"],
    });
    await renderEditor();
    fireEvent.click(
      await screen.findByRole(
        "checkbox",
        { name: /Flatten only pages with boxes/ },
        { timeout: 10_000 },
      ),
    );
    fireEvent.change(screen.getByLabelText("Whole pages"), {
      target: { value: "2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add whole pages" }));
    fireEvent.click(screen.getByRole("button", { name: /Redact PDF/ }));
    const notice = await screen.findByText(
      /^Removed from the pages without a box/,
      {},
      { timeout: 5_000 },
    );
    expect(notice.textContent).toBe(
      "Removed from the pages without a box, because they couldn't be drawn into the page: the field “city” on page 1; a sticky note on page 3.",
    );
  });

  it("control: nothing listed, no notice", async () => {
    await renderEditor();
    fireEvent.click(
      await screen.findByRole(
        "checkbox",
        { name: /Flatten only pages with boxes/ },
        { timeout: 10_000 },
      ),
    );
    fireEvent.change(screen.getByLabelText("Whole pages"), {
      target: { value: "2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add whole pages" }));
    fireEvent.click(screen.getByRole("button", { name: /Redact PDF/ }));
    await screen.findByText(/\(1 of 3 pages\)/, {}, { timeout: 5_000 });
    expect(
      screen.queryByText(/^Removed from the pages without a box/),
    ).toBeNull();
  });

  it("is offered only with Flatten every page", async () => {
    await renderEditor();
    // Health: it IS offered first, so its absence below is the method's doing.
    await screen.findByRole(
      "checkbox",
      { name: /Flatten only pages with boxes/ },
      { timeout: 10_000 },
    );
    fireEvent.click(
      screen.getByRole("radio", { name: "Remove text under boxes" }),
    );
    expect(
      screen.queryByRole("checkbox", { name: /Flatten only pages with boxes/ }),
    ).toBeNull();
  });
});

describe("where a box can be drawn (finding forms-4, 2026-12-28)", () => {
  it("is said beside the areas, and in the note about a page with no text", async () => {
    // The pages of this file carry no text, as a scan's.
    await renderEditor();
    const links = () =>
      screen.getAllByRole("link", { name: "Open it in Edit PDF" });
    expect(links()).toHaveLength(1);
    expect(links()[0]!.getAttribute("href")).toBe("/tools/edit-pdf");
    fireEvent.change(screen.getByLabelText("Search the text"), {
      target: { value: "John" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Find$/ }));
    expect(
      await screen.findByText(
        /or enter areas by position below/,
        {},
        { timeout: 20_000 },
      ),
    ).toBeTruthy();
    expect(links()).toHaveLength(2);
    expect(document.body.textContent).not.toMatch(/draw areas by position/);
  });
});
