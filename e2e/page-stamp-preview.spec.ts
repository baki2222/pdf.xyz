import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { test, expect, type Locator, type Page } from "@playwright/test";
import JSZip from "jszip";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { PDFJS_DOCUMENT_DEFAULTS } from "../src/lib/pdf/wasm-assets";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Lane w2 of the 2026-11-29 audit wave, in the SERVED page: the page
 * previews of Header & Footer, Overlay and Resize (one shared canvas,
 * `page-stamp-preview.tsx`), Add Watermark's fields and one copy per name,
 * Add Page Numbers' front matter, and Crop's per-page margins.
 *
 * Every proof ends at the consumer: pixels read off the preview's canvas,
 * and the DOWNLOADED file read by pdf.js or pdf-lib in the test process.
 */

/** Every wait in this file: a lazy chunk, a render, a run. */
const WAIT_MS = 30_000;

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
});

async function pdfOf(
  pages: number,
  draw?: (page: import("pdf-lib").PDFPage, i: number) => Promise<void> | void,
  size: [number, number] = [600, 800],
): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) {
    const p = doc.addPage(size);
    await draw?.(p, i);
  }
  return Buffer.from(await doc.save());
}

async function open(page: Page, slug: string, buffer: Buffer, name = "a.pdf") {
  await page.goto(`/tools/${slug}`);
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({ name, mimeType: "application/pdf", buffer });
}

/** The preview canvas, once it says it has drawn the current settings. */
async function drawn(page: Page, testId: string): Promise<Locator> {
  const canvas = page.getByTestId(testId);
  await expect(canvas).toHaveAttribute("data-state", "drawn", {
    timeout: WAIT_MS,
  });
  return canvas;
}

/** Ink (non-white pixels) inside a box given in sheet points. */
async function inkIn(
  canvas: Locator,
  box: { x: number; y: number; width: number; height: number },
): Promise<number> {
  return canvas.evaluate((el, b) => {
    const c = el as HTMLCanvasElement;
    const [sw] = (c.dataset.sheet ?? "").split(" ").map(Number);
    const k = c.width / sw!;
    const data = c
      .getContext("2d")!
      .getImageData(
        Math.max(0, Math.floor(b.x * k)),
        Math.max(0, Math.floor(b.y * k)),
        Math.max(1, Math.ceil(b.width * k)),
        Math.max(1, Math.ceil(b.height * k)),
      ).data;
    let ink = 0;
    for (let i = 0; i < data.length; i += 4)
      if (Math.min(data[i]!, data[i + 1]!, data[i + 2]!) < 200) ink += 1;
    return ink;
  }, box);
}

async function pdfjsDoc(bytes: Uint8Array) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const require = createRequire(join(process.cwd(), "package.json"));
  const dir = dirname(require.resolve("pdfjs-dist/package.json"));
  return pdfjs.getDocument({
    data: bytes.slice(),
    useWorkerFetch: false,
    disableFontFace: true,
    ...PDFJS_DOCUMENT_DEFAULTS,
    wasmUrl: `${pathToFileURL(join(dir, "wasm")).href}/`,
  });
}

/** Each page's text, as pdf.js reads it. */
async function pageTexts(bytes: Uint8Array): Promise<string[]> {
  const task = await pdfjsDoc(bytes);
  try {
    const doc = await task.promise;
    const out: string[] = [];
    for (let n = 1; n <= doc.numPages; n += 1) {
      const items = (await (await doc.getPage(n)).getTextContent()).items;
      out.push(
        items
          .map((i) => ("str" in i ? i.str : ""))
          .join("")
          .trim(),
      );
    }
    return out;
  } finally {
    await task.destroy();
  }
}

