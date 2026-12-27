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

`outlined-letters.json` (2026-12-27, the same mutool): sixteen one-page PDFs with
letters drawn as a line, each drawn as shapes and as text, and `page`, poppler's
picture of it (`pdftoppm -r 96 -png`, in base64). The line is 2 points wide on
the page in every one, however large the page was made: `s024`, `s1`, `s2` and
`s10` by that much, `tm2` by the text's own matrix, `user2` by `UserUnit`, `wide`
to one side only; `tz` has narrow letters, `slant` slanted ones, `turned` a turned
page, `mixed` three sizes on one page. `twice-same-place` has 2 and 1, `hair` no
width, and `proof-page` is page 1 of `proof-outlines.ts`.
