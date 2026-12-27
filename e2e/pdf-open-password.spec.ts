import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect, type Page, type Route } from "@playwright/test";
import { fileInput, waitForHydration } from "./helpers";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { READY_WORKER_STATUS } from "../src/tests/ready-worker-status";
import { injectAxe } from "./axe-inject";

/**
 * The PDF password field of PDF to Word, PDF to Excel, PDF to PowerPoint and
 * Extract Tables (audit wave 2: pdf-to-word#8, pdf-to-powerpoint#7,
 * extract-tables#6) through the SERVED page, with the worker mocked at the
 * wire:
 *
 *  - the live status proves `pdfOpenPassword`: a PDF that needs a password
 *    shows the field, a wrong password uploads nothing, and the job posted
 *    for the right one carries `password`;
 *  - Run is on while the check still downloads, and a press then is kept: it
 *    starts one job by itself, or moves to the field of a locked PDF;
 *  - it does not, or the PDF opens freely: no field, and no key in the job;
 *  - axe over the field, and a 375x812 pass with no sideways scroll.
 *
 * The job is failed by the mock as soon as it is posted: what is under test
 * is the field and the request. The file it gives is checked by
 * `pdf-open-password.dom.test.tsx` and, on the real engines, by
 * `pnpm worker:open-password-proof`.
 */

const fixture = (name: string) =>
  readFileSync(join(process.cwd(), "src/tests/fixtures/restricted-pdf", name));
/** Made by pypdf: AES-256, needs {@link OPEN} (or its owner password). */
const LOCKED = fixture("pypdf-r6-aes256-both-passwords.pdf");
const OPEN = "open-test";
const LABEL = "PDF password";
const TOOLS = [
  ["pdf-to-word", "Export DOCX"],
  ["pdf-to-excel", "Export XLSX"],
  ["pdf-to-powerpoint", "Export PPTX"],
  ["extract-tables", "Extract tables"],
] as const;
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
});

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({
    status,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function mockWorker(page: Page, tool: string, pdfOpenPassword: boolean) {
  const jobs: { options: Record<string, unknown> }[] = [];
  const uploads: string[] = [];
  await page.route("**/api/worker/status", (route) =>
    json(route, 200, { ...READY_WORKER_STATUS, pdfOpenPassword }),
  );
  await page.route("**/api/uploads", (route) => {
    uploads.push(route.request().url());
    return json(route, 200, {
      sessionId: "ses_p1",
      tool,
      slots: [
        {
          fileId: "file_p1",
          filename: "in",
          url: "/__e2e/open-password-upload/1",
          method: "PUT",
          headers: {},
        },
      ],
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      retention: { inputTtlMinutes: 0, outputTtlMinutes: 60 },
    });
  });
  await page.route("**/__e2e/open-password-upload/**", (route) =>
    json(route, 200, {}),
  );
  const now = new Date().toISOString();
  const failed = {
    jobId: "job_p1",
    tool,
    capability: "office-export",
    status: "failed",
    progress: 100,
    createdAt: now,
    updatedAt: now,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    retention: { inputTtlMinutes: 0, outputTtlMinutes: 60 },
    error: {
      code: "internal_error",
      message: "Stopped by the test.",
      retryable: false,
    },
  };
  await page.route("**/api/jobs", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    jobs.push(JSON.parse(route.request().postDataBuffer()!.toString()));
    await json(route, 200, failed);
  });
  await page.route("**/api/jobs/job_p1", (route) => json(route, 200, failed));
  return { jobs, uploads };
}

async function choose(page: Page, tool: string, run: string, buffer: Buffer) {
  await page.goto(`/tools/${tool}`);
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "statement.pdf",
    mimeType: "application/pdf",
    buffer,
  });
  await expect(page.getByText("statement.pdf", { exact: true })).toBeVisible();
  return page.getByRole("button", { name: run, exact: true });
}

