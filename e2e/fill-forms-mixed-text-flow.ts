import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, type Page } from "@playwright/test";
import { PDFDocument, type PDFTextField } from "pdf-lib";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { fontPack, fontPackUrl } from "../src/lib/pdf/font-packs";
import { PDFJS_DOCUMENT_DEFAULTS } from "../src/lib/pdf/wasm-assets";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Fill Forms with text one built-in or one downloaded font cannot draw
 * (audit fill-forms#6), in the served page, read from the file a person
 * downloads.
 *
 * The answer's picture is compared with the browser's OWN drawing of the same
 * words in the same Noto files: the browser shapes with HarfBuzz, which shares
 * no code with the shaper the PDF is written with. A mark beside its letter,
 * an unjoined conjunct, a wrong order or a wrong font is a block of pixels
 * that is dark in one picture and nowhere near dark in the other.
 */
const SIZE = 24;
const SCALE = 3;
const WIDTH = 520;
const ROW = 60;

interface Row {
  readonly name: string;
  readonly text: string;
  readonly fonts: readonly ("bengali" | "chinese" | "latin")[];
}
export const ROWS: readonly Row[] = [
  {
    name: "bengali",
    text: "রবীন্দ্রনাথ ঠাকুর রাষ্ট্র স্ক্রিন",
    fonts: ["bengali"],
  },
  { name: "latin first", text: "Md. রবীন্দ্রনাথ", fonts: ["bengali"] },
  {
    name: "mixed",
    text: "কেন্দ্র সম্প্রতি 王小明",
    fonts: ["bengali", "chinese"],
  },
  { name: "hindi", text: "रवीन्द्रनाथ मुख्यमंत्री", fonts: ["latin"] },
];

async function form(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([WIDTH, ROW * ROWS.length]);
  ROWS.forEach(({ name }, i) => {
    const field = doc.getForm().createTextField(name);
    field.addToPage(page, {
      x: 0,
      y: ROW * (ROWS.length - 1 - i),
      width: WIDTH,
      height: ROW,
      borderWidth: 0,
    });
    field.setFontSize(SIZE);
  });
  return Buffer.from(await doc.save());
}

interface Mask {
  width: number;
  height: number;
  dark: boolean[];
}

/** Page 1 of `bytes` as pdf.js paints it, in the TEST process. */
async function pdfPicture(bytes: Uint8Array): Promise<Mask> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const require = createRequire(join(process.cwd(), "package.json"));
  const dir = dirname(require.resolve("pdfjs-dist/package.json"));
  const task = pdfjs.getDocument({
    data: bytes,
    useWorkerFetch: false,
    isOffscreenCanvasSupported: false,
    disableFontFace: true,
    ...PDFJS_DOCUMENT_DEFAULTS,
    wasmUrl: `${pathToFileURL(join(dir, "wasm")).href}/`,
  });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: SCALE });
    const { width, height } = viewport;
    const { canvas, context } = (
      doc as unknown as {
        canvasFactory: {
          create(
            w: number,
            h: number,
          ): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D };
        };
      }
    ).canvasFactory.create(width, height);
    await page.render({
      canvas,
      canvasContext: context,
      viewport,
      background: "rgb(255,255,255)",
    }).promise;
    const { data } = context.getImageData(0, 0, width, height);
    return {
      width,
      height,
      dark: Array.from(
        { length: width * height },
        (_, i) => data[i * 4]! < 128,
      ),
    };
  } finally {
    await task.destroy();
  }
}

/** The ink of `mask`, cut to its bounding box. */
function trim({ width, height, dark }: Mask): Mask {
  let [l, r, t, b] = [width, -1, height, -1];
  dark.forEach((on, i) => {
    if (!on) return;
    const x = i % width;
    const y = Math.floor(i / width);
    l = Math.min(l, x);
    r = Math.max(r, x);
    t = Math.min(t, y);
    b = Math.max(b, y);
  });
  const w = r - l + 1;
  const h = b - t + 1;
  return {
    width: w,
    height: h,
    dark: Array.from(
      { length: w * h },
      (_, i) => dark[(t + Math.floor(i / w)) * width + l + (i % w)]!,
    ),
  };
}

