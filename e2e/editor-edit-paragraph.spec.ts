import { expect, test, type Page } from "@playwright/test";
import { PDFDocument, StandardFonts, degrees } from "pdf-lib";
import { pdfPageTexts } from "./client-proof/artifacts";
import { injectAxe } from "./axe-inject";
import { attachConsoleGuard } from "./helpers";
import {
  applied,
  box,
  drawnLines,
  expectSameLines,
  fileLines,
  keep,
  openForEditing,
  outline,
  refuseConsent,
  said,
  shot,
  unit,
} from "./edit-paragraph";

/**
 * Edit text by the paragraph, through the page and proven on the bytes it
 * downloads: the finished view on screen and the file break their lines at the
 * same words, the lines above the first changed one are the page's own, and
 * everything the editor says about a paragraph is said before it is applied.
 */

test.beforeEach(async ({ page }) => {
  await refuseConsent(page);
});

for (const file of ["word-report.pdf", "chrome-report.pdf"])
  test(`${file}: a retyped paragraph wraps on the page where it wraps in the file`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const guard = attachConsoleGuard(page);
    const before = await fileLines(await openForEditing(page, file));
    // Line is what a visitor gets who chooses nothing.
    await expect(unit(page, "Line")).toHaveAttribute("aria-checked", "true");
    await expect(outline(page, "The roof")).toHaveCount(0);
    await unit(page, "Paragraph").click();
    const roof = outline(page, "The roof");
    await expect(roof).toBeAttached({ timeout: 20_000 });
    await shot(page, `${file}-outlines`);
    await roof.click();
    await expect(box(page)).toBeFocused();
    const old = await box(page).inputValue();
    // The third sentence is new; the words of it are on the page already.
    const at = old.indexOf(". ", old.indexOf(". ") + 1) + 2;
    const text = `${old.slice(0, at)}The rest of it was put in new words here, and the words are the ones that the report needs. ${old.slice(at)}`;
    await box(page).fill(text);
    await expect(page.locator("[data-font-note]")).toHaveAttribute(
      "data-font-note",
      "own",
    );
    await shot(page, `${file}-typing`);
    await box(page).press("Escape");
    await expect(said(page)).toContainText("Paragraph edited");
    const drawn = await drawnLines(page);
    expect(drawn.length).toBeGreaterThan(1);
    await shot(page, `${file}-finished`);

    const buf = await applied(page);
    keep(`${file}-edited`, buf);
    const after = await fileLines(buf);
    expectSameLines(drawn, after);
    // The paragraph's first line is the page's own, and not drawn again.
    const first = before.find((l) => l.text.startsWith("Theroof"))!;
    expect(first).toBeDefined();
    expect(drawn.map((l) => l.y).every((y) => y > first.y + 1)).toBe(true);
    expect(after).toContainEqual(first);
    // It reads as the text that was typed, line after line.
    const all = after.map((l) => l.text).join("");
    expect(all).toContain(text.replace(/\s+/g, ""));
    expect(guard.pageErrors).toEqual([]);
    expect(guard.cspViolations()).toEqual([]);
  });

test("a substitute font and the text below are named before the paragraph is finished", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await openForEditing(page, "word-report.pdf");
  await unit(page, "Paragraph").click();
  await outline(page, "The roof").click();
  const old = await box(page).inputValue();
  const note = page.locator("[data-paragraph-note]");
  await expect(note).toContainText("Own font:");
  await expect(page.locator("[data-paragraph-warning]")).toHaveCount(0);
  await box(page).fill(
    `${old} Quite a few jobs were put off: 789 tiles, the gutters, the skylight, and the long ladder that Zoë borrowed in 1964. Nobody minded very much, and they can all wait for the spring.`,
  );
  await expect(note).toContainText("Font substituted: Helvetica");
  await expect(page.locator("[data-paragraph-warning]")).toHaveAttribute(
    "data-paragraph-warning",
    "over text",
  );
  await shot(page, "substitute-typing");
  await box(page).press("Control+Enter");
  await expect(said(page)).toContainText("It runs over the text below it.");
  await expect(
    page.locator("aside [data-paragraph-warning='over text']"),
  ).toBeVisible();
  await shot(page, "substitute-finished");
  const drawn = await drawnLines(page);
  const buf = await applied(page);
  keep("substitute-edited", buf);
  const after = await fileLines(buf);
  // Its last line stands beside other words now; the others stand alone.
  expectSameLines(drawn.slice(0, 1), after);
});

