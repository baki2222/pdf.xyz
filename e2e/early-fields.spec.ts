/**
 * A field used before the page's scripts arrive keeps what was put in it, and
 * its form knows (2026-12-24, `src/components/tools/early-fields.tsx`). Until
 * then 56 fields on 17 pages lost it: the web address, the password, the
 * ticked box. The /tools search kept the words and never ran.
 *
 * The fields are DISCOVERED in the served page, so a new tool's are held to
 * this too. What React has is read from the element it keeps (`__reactProps$`),
 * because a field can show one thing while its form has another.
 */
import {
  chromium,
  expect,
  test,
  type Browser,
  type ElementHandle,
  type Page,
} from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { tools } from "../src/lib/tools";

const PAGES = [
  "/tools",
  "/workspace",
  ...tools.map((tool) => `/tools/${tool.slug}`),
];
const GROUPS = 12;
const FIELDS =
  "main input:not([type=file]):visible:enabled, main textarea:visible:enabled, main select:visible:enabled";
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type Used = { name: string; want: string | boolean };

/** The page as it lands on a slow line; `arrive` lets its scripts through. */
async function landed(browser: Browser, path: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  // A page whose script did not come never starts; the test then says so.
  const failed: string[] = [];
  page.on("requestfailed", (request) =>
    failed.push(`${request.url()} ${request.failure()?.errorText}`),
  );
  page.on("pageerror", (error) => failed.push(error.message));
  let arrive!: () => void;
  const line = new Promise<void>((done) => (arrive = done));
  await page.route(/\.js(\?|$)/, async (route) => {
    await line;
    await route.continue().catch(() => {});
  });
  await page.goto(path, { waitUntil: "commit" });
  await expect(page.locator("main")).toBeVisible();
  // The whole of the document, without a script having run.
  await expect(page.locator("footer").last()).toBeAttached();
  return { context, page, arrive, failed };
}

/** Use the field as a visitor does: something else than it was served with. */
async function fill(field: ElementHandle<Field>): Promise<Used> {
  const { type, name, other } = await field.evaluate((el) => ({
    type: el.type,
    name: (
      el.getAttribute("aria-label") ??
      el.labels?.[0]?.textContent ??
      el.id
    ).slice(0, 60),
    other:
      el instanceof HTMLSelectElement
        ? [...el.options].map((o) => o.value).find((v) => v !== el.value)
        : undefined,
  }));
  if (type === "checkbox" || type === "radio") {
    await field.click({ timeout: 5_000 });
    return {
      name,
      want: await field.evaluate((el) => "checked" in el && el.checked),
    };
  }
  if (other !== undefined) {
    await field.selectOption(other);
    return { name, want: other };
  }
  const typed: Record<string, string> = {
    email: "ada@example.com",
    number: "7",
    url: "https://example.com",
  };
  const want = typed[type] ?? "typed early";
  await field.fill(want);
  return { name, want };
}

/** What the field shows and what its form has; null when it is not React's. */
const both = (field: ElementHandle<Field>) =>
  field.evaluate((el) => {
    const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
    if (!key || !el.isConnected) return null;
    const props = (el as never)[key] as { value?: unknown; checked?: unknown };
    return el.type === "checkbox" || el.type === "radio"
      ? [(el as HTMLInputElement).checked, props.checked]
      : [el.value, String(props.value)];
  });

/** Use the fields `which` picks before the scripts come; the ones that lost it. */
async function lost(
  browser: Browser,
  path: string,
  which: (index: number) => boolean,
): Promise<{ used: number; lost: number[]; names: string[] }> {
  const { context, page, arrive } = await landed(browser, path);
  try {
    // A page with a waiting state swaps its content in a moment after it lands.
    await expect(page.locator(FIELDS).first()).toBeVisible();
    const all = (await page
      .locator(FIELDS)
      .elementHandles()) as ElementHandle<Field>[];
    const used = new Map<number, Used>();
    for (const [i, field] of all.entries())
      // Playwright's own view: `aria-disabled` counts, as a visitor sees it.
      if (which(i) && (await field.isEnabled())) used.set(i, await fill(field));
    arrive();
    let left = [...used.keys()];
    await expect
      .poll(
        async () => {
          const kept = await Promise.all(
            left.map(async (i) => {
              const now = await both(all[i]!);
              return now?.every((value) => value === used.get(i)!.want);
            }),
          );
          left = left.filter((_, at) => !kept[at]);
          return left.length;
        },
        { timeout: 12_000 },
      )
      .toBe(0)
      .catch(() => {});
    return {
      used: used.size,
      lost: left,
      names: left.map((i) => used.get(i)!.name),
    };
  } finally {
    // A request still held would keep the page from closing.
    arrive();
    await context.close();
  }
}

