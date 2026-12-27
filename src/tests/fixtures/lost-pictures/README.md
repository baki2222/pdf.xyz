# Pictures that Ghostscript leaves out

`recordings.json`: eleven small one-page PDFs of our own, what Ghostscript
10.00.0 in the worker image said while it made three copies of each (Compress
PDF's deep step, its Grayscale, and PDF to PDF/A part 2) on 2026-12-27, what
`pdfimages -list` lists of the original and of each copy, and each page as
`pdftoppm -r 36 -gray` draws it (the PGM, deflated, in base64). `lost` says
whether a picture of the original is missing from the copy. The good ones are
there because they come close: damaged pictures that are drawn all the same,
a JPEG cut off half way, a colour profile that is refused, and a page of
shadows and gradients.

The PDFs are read by the tests that need a file and not its recording:

| file       | its picture                                                     |
| ---------- | --------------------------------------------------------------- |
| `flate-ok` | is copied whole                                                 |
| `pred`     | is left out                                                     |
| `jpx-rgb`  | is left out until `repair-pictures.ts` has given it its colours |
| `jpx-cmyk` | is left out, and is not repaired                                |

`flate-ok`, `pred` and `jpx-rgb` are also the start-up proof's
(`src/lib/workers/page-pictures/pictures-probe.ts`).

PDF to SVG's step for print colours was run on them the same day: poppler drew
its copies just as it drew those for PDF/A, so there is no recording of its own.
`play.ts` plays both programs from this folder, for a PDF of several pages.

No Ghostscript and no poppler runs in the unit tests. The start-up proof,
`pnpm worker:pdfa-proof` and `pnpm worker:compress-kept` ask the image's own.
