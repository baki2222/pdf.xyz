import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { captureDownload, pdfTextPositions } from "./client-proof/artifacts";
import { fileInput, waitForHydration } from "./helpers";

/** What the desktop and the phone spec of Edit text by the paragraph share. */

export const FIXTURES = "src/tests/fixtures/paragraphs";

export async function refuseConsent(page: Page) {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
}

/** Opens a file in Edit PDF with Edit text chosen. Returns its bytes. */
export async function openForEditing(
  page: Page,
  file: string | Buffer,
): Promise<Buffer> {
  const buffer =
    typeof file === "string" ? readFileSync(join(FIXTURES, file)) : file;
  await page.goto("/tools/edit-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "paragraphs.pdf",
    mimeType: "application/pdf",
    buffer,
  });
  await expect(
    page.locator('[data-editor-page="0"] [data-page-raster] canvas'),
  ).toBeAttached({ timeout: 20_000 });
  const tool = page.getByRole("button", { name: "Edit text", exact: true });
  await tool.scrollIntoViewIfNeeded();
  await tool.click();
  return buffer;
}

export const unit = (page: Page, name: "Line" | "Paragraph") =>
  page.getByRole("radio", { name, exact: true });

export const outline = (page: Page, start: string) =>
  page.getByRole("button", { name: `Edit paragraph “${start}` });

export const box = (page: Page) => page.locator("[data-paragraph-editor]");

export const said = (page: Page) =>
  page.locator("[data-wysiwyg-editor] > [role=status]");

const squeeze = (s: string) => s.normalize("NFKC").replace(/\s+/g, "");

/** The finished view: the lines drawn on the page, and where. */
export async function drawnLines(page: Page) {
  const lines = page.locator("[data-paragraph-line]");
  await expect(lines.first()).toBeVisible();
  return lines.evaluateAll((els) =>
    els.map((el) => ({
      text: el.textContent ?? "",
      x: Number(el.getAttribute("x")),
      y: Number(el.getAttribute("y")),
      width: Number(el.getAttribute("textLength")),
    })),
  );
}

/** The lines of a page of a file, down the page, as pdf.js reads them. */
export async function fileLines(buf: Buffer, index = 0) {
  const { runs } = (await pdfTextPositions(buf))[index]!;
  const lines = new Map<number, typeof runs>();
  for (const run of runs) {
    const y = [...lines.keys()].find((k) => Math.abs(k - run.y) < 1) ?? run.y;
    lines.set(y, [...(lines.get(y) ?? []), run]);
  }
  return [...lines]
    .sort(([a], [b]) => a - b)
    .map(([y, line]) => ({
      y,
      x: Math.min(...line.map((r) => r.x)),
      end: Math.max(...line.map((r) => r.x + r.width)),
      text: squeeze(
        line
          .sort((a, b) => a.x - b.x)
          .map((r) => r.str)
          .join(""),
      ),
    }));
}

/**
 * The claim this feature rests on: every line drawn on the screen is a line of
 * the downloaded file, with the same words, at the same place, and as wide.
 */
export function expectSameLines(
  drawn: Awaited<ReturnType<typeof drawnLines>>,
  file: Awaited<ReturnType<typeof fileLines>>,
) {
  for (const line of drawn) {
    const at = file.find((l) => Math.abs(l.y - line.y) < 1);
    expect(at?.text, `the line at ${line.y}`).toBe(squeeze(line.text));
    expect(Math.abs(at!.x - line.x)).toBeLessThan(1);
    expect(Math.abs(at!.end - line.x - line.width)).toBeLessThan(1);
  }
}

export const applied = (page: Page) =>
  captureDownload(
    page,
    page.getByRole("button", { name: /apply & download/i }),
  );

/** `EDITOR_SHOTS=<dir>` keeps a picture, or the file, for a reviewer. */
export async function shot(page: Page, name: string, of?: Locator) {
  const dir = process.env.EDITOR_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${name}.png`);
  await (of ? of.screenshot({ path }) : page.screenshot({ path }));
}

export function keep(name: string, buf: Buffer) {
  const dir = process.env.EDITOR_SHOTS;
  if (dir) writeFileSync(join(dir, `${name}.pdf`), buf);
}
