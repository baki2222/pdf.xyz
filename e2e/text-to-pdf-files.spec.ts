import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import JSZip from "jszip";
import { fileInput, waitForHydration } from "./helpers";
import { pdfPageCount, pdfPageTexts } from "./client-proof/artifacts";

/**
 * Audit wave 2, text-to-pdf#5 and #4, through the SERVED page and read from
 * the downloaded bytes:
 *  - #5: a .log (no declared type), a .csv and a .json open in the editor
 *    and their text reaches the PDF; a PNG renamed .log is refused with a
 *    plain message and makes no PDF.
 *  - #4: two text files become ONE PDF in the order shown, the second on a
 *    fresh page, its page count the sum of each file's own conversion — read
 *    from the "One PDF per file" ZIP of the same two files.
 */

const RESULT_TIMEOUT = 30_000;
const UI_TIMEOUT = 15_000;

const normalize = (s: string) => s.replace(/\s+/g, " ").trim();

async function openTool(page: Page) {
  await page.goto("/tools/text-to-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  return input;
}

async function createAndDownload(page: Page): Promise<Buffer> {
  await page.getByRole("button", { name: /create pdf/i }).click();
  await expect(page.getByRole("heading", { name: "PDF created" })).toBeVisible({
    timeout: RESULT_TIMEOUT,
  });
  const download = page.waitForEvent("download", { timeout: RESULT_TIMEOUT });
  await page.getByRole("button", { name: /^download pdf$/i }).click();
  return readFile(await (await download).path());
}

const TEXT_FILES = [
  {
    name: "server.log",
    mimeType: "",
    body: "2026-11-29 12:00:01 GET /index 200\n2026-11-29 12:00:02 POST /api 201",
  },
  {
    name: "people.csv",
    mimeType: "text/csv",
    body: "id,name,city\n1,Jo,Dhaka",
  },
  {
    name: "settings.json",
    mimeType: "application/json",
    body: '{ "paper": "A4", "copies": 2 }',
  },
];

for (const file of TEXT_FILES) {
  test(`Text to PDF opens ${file.name} and prints its text`, async ({
    page,
  }) => {
    const input = await openTool(page);
    await input.setInputFiles({
      name: file.name,
      mimeType: file.mimeType,
      buffer: Buffer.from(file.body),
    });
    const box = page.getByPlaceholder("Paste or type plain text here…");
    await expect(box).toHaveValue(file.body, { timeout: UI_TIMEOUT });
    const pdf = await createAndDownload(page);
    const text = normalize((await pdfPageTexts(pdf)).join(" "));
    for (const line of file.body.split("\n"))
      expect(text).toContain(normalize(line));
  });
}

test("Text to PDF refuses a PNG renamed .log, in plain words, with no PDF", async ({
  page,
}) => {
  const input = await openTool(page);
  const png = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52,
  ]);
  await input.setInputFiles({ name: "photo.log", mimeType: "", buffer: png });
  await expect(
    page.getByText(
      "\"photo.log\" doesn't look like plain text: it holds data that isn't text.",
      { exact: false },
    ),
  ).toBeVisible({ timeout: UI_TIMEOUT });
  await expect(
    page.getByPlaceholder("Paste or type plain text here…"),
  ).toHaveValue("");
});

test("Text to PDF combines two text files into one PDF, the second on a fresh page", async ({
  page,
}) => {
  const long = Array.from(
    { length: 120 },
    (_, i) => `alpha line ${i + 1}`,
  ).join("\n");
  const files = [
    { name: "alpha.txt", mimeType: "text/plain", buffer: Buffer.from(long) },
    {
      name: "beta.log",
      mimeType: "",
      buffer: Buffer.from("beta starts here\nbeta ends here"),
    },
  ];
  const input = await openTool(page);
  await input.setInputFiles(files);

  // Each file's own conversion, from "One PDF per file".
  const convert = page.getByRole("button", { name: "Convert 2 text files" });
  await expect(convert).toBeVisible({ timeout: UI_TIMEOUT });
  await convert.click();
  const zipButton = page.getByRole("button", { name: /download all/i });
  await expect(zipButton).toBeVisible({ timeout: RESULT_TIMEOUT });
  const zipDownload = page.waitForEvent("download", {
    timeout: RESULT_TIMEOUT,
  });
  await zipButton.click();
  const zip = await JSZip.loadAsync(
    await readFile(await (await zipDownload).path()),
  );
  const own = async (name: string) =>
    pdfPageCount(Buffer.from(await zip.file(name)!.async("uint8array")));
  const alphaPages = await own("alpha-pdf.pdf");
  const betaPages = await own("beta-pdf.pdf");
  // Health: the first file spans pages, so "a fresh page" can fail.
  expect(alphaPages).toBeGreaterThan(1);

  // The same two files, combined.
  await page.goto("/tools/text-to-pdf");
  const again = fileInput(page);
  await waitForHydration(again);
  await again.setInputFiles(files);
  const combined = page.getByRole("button", { name: "One combined PDF" });
  await expect(combined).toBeVisible({ timeout: UI_TIMEOUT });
  await combined.click();
  await expect(combined).toHaveAttribute("aria-pressed", "true");
  const order = page.getByRole("listitem").filter({ hasText: /\.(txt|log)/ });
  await expect(order.first()).toContainText("alpha.txt");
  await page.getByRole("button", { name: "Combine into one PDF" }).click();
  await expect(page.getByRole("heading", { name: "PDF created" })).toBeVisible({
    timeout: RESULT_TIMEOUT,
  });
  const download = page.waitForEvent("download", { timeout: RESULT_TIMEOUT });
  await page.getByRole("button", { name: /^download pdf$/i }).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe("combined-text-pdf.pdf");
  const pdf = await readFile(await saved.path());
  expect(await pdfPageCount(pdf)).toBe(alphaPages + betaPages);
  // Normalized: pdf.js splits one drawn line into runs ("beta starts   here").
  const pages = (await pdfPageTexts(pdf)).map(normalize);
  expect(pages[alphaPages]).toContain("beta starts here");
  expect(pages[alphaPages - 1]).not.toContain("beta starts here");
  expect(pages[0]).toContain("alpha line 1");
});
