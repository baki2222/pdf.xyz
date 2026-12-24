# A line of Latin text from Chrome

`latin.pdf`: Chromium's print, 2026-12-24, "The unit vectors **x̂, w and x̂**
end" in Noto Sans, of which only the regular weight is loaded. Chrome makes the
bold itself and draws it from Type 3 fonts, several for one face, all of the
same name. The accent is in another of them than its letter.

Noto Sans has the SIL Open Font License. No author, title or company is in the
file. Read by `src/lib/pdf/editor/run-glyphs.test.ts`. Remake it from the root
of the repository with:

```js
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const font = readFileSync(
  "node_modules/@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf",
).toString("base64");
const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(`<style>
@font-face { font-family: Noto; src: url(data:font/ttf;base64,${font}) }
body { margin: 40px; font: 20px Noto }
</style><p>The unit vectors <b>x\u0302, w and x\u0302</b> end</p>`);
await page.evaluate(() => document.fonts.ready);
const pdf = await page.pdf({ width: "500px", height: "200px", tagged: true });
writeFileSync("src/tests/fixtures/chrome-lines/latin.pdf", pdf);
await browser.close();
```
