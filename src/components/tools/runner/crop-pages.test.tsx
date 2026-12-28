// @vitest-environment jsdom
// @native-canvas
/**
 * Audit crop-pdf#2 (2026-11-06): outside Auto the Crop preview was pinned to
 * page 1 — even when Selected pages left page 1 out, or the page being
 * cropped was another size — and the only scopes were All and Selected, so a
 * book scan's rectos and versos meant typing "1, 3, 5, …".
 *
 * Now every mode steps through the pages (Previous page / Next page), a page
 * outside the chosen pages says so instead of showing a box it will not get,
 * and Odd pages / Even pages are scopes of their own. Judged on the preview's
 * own proportions and on the CropBox of every page of the download.
 *
 * Still open, and said on the page: one set of manual margins per run — a
 * page cannot have its own manual box (Auto's per-page boxes are the
 * exception). CLOSED 2026-11-29, history kept: see "a page with its own
 * margins" below.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { dropSheetsLive } from "@/tests/drop-sheets-live";
import { CropRunner } from "./crop-runner";

/**
 * The timeout every wait in this file passes (CI-flake lane 3): its panels'
 * lazy chunks load cold per file in the native-canvas project, where waits have
 * outrun the 1 s default on CI (sign-runner's took 1855 ms in run 44931945692).
 *
 * CI: the slowest test here took 638 ms (run 42638025531, a failing run; 108 CI
 * runs, passing and failing, to 11-21). A wait cannot outlast its test, so 3 s
 * is at least 4.7x any wait in it, and it stays below the test's own timeout,
 * so a wait that times out fails with its DOM dump.
 */
const WAIT_MS = 3_000;

/** Page 2 is landscape, so the preview's proportions name the page shown. */
const SIZES: [number, number][] = [
  [400, 600],
  [600, 400],
  [400, 600],
];
const START = 24;

const router = {
  back: () => {},
  forward: () => {},
  refresh: () => {},
  push: () => {},
  replace: () => {},
  prefetch: () => {},
  hmrRefresh: () => {},
};

let blobs: Blob[];
const ORIGINAL = (["createObjectURL", "revokeObjectURL"] as const).map(
  (key) => [key, Object.getOwnPropertyDescriptor(URL, key)] as const,
);

beforeEach(() => {
  blobs = [];
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: (blob: Blob) => {
      blobs.push(blob);
      return `blob:crop-pages/${blobs.length}`;
    },
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: () => {},
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  for (const [key, descriptor] of ORIGINAL) {
    if (descriptor) Object.defineProperty(URL, key, descriptor);
    else Reflect.deleteProperty(URL, key);
  }
});

function withRouter(children: ReactNode) {
  return (
    <AppRouterContext.Provider value={router as never}>
      {children}
    </AppRouterContext.Provider>
  );
}

async function openRunner() {
  const doc = await PDFDocument.create();
  for (const size of SIZES) doc.addPage(size);
  const bytes = await doc.save();
  const view = render(withRouter(<CropRunner />));
  await dropSheetsLive(view.container);
  const input = view.container.querySelector('input[type="file"]');
  fireEvent.drop(input!.closest("label")!, {
    dataTransfer: {
      files: [
        new File([bytes.slice().buffer as ArrayBuffer], "book.pdf", {
          type: "application/pdf",
        }),
      ],
    },
  });
  await screen.findByRole(
    "radiogroup",
    { name: "Crop mode" },
    { timeout: WAIT_MS },
  );
}

function scope(name: string) {
  fireEvent.click(
    within(screen.getByRole("radiogroup", { name: "Page scope" })).getByRole(
      "radio",
      { name },
    ),
  );
}

async function shownRatio(): Promise<string> {
  return waitFor(
    () => {
      const sheet = document.querySelector<HTMLElement>("[data-crop-sheet]");
      expect(sheet).not.toBeNull();
      return sheet!.style.aspectRatio.replace(/\s+/g, "");
    },
    { timeout: WAIT_MS },
  );
}