/** Where pdf.js puts `text`'s baseline start on a page (1 unless given), as read. */
async function located(bytes: Uint8Array, text: string, pageNo = 1) {
  const task = await pdfjsDoc(bytes);
  try {
    const doc = await task.promise;
    const page = await doc.getPage(pageNo);
    const vp = page.getViewport({ scale: 1 });
    const item = (await page.getTextContent()).items.find(
      (i) => "str" in i && i.str === text,
    ) as { transform: number[] } | undefined;
    expect(item, text).toBeDefined();
    return vp.convertToViewportPoint(
      item!.transform[4]!,
      item!.transform[5]!,
    ) as [number, number];
  } finally {
    await task.destroy();
  }
}

async function download(page: Page, button: string | RegExp) {
  const event = page.waitForEvent("download", { timeout: WAIT_MS });
  await page.getByRole("button", { name: button }).click({ timeout: WAIT_MS });
  const file = await (await event).path();
  return new Uint8Array(readFileSync(file!));
}

const marks = async (canvas: Locator) =>
  JSON.parse((await canvas.getAttribute("data-marks")) ?? "[]") as {
    kind: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }[];

test.describe("Header & Footer · page preview (audit header-footer#6)", () => {
  test("draws ink in each band, warns only over existing text, and the download prints the lines", async ({
    page,
  }) => {
    await open(page, "header-footer", await pdfOf(1));
    await page.getByLabel("Header left").fill("Acme Ltd");
    const canvas = await drawn(page, "header-footer-preview");
    await expect
      .poll(async () => (await marks(canvas)).length, { timeout: WAIT_MS })
      .toBe(2);
    for (const box of await marks(canvas))
      expect(await inkIn(canvas, box), JSON.stringify(box)).toBeGreaterThan(10);
    // Positive control: a blank stretch of the same page has no ink.
    expect(
      await inkIn(canvas, { x: 100, y: 300, width: 200, height: 200 }),
    ).toBe(0);
    await expect(page.getByTestId("header-footer-overlap")).toHaveCount(0, {
      timeout: WAIT_MS,
    });

    await page.getByRole("button", { name: /add header/i }).click();
    const out = await download(page, "Download PDF");
    // The header prints where the preview drew it: 32 pt in from the left,
    // its baseline just under the 32 pt margin.
    const [x, y] = await located(out, "Acme Ltd");
    expect(x).toBeCloseTo(32, 0);
    expect(y).toBeGreaterThan(32);
    expect(y).toBeLessThan(50);
  });

  test("text already at the top edge gets the warning", async ({ page }) => {
    const buffer = await pdfOf(1, async (p) => {
      const font = await p.doc.embedFont(StandardFonts.Helvetica);
      p.drawText("Existing letterhead line", {
        x: 40,
        y: 800 - 40,
        size: 12,
        font,
      });
    });
    await open(page, "header-footer", buffer);
    await page.getByLabel("Header left").fill("Acme Ltd");
    await expect(page.getByTestId("header-footer-overlap")).toContainText(
      "the header",
      { timeout: WAIT_MS },
    );
  });
});

test.describe("Overlay · placement preview (audit overlay-pdf#6)", () => {
  test("the rectangle moves with the scale, and the download draws the overlay there", async ({
    page,
  }) => {
    await open(page, "overlay-pdf", await pdfOf(1));
    const overlay = await PDFDocument.create();
    const font = await overlay.embedFont(StandardFonts.Helvetica);
    const ov = overlay.addPage([300, 100]);
    ov.drawText("LO", { x: 0, y: 0, size: 8, font });
    ov.drawText("HI", { x: 270, y: 90, size: 8, font });
    await page
      .locator('input[type="file"]')
      .last()
      .setInputFiles({
        name: "stamp.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from(await overlay.save()),
      });
    let canvas = await drawn(page, "overlay-preview");
    const outline = async () =>
      (await marks(canvas)).find((m) => m.kind === "outline");
    // Fit page: 300x100 into 600x800 -> 600 wide, centred.
    await expect
      .poll(async () => (await outline())?.width, { timeout: WAIT_MS })
      .toBeCloseTo(600, 0);
    await page.getByRole("radio", { name: "Actual size" }).click();
    canvas = await drawn(page, "overlay-preview");
    await expect
      .poll(async () => (await outline())?.width, { timeout: WAIT_MS })
      .toBeCloseTo(300, 0);
    const rect = (await outline())!;
    expect(rect.x).toBeCloseTo(150, 0);
    expect(rect.y).toBeCloseTo(350, 0);

    await page.getByRole("button", { name: /overlay onto/i }).click();
    const out = await download(page, /download overlaid pdf/i);
    const lo = await located(out, "LO");
    const hi = await located(out, "HI");
    expect(lo[0]).toBeCloseTo(rect.x, 0);
    expect(lo[1]).toBeCloseTo(rect.y + rect.height, 0);
    // HI sits 90% of the way across and up the overlay.
    expect(hi[0]).toBeCloseTo(rect.x + rect.width * 0.9, 0);
    expect(hi[1]).toBeCloseTo(rect.y + rect.height * 0.1, 0);
  });
});