test("a paragraph is opened, retyped, left and undone from the keyboard", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await openForEditing(page, "chrome-letter.pdf");
  await unit(page, "Line").focus();
  await page.keyboard.press("ArrowRight");
  await expect(unit(page, "Paragraph")).toBeFocused();
  await expect(unit(page, "Paragraph")).toHaveAttribute("aria-checked", "true");
  const still = outline(page, "We still need");
  await expect(still).toBeAttached({ timeout: 20_000 });
  // Tab alone reaches it, and brings it into view.
  for (let i = 0; i < 40; i++) {
    if (await still.evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(still).toBeFocused();
  await expect(still).toBeInViewport({ ratio: 1 });
  await shot(page, "keyboard-focus");
  await page.keyboard.press("Enter");
  await expect(box(page)).toBeFocused();
  await page.keyboard.type(" See you there.");
  // Enter is a new line here, and does not finish.
  await page.keyboard.press("Enter");
  await page.keyboard.type("Come on time.");
  await expect(box(page)).toHaveValue(/there\.\nCome on time\.$/);
  await page.keyboard.press("Escape");
  const edited = page.getByRole("button", { name: /^Edited paragraph “We st/ });
  await expect(edited).toBeFocused();
  await expect(page.locator("[data-paragraph-line]").last()).toHaveText(
    "Come on time.",
  );
  await page.keyboard.press("Control+z");
  await expect(edited).toHaveCount(0);
  await expect(still).toBeAttached();
  await page.keyboard.press("Control+Shift+z");
  await expect(edited).toHaveCount(1);
});

test("Enter on a button presses it while an edited paragraph is selected", async ({
  page,
}) => {
  // It opened the paragraph again: on "Apply & download" nothing came down.
  test.setTimeout(60_000);
  await openForEditing(page, "chrome-letter.pdf");
  await unit(page, "Paragraph").click();
  const still = outline(page, "We still need");
  await expect(still).toBeAttached({ timeout: 20_000 });
  await still.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.type(" See you there.");
  await page.keyboard.press("Escape");
  const edited = page.getByRole("button", { name: /^Edited paragraph “We st/ });
  await expect(edited).toBeFocused();
  await expect(edited).toHaveAttribute("aria-pressed", "true");
  const apply = page.getByRole("button", { name: /apply & download/i });
  for (let i = 0; i < 60; i++) {
    if (await apply.evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(apply).toBeFocused();
  await expect(edited).toHaveAttribute("aria-pressed", "true");
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 20_000 }),
    page.keyboard.press("Enter"),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.pdf$/);
  await expect(box(page)).toHaveCount(0);
});

test("Enter opens a text that was picked with the mouse, and undo keeps the keyboard in the pages", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await openForEditing(page, "chrome-letter.pdf");
  await unit(page, "Paragraph").click();
  await outline(page, "We still need").click();
  await page.keyboard.type(" See you there.");
  await page.keyboard.press("Escape");
  const edited = page.getByRole("button", { name: /^Edited paragraph “We st/ });
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await edited.click();
  await page.keyboard.press("Enter");
  await expect(box(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(edited).toBeFocused();
  await page.keyboard.press("Control+z");
  await expect(edited).toHaveCount(0);
  await expect(page.locator("[data-editor-viewport]")).toBeFocused();
});

test("Tab goes down the page, through its lines and its paragraphs", async ({
  page,
}) => {
  await openForEditing(page, "chrome-report.pdf");
  await unit(page, "Paragraph").click();
  await expect(outline(page, "The roof")).toBeAttached({ timeout: 20_000 });
  await page.locator("[data-editor-viewport]").focus();
  const stops: (string | null)[] = [];
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Tab");
    stops.push(
      await page.evaluate(
        () => document.activeElement?.getAttribute("aria-label") ?? null,
      ),
    );
  }
  expect(stops.map((s) => s?.replace(/^(.{34}).*$/, "$1"))).toEqual([
    "Edit text “Library roof repairs”",
    "Edit paragraph “The roof of the re",
    "Edit text “What we found”",
    "Edit paragraph “Eleven slates are ",
  ]);
});

