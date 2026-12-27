# What Ghostscript makes of the letters of a PDF

Three PDFs, and what Ghostscript 10.00.0 in the worker image wrote from each on
2026-12-27: `.deep.pdf` by Compress PDF's deep step (`nativeArgs`, 150 dpi),
`.pdfa.pdf` by PDF to PDF/A (`ghostscriptPdfAArgs`, part 2). Both are from before
`src/lib/workers/text-layer` existed, so they hold the wrong letters. The page
looks the same in all three.

| file         | made by                                   | what is wrong afterwards                         |
| ------------ | ----------------------------------------- | ------------------------------------------------ |
| `bengali`    | Chromium's print, Noto Sans Bengali       | the conjuncts, each one code for several letters |
| `ligature`   | LibreOffice Writer, Noto Sans             | "fi", one code for two letters, on page 2        |
| `lost-table` | pdf-lib, Noto Sans Bengali, `subset`: off | the font has no `/ToUnicode` at all              |

Both faces have the SIL Open Font License. No author, title or company is in the
files; the words are samples of our own.

No Ghostscript runs in the unit tests: they replay these. The
start-up proof (`letters-capability.ts`), `pnpm worker:pdfa-proof` and `pnpm
worker:compress-kept` ask the image's own Ghostscript.

## The proof's own page

`src/lib/workers/text-layer/letters-probe.ts` holds five pages, copied into one
file with pdf-lib: `bengali.pdf` here, a Chromium print of "Каждое утро школа
поёт гимн" in Noto Sans, and the last pages of two LibreOffice documents in Noto
Sans, one Russian and `ligature.pdf` here. The fifth is "таблица" in Noto Sans,
written with pdf-lib as our own tools write text, with 114 codes that are drawn
nowhere added to its table: a block of more than 100 lines is what Ghostscript
10.00.0 drops the table for.
