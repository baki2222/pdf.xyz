# Pages as mutool wrote them

Recorded on 2026-12-26 in the worker image, with `mutool version 1.21.1`
(Debian's `mupdf-tools`), from PDFs this project made:

    mutool convert -F svg -O text=path -o out-%d.svg in.pdf   # ...-shapes, masked-picture, scan
    mutool convert -F svg -O text=text -o out-%d.svg in.pdf   # ...-text

They are not edited. When the image gets another mutool, record them again:
`src/lib/workers/pdf-to-svg/page-svg.ts` reads exactly this dialect.

`letters-as-shapes.svg` is page 2 of its document, `layers-bengali-text.svg`
holds a page whose font does not say which characters some shapes stand for
(the U+FFFD in it).