test.describe("Resize · output preview (audit resize-pdf#6, #4)", () => {
  test("fit and canvas preview differently, and the download matches the previewed numbers", async ({
    page,
  }) => {
    const buffer = await pdfOf(
      1,
      async (p) => {
        const font = await p.doc.embedFont(StandardFonts.Helvetica);
        p.drawText("LO", { x: 0, y: 0, size: 8, font });
      },
      [612, 792],
    );
    await open(page, "resize-pdf", buffer);
    await page.getByRole("button", { name: "A4", exact: true }).click();
    const pageRect = async () =>
      JSON.parse(
        (await page.getByTestId("resize-preview").getAttribute("data-page")) ??
          "null",
      ) as { x: number; y: number; width: number; height: number } | null;
    await drawn(page, "resize-preview");
    await expect
      .poll(async () => (await pageRect())?.x, { timeout: WAIT_MS })
      .toBeCloseTo(0, 0);
    const fit = (await pageRect())!;
    await page.getByRole("radio", { name: "Change canvas only" }).click();
    await drawn(page, "resize-preview");
    // Canvas keeps the size: Letter is wider than A4, so it hangs over.
    await expect
      .poll(async () => (await pageRect())?.x, { timeout: WAIT_MS })
      .toBeLessThan(0);
    expect((await pageRect())!.width).toBeCloseTo(612, 0);
    await page.getByRole("radio", { name: "Scale content to fit" }).click();
    // Margins: the same on all sides, 72 pt.
    await page.getByRole("radio", { name: "Same on all sides" }).click();
    await page
      .getByRole("radiogroup", { name: "Margin unit" })
      .getByRole("radio", { name: "pt" })
      .click();
    await page.getByLabel("Margin (pt)").fill("72");
    await drawn(page, "resize-preview");
    await expect
      .poll(async () => (await pageRect())?.x, { timeout: WAIT_MS })
      .toBeCloseTo(72, 0);
    const previewed = (await pageRect())!;
    expect(previewed.width).toBeLessThan(fit.width);

    await page.getByRole("button", { name: "Resize PDF" }).click();
    const out = await download(page, /download resized pdf/i);
    const doc = await PDFDocument.load(out);
    expect(doc.getPage(0).getWidth()).toBeCloseTo(595.28, 1);
    const lo = await located(out, "LO");
    expect(lo[0]).toBeCloseTo(previewed.x, 0);
    expect(lo[1]).toBeCloseTo(previewed.y + previewed.height, 0);
  });
});