const hasFields = async (page: Page, path: string) => {
  const html = await (await page.request.get(path)).text();
  return /<(textarea|select)\b|<input\b(?![^>]*type="(?:file|hidden)")/.test(
    html.replace(/<script[\s\S]*?<\/script>/g, ""),
  );
};

test("most of the pages with fields of their own are found", async ({
  page,
}) => {
  const found = await Promise.all(PAGES.map((path) => hasFields(page, path)));
  expect(found.filter(Boolean).length).toBeGreaterThanOrEqual(18);
});

for (let group = 0; group < GROUPS; group += 1)
  test(`what is put in a field before the scripts arrive stays (${group + 1} of ${GROUPS})`, async ({
    browser,
    page,
  }) => {
    test.setTimeout(120_000);
    for (const path of PAGES.filter((_, i) => i % GROUPS === group)) {
      if (!(await hasFields(page, path))) continue;
      const together = await lost(browser, path, () => true);
      expect(together.used, path).toBeGreaterThan(0);
      // One box may put another away ("each sheet on one page" and its
      // orientation). By itself every field keeps what was put in it.
      for (const i of together.lost)
        expect(
          (await lost(browser, path, (at) => at === i)).names,
          path,
        ).toEqual([]);
    }
  });

test("/tools runs the search that was typed before its scripts arrived", async ({
  browser,
}) => {
  const { context, page, arrive } = await landed(browser, "/tools");
  await page
    .getByRole("searchbox", { name: "Search tools" })
    .fill("pdf to html");
  arrive();
  await expect(
    page.getByRole("heading", { name: "Best matches for “pdf to html”" }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    page.locator("main h3 a, main a:has(h3)").first(),
  ).toHaveAttribute("href", "/tools/pdf-to-html");
  await context.close();
});

/**
 * The first version of the cure waited 50 ms, and lost all the text of a
 * visitor who was typing when the scripts came: React had emptied the box and
 * the next key was taken for the latest text. Filling a box and then waiting,
 * as the tests above do, cannot show that.
 */
const TYPED = "abcdefghijklmnopqrstuvwxyz0123456789";
for (const [path, box] of [
  ["/tools/text-to-pdf", "main textarea"],
  ["/tools/markdown-to-pdf", "main textarea"],
  ["/tools/webpage-to-pdf", "main input[type=url]"],
  ["/tools/request-signatures", "main textarea"],
  ["/tools/protect-pdf", "main input[type=password]"],
  ["/tools", "main input[type=search]"],
] as const)
  test(`${path} keeps every letter of a visitor who types while its scripts arrive`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    // The key that lands beside React's first work differs from run to run.
    for (const slow of [1, 1, 6, 6]) {
      const { context, page, arrive, failed } = await landed(browser, path);
      try {
        const cdp = await context.newCDPSession(page);
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: slow });
        const field = page.locator(box).first();
        await field.fill("");
        await field.focus();
        await page.keyboard.type(TYPED.slice(0, 6), { delay: 60 });
        arrive();
        await page.keyboard.type(TYPED.slice(6), { delay: 60 });
        const handle = (await field.elementHandle()) as ElementHandle<Field>;
        await expect
          .poll(async () => (await both(handle)) ?? failed, {
            message: `CPU slowed ${slow} times`,
          })
          .toEqual([TYPED, TYPED]);
      } finally {
        arrive();
        await context.close();
      }
    }
  });

