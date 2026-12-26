# Paragraph fixtures

Eight one-page PDFs made on 2026-12-26 from the invented texts in
`source.json`: four documents, each printed by Chromium and exported by the
desktop Microsoft Word 365.

- `letter`: left-aligned paragraphs, nothing else on the page
- `report`: left-aligned, with headings, a table, a list, a bold phrase and a link
- `minutes`: justified
- `shapes`: one text centred, to the right, with an indented first line, with an
  underlined phrase, and plain

`source.json` says which blocks are paragraphs and how they are set, so
`src/lib/pdf/editor/paragraphs.test.ts` compares what Edit PDF finds with what
the author wrote. `chrome-report` and `word-report` are tagged.

No author, title or company is in them. The PDFs from Word give their dates
in UTC.

There is no page from LibreOffice here, because the computer they were made on
has none. The tests read `../legit-corpus/lo-writer-long.pdf` for that.

## The fonts

Chromium's pages use Noto Sans (SIL Open Font License). Word's use Calibri,
Aptos, Times New Roman and Cambria, which belong to Microsoft or its
licensors and are not under this repository's licence. They are here only as
the subsets Word put in a document, which the fonts' own embedding flag
allows. Do not take them out of the PDFs.

## Making them again

    node src/tests/fixtures/paragraphs/make-chrome.mjs <folder>
    powershell -NoProfile -ExecutionPolicy Bypass -File src/tests/fixtures/paragraphs/make-word.ps1 -Out <folder>

A new Chromium or Word may break lines elsewhere, so the counts in the test may
change with them.