/** Dark pixels of either mask with no dark pixel of the other within two. */
function strays(a: Mask, b: Mask): number {
  const near = (m: Mask, x: number, y: number) => {
    for (let dy = -2; dy <= 2; dy += 1)
      for (let dx = -2; dx <= 2; dx += 1) {
        const [px, py] = [x + dx, y + dy];
        if (px < 0 || py < 0 || px >= m.width || py >= m.height) continue;
        if (m.dark[py * m.width + px]) return true;
      }
    return false;
  };
  const count = (from: Mask, to: Mask) =>
    from.dark.filter(
      (on, i) => on && !near(to, i % from.width, Math.floor(i / from.width)),
    ).length;
  return count(a, b) + count(b, a);
}

/** The browser's own drawing of `row`, with the font files the site serves. */
async function browserDrawing(page: Page, row: Row): Promise<Mask> {
  return page.evaluate(
    async ({ text, urls, size, width, height }) => {
      const names: string[] = [];
      for (const url of urls) {
        const name = `w7-${url.replace(/\W+/g, "-")}`;
        const face = new FontFace(name, `url(${url})`);
        await face.load();
        document.fonts.add(face);
        names.push(`"${name}"`);
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const g = canvas.getContext("2d")!;
      g.fillStyle = "#fff";
      g.fillRect(0, 0, width, height);
      g.fillStyle = "#000";
      g.font = `${size}px ${names.join(", ")}`;
      g.fillText(text, 10, height * 0.6);
      const { data } = g.getImageData(0, 0, width, height);
      return {
        width,
        height,
        dark: Array.from(
          { length: width * height },
          (_, i) => data[i * 4]! < 128,
        ),
      };
    },
    {
      text: row.text,
      urls: row.fonts.map((id) => fontPackUrl(fontPack(id))),
      size: SIZE * SCALE,
      width: WIDTH * SCALE,
      height: ROW * SCALE,
    },
  );
}

export async function fillsMixedText(page: Page): Promise<void> {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
  const elsewhere: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (/\.(ttf|otf|woff2?)$/.test(url.pathname))
      if (url.origin !== new URL(page.url()).origin) elsewhere.push(url.href);
  });
  await page.goto("/tools/fill-forms");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "form.pdf",
    mimeType: "application/pdf",
    buffer: await form(),
  });
  for (const { name, text } of ROWS) {
    const box = page
      .getByTitle(name, { exact: true })
      .locator("xpath=ancestor::div[contains(@class, 'grid')][1]")
      .locator('input[type="text"]');
    await box.fill(text, { timeout: 20_000 });
  }
  await page.getByRole("button", { name: "Fill form", exact: true }).click();
  const download = page.getByRole("button", { name: "Download filled PDF" });
  await expect(download).toBeVisible({ timeout: 60_000 });
  await expect(
    page.getByRole("list", { name: /couldn.t be applied/ }),
  ).toHaveCount(0);

  const saved = page.waitForEvent("download");
  await download.click();
  const bytes = readFileSync((await (await saved).path())!);
  const doc = await PDFDocument.load(bytes);
  for (const { name, text } of ROWS)
    expect((doc.getForm().getField(name) as PDFTextField).getText()).toBe(text);

  const picture = await pdfPicture(new Uint8Array(bytes));
  const rowPixels = ROW * SCALE * picture.width;
  const drawn = ROWS.map((_, i) =>
    trim({
      width: picture.width,
      height: ROW * SCALE,
      dark: picture.dark.slice(i * rowPixels, (i + 1) * rowPixels),
    }),
  );
  const wanted: Mask[] = [];
  for (const row of ROWS) wanted.push(trim(await browserDrawing(page, row)));

  const readings = ROWS.map(({ name }, i) => ({
    name,
    ink: wanted[i]!.dark.filter(Boolean).length,
    width: drawn[i]!.width - wanted[i]!.width,
    strays: strays(drawn[i]!, wanted[i]!),
  }));
  const said = JSON.stringify(readings);
  console.log(said);
  readings.forEach((r, i) => {
    expect(r.ink, said).toBeGreaterThan(3_000);
    expect(Math.abs(r.width), said).toBeLessThanOrEqual(3);
    expect(r.strays, said).toBeLessThan(40);
    // The measure can fail: the next row's words are a different picture.
    expect(
      strays(drawn[i]!, wanted[(i + 1) % ROWS.length]!),
      said,
    ).toBeGreaterThan(400);
  });
  expect(elsewhere).toEqual([]);
}
