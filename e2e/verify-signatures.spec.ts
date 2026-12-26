import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  NAME_NOTE,
  NO_SIGNATURE_TITLE,
  OUTCOME_LABEL,
  SERVICE_NAME_NOTE,
  UNREAD_TITLE,
  WHO_TITLE,
} from "../src/lib/pdf/signature-check/copy";
import { formWithBox } from "../src/tests/signature-value-pdf";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Verify PDF Signatures through the served page, on the signed files of
 * src/tests/fixtures/signed-pdf (openssl, pypdf and MuPDF made them). The
 * browser's own crypto answers here, under the page's real headers; Node's
 * answers are in check.test.ts.
 */
const open = async (page: Page, name: string, made?: Uint8Array) => {
  await page.goto("/tools/verify-pdf-signatures");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: `${name}.pdf`,
    mimeType: "application/pdf",
    buffer: made
      ? Buffer.from(made)
      : readFileSync(path.join("src/tests/fixtures/signed-pdf", `${name}.pdf`)),
  });
};
const cards = (page: Page) => page.getByRole("article");
const outcomes = (page: Page) =>
  cards(page).evaluateAll((all) =>
    all.map((c) => (c as HTMLElement).dataset.outcome),
  );

const ANSWERS: Record<string, (keyof typeof OUTCOME_LABEL)[]> = {
  // Every kind of signature, by the browser's own crypto.
  "rsa-sha256": ["intact"],
  "rsa-pss": ["intact"],
  "ecdsa-p256": ["intact"],
  "ecdsa-p384": ["intact"],
  "ecdsa-p521": ["intact"],
  "cades-timestamp": ["intact"],
  "self-made-timestamp": ["intact"],
  "mutool-signed": ["unchecked"],
  "altered-text": ["changed"],
  // Two people signed, or a timestamp came later.
  "xref-stream": ["added", "intact"],
  "long-term": ["added", "intact"],
  "second-signature-visible": ["added", "intact"],
  "prepared-box-locked": ["added", "intact"],
  "certified-then-filled": ["added"],
  "three-people": ["added", "added", "intact"],
  // Line ends alone.
  "trailing-newlines": ["added"],
  // A comment, a page, the details of the signature: all that came later.
  "added-comment": ["added"],
  "details-saved-again": ["added"],
  "taken-out-then-signed": ["added", "intact"],
  "certified-nothing-allowed": ["added"],
  "added-text": ["added"],
  "in-two-boxes": ["added"],
  "weak-then-stamp": ["unchecked", "intact"],
  // Its place holds something else too, and the ranges leave out more.
  "after-signature": ["intact"],
  "gap-too-wide": ["unchecked"],
};

for (const [name, expected] of Object.entries(ANSWERS))
  test(`${name}: ${expected.join(", ")}`, async ({ page }) => {
    await open(page, name);
    await expect(cards(page)).toHaveCount(expected.length, { timeout: 30_000 });
    expect(await outcomes(page)).toEqual(expected);
    for (const [i, outcome] of expected.entries()) {
      const card = cards(page).nth(i);
      await expect(
        card.getByRole("heading", { name: OUTCOME_LABEL[outcome] }),
      ).toBeVisible();
      // A name never stands alone; a value that does not read has none.
      const text = await card.innerText();
      if (!text.includes("No name can be given"))
        await expect(card).toContainText(
          text.startsWith("Timestamp") ? SERVICE_NAME_NOTE : NAME_NOTE,
        );
    }
    await expect(page.getByRole("heading", { name: WHO_TITLE })).toBeVisible();
  });

test("Ed25519 is checked, or the page says that this browser cannot", async ({
  page,
}) => {
  await open(page, "ed25519");
  await expect(cards(page)).toHaveCount(1, { timeout: 30_000 });
  const reason = await cards(page).getAttribute("data-reason");
  expect(["covers-file", "browser"]).toContain(reason);
});

test("the signed version is saved byte for byte, by keyboard, and reads intact", async ({
  page,
}) => {
  await open(page, "added-comment");
  await expect(cards(page)).toHaveCount(1, { timeout: 30_000 });
  const save = page.getByRole("button", { name: "Save the signed version" });
  await expect(page.locator("[data-signature-report]")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(save).toBeFocused();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.keyboard.press("Enter"),
  ]);
  expect(download.suggestedFilename()).toBe("added-comment-signed-version.pdf");
  const saved = readFileSync(await download.path());
  const source = readFileSync(
    "src/tests/fixtures/signed-pdf/added-comment.pdf",
  );
  const [, from, length] = /\/ByteRange \[0 \d+ (\d+) (\d+)/.exec(
    source.toString("latin1"),
  )!;
  const end = Number(from) + Number(length);
  expect(end).toBeLessThan(source.length);
  expect(saved.equals(source.subarray(0, end))).toBe(true);

  await page.goto("/tools/verify-pdf-signatures");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "saved.pdf",
    mimeType: "application/pdf",
    buffer: saved,
  });
  await expect(cards(page)).toHaveCount(1, { timeout: 30_000 });
  expect(await outcomes(page)).toEqual(["intact"]);
});

test("nothing leaves the browser: no request carries the file or asks about it", async ({
  page,
}) => {
  await page.goto("/tools/verify-pdf-signatures");
  await waitForHydration(fileInput(page));
  const sent: string[] = [];
  page.on("request", (r) => {
    const own = new URL(r.url()).origin === new URL(page.url()).origin;
    if (!own || r.method() !== "GET") sent.push(`${r.method()} ${r.url()}`);
    if (/rsa-sha256|contract/.test(r.url())) sent.push(r.url());
  });
  await fileInput(page).setInputFiles(
    "src/tests/fixtures/signed-pdf/rsa-sha256.pdf",
  );
  await expect(cards(page)).toHaveCount(1, { timeout: 30_000 });
  expect(sent.filter((r) => !/\/api\/(telemetry|events)/.test(r))).toEqual([]);
});

test("a PDF with no signature says so and leads to Sign PDF", async ({
  page,
}) => {
  await open(page, "no-signature");
  await expect(
    page.getByRole("heading", { name: NO_SIGNATURE_TITLE }),
  ).toBeVisible({ timeout: 30_000 });
  await page
    .locator("[data-signature-report]")
    .getByRole("link", { name: "Sign PDF", exact: true })
    .click();
  await expect(page).toHaveURL(/\/tools\/sign-pdf$/);
});

test("a signature box that does not read is not called no signature", async ({
  page,
}) => {
  await open(page, "made", formWithBox("<< /FT /Sig /T (A) ) >>"));
  await expect(page.getByRole("heading", { name: UNREAD_TITLE })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText(NO_SIGNATURE_TITLE)).toHaveCount(0);
});

test("a password is asked for, and the whole job works by keyboard", async ({
  page,
}) => {
  await open(page, "encrypted");
  const field = page.getByLabel("Password for this PDF");
  await expect(field).toBeVisible({ timeout: 30_000 });
  await field.focus();
  await page.keyboard.type("wrong");
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("That password does not open this PDF."),
  ).toBeVisible();
  await field.focus();
  await page.keyboard.type("open-signed-test");
  await page.keyboard.press("Enter");
  await expect(cards(page)).toHaveCount(1, { timeout: 30_000 });
  expect(await outcomes(page)).toEqual(["intact"]);
  await expect(page.locator("[data-signature-report]")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "Check another PDF" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(fileInput(page)).toBeAttached();
});