/** The field's chunk, found by what it draws and not by its hashed name. */
async function onFieldChunk(
  page: Page,
  answer: (route: Route, serve: () => Promise<void>) => Promise<void>,
) {
  await page.route("**/_next/static/chunks/**", async (route) => {
    const response = await route.fetch();
    const serve = () => route.fulfill({ response });
    return (await response.text()).includes("data-pdf-open-password")
      ? answer(route, serve)
      : serve();
  });
}

async function axeOver(page: Page, selector: string): Promise<string[]> {
  await injectAxe(page);
  return page.evaluate(
    async ({ tags, selector }) => {
      const axe = (
        window as unknown as {
          axe: {
            run: (
              ctx: Element,
              opts: object,
            ) => Promise<{
              violations: { id: string; nodes: { target: string[] }[] }[];
            }>;
          };
        }
      ).axe;
      const r = await axe.run(document.querySelector(selector)!, {
        runOnly: { type: "tag", values: tags },
      });
      return r.violations.map(
        (v) =>
          `${v.id} at ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`,
      );
    },
    { tags: TAGS, selector },
  );
}

for (const [index, [tool, runLabel]] of TOOLS.entries()) {
  // The first two at a phone's size, the others at the project's own.
  const phone = index < 2;
  test(`${tool}: a locked PDF shows the field, none or a wrong password uploads nothing, the right one goes with the job${phone ? " at 375x812" : ""}`, async ({
    page,
  }) => {
    if (phone) await page.setViewportSize({ width: 375, height: 812 });
    const { jobs, uploads } = await mockWorker(page, tool, true);
    const run = await choose(page, tool, runLabel, LOCKED);
    const field = page.getByLabel(LABEL, { exact: true });
    await expect(field).toBeVisible({ timeout: 15_000 });
    await expect(field).toHaveAttribute("type", "password");
    expect(await axeOver(page, "[data-pdf-open-password]")).toEqual([]);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      ),
    ).toBe(false);

    // Until 2026-12-27 the file went up without a password, to fail there.
    await run.click();
    const missing = page.getByText(/^This PDF needs its password\./);
    await expect(missing).toBeVisible();
    await expect(field).toBeFocused();
    expect(uploads).toEqual([]);

    await field.fill("not-the-password");
    await expect(missing).toHaveCount(0);
    await run.click();
    await expect(
      page.getByText(/That password doesn't open this PDF\./),
    ).toBeVisible();
    expect(uploads).toEqual([]);

    await field.fill(OPEN);
    await run.click();
    await expect.poll(() => jobs.length, { timeout: 15_000 }).toBe(1);
    expect(jobs[0]!.options).toEqual({ password: OPEN });
    // The password reaches the page nowhere but the box it was typed in.
    const stored = await page.evaluate(() =>
      JSON.stringify([
        { ...window.localStorage, ...window.sessionStorage },
        window.location.href,
        document.body.innerText,
      ]),
    );
    expect(stored).not.toContain(OPEN);
  });
}

test("not proven by the running worker: a locked PDF shows no field, and the job carries no key", async ({
  page,
}) => {
  const { jobs } = await mockWorker(page, "pdf-to-word", false);
  const run = await choose(page, "pdf-to-word", "Export DOCX", LOCKED);
  await expect(run).not.toHaveAttribute("aria-disabled", "true");
  await run.click();
  await expect.poll(() => jobs.length, { timeout: 15_000 }).toBe(1);
  expect(jobs[0]!.options).toEqual({});
  await expect(page.getByLabel(LABEL, { exact: true })).toHaveCount(0);
});

for (const name of ["base.pdf", "qpdf-r6-aes256.pdf"])
  test(`a PDF that opens with no password shows no field: ${name}`, async ({
    page,
  }) => {
    const { jobs } = await mockWorker(page, "extract-tables", true);
    const run = await choose(
      page,
      "extract-tables",
      "Extract tables",
      fixture(name),
    );
    // CHANGED 2026-12-23: this waited for Run to turn on, when Run was held
    // until the check had answered. Run is on at once now, and the press
    // waits for the check instead, so the absence is read after the job.
    await run.click();
    await expect.poll(() => jobs.length, { timeout: 15_000 }).toBe(1);
    expect(jobs[0]!.options).toEqual({});
    await expect(page.getByLabel(LABEL, { exact: true })).toHaveCount(0);
  });

