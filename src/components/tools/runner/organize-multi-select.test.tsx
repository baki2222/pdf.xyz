// @vitest-environment jsdom
// @native-canvas
/**
 * Organize Pages' multi-select (audit organize-pages#3), through the runner a
 * person uses and judged on the downloaded file: select pages 2, 3 and 5
 * (a press on 2, Shift on 3 for the run, Ctrl on 5 to add it), rotate them right, move them to the start, export. Every page
 * of the fixture has its own width, so the saved order is read from the page
 * sizes, and each page's /Rotate from the page itself. One Undo after the
 * rotate puts every page back upright.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PDFDocument } from "pdf-lib";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { OrganizeRunner } from "./organize-runner";

const router = {
  push: () => {},
  replace: () => {},
  refresh: () => {},
  back: () => {},
  forward: () => {},
  prefetch: () => {},
  hmrRefresh: () => {},
};

const PAGES = 6;
const widthOf = (n: number) => 200 + 10 * n;

async function sizedPdf(): Promise<File> {
  const doc = await PDFDocument.create();
  for (let n = 1; n <= PAGES; n += 1) doc.addPage([widthOf(n), 400]);
  const bytes = await doc.save();
  return new File([bytes.slice()], "stack.pdf", { type: "application/pdf" });
}

let downloads: Blob[] = [];
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
beforeEach(() => {
  downloads = [];
  URL.createObjectURL = (blob: Blob | MediaSource) => {
    if (blob instanceof Blob && blob.type === "application/pdf")
      downloads.push(blob);
    return "blob:organize-multi";
  };
  URL.revokeObjectURL = () => {};
});
afterEach(() => {
  cleanup();
  resetAnnouncer();
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
});

async function open() {
  const { container } = render(
    <AppRouterContext.Provider value={router as never}>
      <OrganizeRunner />
    </AppRouterContext.Provider>,
  );
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  fireEvent.change(input!, { target: { files: [await sizedPdf()] } });
  await screen.findByRole(
    "button",
    { name: `Select page ${PAGES}` },
    { timeout: 10_000 },
  );
}

const group = () => screen.getByRole("group", { name: "Selected pages" });
const bulk = (name: string) =>
  within(group()).getByRole("button", { name: new RegExp(`^${name}$`) });

async function saved(): Promise<{ order: number[]; rotate: number[] }> {
  fireEvent.click(screen.getByRole("button", { name: /apply & export/i }));
  fireEvent.click(
    await screen.findByRole(
      "button",
      { name: /download organized pdf/i },
      { timeout: 10_000 },
    ),
  );
  await waitFor(() => expect(downloads).toHaveLength(1), { timeout: 10_000 });
  const doc = await PDFDocument.load(
    new Uint8Array(await downloads[0]!.arrayBuffer()),
  );
  return {
    // The MediaBox is not turned by /Rotate: its width still names the page.
    order: doc.getPages().map((p) => (p.getWidth() - 200) / 10),
    rotate: doc.getPages().map((p) => p.getRotation().angle),
  };
}

/*
 * Finding 7: a page could be selected only through its 28 px select box; a
 * press on the page picture did nothing to the selection, where other PDF
 * tools select by pressing the page. The picture now selects as the box does
 * (Shift for a run, Ctrl/Cmd adds one); the box stays the keyboard's way.
 */
describe("Organize Pages — a press on the page picture selects it", () => {
  it(
    "selects with a press, a Shift press and a Ctrl press on the pictures",
    { timeout: 30_000 },
    async () => {
      await open();
      const picture = (n: number) =>
        screen
          .getByRole("listitem", { name: new RegExp(`^Page ${n}, position`) })
          .querySelector<HTMLElement>("[data-page-picture]")!;
      fireEvent.click(picture(2));
      fireEvent.click(picture(3), { shiftKey: true });
      fireEvent.click(picture(5), { ctrlKey: true });
      expect(within(group()).getByText("3 pages selected")).toBeTruthy();
      expect(
        screen
          .getByRole("button", { name: "Select page 5" })
          .getAttribute("aria-pressed"),
      ).toBe("true");
      // A second press on a picture unselects it, as the box does.
      fireEvent.click(picture(5));
      expect(within(group()).getByText("2 pages selected")).toBeTruthy();
    },
  );
});

describe("Organize Pages — select several pages and act on them together", () => {
  it(
    "rotates pages 2, 3 and 5 and moves them to the start, in one file",
    { timeout: 30_000 },
    async () => {
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Select page 2" }));
      fireEvent.click(screen.getByRole("button", { name: "Select page 3" }), {
        shiftKey: true,
      });
      // Ctrl/Cmd-click adds one page, as a plain press does.
      fireEvent.click(screen.getByRole("button", { name: "Select page 5" }), {
        ctrlKey: true,
      });
      expect(within(group()).getByText("3 pages selected")).toBeTruthy();
      fireEvent.click(bulk("Rotate right"));
      fireEvent.click(bulk("Move to start"));
      const { order, rotate } = await saved();
      expect(order).toEqual([2, 3, 5, 1, 4, 6]);
      expect(rotate).toEqual([90, 90, 90, 0, 0, 0]);
    },
  );

  it(
    "Shift selects a run, and one Undo turns every rotated page back",
    { timeout: 30_000 },
    async () => {
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Select page 2" }));
      fireEvent.click(screen.getByRole("button", { name: "Select page 5" }), {
        shiftKey: true,
      });
      expect(within(group()).getByText("4 pages selected")).toBeTruthy();
      fireEvent.click(bulk("Rotate left"));
      fireEvent.click(screen.getByRole("button", { name: /^Undo$/ }));
      // Undone: nothing to export (the button says why), every page upright.
      expect(
        screen
          .getByRole("button", { name: /apply & export/i })
          .getAttribute("aria-disabled"),
      ).toBe("true");
      fireEvent.click(bulk("Delete"));
      const { order, rotate } = await saved();
      expect(order).toEqual([1, 6]);
      expect(rotate).toEqual([0, 0]);
    },
  );

  it(
    "Select all, then Delete is refused: a document keeps a page",
    { timeout: 30_000 },
    async () => {
      await open();
      fireEvent.click(screen.getByRole("button", { name: /Select all/ }));
      expect(
        within(group()).getByText((text) =>
          text.startsWith("6 pages selected"),
        ),
      ).toBeTruthy();
      expect(bulk("Delete").getAttribute("aria-disabled")).toBe("true");
      // Review of lane w1 (2026-11-29), finding 7: the reason was only a
      // title= tooltip, which keyboard and touch users never see. It is now
      // in the words the group shows (and its live region reads).
      expect(group().textContent).toContain(
        "Delete is off: the document must keep at least one page.",
      );
      // Keyboard: Shift+Space on a select box takes the run from the anchor.
      fireEvent.click(screen.getByRole("button", { name: /Clear selection/ }));
      fireEvent.click(screen.getByRole("button", { name: "Select page 1" }));
      fireEvent.keyDown(screen.getByRole("button", { name: "Select page 3" }), {
        key: " ",
        shiftKey: true,
      });
      expect(within(group()).getByText("3 pages selected")).toBeTruthy();
      fireEvent.click(bulk("Duplicate"));
      const { order } = await saved();
      expect(order).toEqual([1, 1, 2, 2, 3, 3, 4, 5, 6]);
    },
  );
});
