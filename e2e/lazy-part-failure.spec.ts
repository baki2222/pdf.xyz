import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { READY_WORKER_STATUS } from "../src/tests/ready-worker-status";
import {
  attachConsoleGuard,
  fileInput,
  uploadFiles,
  waitForHydration,
  writeTempPdf,
} from "./helpers";
import {
  PAGE_SIZES,
  dialogViolations,
  shownAspect,
  writeShapesPdf,
  zoomButton,
} from "./page-zoom-fixture";

/**
 * The connection goes while a tool is in use, and the next part of it does
 * not download. Until 2026-12-23 that replaced the tool with "This tool hit
 * an unexpected snag": the open file and every choice were gone. Now the part
 * says so in its own place, the rest stays as it was, and Try again fetches
 * it (`src/components/tools/lazy-part.tsx`).
 *
 * One tool of each shape, on the served build, with every script the page
 * asks for refused from the moment the connection "goes".
 */

const SNAG = /unexpected snag/;
const FAILED = /this part didn.t load/i;

test.beforeEach(async ({ page }) => {
  await page.addInitScript(
    (key) => window.localStorage.setItem(key, "denied"),
    CONSENT_STORAGE_KEY,
  );
});

/** A connection that can be cut: which scripts it refused, and the switch. */
async function connection(page: Page) {
  const state = { down: false, refused: [] as string[] };
  await page.route(/\/_next\/static\/.*\.js/, (route) => {
    if (!state.down) return route.continue();
    state.refused.push(route.request().url());
    return route.abort("internetdisconnected");
  });
  return state;
}

const note = (page: Page) =>
  page.getByRole("alert").filter({ hasText: /didn.t load/ });
const again = (page: Page) => page.getByRole("button", { name: "Try again" });

async function pagesOf(page: Page, name: RegExp): Promise<PDFDocument> {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name }).click(),
  ]);
  return PDFDocument.load(readFileSync(await download.path()));
}

test("a dialog: Delete Pages' larger view", async ({ page }) => {
  const net = await connection(page);
  await page.goto("/tools/remove-pages");
  await uploadFiles(page, await writeShapesPdf());
  await page.getByRole("button", { name: "Page 1", exact: true }).click();
  const run = page.getByRole("button", { name: /^delete 1 page$/i });
  await expect(run).toBeEnabled();

  net.down = true;
  const opener = zoomButton(page, 3);
  await opener.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(FAILED);
  expect(net.refused.length).toBeGreaterThan(0);
  await expect(page.getByText(SNAG)).toHaveCount(0);
  await expect(again(page)).toBeFocused();
  expect(await dialogViolations(page)).toEqual([]);

  // A click outside it closes it, as it does the larger view.
  await page.mouse.click(5, 5);
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toContainText(/still didn.t load/i);

  // It can be closed, by a key, and the tool is as it was.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await expect(run).toBeEnabled();

  // Asked for again while still offline, then with the connection back.
  await page.keyboard.press("Enter");
  await expect(dialog).toContainText(/still didn.t load/i);
  net.down = false;
  await again(page).click();
  await expect(dialog.getByRole("heading")).toHaveText("Page 3 of 3");
  expect(await shownAspect(dialog)).toBeCloseTo(
    PAGE_SIZES[2]![0] / PAGE_SIZES[2]![1],
    1,
  );
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();

  // The page chosen before is still the one that goes.
  await run.click();
  const out = await pagesOf(page, /^download pdf$/i);
  expect(out.getPages().map((p) => p.getWidth())).toEqual([
    PAGE_SIZES[1]![0],
    PAGE_SIZES[2]![0],
  ]);
});