/** What each page of the download lost on its left edge. */
async function cropAndReadLeft(): Promise<number[]> {
  const before = blobs.length;
  fireEvent.click(screen.getByRole("button", { name: /^crop pdf$/i }));
  fireEvent.click(
    await screen.findByRole(
      "button",
      { name: /download cropped pdf/i },
      { timeout: 5000 },
    ),
  );
  await waitFor(() => expect(blobs.length).toBeGreaterThan(before), {
    timeout: WAIT_MS,
  });
  const out = await PDFDocument.load(
    new Uint8Array(await blobs[blobs.length - 1]!.arrayBuffer()),
  );
  return out.getPages().map((p) => p.getCropBox().x);
}

describe("Crop PDF · every page in the preview", () => {
  it("steps through the pages in Uniform, each drawn in its own proportions", async () => {
    await openRunner();
    expect(await shownRatio()).toBe("400/600");
    expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    expect(await shownRatio()).toBe("600/400");
    expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /previous page/i }));
    expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
  });

  it("a page outside the chosen pages shows no box and says why", async () => {
    await openRunner();
    scope("Selected pages");
    fireEvent.change(screen.getByLabelText("Pages"), {
      target: { value: "2" },
    });
    await shownRatio();
    expect(document.querySelector("[data-crop-box]")).toBeNull();
    expect(screen.getByText(/not one of the pages you chose/i)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    await waitFor(
      () => expect(document.querySelector("[data-crop-box]")).not.toBeNull(),
      { timeout: WAIT_MS },
    );
  });
});

describe("Crop PDF · odd and even pages", () => {
  it("Even pages crops pages 2, 4, … and leaves the rest whole", async () => {
    await openRunner();
    scope("Even pages");
    // The preview moves to the first page that will be cropped.
    expect(await shownRatio()).toBe("600/400");
    expect(await cropAndReadLeft()).toEqual([0, START, 0]);
  }, 20_000);

  it("Odd pages crops pages 1, 3, …", async () => {
    await openRunner();
    scope("Odd pages");
    expect(await cropAndReadLeft()).toEqual([START, 0, START]);
  }, 20_000);
});

describe("Crop PDF · the page says what the preview does", () => {
  it("names the new scopes, the stepper and the out-of-scope note", async () => {
    const { default: content } = await import("@/lib/tools/content/crop-pdf");
    const steps = content.steps.map((s) => s.body).join(" ");
    expect(steps).toMatch(/Odd pages or Even pages/);
    expect(steps).toMatch(/Previous page and Next page step through them/);
    // INVERTED 2026-11-29 (audit crop-pdf#2), history kept: this pinned
    // "One set of margins applies to every page", true while a page could
    // not have its own manual margins. It now can, and the step says how.
    expect(steps).not.toMatch(/One set of margins applies to every page/);
    expect(steps).toMatch(/has its own margins/);
    expect(steps).not.toMatch(/page 1 itself/);
    const { OUT_OF_SCOPE_NOTE } = await import("./crop-runner");
    expect(OUT_OF_SCOPE_NOTE).toMatch(/stays uncropped/);
    expect(steps).toMatch(/says it stays uncropped/);
  });
});

/**
 * Audit crop-pdf#2, the part left open above (2026-11-29): in Uniform and
 * Per side a page can be given its own margins while the rest keep the shared
 * ones. Judged on the CropBox of every page of the download, and on the box
 * the preview draws for each page as the stepper moves.
 */