test.describe("Watermark · fields and one copy per name (audit watermark-pdf#3)", () => {
  test("page 3 of 5 carries 3 and 5", async ({ page }) => {
    await open(page, "watermark-pdf", await pdfOf(5));
    await page.getByLabel("Text", { exact: true }).fill("P{page}/{total}");
    await page.getByRole("button", { name: "Add watermark" }).click();
    const out = await download(page, "Download watermarked PDF");
    expect((await pageTexts(out))[2]).toBe("P3/5");
  });

  test("a list of names gives a ZIP with one copy per name", async ({
    page,
  }) => {
    await open(page, "watermark-pdf", await pdfOf(2));
    await page.getByLabel("Text", { exact: true }).fill("For {name}");
    await page.getByLabel("One copy per name").check();
    await page
      .getByLabel("Names, one per line")
      .fill("Ann Lee\nBob\nAnn Lee", { timeout: WAIT_MS });
    await page.getByRole("button", { name: "Add watermark" }).click();
    const zip = await JSZip.loadAsync(
      await download(page, /download zip \(2 pdfs\)/i),
    );
    const names = Object.keys(zip.files).sort();
    expect(names).toHaveLength(2);
    for (const [entry, who] of [
      [names.find((n) => n.includes("Ann"))!, "Ann Lee"],
      [names.find((n) => n.includes("Bob"))!, "Bob"],
    ]) {
      const texts = await pageTexts(
        await zip.file(entry!)!.async("uint8array"),
      );
      expect(texts).toEqual([`For ${who}`, `For ${who}`]);
    }
  });

  test("an unknown field is refused before the run", async ({ page }) => {
    await open(page, "watermark-pdf", await pdfOf(1));
    await page.getByLabel("Text", { exact: true }).fill("Copy {foo}");
    await expect(page.getByText(/cannot fill "\{foo\}"/)).toBeVisible({
      timeout: WAIT_MS,
    });
    await expect(
      page.getByRole("button", { name: "Add watermark" }),
    ).toHaveAttribute("aria-disabled", "true", { timeout: WAIT_MS });
  });
});

test.describe("Page numbers · front matter (audit page-numbers#1)", () => {
  test("pages 1-3 read i, ii, iii and page 4 reads 1", async ({ page }) => {
    await open(page, "page-numbers", await pdfOf(5));
    await page
      .getByRole("radiogroup", { name: "Number format preset" })
      .getByRole("radio", { name: "1", exact: true })
      .click();
    await page.getByRole("button", { name: /pages, font and color/i }).click();
    await page.getByLabel("Number the front matter in its own style").check();
    await page.getByLabel("Front matter pages").fill("3");
    await page.getByRole("button", { name: "Add page numbers" }).click();
    const out = await download(page, "Download numbered PDF");
    expect(await pageTexts(out)).toEqual(["i", "ii", "iii", "1", "2"]);
  });
});

test.describe("Page numbers · page preview and Bold (audit page-numbers#7)", () => {
  test("the first and an even page draw the label where the download prints it, bold, mirrored for facing pages", async ({
    page,
  }) => {
    await open(page, "page-numbers", await pdfOf(4));
    await page.getByRole("radio", { name: /bottom right/i }).click();
    await page.getByRole("button", { name: /pages, font and color/i }).click();
    await page.getByRole("checkbox", { name: /Facing pages/ }).check();
    await page.getByRole("checkbox", { name: /^Bold/ }).check();
    const first = await drawn(page, "page-numbers-preview-first");
    const even = await drawn(page, "page-numbers-preview-even");
    const textOf = async (canvas: Locator) =>
      (await marks(canvas)).find((m) => m.kind === "text") as
        | {
            x: number;
            y: number;
            width: number;
            height: number;
            bold?: boolean;
          }
        | undefined;
    await expect
      .poll(async () => (await textOf(even))?.x ?? Infinity, {
        timeout: WAIT_MS,
      })
      .toBeLessThan(100);
    await expect
      .poll(async () => (await textOf(first))?.bold ?? false, {
        timeout: WAIT_MS,
      })
      .toBe(true);
    const a = (await textOf(first))!;
    const b = (await textOf(even))!;
    expect(a.x).toBeGreaterThan(200);
    expect(b.bold).toBe(true);
    // The label is drawn: ink inside each box, none in a blank stretch.
    await drawn(page, "page-numbers-preview-first");
    await drawn(page, "page-numbers-preview-even");
    expect(await inkIn(first, a)).toBeGreaterThan(10);
    expect(await inkIn(even, b)).toBeGreaterThan(10);
    expect(
      await inkIn(first, { x: 100, y: 200, width: 200, height: 200 }),
    ).toBe(0);

    await page.getByRole("button", { name: "Add page numbers" }).click();
    const out = await download(page, "Download numbered PDF");
    const [x1] = await located(out, "Page 1 of 4", 1);
    const [x2] = await located(out, "Page 2 of 4", 2);
    expect(Math.abs(x1 - a.x)).toBeLessThan(1);
    expect(Math.abs(x2 - b.x)).toBeLessThan(1);
  });
});

