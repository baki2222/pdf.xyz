import { expect, test, type Locator, type Page } from "@playwright/test";
import { attachConsoleGuard, fileInput, waitForHydration } from "./helpers";
import { captureDownload } from "./client-proof/artifacts";

/**
 * Redact on a Bengali PDF printed by Chrome, through the served page. Until
 * 2026-12-26 Find said that there are no matches for this word, which stands
 * on the page: the letters are stored as shapes, and what they are beside them.
 */
const WORD = "মূল্য";
const NEIGHBOUR = "মাত্র";
const FIXTURE = "src/tests/fixtures/named-letters/bengali.pdf";

type PdfInput = Parameters<Locator["setInputFiles"]>[0];

/** Opens `file` in Redact and searches it. */
async function find(page: Page, file: PdfInput, word: string) {
  await page.goto("/tools/redact-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles(file);
  await page.getByLabel(/search the text/i).fill(word);
  await page.getByRole("button", { name: /^find$/i }).click();
}

for (const method of ["Remove text under boxes", "Flatten every page"]) {
  test(`redact: Find lists a Bengali word, and the download does not hold it (${method})`, async ({
    page,
  }) => {
    const guard = attachConsoleGuard(page);
    await find(page, FIXTURE, WORD);
    await expect(page.getByText(/1 of 1 will be redacted/i)).toBeVisible();
    // Every letter of this file is named, so nothing is said to be unread.
    await expect(page.getByText(/no letter stored in this file/)).toHaveCount(
      0,
    );

    await page.getByRole("radio", { name: method }).click();
    await page.getByRole("button", { name: /^redact pdf$/i }).click();
    await expect(
      page.getByRole("heading", { name: /redacted pdf ready/i }),
    ).toBeVisible();
    const file = {
      name: "redacted.pdf",
      mimeType: "application/pdf",
      buffer: await captureDownload(
        page,
        page.getByRole("button", { name: /download redacted pdf/i }),
      ),
    };

    // The same search in the download. The word beside it is still text there
    // after a removal, so the search can see; a flattened page has none.
    await find(page, file, WORD);
    await expect(page.getByText(`No matches for “${WORD}”`)).toBeVisible();
    await page.getByLabel(/search the text/i).fill(NEIGHBOUR);
    await page.getByRole("button", { name: /^find$/i }).click();
    await expect(
      page.getByText(
        method.startsWith("Remove")
          ? /1 of 1 will be redacted/i
          : `No matches for “${NEIGHBOUR}”`,
      ),
    ).toBeVisible();
    expect(guard.cspViolations()).toEqual([]);
  });
}
