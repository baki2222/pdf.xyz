// Makes glyphs.json: the glyphs Chromium draws for every word of
// src/tests/indic-words.ts, and where. Chromium shapes text with HarfBuzz and
// its print writes the ids of the Noto file it was given, so this is a second
// opinion on the shaper this site embeds (fontkit). Glyphs that draw nothing
// are left out: Chromium drops some of them.
//
// Each word is one string of "id@x,y", in units of the font (1000 to the em),
// from the start of the word on the baseline.
//
// Run from the repository root:
//   node --import tsx src/tests/fixtures/chromium-indic-glyphs/make.mts
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import * as fontkit from "fontkit";
import type { FontkitFont } from "fontkit";
import { PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { fontPack } from "../../../lib/pdf/font-packs";
import { readNotoTtf } from "../../../lib/pdf/noto-source";
import { BENGALI_WORDS, HINDI_WORDS } from "../../indic-words";

const { create } = fontkit as unknown as {
  create(bytes: Uint8Array): FontkitFont;
};
/** CSS pixels: the size of the text, of a row, and the left edge. */
const SIZE = 75;
const ROW = 100;
const LEFT = 100;
const ROWS_ON_A_PAGE = 50;

async function glyphsOf(
  words: readonly string[],
  id: "bengali" | "latin",
): Promise<Record<string, string>> {
  const ttf = readNotoTtf(fontPack(id));
  const face = create(ttf);
  const browser = await chromium.launch();
  let pdf: Uint8Array;
  try {
    const page = await browser.newPage();
    const src = `data:font/ttf;base64,${Buffer.from(ttf).toString("base64")}`;
    await page.setContent(
      `<meta charset="utf-8"><style>@font-face{font-family:N;src:url(${src})}` +
        `@page{size:2400px ${ROWS_ON_A_PAGE * ROW}px;margin:0}` +
        `body{margin:0;font:${SIZE}px/${ROW}px N}` +
        `div{height:${ROW}px;white-space:pre;padding-left:${LEFT}px;break-inside:avoid}</style>` +
        words.map((word) => `<div>${word}</div>`).join(""),
    );
    await page.evaluate(() => document.fonts.ready);
    pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  } finally {
    await browser.close();
  }
  const rows: [number, number, number][][] = words.map(() => []);
  const lines: number[] = [];
  for (const page of (await PDFDocument.load(pdf)).getPages()) {
    const stream = page.node.Contents();
    if (!(stream instanceof PDFRawStream)) throw new Error("no content");
    const content = Buffer.from(decodePDFRawStream(stream).decode())
      .toString("latin1")
      .replace(/\/ActualText <[^>]*>/g, "");
    for (const [, block] of content.matchAll(/BT\n([^]*?)\nET/g)) {
      let x = 0;
      let y = 0;
      let pen = 0;
      let numbers: number[] = [];
      for (const [, hex, number, operator] of block!.matchAll(
        /<([0-9A-F]+)>|(-?\d*\.?\d+)|(?:\/\w+)|([A-Za-z]+)/g,
      )) {
        if (number !== undefined) numbers.push(Number(number));
        else if (operator !== undefined) {
          if (operator === "Td") {
            x += numbers[0]!;
            y -= numbers[1]!;
            pen = 0;
          } else if (operator === "Tm") {
            [x, y] = [numbers[4]!, numbers[5]!];
            pen = 0;
          }
          numbers = [];
        } else if (hex !== undefined) {
          for (const code of hex.match(/..../g)!) {
            const glyph = face.getGlyph(parseInt(code, 16));
            const row = Math.floor(y / ROW);
            if (glyph.path.commands.length > 0) {
              rows[row]!.push([glyph.id, x + pen, row * ROW - y]);
              lines.push(row * ROW - y);
            }
            pen += (glyph.advanceWidth * SIZE) / face.unitsPerEm;
          }
        }
      }
    }
  }
  // Most glyphs stand on the baseline.
  const seen = new Map<number, number>();
  for (const line of lines) seen.set(line, (seen.get(line) ?? 0) + 1);
  const [[base]] = [...seen].sort((a, b) => b[1] - a[1]) as [[number, number]];
  const unit = (value: number) => Math.round((value * 1000) / SIZE);
  return Object.fromEntries(
    words.map((word, i) => [
      word,
      // A word at the foot of a page is printed on the next one too.
      [
        ...new Set(
          rows[i]!.map(
            ([id, x, y]) => `${id}@${unit(x - LEFT)},${unit(y - base)}`,
          ),
        ),
      ].join(" "),
    ]),
  );
}

const here = path.dirname(fileURLToPath(import.meta.url));
const all = {
  bengali: await glyphsOf(BENGALI_WORDS, "bengali"),
  latin: await glyphsOf(HINDI_WORDS, "latin"),
};
writeFileSync(
  path.join(here, "glyphs.json"),
  `${JSON.stringify(all, null, 2)}\n`,
);
