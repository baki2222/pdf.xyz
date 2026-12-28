import { expect, test, type Page } from "@playwright/test";
import { captureDownload, pdfTextPositions } from "./client-proof/artifacts";
import { attachConsoleGuard } from "./helpers";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import {
  LONG_NAME,
  OLD_NAME,
  applyButton,
  applyWhileTyping,
  at,
  openContract,
  tool,
} from "./editor-use-steps";

/**
 * Seven things a person ran into while using the editor on 2026-12-28, each
 * on the page and by hand: real presses, and the file that comes out.
 */

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
});

async function drag(
  page: Page,
  from: [number, number],
  to: [number, number],
): Promise<void> {
  const [a, b] = [await at(page, ...from), await at(page, ...to)];
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
}

const marks = (page: Page) => page.locator('[data-object-kind="highlight"]');

test("Highlight stays on, starts beside a line, and a click on a mark picks it", async ({
  page,
}) => {
  await openContract(page, "annotate-pdf");
  // The page's words are read when the tool is on.
  await expect(page.locator('[data-editor-page="0"]')).toHaveAttribute(
    "data-runs-read",
    /[1-9]/,
  );
  // From the margin: 72 is where the line begins.
  await drag(page, [52, 98], [500, 99]);
  await expect(marks(page)).toHaveCount(1);
  const box = (await marks(page).locator("rect").first().boundingBox())!;
  expect(box.height).toBeGreaterThan(8);
  expect(box.width).toBeGreaterThan(200);
  await expect(tool(page, "Highlight")).toHaveAttribute("aria-pressed", "true");
  // The next one, with nothing pressed in between.
  await drag(page, [75, 128], [200, 128]);
  await expect(marks(page)).toHaveCount(2);
  await expect(
    page.locator('[aria-pressed="true"][data-object-id]'),
  ).toHaveCount(0);
  // A click on a mark: no third one, and this one can be taken away.
  const on = await at(page, 120, 128);
  await page.mouse.click(on.x, on.y);
  await expect(marks(page)).toHaveCount(2);
  await page.keyboard.press("Delete");
  await expect(marks(page)).toHaveCount(1);
  await expect(tool(page, "Highlight")).toHaveAttribute("aria-pressed", "true");
  // Escape ends it.
  await page.keyboard.press("Escape");
  await expect(tool(page, "Select")).toHaveAttribute("aria-pressed", "true");
  // A slide in the empty margin leaves nothing.
  await tool(page, "Highlight").click();
  await drag(page, [10, 400], [300, 401]);
  await expect(marks(page)).toHaveCount(1);
});

async function editName(page: Page, words: string) {
  await tool(page, "Edit text").click();
  const run = page.getByRole("button", {
    name: new RegExp(`Edit text “${OLD_NAME}`),
  });
  await expect(run).toBeAttached({ timeout: 20_000 });
  await run.click();
  await page.locator("[data-run-editor]").fill(words);
}

test("a longer name moves the words after it, on the page and in the file", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const guard = attachConsoleGuard(page);
  await openContract(page, "edit-pdf");
  await editName(page, LONG_NAME);
  await page.keyboard.press("Enter");
  const moved = page.locator("[data-moved-words]");
  await expect(moved).toHaveText("shall pay the rent.");
  await expect(page.locator("[data-lines-over]")).toHaveCount(0);
  // Where the page shows them is where the file has them.
  const x = Number(await moved.getAttribute("x"));
  const file = await captureDownload(page, applyButton(page));
  const [first] = await pdfTextPositions(file);
  const runs = first!.runs.map((r) => ({ ...r, str: r.str.trim() }));
  const next = runs.find((r) => r.str.startsWith("shall pay"))!;
  expect(Math.abs(next.x - x)).toBeLessThan(1);
  expect(first!.runs.map((r) => r.str).join(" ")).toContain(LONG_NAME);
  expect(guard.pageErrors).toEqual([]);
});

test("a name the line has no room for is said to run over, before Apply", async ({
  page,
}) => {
  await openContract(page, "edit-pdf");
  await editName(page, `${LONG_NAME} and ${LONG_NAME}`);
  await expect(page.locator("[data-line-warning]")).toHaveText(
    /Runs over the words after it/,
  );
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-moved-words]")).toHaveCount(0);
  await expect(page.locator("[data-lines-over]")).toContainText(
    "1 edited line runs over the words after it",
  );
  // Positive control: shorter, and nothing is said.
  await tool(page, "Undo").click();
  await expect(page.locator("[data-lines-over]")).toHaveCount(0);
});

test("white words in a dark band are still white on dark when they move", async ({
  page,
}) => {
  await openContract(page, "edit-pdf");
  await tool(page, "Edit text").click();
  await page.getByRole("button", { name: "Edit text “Acme”" }).click();
  const box = page.locator("[data-run-editor]");
  await box.fill("Acme Holdings");
  await box.press("Enter");
  await expect(page.locator("[data-moved-words]")).toHaveText("third quarter");
  const covers = page.locator("[data-cover]");
  await expect(covers).toHaveCount(2);
  for (const cover of await covers.all())
    await expect(cover).toHaveAttribute("fill", /^rgb\(2\d, 5\d, 12\d\)$/);
});

test("an answer in a form is seen once, and goes when it is cleared", async ({
  page,
}) => {
  await openContract(page, "edit-pdf");
  const field = page.locator('[data-file-field="name"]');
  await expect(field).toHaveValue("WWWWWW");
  /** Dark dots of the page's picture where the answer is. */
  const ink = () =>
    page
      .locator('[data-editor-page="0"] [data-page-raster] canvas')
      .first()
      .evaluate((c: HTMLCanvasElement) => {
        const s = c.width / 595;
        const [x, y, w, h] = [74 * s, 220 * s, 190 * s, 20 * s];
        const { data } = c.getContext("2d")!.getImageData(x, y, w, h);
        let dark = 0;
        for (let i = 0; i < data.length; i += 4)
          if (data[i]! + data[i + 1]! + data[i + 2]! < 300) dark += 1;
        // Control: the words of the page are in that picture.
        const line = c
          .getContext("2d")!
          .getImageData(70 * s, 90 * s, 200 * s, 20 * s);
        let page = 0;
        for (let i = 0; i < line.data.length; i += 4)
          if (line.data[i]! < 100) page += 1;
        return { dark, page: page > 50 };
      });
  await expect.poll(ink).toEqual({ dark: 0, page: true });
  await field.fill("");
  await expect.poll(ink).toEqual({ dark: 0, page: true });
});

for (const [name, slug] of [
  ["Text", "edit-pdf"],
  ["Note", "annotate-pdf"],
  ["Comment", "annotate-pdf"],
] as const) {
  test(`one press on Apply, with a ${name} box still open, applies it`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await openContract(page, slug);
    await tool(page, name).click();
    const spot = await at(page, 200, 200);
    await page.mouse.click(spot.x, spot.y);
    const words = await applyWhileTyping(page, async (x, y) => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      // Two frames: the page has drawn what the press did.
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
      );
      await page.mouse.up();
    });
    expect(words).toContain("Paid today");
  });
}