test.describe("Crop · a page with its own margins (audit crop-pdf#2)", () => {
  test("page 2's own box is in the download; the others keep the shared one", async ({
    page,
  }) => {
    await open(page, "crop-pdf", await pdfOf(3, undefined, [400, 600]));
    await page.getByRole("button", { name: /next page/i }).click();
    await page.getByLabel("Page 2 has its own margins").check();
    await page.getByLabel("All sides in pt").fill("60");
    await page.getByRole("button", { name: /^crop pdf$/i }).click();
    const out = await download(page, /download cropped pdf/i);
    const doc = await PDFDocument.load(out);
    const lefts = doc.getPages().map((p) => Math.round(p.getCropBox().x));
    const shared = lefts[0]!;
    expect(lefts).toEqual([shared, 60, shared]);
    expect(shared).not.toBe(60);
  });
});

/**
 * Review of lane w2 (2026-11-29), in the served page: the refusals and
 * names the review asked for, as a person meets them.
 */
test.describe("lane w2 review fixes, served", () => {
  test("one copy per name refuses more copies than the browser holds, before the run", async ({
    page,
  }) => {
    // 3 MB: a real PDF padded after %%EOF, which readers ignore. 200 MB of
    // copies is 66 of it.
    const real = await pdfOf(1);
    const padded = Buffer.alloc(3 * 1024 * 1024);
    real.copy(padded);
    await open(page, "watermark-pdf", padded);
    await page.getByLabel("Text", { exact: true }).fill("For {name}");
    await page.getByLabel("One copy per name").check();
    const list = page.getByLabel("Names, one per line");
    const names = (n: number) =>
      Array.from({ length: n }, (_, i) => `Person ${i + 1}`).join("\n");
    await list.fill(names(100), { timeout: WAIT_MS });
    const run = page.getByRole("button", { name: "Add watermark" });
    await expect(run).toHaveAttribute("aria-disabled", "true", {
      timeout: WAIT_MS,
    });
    await expect(page.getByText(/up to 66 names/).first()).toBeVisible({
      timeout: WAIT_MS,
    });
    // Control: within the bound, Run is offered.
    await list.fill(names(60));
    await expect(run).not.toHaveAttribute("aria-disabled", "true", {
      timeout: WAIT_MS,
    });
  });

  test("the batch refuses {name} before the run, and sends the user to one file", async ({
    page,
  }) => {
    await page.goto("/tools/watermark-pdf");
    const input = fileInput(page);
    await waitForHydration(input);
    await input.setInputFiles([
      {
        name: "alpha.pdf",
        mimeType: "application/pdf",
        buffer: await pdfOf(1),
      },
      { name: "beta.pdf", mimeType: "application/pdf", buffer: await pdfOf(1) },
    ]);
    const run = page.getByRole("button", { name: "Watermark 2 PDFs" });
    await expect(run).toBeVisible({ timeout: WAIT_MS });
    await page.getByLabel("Text", { exact: true }).fill("Copy for {name}");
    await expect(run).toHaveAttribute("aria-disabled", "true", {
      timeout: WAIT_MS,
    });
    await expect(
      page.getByText(/One copy per name works on one file at a time/),
    ).toBeVisible({ timeout: WAIT_MS });
  });

  test("each number style is found alone by its spoken name", async ({
    page,
  }) => {
    await open(page, "page-numbers", await pdfOf(2));
    const group = page.getByRole("radiogroup", { name: "Number style" });
    // Strict: exactly one radio answers each name (two did before).
    await expect(
      group.getByRole("radio", { name: /uppercase roman/i }),
    ).toHaveText(/I, II, III/, { timeout: WAIT_MS });
    await expect(
      group.getByRole("radio", { name: /lowercase roman/i }),
    ).toHaveText(/i, ii, iii/, { timeout: WAIT_MS });
    await expect(group.getByRole("radio", { name: /I, II, III/ })).toHaveCount(
      1,
      { timeout: WAIT_MS },
    );
  });

  test("the served FAQ says the overlap warning cannot see a picture of text", async ({
    page,
  }) => {
    await page.goto("/tools/header-footer");
    await expect(
      page.getByText(/cannot see words that are part of a picture/),
    ).toBeAttached({ timeout: WAIT_MS });
  });
});