describe("Crop PDF · a page with its own margins", () => {
  const boxLeft = () =>
    waitFor(
      () => {
        const box = document.querySelector<HTMLElement>("[data-crop-box]");
        expect(box).not.toBeNull();
        return box!.style.left;
      },
      { timeout: WAIT_MS },
    );

  it("Uniform: page 2 crops 60 pt, pages 1 and 3 keep the shared 24", async () => {
    await openRunner();
    fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    await shownRatio();
    fireEvent.click(screen.getByLabelText(/page 2 has its own margins/i));
    fireEvent.change(screen.getByLabelText("All sides in pt"), {
      target: { value: "60" },
    });
    // The preview draws page 2's own box (60 of 600 pt), then page 1's
    // shared one (24 of 400 pt) when the stepper goes back.
    expect(await boxLeft()).toBe("10%");
    fireEvent.click(screen.getByRole("button", { name: /previous page/i }));
    await waitFor(
      () =>
        expect(
          document.querySelector<HTMLElement>("[data-crop-box]")?.style.left,
        ).toBe("6%"),
      { timeout: WAIT_MS },
    );
    // The shared slider still reads 24 on a page without its own margins.
    expect(
      (screen.getByLabelText("All sides in pt") as HTMLInputElement).value,
    ).toBe("24");
    expect(await cropAndReadLeft()).toEqual([START, 60, START]);
  }, 20_000);

  it("Per side: only the edited edge of the edited page changes", async () => {
    await openRunner();
    fireEvent.click(
      within(screen.getByRole("radiogroup", { name: "Crop mode" })).getByRole(
        "radio",
        { name: "Per side" },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    await shownRatio();
    fireEvent.click(screen.getByLabelText(/page 3 has its own margins/i));
    fireEvent.change(screen.getByLabelText("Left in pt"), {
      target: { value: "40" },
    });
    // Per side starts at 0 since 2026-12-28; until then this was START.
    expect(await cropAndReadLeft()).toEqual([0, 0, 40]);
  }, 20_000);

  it("unticking puts the page back on the shared margins (positive control)", async () => {
    await openRunner();
    fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    await shownRatio();
    const own = screen.getByLabelText(/page 2 has its own margins/i);
    fireEvent.click(own);
    fireEvent.change(screen.getByLabelText("All sides in pt"), {
      target: { value: "60" },
    });
    fireEvent.click(own);
    expect(await cropAndReadLeft()).toEqual([START, START, START]);
  }, 20_000);
});

/**
 * Review of lane w2 (2026-11-29): three behaviours of own margins survived
 * their mutants — Uniform evening out a page's own margins, the drag handles
 * sitting on the page's own box, and the run refusing own margins that leave
 * the page too small. One path exercises all three, as a person reaches it:
 * Per side on page 1, a deep top only, then Uniform.
 */
describe("Crop PDF · own margins through a switch to Uniform", () => {
  const handle = (edge: string) =>
    screen.getByRole("slider", { name: `${edge} edge` });

  it("evens out the page's own margins, refuses ones the page cannot take, and draws the handles on its own box", async () => {
    await openRunner();
    fireEvent.click(
      within(screen.getByRole("radiogroup", { name: "Crop mode" })).getByRole(
        "radio",
        { name: "Per side" },
      ),
    );
    await shownRatio();
    fireEvent.click(screen.getByLabelText(/page 1 has its own margins/i));
    fireEvent.change(screen.getByLabelText("Top in pt"), {
      target: { value: "250" },
    });
    // The handles are on page 1's own box, not the shared one.
    await waitFor(
      () => expect(handle("Top")).toHaveAttribute("aria-valuenow", "250"),
      { timeout: WAIT_MS },
    );
    expect(handle("Left")).toHaveAttribute("aria-valuenow", "0");
    const run = screen.getByRole("button", { name: /^crop pdf$/i });
    expect(run).not.toHaveAttribute("aria-disabled", "true");

    // Uniform takes each own box's top for every side: 250 left and right
    // on a 400 pt wide page leaves nothing, so the run is refused.
    fireEvent.click(
      within(screen.getByRole("radiogroup", { name: "Crop mode" })).getByRole(
        "radio",
        { name: "Uniform" },
      ),
    );
    expect(
      (screen.getByLabelText("All sides in pt") as HTMLInputElement).value,
    ).toBe("250");
    expect(handle("Left")).toHaveAttribute("aria-valuenow", "250");
    expect(run).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByText(/would leave page 1 narrower or shorter/),
    ).toBeInTheDocument();

    // Positive control: a margin the page can take runs, and the download
    // has page 1's own even box, the others the shared one.
    fireEvent.change(screen.getByLabelText("All sides in pt"), {
      target: { value: "30" },
    });
    expect(run).not.toHaveAttribute("aria-disabled", "true");
    expect(await cropAndReadLeft()).toEqual([30, START, START]);
    const out = await PDFDocument.load(
      new Uint8Array(await blobs[blobs.length - 1]!.arrayBuffer()),
    );
    const box = out.getPage(0).getCropBox();
    expect([box.x, box.y, box.width, box.height]).toEqual([30, 30, 340, 540]);
  }, 20_000);
});
