import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { SCAN_CORNERS_CHUNK } from "../src/components/tools/runner/scan-corners";
import {
  CORNERS_LOAD_FAILED,
  CORNERS_NOT_FOUND,
} from "../src/components/tools/runner/scan-corners-copy";
import {
  cropScene,
  gridErrors,
  gridScene,
  sceneBmp,
} from "../src/tests/scan-scene";
import { sceneJpegExif6 } from "../src/tests/scan-scene-jpeg";
import { injectAxe } from "./axe-inject";
import { pdfImages } from "./client-proof/artifacts";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Scan to PDF's crop and straighten (audit scan-to-pdf#1) on the served
 * build: photos of a printed grid taken at an angle, through the page's own
 * picker, corner editor and Create PDF, and the grid measured on the pages of
 * the PDF the browser saved. The photos come from a pinhole camera
 * (`src/tests/scan-scene.ts`) that shares no code with the straightening.
 */

const UI_TIMEOUT = 30_000;
const scene = gridScene({ width: 900, height: 1200, away: 1.25 });
/**
 * A straightened page's limits, as shares of the page. The suggestion is
 * read from a copy 320 px long and a drag lands on a whole screen pixel, so a
 * corner can be a pixel or two of those off: that shifts the lines (0.0066
 * measured on the suggested page), and leans them by less. The photo as taken
 * leans by more than 0.02 (the control at the end).
 */
const STRAIGHT = 0.005;
const EVEN = 0.01;

/** Each page image of the PDF as gray pixels, decoded by the browser. */
async function pagesOf(page: Page, pdf: Buffer) {
  const out: { gray: Uint8Array; width: number; height: number }[] = [];
  for (const image of await pdfImages(pdf)) {
    expect(image.filter).toContain("DCTDecode");
    const read = await page.evaluate(async (b64) => {
      // Not fetch(): the page's CSP refuses a data URL there.
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes]));
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let text = "";
      for (let i = 1; i < data.length; i += 4)
        text += String.fromCharCode(data[i]!);
      return { width: canvas.width, height: canvas.height, gray: btoa(text) };
    }, image.bytes.toString("base64"));
    out.push({ ...read, gray: Buffer.from(read.gray, "base64") });
  }
  return out;
}

async function violations(page: Page): Promise<string[]> {
  await injectAxe(page);
  return page.evaluate(async () => {
    const { axe } = window as unknown as {
      axe: {
        run: (
          ctx: string,
          opts: object,
        ) => Promise<{ violations: { id: string; nodes: unknown[] }[] }>;
      };
    };
    const r = await axe.run("[data-scan-corners]", {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      },
    });
    return r.violations.map((v) => `${v.id} (${v.nodes.length})`);
  });
}

const tile = (page: Page, n: number) => page.locator(`[data-scan-page="${n}"]`);

async function openEditor(page: Page, n: number) {
  await page
    .getByRole("button", { name: `Crop and straighten page ${n}` })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("img")).toBeVisible({ timeout: UI_TIMEOUT });
  return dialog;
}

