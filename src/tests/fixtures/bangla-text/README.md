# Bangla text fixture

`chromium-noto-bengali.pdf` is three lines of ordinary Unicode Bangla
(`lines.json`) printed to PDF by Chromium in Noto Sans Bengali, the font the
site already serves from `public/fonts`. Chromium shapes the text, so the PDF
stores glyphs in drawn order and the right text in `/ActualText`, as most
Bangla PDFs saved from a browser or an office suite do.

Remake it from the repository root with:

    node src/tests/fixtures/bangla-text/make.mjs

Read by `src/components/tools/runner/pdf-to-text-bangla.test.tsx`,
`src/lib/guides/bangla-guides.test.ts`,
`src/lib/pdf/named-letters.test.ts` and `e2e/pdf-to-text-unmapped.spec.ts`.

`translate-job-bn.pdf` and `translate-job-bn.txt` are not made here: they
are the two files a real Translate PDF job on https://pdf.xyz returned on
2026-12-06, from the worker image live that day. The input was a two-page
English PDF of synthetic library sentences, target Bengali. The returned
files, byte for byte, are the reflowed PDF the worker printed (one page,
with "Page 1" and "Page 2" headings) and `translation.txt` from the job's
ZIP. Xpdf's pdftotext 4.00 reads the PDF's 131 Bengali characters back
exactly; pdf.js by itself reads 116, in drawn order, with some vowel signs and
parts of joined letters lost. Our own tools read the `/ActualText` too since
2026-12-26 (`src/lib/pdf/named-letters.ts`), and all 131 come back.

Read by `src/lib/guides/bangla-guides.test.ts`, which holds the translate
guide's copying caveat to that result and turns red 183 days after the date
above (`MEASURED_ON`), because production can change underneath a frozen
file. To refresh: run one short real job (check the AI allowance first),
replace both files together, and move `MEASURED_ON`.
