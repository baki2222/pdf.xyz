// @vitest-environment jsdom
// @native-canvas
/**
 * The page box of Extract Pages and Delete Pages against the ticks
 * (2026-12-28, finding organize-1). The box only stored what was typed until
 * Select or Enter: with 3-5 applied and 10-12 typed over it, the button took
 * 3, 4 and 5, and on a fresh page a typed range left the button off.
 *
 * The rule held here: while the main button is on, the box is empty or names
 * the ticked pages. Judged on the saved file, whose page n is 100 + n wide.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { PDFDocument } from "pdf-lib";
import { withAppRouter } from "@/tests/app-router";
import { PageSelectRunner } from "./page-select-runner";

const WAIT = { timeout: 15_000 };
const PAGES = 12;

let downloads: Blob[] = [];
const create = URL.createObjectURL;
const revoke = URL.revokeObjectURL;
beforeEach(() => {
  downloads = [];
  URL.createObjectURL = (o: Blob | MediaSource) => {
    if (o instanceof Blob) downloads.push(o);
    return "blob:page-select-range";
  };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  URL.createObjectURL = create;
  URL.revokeObjectURL = revoke;
  vi.restoreAllMocks();
});

async function openTool(mode: "extract" | "delete") {
  const doc = await PDFDocument.create();
  for (let n = 1; n <= PAGES; n++) doc.addPage([100 + n, 200]);
  const file = new File([(await doc.save()) as BlobPart], "report.pdf", {
    type: "application/pdf",
  });
  const { container } = render(withAppRouter(<PageSelectRunner mode={mode} />));
  fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: { files: [file] },
  });
  return screen.findByLabelText<HTMLInputElement>(
    "Select pages by range",
    undefined,
    WAIT,
  );
}

const verb = { extract: "Extract", delete: "Delete" } as const;
const mainButton = (mode: "extract" | "delete") =>
  screen.getByRole("button", { name: new RegExp(`^${verb[mode]} \\d+ page`) });
const isOff = (b: HTMLElement) =>
  b.hasAttribute("disabled") || b.getAttribute("aria-disabled") === "true";
const type = (box: HTMLElement, value: string) =>
  fireEvent.change(box, { target: { value } });
const tile = (n: number) => screen.getByRole("button", { name: `Page ${n}` });
/** The ticked pages, 1-based. */
const ticked = () =>
  Array.from({ length: PAGES }, (_, i) => i + 1).filter(
    (n) => tile(n).getAttribute("aria-pressed") === "true",
  );

/** Press the main button; the pages in the file it saves, 1-based. */
async function savedPages(mode: "extract" | "delete") {
  fireEvent.click(mainButton(mode));
  fireEvent.click(
    await screen.findByRole("button", { name: "Download PDF" }, WAIT),
  );
  await waitFor(() => expect(downloads).toHaveLength(1), WAIT);
  const doc = await PDFDocument.load(await downloads[0]!.arrayBuffer());
  return doc.getPages().map((p) => Math.round(p.getWidth()) - 100);
}

describe.each(["extract", "delete"] as const)("%s", (mode) => {
  const saved = (picked: number[]) =>
    mode === "extract"
      ? picked
      : Array.from({ length: PAGES }, (_, i) => i + 1).filter(
          (n) => !picked.includes(n),
        );

  it("a range typed over an applied one is the range the button takes", async () => {
    const box = await openTool(mode);
    type(box, "3-5");
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    expect(ticked()).toEqual([3, 4, 5]);
    type(box, "10-12");
    expect(ticked()).toEqual([10, 11, 12]);
    expect(await savedPages(mode)).toEqual(saved([10, 11, 12]));
  });

  it("a typed range alone turns the button on", async () => {
    const box = await openTool(mode);
    expect(isOff(mainButton(mode))).toBe(true);
    type(box, "10-11");
    expect(isOff(mainButton(mode))).toBe(false);
    expect(await savedPages(mode)).toEqual(saved([10, 11]));
  });

  it("text that is no range turns the button off, and says why once the box is left", async () => {
    const box = await openTool(mode);
    type(box, "2-3");
    type(box, "2-3, 99");
    expect(isOff(mainButton(mode))).toBe(true);
    expect(screen.getByText("Check the page box first.")).toBeTruthy();
    // Not while it is being typed: "2-" is on its way to being "2-4".
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.blur(box);
    expect(screen.getByRole("alert").textContent).toMatch(/99/);
    // Repaired: the error goes, the ticks and the button follow.
    type(box, "2-3, 9");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(ticked()).toEqual([2, 3, 9]);
    expect(isOff(mainButton(mode))).toBe(false);
  });

  it("a change to the ticks empties the box, whichever control made it", async () => {
    const box = await openTool(mode);
    const changes: [string, () => void][] = [
      ["a tile", () => fireEvent.click(tile(7))],
      ...["Clear", "Invert", "Odd pages", "Even pages", "Select all"].map(
        (name): [string, () => void] => [
          name,
          () => fireEvent.click(screen.getByRole("button", { name })),
        ],
      ),
    ];
    for (const [name, change] of changes) {
      type(box, "3-5");
      expect(ticked(), name).toEqual([3, 4, 5]);
      change();
      expect(ticked(), name).not.toEqual([3, 4, 5]);
      expect(box.value, name).toBe("");
    }
  });

  it("emptying the box takes its own ticks away, and leaves those made by hand", async () => {
    const box = await openTool(mode);
    type(box, "3-5");
    type(box, "");
    expect(ticked()).toEqual([]);
    fireEvent.click(tile(7));
    type(box, "x");
    expect(isOff(mainButton(mode))).toBe(true);
    type(box, "");
    expect(ticked()).toEqual([7]);
    expect(isOff(mainButton(mode))).toBe(false);
  });

  // The attack on the first fix (2026-12-28): one key in the box replaced
  // ticks made by hand, and erasing it did not bring them back; and "99" of
  // 12 pages had ticked page 9 on its way, which the next tile then kept.
  it("ticks made by hand come back when what was typed over them is erased", async () => {
    const box = await openTool(mode);
    fireEvent.click(tile(7));
    fireEvent.click(tile(8));
    type(box, "1");
    type(box, "1-2");
    expect(ticked()).toEqual([1, 2]);
    type(box, "");
    expect(ticked()).toEqual([7, 8]);
    // A tile clicked on a typed range makes it the visitor's own.
    type(box, "1-2");
    fireEvent.click(tile(3));
    type(box, "9");
    type(box, "");
    expect(ticked()).toEqual([1, 2, 3]);
  });

  it("text that is no range leaves none of its own ticks for the next tile to keep", async () => {
    const box = await openTool(mode);
    type(box, "9");
    expect(ticked()).toEqual([9]);
    type(box, "99");
    expect(ticked()).toEqual([]);
    fireEvent.click(tile(5));
    expect(box.value).toBe("");
    expect(ticked()).toEqual([5]);
  });
});