test("a page shot at an angle comes out straight, in the downloaded PDF", async ({
  page,
}) => {
  test.setTimeout(120_000);
  // Nothing about the photos leaves the browser: only GETs are made.
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.method() !== "GET") sent.push(`${r.method()} ${r.url()}`);
  });
  await page.goto("/tools/scan-to-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  const bmp = sceneBmp(scene);
  await input.setInputFiles([
    { name: "suggested.bmp", mimeType: "image/bmp", buffer: bmp },
    {
      name: "phone.jpg",
      mimeType: "image/jpeg",
      buffer: sceneJpegExif6(scene),
    },
    { name: "left-alone.bmp", mimeType: "image/bmp", buffer: bmp },
  ]);
  await expect(page.locator("[data-scan-page]")).toHaveCount(3, {
    timeout: UI_TIMEOUT,
  });

  // Page 1: the suggestion, applied as it is.
  let dialog = await openEditor(page, 1);
  await expect(dialog.getByRole("status")).toContainText("suggestion");
  expect(await violations(page)).toEqual([]);
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect(dialog).toBeHidden();
  await expect(tile(page, 1)).toContainText("cropped");
  // Focus is back on the button that opened it.
  await expect(
    page.getByRole("button", { name: "Crop and straighten page 1" }),
  ).toBeFocused();

  // Page 2, the phone's photo: turned a quarter in the list first, then every
  // corner dragged by mouse from the photo's own edges onto the paper.
  await page.getByRole("button", { name: "Rotate page 2" }).click();
  dialog = await openEditor(page, 2);
  await dialog.getByRole("button", { name: "Use whole photo" }).click();
  const box = (await dialog.locator("img").boundingBox())!;
  expect(box.width, "shown on its side, as the page is").toBeGreaterThan(
    box.height,
  );
  // A quarter turn clockwise: (x, y) is seen at (1 - y, x).
  const seen = scene.corners.map((p) => ({ x: 1 - p.y, y: p.x }));
  const targets = [seen[3]!, seen[0]!, seen[1]!, seen[2]!];
  for (const [i, to] of targets.entries()) {
    const handle = (await dialog
      .locator(`[data-corner="${i}"]`)
      .boundingBox())!;
    await page.mouse.move(
      handle.x + handle.width / 2,
      handle.y + handle.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(box.x + to.x * box.width, box.y + to.y * box.height, {
      steps: 6,
    });
    await page.mouse.up();
  }
  // By keyboard: a handle takes the arrow keys, says where it is, and shows
  // that it has the focus.
  const first = dialog.getByRole("button", { name: "Top left corner" });
  await first.focus();
  await page.keyboard.press("ArrowRight");
  await expect(dialog.getByRole("status")).toContainText(
    /^Top left corner: \d+% from the left, \d+% from the top\.$/,
  );
  await page.keyboard.press("ArrowLeft");
  expect(
    await first.evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.outlineStyle, Number.parseFloat(s.outlineWidth) >= 2];
    }),
  ).toEqual(["solid", true]);
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect(tile(page, 2)).toContainText("cropped");
  // Back upright, after the corners were set: they stay on the paper.
  for (let i = 0; i < 3; i += 1)
    await page.getByRole("button", { name: "Rotate page 2" }).click();

  // A reload in the middle of the scan brings the corners back.
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise<number>((resolve, reject) => {
              const open = indexedDB.open("pdfxyz-scan-session");
              open.onerror = () => reject(open.error);
              open.onsuccess = () => {
                const db = open.result;
                const order = db
                  .transaction("meta")
                  .objectStore("meta")
                  .get("order");
                order.onsuccess = () => {
                  db.close();
                  const kept = order.result as {
                    turns: number;
                    corners?: unknown;
                  }[];
                  resolve(
                    kept.filter((p) => p.corners && p.turns === 0).length,
                  );
                };
              };
            }),
        ),
      { timeout: UI_TIMEOUT },
    )
    .toBe(2);
  await page.reload();
  await page
    .getByRole("button", { name: "Restore 3 photos" })
    .click({ timeout: UI_TIMEOUT });
  await expect(tile(page, 2)).toContainText("cropped", {
    timeout: UI_TIMEOUT,
  });
  await expect(tile(page, 3)).not.toContainText("cropped");

  await page.getByRole("button", { name: "Original" }).click();
  await page.locator("main [data-run-trigger]").first().click();
  const save = page.getByRole("button", { name: "Download PDF" });
  await expect(save).toBeVisible({ timeout: 60_000 });
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: UI_TIMEOUT }),
    save.click(),
  ]);
  const pages = await pagesOf(page, readFileSync((await download.path())!));
  expect(pages).toHaveLength(3);

  for (const [i, got] of pages.slice(0, 2).entries()) {
    const { gray, width, height } = got;
    const errors = gridErrors(gray, width, height);
    const what = `page ${i + 1}: ${JSON.stringify({ ...errors, width, height })}`;
    expect(errors.skew, what).toBeLessThan(STRAIGHT);
    expect(errors.off, what).toBeLessThan(EVEN);
    // A4's proportions, though the photo foreshortened it.
    expect(Math.abs(height / width / (297 / 210) - 1), what).toBeLessThan(0.02);
    // The desk is gone: 1% in from each corner is paper.
    for (const [x, y] of [
      [0.01, 0.01],
      [0.99, 0.01],
      [0.99, 0.99],
      [0.01, 0.99],
    ] as const)
      expect(
        gray[Math.floor(y * height) * width + Math.floor(x * width)],
        what,
      ).toBeGreaterThan(200);
    // The solid block is at the top left: upright, and not mirrored.
    const block = (x: number, y: number) =>
      gray[Math.floor(y * height) * width + Math.floor(x * width)]!;
    expect(block(0.083, 0.083), what).toBeLessThan(80);
    expect(block(0.917, 0.083), what).toBeGreaterThan(200);
    expect(block(0.083, 0.917), what).toBeGreaterThan(200);
  }

  // The control: the page left alone is the photo as it was taken.
  const alone = pages[2]!;
  expect([alone.width, alone.height]).toEqual([scene.width, scene.height]);
  expect(alone.gray[5 * alone.width + 5]).toBeLessThan(130);
  expect(
    gridErrors(alone.gray, alone.width, alone.height).skew,
  ).toBeGreaterThan(0.02);
  expect(sent).toEqual([]);
});

