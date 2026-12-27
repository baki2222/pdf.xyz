import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import {
  linesFromRight,
  rightToLeftPdf,
  tableFromRight,
} from "../src/tests/right-to-left-page";
import { captureNamedDownload } from "./client-proof/artifacts";
import { fileInput, waitForHydration } from "./helpers";

/**
 * A page in Hebrew through PDF to HTML, and then what a person sees: which
 * characters of a cell stand left of which, asked of the browser's own layout.
 * Without the direction the file gives, "-426.00" shows as "426.00-", and a
 * phone number has its groups in another order.
 */
const NUMBERS = [
  "15/01/2027",
  "2027-01-15",
  "-426.00",
  "$1,250.00",
  "+972 3 555 1234",
  "03-5551234",
  "24/7",
];

test("a table from the right, with each number as it is read", async ({
  page,
}) => {
  const rows = [
    ["פריט", "ערך", "כמות"],
    ...NUMBERS.map((n, i) => ["שולחן", n, String(i + 1)]),
  ];
  const pdf = await rightToLeftPdf([
    [
      ...linesFromRight(["המחירים של כל הפריטים במחסן הראשי"], { y: 780 }),
      // Each number in one piece, as a program writes it.
      ...tableFromRight(rows, { y: 720 }).map((cell) =>
        NUMBERS.includes(cell.text)
          ? { ...cell, right: cell.right - 90, fromLeft: true }
          : cell,
      ),
    ],
  ]);
  await page.goto("/tools/pdf-to-html");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "prices.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(pdf),
  });
  await page.getByRole("button", { name: "Convert to HTML" }).click();
  await expect(
    page.getByRole("heading", { name: "HTML file ready" }),
  ).toBeVisible({ timeout: 60_000 });
  const { bytes } = await captureNamedDownload(
    page,
    page.getByRole("button", { name: "Download HTML" }),
  );
  const dir = test.info().outputDir;
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "prices.html");
  writeFileSync(file, bytes);
  await page.goto(pathToFileURL(file).href);

  const seen = await page.locator("tr").evaluateAll((trs) =>
    trs.map((tr) =>
      [...tr.children].map((cell) => {
        const letters: [number, string][] = [];
        const walk = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        while (walk.nextNode()) {
          const { data } = walk.currentNode as Text;
          for (let i = 0; i < data.length; i++) {
            const range = document.createRange();
            range.setStart(walk.currentNode, i);
            range.setEnd(walk.currentNode, i + 1);
            letters.push([range.getBoundingClientRect().left, data[i]!]);
          }
        }
        letters.sort((a, b) => a[0] - b[0]);
        return {
          left: cell.getBoundingClientRect().left,
          shown: letters.map(([, letter]) => letter).join(""),
        };
      }),
    ),
  );
  expect(seen).toHaveLength(rows.length);
  // The first column is the rightmost one.
  for (const [name, value, count] of seen) {
    expect(name!.left).toBeGreaterThan(value!.left);
    expect(value!.left).toBeGreaterThan(count!.left);
  }
  expect(seen.slice(1).map(([, value]) => value!.shown)).toEqual(NUMBERS);
  await expect(page.locator("html")).toHaveAttribute("lang", "he");
});
