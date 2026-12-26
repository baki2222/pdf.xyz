// Makes the Chrome fixtures of this folder. From the root of the repository:
//
//   node src/tests/fixtures/paragraphs/make-chrome.mjs [folder] [font family]
//
// Without a font family the words are in Noto Sans (SIL Open Font License),
// the only face whose shapes may be committed here.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const here = "src/tests/fixtures/paragraphs";
const [out = here, family] = process.argv.slice(2);
const docs = JSON.parse(readFileSync(join(here, "source.json"), "utf8"));
const face = (file) =>
  readFileSync(`node_modules/@expo-google-fonts/noto-sans/${file}`).toString(
    "base64",
  );
const noto = `
@font-face { font-family: Noto; font-weight: 400; src: url(data:font/ttf;base64,${face("400Regular/NotoSans_400Regular.ttf")}) }`;

const words = (text) =>
  text
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/__(.+?)__/g, "<u>$1</u>")
    .replace(/\[(.+?)\]\((.+?)\)/g, '<a href="$2">$1</a>');
const html = ({ align, blocks }) =>
  blocks
    .map((b) => {
      if (b.kind === "heading") return `<h2>${b.text}</h2>`;
      if (b.kind === "table")
        return `<table>${b.rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table>`;
      if (b.kind === "list")
        return `<ul>${b.items.map((i) => `<li>${i}</li>`).join("")}</ul>`;
      const css = `text-align:${b.align ?? align}${b.indent ? ";text-indent:2em" : ""}`;
      return `<p style="${css}">${words(b.text)}</p>`;
    })
    .join("");

const browser = await chromium.launch();
for (const [name, doc] of Object.entries(docs)) {
  const page = await browser.newPage();
  await page.setContent(`<style>${family ? "" : noto}
body { margin: 0; font: 11pt/1.45 ${family ? `"${family}"` : "Noto"} }
h2 { font-size: 15pt } td { padding: 3pt 14pt 3pt 0; border-bottom: 1px solid #999 }
</style>${html(doc)}`);
  await page.evaluate(() => document.fonts.ready);
  const pdf = await page.pdf({
    format: "A4",
    margin: { top: "20mm", bottom: "20mm", left: "22mm", right: "22mm" },
    tagged: name === "report",
  });
  writeFileSync(join(out, `chrome-${name}.pdf`), pdf);
  await page.close();
}
await browser.close();
