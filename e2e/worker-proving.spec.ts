import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { READY_WORKER_STATUS } from "../src/tests/ready-worker-status";
import { attachConsoleGuard, fileInput, waitForHydration } from "./helpers";

/**
 * A tool page that is open while a new worker still proves what it can do.
 * What a proof opens is drawn above Run, so when it was drawn as soon as the
 * proof had answered, Run went 205 px down at 375 px and a press meant for it
 * ticked "Include speaker notes" (2026-12-23). It waits for a press now
 * (`src/components/tools/worker-recheck.ts`). The page's clock is moved to
 * its next question; the status is a stand-in.
 */

const RESTARTED = /our server has just restarted/i;

/** PowerPoint to PDF with one file chosen, on a worker that is proving. */
async function open(page: Page) {
  let proved = false;
  await page.addInitScript(
    (key) => window.localStorage.setItem(key, "denied"),
    CONSENT_STORAGE_KEY,
  );
  await page.route("**/api/worker/status", (route) =>
    route.fulfill({
      json: {
        ...READY_WORKER_STATUS,
        ...(proved ? { pptExportOptions: true } : { proving: true }),
      },
    }),
  );
  await page.clock.install();
  await page.goto("/tools/powerpoint-to-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "talk.pptx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    buffer: Buffer.from([0x50, 0x4b, 3, 4]),
  });
  const run = page.getByRole("button", { name: /^convert to pdf$/i });
  await expect(run).toBeEnabled();
  return {
    run,
    /** Every proof has answered, and the page asks again. */
    async prove() {
      proved = true;
      const answered = page.waitForResponse("**/api/worker/status");
      await page.clock.fastForward(16_000);
      await answered;
    },
  };
}

for (const colorScheme of ["light", "dark"] as const)
  test.describe(`at 375 px, ${colorScheme}`, () => {
    test.use({ viewport: { width: 375, height: 812 }, colorScheme });

    test("what a proof opens waits for a press, and Run stays where it is", async ({
      page,
    }) => {
      const guard = attachConsoleGuard(page);
      const { run, prove } = await open(page);
      await expect(page.getByText(RESTARTED)).toBeVisible();
      await run.scrollIntoViewIfNeeded();
      const before = await run.boundingBox();
      await prove();
      const update = page.getByRole("button", { name: "Update this page" });
      await expect(update).toBeVisible();
      expect(await run.boundingBox()).toEqual(before);
      // Close enough to Run to be read with it.
      const box = await update.boundingBox();
      expect(box!.y - (before!.y + before!.height)).toBeLessThan(300);
      const notes = page.getByRole("checkbox", {
        name: "Include speaker notes",
      });
      await expect(notes).toHaveCount(0);

      // By keyboard, to the first thing that came.
      await update.focus();
      await page.keyboard.press("Enter");
      await expect(notes).toBeFocused();
      await expect(notes).toBeInViewport();
      await expect(update).toHaveCount(0);
      await expect(page.getByText(RESTARTED)).toHaveCount(0);
      await expect(page.getByText("talk.pptx").first()).toBeVisible();
      expect(guard.pageErrors).toEqual([]);
      expect(guard.cspViolations()).toEqual([]);
    });
  });

test("a note that does not download takes nothing else with it", async ({
  page,
}) => {
  const dir = path.join(process.cwd(), ".next/static/chunks");
  const holds = readdirSync(dir).filter(
    (file) =>
      file.endsWith(".js") &&
      RESTARTED.test(readFileSync(path.join(dir, file), "utf8")),
  );
  expect(holds.length).toBeGreaterThan(0);
  const refused: string[] = [];
  await page.route(
    (url) => holds.includes(path.posix.basename(url.pathname)),
    (route) => {
      refused.push(route.request().url());
      return route.abort("internetdisconnected");
    },
  );
  const { run } = await open(page);
  await expect.poll(() => refused.length).toBeGreaterThan(0);
  await expect(run).toBeEnabled();
  await expect(page.getByText(/didn.t load/i)).toHaveCount(0);
  await expect(page.getByText(/unexpected snag/i)).toHaveCount(0);
});