test("a picker in a runner: Resize PDF's pages", async ({ page }) => {
  const net = await connection(page);
  await page.goto("/tools/resize-pdf");
  await uploadFiles(page, await writeShapesPdf());
  const landscape = page.getByRole("radio", { name: "Landscape" });
  await landscape.click();

  net.down = true;
  await page.getByRole("radio", { name: "Selected pages" }).click();
  await expect(note(page)).toContainText(FAILED);
  expect(net.refused.length).toBeGreaterThan(0);
  await expect(page.getByText(SNAG)).toHaveCount(0);
  await expect(page.getByText("shapes.pdf").first()).toBeVisible();
  await expect(landscape).toBeChecked();
  // The box above it, which does the same work, still takes the pages.
  const box = page.getByRole("textbox", { name: /pages/i }).first();
  await box.fill("2");

  net.down = false;
  await box.focus();
  await again(page).focus();
  await page.keyboard.press("Enter");
  const tile = page.getByRole("button", { name: "Page 2", exact: true });
  await expect(tile).toHaveAttribute("aria-pressed", "true");
  await expect(note(page)).toHaveCount(0);
  await expect(box).toBeFocused();
  await expect(landscape).toBeChecked();

  await page.getByRole("button", { name: /^resize pdf$/i }).click();
  const out = await pagesOf(page, /^download/i);
  const sizes = out.getPages().map((p) => [p.getWidth(), p.getHeight()]);
  expect(sizes[0]).toEqual(PAGE_SIZES[0]);
  expect(sizes[1]![0]).toBeGreaterThan(sizes[1]![1]!);
  expect(sizes[2]).toEqual(PAGE_SIZES[2]);
});

test("a batch: Rotate PDF with two files", async ({ page }) => {
  const net = await connection(page);
  await page.goto("/tools/rotate-pdf");
  await waitForHydration(fileInput(page));
  const files = [
    await writeTempPdf("first.pdf", 1),
    await writeTempPdf("second.pdf", 2),
  ];
  net.down = true;
  await uploadFiles(page, files);
  await expect(note(page)).toContainText(FAILED);
  expect(net.refused.length).toBeGreaterThan(0);
  await expect(page.getByText(SNAG)).toHaveCount(0);

  // While it asks, slowly, it says so and is no error.
  net.down = false;
  let arrive!: () => void;
  const slow = new Promise<void>((resolve) => (arrive = resolve));
  await page.route(/\/_next\/static\/.*\.js/, async (route) => {
    await slow;
    await route.fallback();
  });
  await again(page).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Loading…" }),
  ).toBeVisible();
  await expect(note(page)).toHaveCount(0);
  await expect(page.getByRole("alert").getByText("Loading…")).toHaveCount(0);
  arrive();
  await expect(page.getByText("first.pdf").first()).toBeVisible();
  await expect(page.getByText("second.pdf").first()).toBeVisible();
  await page.getByRole("button", { name: /^rotate 2 pdfs$/i }).click();
  await expect(
    page.getByRole("button", { name: /^download all \(2\)$/i }),
  ).toBeVisible({ timeout: 30_000 });
});

/**
 * The scripts a run or an opened file needs are fetched by plain imports, not
 * as parts. When one does not come, the message is ours, not the bundler's
 * chunk number and address.
 */
test("a script a step needs: plain words, and the step works later", async ({
  page,
}) => {
  const net = await connection(page);
  const plain = FAILED;
  const raw = page.getByText(/loading chunk|_next\/static/i);
  await page.goto("/tools/watermark-pdf");
  await waitForHydration(fileInput(page));
  net.down = true;
  await uploadFiles(page, await writeTempPdf("late.pdf", 1));
  await expect(
    page.getByRole("alert").filter({ hasText: plain }),
  ).toBeVisible();
  expect(net.refused.length).toBeGreaterThan(0);
  await expect(raw).toHaveCount(0);
  net.down = false;
  await uploadFiles(page, await writeTempPdf("late.pdf", 1));
  await expect(page.getByText("late.pdf").first()).toBeVisible();
  await expect(page.getByText(plain)).toHaveCount(0);

  await page.goto("/tools/rotate-pdf");
  await uploadFiles(page, [
    await writeTempPdf("first.pdf", 1),
    await writeTempPdf("second.pdf", 2),
  ]);
  const run = page.getByRole("button", { name: /^rotate 2 pdfs$/i });
  await expect(run).toBeVisible();
  await page.waitForLoadState("networkidle");
  net.down = true;
  net.refused.length = 0;
  await run.click();
  await expect(page.getByText(plain)).toHaveCount(2);
  expect(net.refused.length).toBeGreaterThan(0);
  await expect(raw).toHaveCount(0);
});

