# One line of Bengali, from Word and from Chrome

- `word.pdf`: the desktop Microsoft Word 365, 2026-12-24, its own "Save as
  PDF", in Nirmala UI: "আমি শিক্ষা মূল্য শ্রী"
- `chrome.pdf`: Chromium's print, 2026-12-24, in Noto Sans Bengali: "আমি ই,
  শ্রী মূল্য চাই"
- `chrome-words.pdf`: the same, on a page 640px wide: "চূড়া স্ত্রী কৃষ্ণস্ত্রী কৃষ্ণ আমি".
  Words that begin with a joined letter, and joined letters that pdf.js gives
  as text of no width, one of them right after another

What they hold that a file this site draws does not. In Word's: one glyph named
for a whole joined letter with its mark ("শ্রী"), and a vowel sign named after
another letter. In both: a mark with no width of its own (the one in "মূ").
pdf.js counts no width for the first and the last of these, so the width it
gives for Word's line is far too short. In Chrome's, the shape of "শ্র" has no
name at all.

No author, title or company is in them, and the dates are UTC. The font in
`word.pdf` is Microsoft's: see "The fonts" in `../word-export/README.md`. Noto
Sans Bengali has the SIL Open Font License.

Remake `word.pdf` with `make-word.ps1` (Windows with Word), and `chrome.pdf`
with the script below. Read by `src/lib/pdf/redact-other-programs.test.ts` and
`src/lib/pdf/editor/run-glyphs.test.ts`.

```js
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const font = readFileSync(
  "node_modules/@expo-google-fonts/noto-sans-bengali/400Regular/NotoSansBengali_400Regular.ttf",
).toString("base64");
const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(`<style>
@font-face { font-family: Noto; src: url(data:font/ttf;base64,${font}) }
body { margin: 40px; font: 20px Noto }
</style><p>আমি ই, শ্রী মূল্য চাই</p>`);
await page.evaluate(() => document.fonts.ready);
const pdf = await page.pdf({ width: "400px", height: "200px" });
writeFileSync("chrome.pdf", pdf);
await browser.close();
```
