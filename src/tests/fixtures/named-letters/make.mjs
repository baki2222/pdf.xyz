// Makes the PDFs in this folder: the lines of lines.json, printed by Chromium
// (page.pdf) in the Noto Sans fonts this repository already has.
//
// Run from the repository root: node src/tests/fixtures/named-letters/make.mjs
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = JSON.parse(readFileSync(path.join(here, "lines.json"), "utf8"));
const FONTS = {
  bengali: "noto-sans-bengali/400Regular/NotoSansBengali_400Regular.ttf",
  hindi: "noto-sans/400Regular/NotoSans_400Regular.ttf",
};
const browser = await chromium.launch();
try {
  for (const [name, file] of Object.entries(FONTS)) {
    const font = readFileSync(`node_modules/@expo-google-fonts/${file}`);
    const page = await browser.newPage();
    await page.setContent(`<style>
@font-face { font-family: Noto; src: url(data:font/ttf;base64,${font.toString("base64")}) }
body { margin: 20px; font: 20px Noto }
</style>${lines[name].map((line) => `<p>${line}</p>`).join("")}`);
    await page.evaluate(() => document.fonts.ready);
    const height = `${60 + 60 * lines[name].length}px`;
    // One with the marks of a tagged PDF and one without.
    const tagged = name === "hindi";
    const pdf = await page.pdf({ width: "640px", height, tagged });
    writeFileSync(path.join(here, `${name}.pdf`), pdf);
    await page.close();
  }
} finally {
  await browser.close();
}
