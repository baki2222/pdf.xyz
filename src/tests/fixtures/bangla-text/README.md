# Bangla text fixture

`chromium-noto-bengali.pdf` is three lines of ordinary Unicode Bangla
(`lines.json`) printed to PDF by Chromium in Noto Sans Bengali, the font the
site already serves from `public/fonts`. Chromium shapes the text, so the PDF
stores glyphs in drawn order and the right text in `/ActualText`, as most
Bangla PDFs saved from a browser or an office suite do.

Remake it from the repository root with:

    node src/tests/fixtures/bangla-text/make.mjs

Read by `src/components/tools/runner/pdf-to-text-bangla.test.tsx`,
`src/lib/guides/bangla-guides.test.ts` and `e2e/pdf-to-text-unmapped.spec.ts`.
