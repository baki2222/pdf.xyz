// Makes the PDFs in this folder: the lines of lines.json, printed by Chromium
// (page.pdf) in free fonts that node_modules already has.
//
// Run from the repository root, for all of them or for those named:
//   node src/tests/fixtures/named-letters/make.mjs [bengali] [hindi] [hebrew] [accents]
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = JSON.parse(readFileSync(path.join(here, "lines.json"), "utf8"));
const FONTS = {
  bengali:
    "@expo-google-fonts/noto-sans-bengali/400Regular/NotoSansBengali_400Regular.ttf",
  hindi: "@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf",
  hebrew: "pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf",
  // It has "\u00ea" and an accent, and no "\u1ebf": the two are drawn apart. And
  // no bold, so Chromium makes one.
  accents:
    "@expo-google-fonts/noto-sans-bengali/400Regular/NotoSansBengali_400Regular.ttf",
};
const only = process.argv.slice(2);
const browser = await chromium.launch();
try {
  for (const [name, file] of Object.entries(FONTS)) {
    if (only.length > 0 && !only.includes(name)) continue;
    const font = readFileSync(`node_modules/${file}`);
    const page = await browser.newPage();
    await page.setContent(`<style>
@font-face { font-family: Noto; src: url(data:font/ttf;base64,${font.toString("base64")}) }
body { margin: 20px; font: 20px Noto }
</style>${name === "hebrew" ? "<html dir=rtl>" : ""}${lines[name].map((line) => `<p>${line}</p>`).join("")}`);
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