test("a page with a corner or a whole side outside the photo is not offered cut to fit", async ({
  page,
}) => {
  await page.goto("/tools/scan-to-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  const size = { width: 600, height: 800, tiltX: 3, tiltY: 3 };
  const corner = gridScene({ ...size, away: 0.8, spin: 20 });
  expect(Math.max(...corner.corners.map((p) => p.x))).toBeGreaterThan(1.05);
  const whole = gridScene({ ...size, away: 1.15, spin: 7 });
  const side = cropScene(whole, { bottom: 0.72 });
  // Both bottom corners are below the photo, and nothing else is outside it.
  expect(side.corners.map((p) => p.y > 1.02)).toEqual([
    false,
    false,
    true,
    true,
  ]);
  for (const p of side.corners) expect(Math.abs(p.x - 0.5)).toBeLessThan(0.48);
  await input.setInputFiles(
    [corner, side].map((scene, i) => ({
      name: `cut-${i}.bmp`,
      mimeType: "image/bmp",
      buffer: sceneBmp(scene),
    })),
  );
  for (const n of [1, 2]) {
    const dialog = await openEditor(page, n);
    await expect(dialog.getByRole("status")).toHaveText(CORNERS_NOT_FOUND);
    const at = await dialog
      .locator("[data-corner]")
      .evaluateAll((all) =>
        (all as HTMLElement[]).map((el) => [el.style.left, el.style.top]),
      );
    expect(at).toEqual([
      ["0%", "0%"],
      ["100%", "0%"],
      ["100%", "100%"],
      ["0%", "100%"],
    ]);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
});

test("the corner editor's code refused by the network: the pages stay, and a second press opens it", async ({
  page,
}) => {
  let refuse = true;
  let refused = 0;
  // Found by its marker, not by a hashed name.
  await page.route("**/_next/static/chunks/**/*.js", async (route) => {
    try {
      const response = await route.fetch();
      const body = await response.text();
      if (refuse && body.includes(SCAN_CORNERS_CHUNK)) {
        refused += 1;
        await route.abort();
      } else await route.fulfill({ response, body });
    } catch {
      // The page closed with a chunk in flight; the assertions say the rest.
    }
  });
  await page.goto("/tools/scan-to-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  const buffer = sceneBmp(scene);
  await input.setInputFiles([
    { name: "a.bmp", mimeType: "image/bmp", buffer },
    { name: "b.bmp", mimeType: "image/bmp", buffer },
  ]);
  await expect(page.locator("[data-scan-page]")).toHaveCount(2, {
    timeout: UI_TIMEOUT,
  });
  // A choice the kept session does not hold: lost if the tool starts over.
  const cleanup = page.getByLabel("Clean-up for page 1");
  await cleanup.selectOption("bw");
  await page
    .getByRole("button", { name: "Crop and straighten page 2" })
    .click();
  await expect(tile(page, 2).getByRole("alert")).toHaveText(
    CORNERS_LOAD_FAILED,
    { timeout: UI_TIMEOUT },
  );
  expect(refused).toBeGreaterThanOrEqual(1);
  await expect(page.locator("[data-scan-page]")).toHaveCount(2);
  await expect(cleanup).toHaveValue("bw");
  refuse = false;
  await openEditor(page, 2);
  await expect(tile(page, 2).getByRole("alert")).toHaveCount(0);
});

test("the corner editor has no axe violations in dark mode", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/tools/scan-to-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles([
    { name: "a.bmp", mimeType: "image/bmp", buffer: sceneBmp(scene) },
  ]);
  await openEditor(page, 1);
  expect(await violations(page)).toEqual([]);
});