/**
 * The shared preview arrives in its own chunk, after the editor. Review of
 * lane w2 (2026-11-29): its 160 px stand-in, the page's shape, the caption
 * and Header & Footer's status box all changed the editor's height after
 * the pick, moving the About section (continue-chain read CLS 0.08-0.15 in
 * some runs). Held here directly: the chunk is held back, the About
 * section's place is read with the stand-in, then again once the preview
 * has drawn and its status has come in. A landscape page (the shape the
 * stand-in does not guess) on one page and on two.
 */
test.describe("the preview's arrival moves nothing below it", () => {
  const MARKERS = [
    "pdfxyz:lazy:header-footer-preview",
    "pdfxyz:lazy:resize-preview",
    "pdfxyz:lazy:overlay-preview",
  ];
  const aboutTop = (page: Page) =>
    page
      .locator("main h2", { hasText: "About this tool" })
      .evaluate((h2) =>
        Math.round(
          (h2.closest("div.grid") ?? h2).getBoundingClientRect().top +
            window.scrollY,
        ),
      );

  for (const [slug, pages, testId] of [
    ["header-footer", 1, "header-footer-preview"],
    ["header-footer", 2, "header-footer-preview"],
    ["resize-pdf", 2, "resize-preview"],
  ] as const) {
    test(`${slug}, ${pages} landscape page${pages > 1 ? "s" : ""}`, async ({
      page,
    }) => {
      test.setTimeout(90_000);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let held = 0;
      await page.route(/\/_next\/static\/chunks\/.*\.js$/, async (route) => {
        const response = await route.fetch();
        const body = await response.text();
        if (MARKERS.some((m) => body.includes(m))) {
          held += 1;
          await gate;
        }
        await route.fulfill({ response, body });
      });
      // Text across the top edge, so Header & Footer's status is a warning.
      await open(
        page,
        slug,
        await pdfOf(
          pages,
          async (p) => {
            const font = await p.doc.embedFont(StandardFonts.Helvetica);
            p.drawText("Letterhead line at the very top", {
              x: 40,
              y: 400 - 40,
              size: 12,
              font,
            });
          },
          [600, 400],
        ),
      );
      // The editor, with the stand-in where the preview will be.
      await expect(
        page.getByRole("heading", { name: "Preview", exact: true }),
      ).toBeVisible({ timeout: WAIT_MS });
      if (slug === "header-footer")
        await page.getByLabel("Header left").fill("Acme Ltd");
      await expect.poll(() => held, { timeout: WAIT_MS }).toBeGreaterThan(0);
      const before = await aboutTop(page);
      release();
      await drawn(page, testId);
      if (slug === "header-footer")
        await expect(page.getByTestId("header-footer-overlap")).toBeVisible({
          timeout: WAIT_MS,
        });
      expect(await aboutTop(page)).toBe(before);
    });
  }
});
