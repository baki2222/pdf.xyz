import { expect, test } from "@playwright/test";
import JSZip from "jszip";
import { attachConsoleGuard, waitForHydration } from "./helpers";
import {
  SITE,
  download,
  mockWorker,
  openList,
  printPages,
  readPdf,
  violations,
} from "./webpage-list-fixture";

/** Several web addresses at once (audit webpage-to-pdf#6), served build. */

let pdfs: Record<string, Buffer>;
test.beforeAll(async ({ browser }) => {
  pdfs = await printPages(browser);
});

const LIST = [`${SITE}/terms`, `${SITE}/privacy`, `${SITE}/returns`];
const render = "Render 3 pages";

test("three addresses, one PDF: the order, a bookmark each, the links", async ({
  page,
}) => {
  const guard = attachConsoleGuard(page);
  const worker = await mockWorker(page, pdfs);
  const box = await openList(page);
  await box.fill(LIST.join("\n"));
  await page.getByRole("checkbox", { name: /cookie notices/i }).check();
  await expect(page.getByText("Applied to all 3 addresses")).toBeVisible();
  await expect(
    page.getByText(/up to 3 of the 60 server jobs an hour/),
  ).toBeVisible();
  expect(worker.jobs).toEqual([]);
  await page.getByRole("button", { name: render }).click();
  await expect(
    page.getByRole("heading", { name: "List complete. 3 done, 0 failed." }),
  ).toBeFocused();
  expect(worker.jobs.map((j) => j.url)).toEqual(LIST);
  for (const { options } of worker.jobs)
    expect(options.hideOverlays).toBe(true);

  const { name, bytes } = await download(
    page,
    page.getByRole("button", { name: "Download one PDF (3 pages)" }),
  );
  expect(name).toBe("pdfxyz-webpages.pdf");
  const pdf = await readPdf(bytes);
  expect(pdf.texts.map((t) => /(alpha|beta|gamma) \w+/.exec(t)?.[0])).toEqual([
    "alpha one",
    "alpha two",
    "beta one",
    "gamma one",
    "gamma two",
  ]);
  expect(pdf.bookmarks).toEqual([
    ["Terms of service", 1],
    // No title of its own: its address.
    [`${SITE}/privacy`, 3],
    ["Returns policy", 4],
  ]);
  expect(pdf.links).toEqual([
    ["https://outside.example/ref", 2],
    [],
    [],
    [5],
    [],
  ]);
  expect(guard.consoleErrors).toEqual([]);
  expect(guard.pageErrors).toEqual([]);
});

test("the same run as a ZIP: one PDF per address, and no more jobs", async ({
  page,
}) => {
  const worker = await mockWorker(page, pdfs);
  await (await openList(page)).fill(LIST.join("\n"));
  await page.getByRole("radio", { name: "Separate PDFs in a ZIP" }).click();
  await page.getByRole("button", { name: render }).click();
  const { name, bytes } = await download(
    page,
    page.getByRole("button", { name: "Download all (3)" }),
  );
  expect(name).toBe("pdfxyz-webpages.zip");
  const { files } = await JSZip.loadAsync(bytes);
  expect(Object.keys(files)).toEqual([
    "site.example-terms.pdf",
    "site.example-privacy.pdf",
    "site.example-returns.pdf",
  ]);
  for (const [i, path] of ["/terms", "/privacy", "/returns"].entries()) {
    const entry = await Object.values(files)[i]!.async("nodebuffer");
    expect(entry.equals(pdfs[path]!)).toBe(true);
  }
  await page.getByRole("radio", { name: "One PDF, in this order" }).click();
  await expect(
    page.getByRole("button", { name: "Download one PDF (3 pages)" }),
  ).toBeVisible();
  expect(worker.jobs).toHaveLength(3);
});

test("a refused address and a failed page are named, on the page and in the PDF, and the failed one is tried again", async ({
  page,
}) => {
  const worker = await mockWorker(page, pdfs);
  worker.failing.add("/privacy");
  await (
    await openList(page)
  ).fill([...LIST, "http://localhost:3000/secret"].join("\n"));
  const refused = page.getByText("Line 4: http://localhost:3000/secret");
  await expect(refused).toBeVisible();
  expect(await violations(page)).toEqual([]);
  await page.getByRole("button", { name: render }).click();
  await expect(
    page.getByRole("heading", { name: "List complete. 2 done, 1 failed." }),
  ).toBeVisible();
  await expect(refused).toBeVisible();
  expect(worker.jobs.map((j) => j.url)).toEqual(LIST);
  expect(await violations(page)).toEqual([]);
  const first = await readPdf(
    (
      await download(
        page,
        page.getByRole("button", { name: "Download one PDF (2 of 4 pages)" }),
      )
    ).bytes,
  );
  expect(first.bookmarks).toEqual([
    ["Terms of service", 1],
    ["Returns policy", 3],
    ["Not in this PDF", 5],
  ]);
  const last = first.texts[4]!;
  expect(last).toContain("holds 2 of the 4 web addresses");
  expect(last).toContain(`${SITE}/privacy`);
  expect(last).toContain("The site answered with an error (404).");
  expect(last).toContain("http://localhost:3000/secret");

  worker.failing.clear();
  await page.getByRole("button", { name: "Retry failed (1)" }).click();
  const again = await readPdf(
    (
      await download(
        page,
        page.getByRole("button", { name: "Download one PDF (3 of 4 pages)" }),
      )
    ).bytes,
  );
  expect(again.bookmarks.map(([title]) => title)).toEqual([
    "Terms of service",
    `${SITE}/privacy`,
    "Returns policy",
    "Not in this PDF",
  ]);
  expect(again.texts.at(-1)).not.toContain("/privacy");
  expect(worker.jobs.map((j) => j.url)).toEqual([...LIST, `${SITE}/privacy`]);
});

