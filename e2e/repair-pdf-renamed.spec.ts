import { test, expect, type Request } from "@playwright/test";
import JSZip from "jszip";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { READY_WORKER_STATUS } from "../src/tests/ready-worker-status";
import { makePdfBytes, fileInput, waitForHydration } from "./helpers";
import { axeViolations } from "./chat-citations-fixture";

/**
 * Repair PDF on the SERVED page, with a file renamed .pdf (audit
 * repair-pdf#6, 2026-12-06): the page reads the bytes, names what the file
 * really is, links the tool that turns it into a PDF, keeps Run off — and
 * makes no upload. The worker is mocked "ready" at the wire so Run would be
 * live for a real PDF; the positive control proves that by uploading one.
 *
 * Review 2026-12-06: the positive control's first locator was
 * `getByText("not a PDF")`, which matched the page's own FAQ ("probably
 * not a PDF at all") and so could never pass; it now looks only at alerts,
 * as the negative cases do. A batch of two (a renamed PNG beside a real PDF)
 * uploaded both; it now leaves the PNG out. A saved web page is first
 * suspected to be a failed download.
 */

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
  "base64",
);
const JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const HTML = Buffer.from(
  "<!DOCTYPE html><html><head><title>Saved</title></head><body>Hi</body></html>",
);
async function docx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", "<Types/>");
  zip.file("word/document.xml", "<w:document/>");
  return zip.generateAsync({ type: "nodebuffer" });
}

/** Wait for the hint to settle: a number literal, as the wait reader asks. */
const HINT_MS = 15_000;

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
  await page.route("**/api/worker/status", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(READY_WORKER_STATUS),
    }),
  );
  // Any upload is answered with a refusal: the control only needs to SEE it.
  await page.route("**/api/uploads", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "unavailable", message: "e2e" } }),
    }),
  );
});

function uploadsOf(requests: Request[]): Request[] {
  return requests.filter((r) => new URL(r.url()).pathname === "/api/uploads");
}

const CASES: [string, () => Promise<Buffer>, string, string, string][] = [
  ["PNG", async () => PNG, "a PNG picture", "PNG to PDF", "/tools/png-to-pdf"],
  [
    "JPEG",
    async () => JPEG,
    "a JPG picture",
    "JPG to PDF",
    "/tools/jpg-to-pdf",
  ],
  ["DOCX", docx, "a Word document", "Word to PDF", "/tools/word-to-pdf"],
  [
    "HTML",
    async () => HTML,
    "a saved web page (HTML)",
    "HTML to PDF",
    "/tools/html-to-pdf",
  ],
];

for (const [kind, bytes, what, converter, href] of CASES) {
  test(`a ${kind} renamed contract.pdf is named, linked to ${converter}, and never uploaded`, async ({
    page,
  }) => {
    const requests: Request[] = [];
    page.on("request", (r) => requests.push(r));
    await page.goto("/tools/repair-pdf");
    const input = fileInput(page);
    await waitForHydration(input);
    await input.setInputFiles({
      name: "contract.pdf",
      mimeType: "application/pdf",
      buffer: await bytes(),
    });
    const alert = page.getByRole("alert").filter({ hasText: "not a PDF" });
    await expect(alert).toContainText(
      `"contract.pdf" is really ${what}, not a PDF, so Repair PDF cannot repair it.`,
      { timeout: HINT_MS },
    );
    await expect(alert).toContainText(
      kind === "HTML"
        ? `It may be an error page saved by a download that failed: if so, download the PDF again. If it is a web page you meant to keep, turn it into a PDF with ${converter}.`
        : `Turn it into a PDF with ${converter} first.`,
      { timeout: HINT_MS },
    );
    await expect(
      alert.getByRole("link", { name: `Open ${converter}` }),
    ).toHaveAttribute("href", href);
    const run = page.getByRole("button", {
      name: "Repair on our secure server",
    });
    await expect(run).toHaveAttribute("aria-disabled", "true", {
      timeout: HINT_MS,
    });
    await run.click({ force: true });
    await page.waitForLoadState("networkidle", { timeout: HINT_MS });
    expect(uploadsOf(requests)).toHaveLength(0);
  });
}

test("POSITIVE CONTROL: a real PDF gets no such note, and Run uploads it", async ({
  page,
}) => {
  const requests: Request[] = [];
  page.on("request", (r) => requests.push(r));
  await page.goto("/tools/repair-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "contract.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await makePdfBytes("Repair control", 1)),
  });
  await expect(page.locator('[data-renamed-check="read"]')).toHaveCount(1, {
    timeout: HINT_MS,
  });
  // Alerts only: the page's own FAQ says "probably not a PDF at all".
  await expect(
    page.getByRole("alert").filter({ hasText: "not a PDF" }),
  ).toHaveCount(0);
  const run = page.getByRole("button", { name: "Repair on our secure server" });
  await expect(run).not.toHaveAttribute("aria-disabled", "true", {
    timeout: HINT_MS,
  });
  await run.click();
  await expect
    .poll(() => uploadsOf(requests).length, { timeout: HINT_MS })
    .toBeGreaterThan(0);
});

test("a batch of two: the renamed PNG is left out, unsent, and the real PDF is uploaded", async ({
  page,
}) => {
  const requests: Request[] = [];
  page.on("request", (r) => requests.push(r));
  await page.goto("/tools/repair-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles([
    { name: "photo.pdf", mimeType: "application/pdf", buffer: PNG },
    {
      name: "real.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(await makePdfBytes("Repair batch", 1)),
    },
  ]);
  const run = page.getByRole("button", { name: "Repair 2 PDFs" });
  await expect(run).not.toHaveAttribute("aria-disabled", "true", {
    timeout: HINT_MS,
  });
  await run.click();
  await expect(
    page.getByText(
      '"photo.pdf" is really a PNG picture, not a PDF, so Repair PDF cannot repair it. Turn it into a PDF with PNG to PDF first.',
    ),
  ).toBeVisible({ timeout: HINT_MS });
  // The real PDF reaches the upload (refused by the mock), the PNG never:
  // exactly one reservation, for one file.
  await expect
    .poll(() => uploadsOf(requests).length, { timeout: HINT_MS })
    .toBeGreaterThan(0);
  await page.waitForLoadState("networkidle", { timeout: HINT_MS });
  const bodies = uploadsOf(requests).map((r) => r.postData() ?? "");
  expect(bodies.some((b) => b.includes("photo.pdf"))).toBe(false);
  expect(bodies.some((b) => b.includes("real.pdf"))).toBe(true);
});

test("the renamed-file note passes axe", async ({ page }) => {
  await page.goto("/tools/repair-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "contract.pdf",
    mimeType: "application/pdf",
    buffer: PNG,
  });
  await expect(
    page.getByRole("alert").filter({ hasText: "not a PDF" }),
  ).toBeVisible({ timeout: HINT_MS });
  expect(await axeViolations(page)).toEqual([]);
});
