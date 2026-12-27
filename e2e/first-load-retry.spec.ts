/**
 * One script of a page's first load does not arrive.
 *
 * Until 2026-12-27 that left a page that looked finished and did nothing: the
 * browser asks for a `<script async>` once, webpack waits for it for ever, and
 * nobody is told. Caught once in some 5,000 loads, on 2026-12-27:
 * `net::ERR_NO_BUFFER_SPACE` on one file of ten. A hydration wait had failed
 * twice before (CI 2026-12-23, a local run 2026-12-26); those two may have been
 * this, but what they logged fits other causes as well.
 *
 * The scripts are read from the served HTML, so a new one is held to this too.
 */
import { expect, test, type Page } from "@playwright/test";
import {
  FIRST_LOAD_NOTE,
  FIRST_LOAD_RELOAD,
  SCRIPT_RETRY_WAITS,
} from "../src/components/layout/script-retry";
import { fileInput, waitForHydration } from "./helpers";

const PAGE = "/tools/merge-pdf";

/** The scripts the served page asks for by itself, polyfills aside. */
async function firstLoadScripts(page: Page): Promise<string[]> {
  const html = await (await page.request.get(PAGE)).text();
  const srcs = [...html.matchAll(/<script\b[^>]*>/g)]
    .map(([tag]) => tag)
    .filter((tag) => !/\bnomodule\b/i.test(tag))
    .flatMap((tag) => /\bsrc="([^"]+)"/.exec(tag)?.[1] ?? []);
  expect(srcs.length).toBeGreaterThan(7);
  expect(srcs.some((src) => src.includes("/webpack-"))).toBe(true);
  return srcs;
}

/** Refuse the first `times` requests for `src`; says how many were made. */
async function refuse(page: Page, src: string, times: number) {
  const seen = { asked: 0 };
  await page.route(
    (url) => decodeURI(url.pathname) === decodeURI(src),
    (route) =>
      ++seen.asked <= times ? route.abort("connectionreset") : route.continue(),
  );
  return seen;
}

test("each script of the first load may fail once, and the page still works", async ({
  page,
  browser,
}) => {
  const scripts = await firstLoadScripts(page);
  test.setTimeout(30_000 + scripts.length * 10_000);
  for (const src of scripts)
    await test.step(src, async () => {
      const context = await browser.newContext();
      const one = await context.newPage();
      const errors: string[] = [];
      one.on("pageerror", (error) => errors.push(String(error)));
      const seen = await refuse(one, src, 1);
      await one.goto(PAGE);
      await waitForHydration(fileInput(one));
      // Refused, and asked for again: not a page that did without it.
      await expect.poll(() => seen.asked, src).toBe(2);
      await expect(one.getByText(FIRST_LOAD_NOTE)).toHaveCount(0);
      expect(errors).toEqual([]);
      await context.close();
    });
});

test("a script refused before the page could listen is found when the page has loaded", async ({
  page,
}) => {
  const [first] = await firstLoadScripts(page);
  // Added before anything of the page, so the page's own listener, behind it,
  // never hears of the first failure.
  await page.addInitScript(() => {
    let kept = false;
    window.addEventListener(
      "error",
      (event) => {
        if (kept || !(event.target instanceof HTMLScriptElement)) return;
        kept = true;
        document.documentElement.dataset.kept = event.target.src;
        event.stopImmediatePropagation();
      },
      true,
    );
  });
  const seen = await refuse(page, first!, 1);
  await page.goto(PAGE);
  await waitForHydration(fileInput(page));
  expect(seen.asked).toBe(2);
  expect(
    await page.evaluate(() => document.documentElement.dataset.kept),
  ).toContain(first);
});

test("a script that never comes: the page says so, and its button brings a working page", async ({
  page,
}) => {
  const main = (await firstLoadScripts(page)).find((src) =>
    src.includes("/main-app-"),
  )!;
  const tries = SCRIPT_RETRY_WAITS.length + 1;
  const seen = await refuse(page, main, tries);
  await page.goto(PAGE);
  const note = page.getByRole("alert").filter({ hasText: FIRST_LOAD_NOTE });
  await expect(note).toBeVisible({ timeout: 20_000 });
  expect(seen.asked).toBe(tries);
  await note.getByRole("button", { name: FIRST_LOAD_RELOAD }).click();
  await expect(note).toHaveCount(0);
  await waitForHydration(fileInput(page));
});
