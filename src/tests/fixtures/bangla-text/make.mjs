// Makes chromium-noto-bengali.pdf: three lines of ordinary Unicode Bangla
// printed to PDF by Chromium (page.pdf) in Noto Sans Bengali, the font the
// site already serves (public/fonts). Chromium shapes the text, so the PDF
// stores glyphs in visual order with the right text in /ActualText, which is
// what an ordinary Bangla PDF from a browser or an office suite looks like.
//
// Run from the repository root: node src/tests/fixtures/bangla-text/make.mjs
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
// The printed lines live in lines.json, which the tests read too.
const BANGLA_LINES = JSON.parse(
  fs.readFileSync(path.join(here, "lines.json"), "utf8"),
);
const font = fs.readFileSync(
  path.resolve("public/fonts/0.4.4/NotoSansBengali_400Regular.ttf"),
);
const css = `@font-face{font-family:Bn;src:url(data:font/ttf;base64,${font.toString("base64")})}body{font-family:Bn;font-size:22px}`;
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent(
    `<html><head><style>${css}</style></head><body>${BANGLA_LINES.map((l) => `<p>${l}</p>`).join("")}</body></html>`,
  );
  await page.evaluate(() => document.fonts.ready);
  const pdf = await page.pdf({ format: "A4" });
  fs.writeFileSync(path.join(here, "chromium-noto-bengali.pdf"), pdf);
  console.log(`wrote ${pdf.length} bytes`);
} finally {
  await browser.close();
}