test("Cancel in the middle: one stop, no further job, and the page already made is kept", async ({
  page,
}) => {
  const worker = await mockWorker(page, pdfs);
  worker.hanging.add("/privacy");
  await (await openList(page)).fill(LIST.join("\n"));
  await page.getByRole("button", { name: render }).click();
  await expect.poll(() => worker.jobs.length).toBe(2);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect.poll(() => worker.stopped).toEqual([1]);
  const pdf = await readPdf(
    (
      await download(
        page,
        page.getByRole("button", { name: "Download one PDF (1 of 3 pages)" }),
      )
    ).bytes,
  );
  expect(pdf.bookmarks).toEqual([
    ["Terms of service", 1],
    ["Not in this PDF", 3],
  ]);
  expect(worker.jobs).toHaveLength(2);
  expect(worker.stopped).toEqual([1]);
  // The rest are a list again, ready to run.
  await page.getByRole("button", { name: "List the 2 not captured" }).click();
  await expect(page.getByLabel("Web addresses, one per line")).toHaveValue(
    LIST.slice(1).join("\n"),
  );
});

test("the list's own part does not download: the list is kept, and the single address still runs", async ({
  page,
}) => {
  const worker = await mockWorker(page, pdfs);
  let down = false;
  await page.route(/\/_next\/static\/.*\.js/, (route) =>
    down ? route.abort("internetdisconnected") : route.continue(),
  );
  await page.goto("/tools/webpage-to-pdf");
  const field = page.getByLabel("Web address", { exact: true });
  await waitForHydration(field);
  down = true;
  // A real paste, through the clipboard event the browser sends.
  await field.evaluate((el, text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, LIST.join("\n"));
  await expect(
    page.getByRole("alert").filter({ hasText: /didn.t load/ }),
  ).toBeVisible();
  await expect(page.getByText(/unexpected snag/)).toHaveCount(0);
  await page.getByRole("button", { name: "Close" }).click();
  await expect(field).toBeFocused();
  down = false;
  await page.getByRole("button", { name: "Add several addresses" }).click();
  await expect(page.getByLabel("Web addresses, one per line")).toHaveValue(
    LIST.join("\n"),
  );
  await page.getByRole("button", { name: "Back to one address" }).click();
  await expect(field).toHaveValue(LIST[0]!);
  await page.getByRole("button", { name: "Render PDF" }).click();
  await expect(
    page.getByRole("button", { name: "Download site.example-terms.pdf" }),
  ).toBeVisible();
  expect(worker.jobs.map((j) => j.url)).toEqual([LIST[0]]);
});

test("rows pasted from a sheet and a mail: only the links are sent, each as the site has it", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const worker = await mockWorker(page, pdfs);
  await page.goto("/tools/webpage-to-pdf");
  const field = page.getByLabel("Web address", { exact: true });
  await waitForHydration(field);
  await page.evaluate(
    (text) => navigator.clipboard.writeText(text),
    [
      `Terms\t12.04.2025\t${SITE}/terms`,
      `See our privacy page (${SITE}/privacy).`,
      "site.example/returns",
    ].join("\n"),
  );
  await field.focus();
  await page.keyboard.press("ControlOrMeta+v");
  await page.getByRole("button", { name: render }).click();
  await expect(
    page.getByRole("heading", { name: "List complete. 3 done, 0 failed." }),
  ).toBeVisible();
  expect(worker.jobs.map((j) => j.url)).toEqual(LIST);
});

test("saved right after Cancel, with two scripts among the missing: every address is named", async ({
  page,
}) => {
  const worker = await mockWorker(page, pdfs);
  let release!: () => void;
  worker.slow.set("/privacy", new Promise((r) => (release = r)));
  const arabic =
    "https://\u0645\u0648\u0642\u0639.\u0645\u0635\u0631/\u0635\u0641\u062d\u0629";
  const bangla = "https://site.example/\u09aa\u09be\u09a4\u09be";
  await (await openList(page)).fill([...LIST, arabic, bangla].join("\n"));
  await page.getByRole("button", { name: "Render 5 pages" }).click();
  await expect.poll(() => worker.jobs.length).toBe(2);
  await page.getByRole("button", { name: "Cancel" }).click();
  const pdf = await readPdf(
    (
      await download(
        page,
        page.getByRole("button", { name: "Download one PDF (1 of 5 pages)" }),
      )
    ).bytes,
  );
  const last = pdf.texts.slice(2).join("").replaceAll(" ", "");
  expect(last).toContain("holds1ofthe5webaddresses");
  for (const name of [...LIST.slice(1), arabic, bangla])
    expect(last).toContain(new URL(name).href);
  release();
  await expect.poll(() => worker.stopped).toEqual([1]);
  expect(worker.jobs).toHaveLength(2);
});
