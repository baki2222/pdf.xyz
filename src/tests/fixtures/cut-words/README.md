# Pages whose words poppler cuts, and what poppler answered

Eleven PDFs in Indian scripts, each with the answer of the worker image's
`pdftotext` (poppler 22.12), recorded 2026-12-27. Poppler ends a word where the
next letter is a tenth of its height after the end of the LAST glyph drawn, and
in these scripts that glyph is often a sign with no width. All text is invented.

- `<name>.pdf`: the file. Two were already here for another test, and
  `pages.json` says where.
- `<name>.bbox.txt`: the answer to `-bbox-layout`. Not `.html`, which Prettier
  would lay out again.
- `<name>.layout.txt`: the answer to `-layout`, which PDF to Excel asks first.
- `<name>.boxes.json`: for two pages, every typed word with the left, top,
  right and bottom it was put at. They ask whether two cells stay two.
- `pages.json`: who made the PDF, in what language, what it holds, and `typed`,
  its lines as typed. `times` says how often they are on the page, and
  `without` how many lines are missing at its start.

What each is for:

- `word-*` and `excel-sheet`: Word 365 and Excel 365, "Save as PDF". The shape
  of a vowel sign has the name "space" there, and a number is several text
  objects.
- `chrome-*`: printed by Chromium 149. Every cluster of letters is drawn by
  itself.
- `chrome-form`: a label and its value, 0 to 4 pixels apart.
- `chrome-mixed`: Arabic, Hebrew and Bengali in one line.
- `writer-bengali`: LibreOffice 7.4.
- `library-one-object`: made with pdf-lib, a table whose cells are all in one
  text object, 0.05 em apart and more. Its font names some shapes wrongly, so
  its words are compared by place and not by letter.

Three answers have no PDF here, because their glyphs must never be read:
`chrome-russian`, `chrome-thai-japanese` and `chrome-letters-of-an-old-font`
(Bengali in a font that draws it from Latin letters).

Nirmala UI, Aptos and Times New Roman belong to Microsoft or its licensors and
are not under this repository's licence. They are here only as the subsets the
programs put in a document, which the fonts' own embedding flag (OS/2 `fsType`,
"editable") allows. Do not take them out of the PDFs. The Noto fonts have the
SIL Open Font License. No author, title or company is in the files, and the
time zone of their dates was set to UTC.

Read by `src/tests/cut-words.ts`, which finds them by `pages.json`: a page added
there is in every test of them.