test("a worker panel: HTML to PDF's paste box", async ({ page }) => {
  const net = await connection(page);
  const json = (route: Route, body: unknown) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  const soon = new Date(Date.now() + 3_600_000).toISOString();
  const retention = { inputTtlMinutes: 0, outputTtlMinutes: 60 };
  const jobs: { options: Record<string, unknown> }[] = [];
  const done = {
    jobId: "job_l1",
    tool: "html-to-pdf",
    capability: "secure-worker",
    status: "completed",
    progress: 100,
    createdAt: soon,
    updatedAt: soon,
    expiresAt: soon,
    retention,
    artifacts: [
      {
        artifactId: "art_l1",
        filename: "pasted.pdf",
        contentType: "application/pdf",
        bytes: 8,
        url: "/__e2e/lazy-art",
        expiresAt: soon,
      },
    ],
  };
  await page.route("**/api/worker/status", (r) => json(r, READY_WORKER_STATUS));
  await page.route("**/api/uploads", (r) =>
    json(r, {
      sessionId: "ses_l1",
      tool: "html-to-pdf",
      slots: [
        {
          fileId: "f_lazypart0001",
          filename: "in",
          url: "/__e2e/lazy-up",
          method: "PUT",
          headers: {},
        },
      ],
      expiresAt: soon,
      retention,
    }),
  );
  await page.route("**/__e2e/lazy-up", (r) => json(r, {}));
  await page.route("**/__e2e/lazy-art", (r) =>
    r.fulfill({ contentType: "application/pdf", body: "%PDF-1.7" }),
  );
  await page.route("**/api/jobs", (r) => {
    jobs.push(r.request().postDataJSON());
    return json(r, done);
  });
  await page.route("**/api/jobs/job_l1", (r) => json(r, done));

  await page.goto("/tools/html-to-pdf");
  await waitForHydration(fileInput(page));
  const orientation = page.getByLabel("Orientation");
  await orientation.selectOption("landscape");

  net.down = true;
  await page.getByRole("button", { name: "Or paste HTML code" }).click();
  await expect(note(page)).toContainText(FAILED);
  expect(net.refused.length).toBeGreaterThan(0);
  await expect(page.getByText(SNAG)).toHaveCount(0);

  net.down = false;
  await again(page).click();
  // The box takes the focus, as it does when it comes the first time.
  const box = page.getByLabel("HTML code");
  await expect(box).toBeFocused();
  await box.fill("<p>hello</p>");
  await expect(orientation).toHaveValue("landscape");
  await page.getByRole("button", { name: "Render PDF" }).click();
  await expect.poll(() => jobs.length).toBe(1);
  expect(JSON.stringify(jobs[0]!.options)).toContain("landscape");
  await expect(
    page.getByRole("button", { name: /download pasted\.pdf/i }),
  ).toBeVisible();
});

/** The built chunks whose code holds `marker`: which file a page will ask for. */
function chunksWith(marker: string): RegExp {
  const dir = path.join(process.cwd(), ".next/static/chunks");
  const names = readdirSync(dir).filter(
    (f) =>
      f.endsWith(".js") &&
      readFileSync(path.join(dir, f), "utf8").includes(marker),
  );
  expect(names.length, `no chunk holds ${marker}`).toBeGreaterThan(0);
  return new RegExp(names.map((n) => n.replaceAll(".", "[.]")).join("|"));
}

for (const [slug, marker, label] of [
  ["rotate-pdf", "Apply rotation", "a runner"],
  ["html-to-pdf", "Render PDF", "a worker panel"],
] as const)
  test(`the whole tool, ${label}: Try again brings it`, async ({ page }) => {
    const own = chunksWith(marker);
    let down = true;
    await page.route(own, (route) =>
      down ? route.abort("internetdisconnected") : route.continue(),
    );
    await page.goto(`/tools/${slug}`);
    await expect(page.getByText(SNAG)).toBeVisible();
    down = false;
    await again(page).click();
    await waitForHydration(fileInput(page));
    await expect(page.getByText(SNAG)).toHaveCount(0);
  });

test("the home page stays when its file box does not download", async ({
  page,
}) => {
  const errors = attachConsoleGuard(page);
  const desk = chunksWith("absolute -top-2.5 right-4 left-4 h-16");
  let down = true;
  await page.route(desk, (route) =>
    down ? route.abort("internetdisconnected") : route.continue(),
  );
  await page.goto("/");
  await expect(page.getByText(/box for your files didn.t load/i)).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(errors.pageErrors.join()).not.toMatch(/ChunkLoadError/);
  down = false;
  await page.getByRole("link", { name: "Try again" }).click();
  await waitForHydration(fileInput(page));
});
