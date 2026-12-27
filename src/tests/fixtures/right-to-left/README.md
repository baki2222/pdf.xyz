# Pages in Arabic, Hebrew, Persian and Urdu, as poppler reads them

What `pdftotext -bbox-layout` of the worker image (poppler 22.12) answered for
28 pages, recorded 2026-12-27 and 28. It gives the letters of a word and the words of
a line from left to right as they are DRAWN, so these lines are back to front.
`src/lib/workers/pdf-text/reading-side.ts` puts them in reading order. The
stand-in for poppler (`src/tests/poppler-flow-standin.ts`) cuts such words
otherwise than poppler does, so a rule for them is only shown right by these.

- `<name>.bbox.txt`: the answer, without its `<meta>` lines (they can hold a
  person's name; `right-to-left-pages.ts` puts the Producer back). Not `.html`, which
  Prettier would lay out again.
- `<name>.layout.txt`: the same page from `pdftotext -layout`, which PDF to
  Excel asks first. Its lines are in reading order with signs of direction
  (U+202A to U+202C) in them, but its columns run from the left.
- `<name>.lines.json`: the lines and fills the page draws (`PageRules`), for the
  pages with a drawn table, from the product's own page reader.
- `pages.json`: who made the PDF, in what language, what it holds, and `typed`:
  every paragraph and cell as it was typed, in order.

The text was made up for this. Chrome 149 printed an HTML page, desktop Word
saved a document as PDF, and LibreOffice 7.4 converted one. A date in a page
from Word is in `typed` as Word DREW it, `2027/01/15`: Word turns a date round
at its slashes in text from the right, and the page shows that. So is a number
with hyphens or a currency sign that starts a Hebrew line from Word.

The PDFs are not here: they hold pieces of Microsoft's fonts, and no test needs
them. These files hold no font.

Read by `src/tests/right-to-left-pages.ts`, which finds them by walking this
folder: a page added here is tested with nothing typed anywhere else.