test("the caret stays where it is on a page that changes itself as it starts", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  // React empties these boxes on its way, and the text is written back.
  for (const path of ["/tools/webpage-to-pdf", "/tools/text-to-pdf"])
    for (let run = 0; run < 4; run += 1) {
      const { context, page, arrive, failed } = await landed(browser, path);
      try {
        const cdp = await context.newCDPSession(page);
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
        const field = page
          .locator("main input[type=url], main textarea")
          .first();
        await field.fill("");
        await field.focus();
        await page.keyboard.type("abcdefgh", { delay: 60 });
        await page.keyboard.press("Control+Home");
        await page.keyboard.type("ST", { delay: 60 });
        arrive();
        await page.keyboard.type("ARTWORDS", { delay: 60 });
        const handle = (await field.elementHandle()) as ElementHandle<Field>;
        await expect
          .poll(async () => (await both(handle)) ?? failed, {
            message: `${path}, run ${run}`,
          })
          .toEqual(["STARTWORDSabcdefgh", "STARTWORDSabcdefgh"]);
      } finally {
        arrive();
        await context.close();
      }
    }
});

test("a word that is being put together, and the caret, are left alone", async ({
  browser,
}) => {
  const { context, page, arrive } = await landed(browser, "/tools");
  try {
    const field = page.locator("main input[type=search]").first();
    const handle = (await field.elementHandle()) as ElementHandle<Field>;
    await field.focus();
    await page.keyboard.type("ab ");
    const cdp = await context.newCDPSession(page);
    const compose = (text: string) =>
      cdp.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    await compose("にほ");
    arrive();
    await expect.poll(() => both(handle)).toEqual(["ab にほ", "ab にほ"]);
    await compose("にほん");
    await cdp.send("Input.insertText", { text: "日本" });
    await expect.poll(() => both(handle)).toEqual(["ab 日本", "ab 日本"]);
  } finally {
    arrive();
    await context.close();
  }
  const second = await landed(browser, "/tools");
  try {
    const field = second.page.locator("main input[type=search]").first();
    const handle = (await field.elementHandle()) as ElementHandle<Field>;
    await field.focus();
    await second.page.keyboard.type("hello wrld");
    for (let i = 0; i < 3; i += 1)
      await second.page.keyboard.press("ArrowLeft");
    second.arrive();
    await expect.poll(() => both(handle)).toEqual(["hello wrld", "hello wrld"]);
    await second.page.keyboard.type("o");
    await expect(field).toHaveValue("hello world");
  } finally {
    second.arrive();
    await second.context.close();
  }
});

test("after Back no box is ticked that the visitor did not tick", async ({
  baseURL,
}) => {
  // A page kept whole by the browser is not loaded again, and hides this.
  const browser = await chromium.launch({
    args: ["--disable-features=BackForwardCache"],
  });
  try {
    const page = await browser.newPage({ baseURL });
    await page.goto("/tools/ocr-pdf");
    const file = await PDFDocument.create();
    file.addPage([300, 300]);
    const buffer = Buffer.from(await file.save());
    const combine = page.getByRole("checkbox", { name: /Combine into one/ });
    await expect(async () => {
      await page
        .locator("input[type=file]")
        .first()
        .setInputFiles(
          ["a.pdf", "b.pdf"].map((name) => ({
            name,
            mimeType: "application/pdf",
            buffer,
          })),
        );
      await expect(combine).toBeVisible({ timeout: 3_000 });
    }).toPass();
    const redo = page.getByRole("checkbox", { name: /Redo existing/ });
    await expect(redo).not.toBeChecked();
    // This box stands before the others, and only while there are two files.
    await combine.click();
    await page.goto("/privacy");
    await page.goBack();
    // The form answers: whatever was given back to it has been by now.
    const spanish = page.getByRole("button", { name: "Spanish", exact: true });
    await expect(async () => {
      await spanish.click();
      await expect(spanish).toHaveAttribute("aria-pressed", "true", {
        timeout: 1_000,
      });
    }).toPass();
    const handle = (await redo.elementHandle()) as ElementHandle<Field>;
    expect(await both(handle)).toEqual([false, false]);
  } finally {
    await browser.close();
  }
});