test("the downloaded file opens with the edited paragraph whole", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await openForEditing(page, "word-report.pdf");
  await unit(page, "Paragraph").click();
  await outline(page, "The roof").click();
  const old = await box(page).inputValue();
  const text = old.replace("what we suggest", "what we found out");
  expect(text).not.toBe(old);
  await box(page).fill(text);
  await box(page).press("Escape");
  const buf = await applied(page);
  // Leaving the first file is not a question: it was applied.
  await openForEditing(page, buf);
  await unit(page, "Paragraph").click();
  await outline(page, "The roof").click();
  await expect(box(page)).toHaveValue(text);
});

for (const [name, open, editor] of [
  ["paragraph", "Paragraph", "[data-paragraph-editor]"],
  ["line", "Line", "[data-run-editor]"],
] as const)
  test(`a ${name} still being typed is not lost by a reload without a question`, async ({
    page,
  }) => {
    await openForEditing(page, "chrome-letter.pdf");
    await unit(page, open).click();
    await (
      open === "Line"
        ? page.locator("[data-run-key]").nth(3)
        : outline(page, "We still need")
    ).click();
    const typing = page.locator(editor);
    await expect(typing).toBeFocused();
    /** Would the browser ask before the page is left? */
    const leave = () =>
      page.evaluate(
        () =>
          !window.dispatchEvent(
            new Event("beforeunload", { cancelable: true }),
          ),
      );
    // Opened, and nothing typed: nothing to lose.
    expect(await leave()).toBe(false);
    await typing.pressSequentially(" Unsaved.");
    await expect(typing).toBeFocused();
    expect(await leave()).toBe(true);
    // And the browser's own question, on a real reload.
    const asked = page.waitForEvent("dialog");
    await page.evaluate(() => void setTimeout(() => location.reload()));
    const dialog = await asked;
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
    await expect(typing).toHaveValue(/Unsaved\.$/);
  });

test("a page put in has no text, and the hint says so", async ({ page }) => {
  await openForEditing(page, "chrome-letter.pdf");
  await unit(page, "Paragraph").click();
  const hint = page.locator("[data-text-unit]");
  await expect(hint).toContainText("A solid outline", { timeout: 20_000 });
  await page
    .getByRole("button", { name: "Insert a blank page after page 1" })
    .click();
  await page
    .locator("[data-editor-viewport]")
    .evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await expect(hint).toContainText("This page has no text to retype.");
});

test("paragraphs that do not arrive are named, and come when asked for again", async ({
  page,
}) => {
  await openForEditing(page, "chrome-letter.pdf");
  await expect(page.locator("[data-run-key]").first()).toBeAttached();
  await page.route(/\.js(\?|$)/, (route) => route.abort());
  await unit(page, "Paragraph").click();
  const hint = page.locator("[data-text-unit]");
  await expect(hint).toContainText("Paragraphs could not be loaded.");
  await expect(hint).not.toContainText("Looking");
  await expect(page.locator("[data-run-notice]")).toHaveCount(0);
  await page.unroute(/\.js(\?|$)/);
  await unit(page, "Paragraph").click();
  await expect(outline(page, "We still need")).toBeAttached();
  await expect(hint).toContainText("A solid outline");
  await expect(hint).not.toContainText("could not");
});

test("Find & replace, and a line edited first, go with the paragraph", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await openForEditing(page, "chrome-letter.pdf");
  // A line by itself, with Find & replace.
  await page.locator("[data-editor-viewport]").focus();
  await page.keyboard.press("Control+f");
  const find = page.getByRole("searchbox", { name: "Find" });
  const status = page.locator("[data-find-status]");
  await find.fill("plant stall");
  await expect(status).toHaveText("1 of 1 match", { timeout: 20_000 });
  await page.getByRole("textbox", { name: "Replace with" }).fill("cake stall");
  await page.getByRole("button", { name: "Replace", exact: true }).click();
  await expect(said(page)).toContainText("1 replaced");
  // Then the paragraph as a whole: it opens with the new words.
  await unit(page, "Paragraph").click();
  await outline(page, "We still need").click({ position: { x: 6, y: 40 } });
  await expect(box(page)).toHaveValue(
    /^We still need help with the cake stall/,
  );
  await box(page).press("End");
  await box(page).pressSequentially(" Bring a cake.");
  await box(page).press("Escape");
  await expect(page.locator('[data-object-kind="textedit"]')).toHaveCount(1);
  // And Find & replace reads the paragraph as it is now.
  await find.fill("cake");
  await expect(status).toHaveText("1 of 2 matches");
  await expect(page.locator("[data-find-hit]")).toHaveCount(2);
  await shot(page, "find-in-paragraph");
  await page.getByRole("textbox", { name: "Replace with" }).fill("plant");
  await page.getByRole("button", { name: "Replace all" }).click();
  await expect(status).toHaveText("No matches");
  const drawn = await drawnLines(page);
  const buf = await applied(page);
  const after = await fileLines(buf);
  expectSameLines(drawn, after);
  const all = after.map((l) => l.text).join("");
  expect(all).not.toContain("cake");
  expect(all).toContain("Bringaplant.");
  expect(all).toContain("Westillneedhelpwiththeplantstall.");
});