test("the field's code does not load: an ordinary PDF still converts, and the next file asks for it again", async ({
  page,
}) => {
  const { jobs } = await mockWorker(page, "pdf-to-word", true);
  let down = true;
  let refused = 0;
  await onFieldChunk(page, async (route, serve) => {
    if (!down) return serve();
    refused += 1;
    return route.abort("connectionfailed");
  });
  const run = await choose(
    page,
    "pdf-to-word",
    "Export DOCX",
    fixture("base.pdf"),
  );
  await expect.poll(() => refused, { timeout: 15_000 }).toBeGreaterThan(0);
  await expect(run).not.toHaveAttribute("aria-disabled", "true", {
    timeout: 15_000,
  });
  await run.click();
  await expect.poll(() => jobs.length, { timeout: 15_000 }).toBe(1);
  expect(jobs[0]!.options).toEqual({});

  // The connection is back: a locked PDF gets its field in the same tab.
  down = false;
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await fileInput(page).setInputFiles({
    name: "locked.pdf",
    mimeType: "application/pdf",
    buffer: LOCKED,
  });
  await expect(page.getByLabel(LABEL, { exact: true })).toBeVisible({
    timeout: 15_000,
  });
});

for (const [tool, runLabel] of [TOOLS[0], TOOLS[3]])
  for (const locked of [false, true])
    test(`${tool}: Run is on while the check downloads, and a press then is kept: ${locked ? "a locked PDF moves to its field" : "one job starts by itself"}, at 375x812`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 375, height: 812 });
      const { jobs, uploads } = await mockWorker(page, tool, true);
      let release = () => {};
      const slow = new Promise<void>((resolve) => {
        release = resolve;
      });
      await onFieldChunk(page, async (_route, serve) => {
        await slow;
        await serve();
      });
      const run = await choose(
        page,
        tool,
        runLabel,
        locked ? LOCKED : fixture("base.pdf"),
      );
      await expect(run).not.toHaveAttribute("aria-disabled", "true");
      const trigger = page.locator("[data-run-trigger]");
      await trigger.dblclick();
      await expect(trigger).toHaveText("Checking the PDF…");
      await expect(
        page
          .locator("main")
          .getByText("Checking whether this PDF needs a password.", {
            exact: true,
          }),
      ).toBeVisible();
      expect(await axeOver(page, '[data-slot="worker-status"]')).toEqual([]);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth + 1,
        ),
      ).toBe(false);
      expect(uploads).toEqual([]);
      release();
      if (locked) {
        await expect(page.getByLabel(LABEL, { exact: true })).toBeFocused({
          timeout: 15_000,
        });
        await expect(run).not.toHaveAttribute("aria-disabled", "true");
        expect(uploads).toEqual([]);
      } else {
        await expect.poll(() => jobs.length, { timeout: 15_000 }).toBe(1);
        // Its end is on screen, so a second job would have been posted.
        await expect(page.getByText("Stopped by the test.")).toBeVisible();
        expect(jobs.map((job) => job.options)).toEqual([{}]);
      }
      expect(uploads).toHaveLength(locked ? 0 : 1);
    });

test("a check that never answers: the pressed job starts by itself, and Cancel before that stops it", async ({
  page,
}) => {
  const { jobs, uploads } = await mockWorker(page, "pdf-to-word", true);
  await onFieldChunk(page, () => new Promise<void>(() => {}));
  const run = await choose(
    page,
    "pdf-to-word",
    "Export DOCX",
    fixture("base.pdf"),
  );
  await run.click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByText("Canceled. Nothing was uploaded.")).toBeVisible();
  expect(uploads).toEqual([]);
  await run.click();
  await expect.poll(() => jobs.length, { timeout: 15_000 }).toBe(1);
  expect(jobs[0]!.options).toEqual({});
  expect(uploads).toHaveLength(1);
});
