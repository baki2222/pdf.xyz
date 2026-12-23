import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test, type Route } from "@playwright/test";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { PARAGRAPHS, paragraphsPdf } from "../src/tests/pptx-fidelity-fixtures";
import { READY_WORKER_STATUS } from "../src/tests/ready-worker-status";
import { fileInput, waitForHydration } from "./helpers";

/**
 * PDF to PowerPoint through the SERVED page (audit wave 2 pdf-to-powerpoint#5
 * and #8): the bytes the page uploads go through the real engine
 * (`pdf-to-powerpoint-engine.ts`, a process of its own), and the
 * .pptx the browser saves is read back. The queue and the store are stood in
 * for at the wire; so is pdftotext, which only classifies the file.
 */

const PPTX =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";
/** Runs `pdf-to-powerpoint-engine.ts`; returns what it printed. */
async function engine(...args: string[]): Promise<string> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      path.resolve("node_modules/tsx/dist/cli.mjs"),
      path.resolve("e2e/pdf-to-powerpoint-engine.ts"),
      ...args,
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  return stdout;
}

interface Saved {
  texts: { text: string; wraps?: boolean; runs: { href?: string | null }[] }[];
  links: { href: string }[];
  title: string;
}

const JOB_ID = "job_e2epptx";

const json = (route: Route, body: unknown) =>
  route.fulfill({
    status: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("the .pptx a browser saves holds a paragraph in one box, its links and its title", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);

  let deck: Uint8Array | null = null;
  const later = new Date(Date.now() + 3_600_000).toISOString();
  const retention = { inputTtlMinutes: 0, outputTtlMinutes: 60 };
  await page.route("**/api/worker/status", (route) =>
    json(route, READY_WORKER_STATUS),
  );
  await page.route("**/api/uploads", (route) =>
    json(route, {
      sessionId: "ses_pptx",
      tool: "pdf-to-powerpoint",
      slots: [
        {
          fileId: "file_pptx",
          filename: "in",
          url: "/__e2e/upload/file_pptx",
          method: "PUT",
          headers: {},
        },
      ],
      expiresAt: later,
      retention,
    }),
  );
  await page.route("**/__e2e/upload/**", async (route) => {
    const input = testInfo.outputPath("in.pdf");
    const output = testInfo.outputPath("out.pptx");
    await writeFile(input, route.request().postDataBuffer()!);
    await engine(input, output);
    deck = new Uint8Array(await readFile(output));
    await json(route, {});
  });
  const job = () => ({
    jobId: JOB_ID,
    tool: "pdf-to-powerpoint",
    capability: "secure-worker",
    status: "completed",
    progress: 100,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    expiresAt: later,
    retention,
    artifacts: [
      {
        artifactId: "art_pptx",
        filename: "handbook.pptx",
        contentType: PPTX,
        bytes: deck?.byteLength ?? 0,
        url: "/__e2e/artifact/art_pptx",
        expiresAt: later,
      },
    ],
  });
  await page.route("**/api/jobs", (route) => json(route, job()));
  await page.route(`**/api/jobs/${JOB_ID}`, (route) => json(route, job()));
  await page.route("**/__e2e/artifact/**", (route) =>
    route.fulfill({
      status: 200,
      headers: { "content-type": PPTX },
      body: Buffer.from(deck!),
    }),
  );

  await page.goto("/tools/pdf-to-powerpoint");
  // The page says what the file below is held to.
  await expect(
    page.getByText("Does a paragraph stay in one text box?"),
  ).toHaveCount(1);
  await expect(page.getByText("links do not come across")).toHaveCount(0);

  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "handbook.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from((await paragraphsPdf()).pdf),
  });
  const run = page.getByRole("button", { name: "Export PPTX" });
  await expect(run).not.toHaveAttribute("aria-disabled", "true");
  await run.click();
  const save = page.getByRole("button", { name: /^Download .*\.pptx/ });
  await expect(save).toBeVisible({ timeout: 30_000 });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    save.click(),
  ]);
  const file = testInfo.outputPath("saved.pptx");
  await download.saveAs(file);
  const { texts, links, title } = JSON.parse(await engine(file)) as Saved;
  expect(texts.filter((t) => t.wraps).map((t) => t.text)).toEqual([
    PARAGRAPHS.long,
    PARAGRAPHS.left,
    PARAGRAPHS.right,
  ]);
  expect(
    texts
      .flatMap((t) => t.runs)
      .filter((r) => r.href)
      .map((r) => r.href),
  ).toEqual([PARAGRAPHS.link.href, PARAGRAPHS.mail.href]);
  expect(links.map((l) => l.href)).toEqual([PARAGRAPHS.picture.href]);
  expect(title).toBe(PARAGRAPHS.title);
});