test("a page with no such paragraph says so, and its lines can be retyped", async ({
  page,
}) => {
  await openForEditing(page, "chrome-minutes.pdf");
  await unit(page, "Paragraph").click();
  await expect(page.locator("[data-text-unit]")).toContainText(
    "No paragraph on this page can be retyped as a whole",
    { timeout: 20_000 },
  );
  await page.locator("[data-run-key]").nth(3).click();
  await expect(page.locator("[data-run-editor]")).toBeFocused();
});

/** Three lines of one paragraph, low on a page that is turned a quarter. */
async function lowParagraph(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const only = doc.addPage([400, 500]);
  only.setRotation(degrees(90));
  [
    "The kettle is on the left of the sink and the",
    "cups are in the cupboard above it, next to the",
    "tea. Please wash your own cup.",
  ].forEach((line, i) =>
    only.drawText(line, { x: 60, y: 80 - i * 16, size: 12, font }),
  );
  return Buffer.from(await doc.save());
}

test("on a page turned a quarter, a paragraph too long for the page is refused until it is shorter", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await openForEditing(page, await lowParagraph());
  await unit(page, "Paragraph").click();
  await outline(page, "The kettle").click();
  const old = await box(page).inputValue();
  await box(page).fill(`${old}${" Then put it back on the shelf.".repeat(5)}`);
  const warning = page.locator("[data-paragraph-warning]").first();
  await expect(warning).toHaveAttribute(
    "data-paragraph-warning",
    "off the page",
  );
  // The words are on their side, and what is said about them is not.
  await expect(page.locator("[data-paragraph-note]")).toBeInViewport({
    ratio: 1,
  });
  await shot(page, "off-page-typing");
  await box(page).press("Escape");
  await shot(page, "off-page-finished");
  await page.getByRole("button", { name: /apply & download/i }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: /page/i }),
  ).toBeVisible({ timeout: 20_000 });
  await shot(page, "off-page-refused");
  // Shorter, it goes in, and reads along the page as it is shown.
  await page.locator('[data-object-kind="textedit"]').click();
  await expect(box(page)).toBeFocused();
  await box(page).fill(`${old} Then put it back on the shelf.`);
  await expect(page.locator("[data-paragraph-warning]")).toHaveCount(0);
  await box(page).press("Escape");
  const drawn = await drawnLines(page);
  const [text] = await pdfPageTexts(await applied(page));
  for (const line of drawn) expect(text).toContain(line.text);
  expect(text).toContain("back on the shelf.");
});

for (const colorScheme of ["light", "dark"] as const)
  test(`axe finds nothing in the choice, the outlines, the box and the panel, ${colorScheme}`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme });
    await openForEditing(page, "word-report.pdf");
    await unit(page, "Paragraph").click();
    const roof = outline(page, "The roof");
    await expect(roof).toBeAttached({ timeout: 20_000 });
    expect(await violations(page)).toEqual([]);
    await roof.click();
    const old = await box(page).inputValue();
    await box(page).fill(`${old} ${old} ${old} QX`);
    await expect(page.locator("[data-paragraph-warning]")).toHaveCount(1);
    expect(await violations(page)).toEqual([]);
    await box(page).press("Escape");
    await expect(page.locator("aside [data-paragraph-warning]")).toBeVisible();
    expect(await violations(page)).toEqual([]);
  });

/** What axe finds in the editor, by rule and element. */
async function violations(page: Page): Promise<string[]> {
  await injectAxe(page);
  return page.evaluate(async () => {
    type Found = { id: string; nodes: { html: string }[] };
    const { axe } = window as unknown as {
      axe: {
        run(on: string, options: object): Promise<{ violations: Found[] }>;
      };
    };
    const { violations } = await axe.run("[data-wysiwyg-editor]", {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      },
    });
    return violations.flatMap(({ id, nodes }) =>
      nodes.map((n) => `${id}: ${n.html.slice(0, 160)}`),
    );
  });
}
