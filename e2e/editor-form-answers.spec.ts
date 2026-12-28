import { expect, test } from "@playwright/test";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import {
  applyWhileTyping,
  at,
  openContract,
  PAGE_W,
  tool,
} from "./editor-use-steps";

/**
 * Where two lanes of wave 14 met (2026-12-28): the answers of a form are seen
 * in the controls over the page and nowhere else, and the keys belong to the
 * pages once something on a page was marked, picked or retyped. What a control
 * shows is `form-fill-layer.dom.test.tsx`'s business, and which element gets
 * the focus `page-focus.dom.test.ts`'s: this is that the editor asks them.
 */

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
  await openContract(page, "edit-pdf");
});

/** A tool that needs the page's words, which are read once it is on. */
async function wordTool(page: Parameters<typeof at>[0], name: string) {
  await tool(page, name).click();
  await expect(page.locator('[data-editor-page="0"]')).toHaveAttribute(
    "data-runs-read",
    /[1-9]/,
  );
}

const LINE = { y: 128, from: 74, to: 220 };

async function markLine(page: Parameters<typeof at>[0]) {
  await wordTool(page, "Highlight");
  const from = await at(page, LINE.from, LINE.y);
  const to = await at(page, LINE.to, LINE.y);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('[data-object-kind="highlight"]')).toHaveCount(1);
}

const pages = (page: Parameters<typeof at>[0]) =>
  page.getByRole("region", { name: "Page view" });

test("an answer is as large on the screen as the page has it, at any zoom", async ({
  page,
}) => {
  const field = page.locator('[data-file-field="name"]');
  await expect(field).toHaveValue("WWWWWW");
  const letters = async () => {
    const sheet = (await page.locator('[data-editor-page="0"]').boundingBox())!;
    const size = await field.evaluate((el) =>
      parseFloat(getComputedStyle(el).fontSize),
    );
    return size / (sheet.width / PAGE_W);
  };
  const before = await letters();
  // The file gives its one line of 24 points letters of 19.
  expect(before).toBeGreaterThan(17);
  expect(before).toBeLessThan(21);
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect.poll(letters).toBeCloseTo(before, 0);
});

test("after a mark, a tool's own key and Enter place with that tool", async ({
  page,
}) => {
  await markLine(page);
  await expect(pages(page)).toBeFocused();
  await page.keyboard.press("t");
  await page.keyboard.press("Enter");
  // Enter used to press Highlight's button, which had kept the focus.
  await expect(page.locator("textarea[data-text-editor]")).toBeFocused();
  expect(
    await applyWhileTyping(page, (x, y) => page.mouse.click(x, y)),
  ).toMatch(/Paid today/);
});

test("Delete is for the mark that was picked, not for the answer typed before", async ({
  page,
}) => {
  await markLine(page);
  const field = page.locator('[data-file-field="name"]');
  await field.fill("Ada");
  const mark = await at(page, 100, LINE.y);
  await page.mouse.click(mark.x, mark.y);
  await page.keyboard.press("Backspace");
  await expect(page.locator('[data-object-kind="highlight"]')).toHaveCount(0);
  await expect(field).toHaveValue("Ada");
});

test("Delete is for the shape that was made larger, and the pen leaves the pages the keys", async ({
  page,
}) => {
  const shape = page.locator('[data-object-kind="shape"]');
  const field = page.locator('[data-file-field="name"]');
  const press = async (from: [number, number], to: [number, number]) => {
    const a = await at(page, ...from);
    const b = await at(page, ...to);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await page.mouse.up();
  };
  await tool(page, "Rectangle").click();
  await press([300, 330], [380, 390]);
  await expect(shape).toHaveCount(1);
  await field.fill("Ada");
  // The shape is still picked: its corner is there to be pulled.
  const corner = (await page.locator('[data-handle="se"]').boundingBox())!;
  const [x, y] = [corner.x + corner.width / 2, corner.y + corner.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y + 30, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByText("Resized", { exact: true })).toBeAttached();
  await expect(pages(page)).toBeFocused();
  await page.keyboard.press("Backspace");
  await expect(shape).toHaveCount(0);
  await expect(field).toHaveValue("Ada");

  await tool(page, "Draw").click();
  await field.focus();
  await press([300, 330], [380, 390]);
  await expect(page.locator('[data-object-kind="ink"]')).toHaveCount(1);
  await expect(pages(page)).toBeFocused();
});

test("Escape out of a retyped line leaves the focus on the pages", async ({
  page,
}) => {
  await wordTool(page, "Edit text");
  const line = await at(page, 100, LINE.y);
  await page.mouse.click(line.x, line.y);
  await expect(page.locator("input[data-run-editor]")).toBeFocused();
  await page.keyboard.type("Another line.");
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-object-kind="textedit"]')).toHaveCount(1);
  await expect(pages(page)).toBeFocused();
});
