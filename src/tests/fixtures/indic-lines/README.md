# Lines in Indian scripts from Word, Excel, Writer and Chrome

What each file holds, line by line as it is printed, is in `lines.json` (for
the Excel files: cell by cell). All of it is invented. Made 2026-12-27.

- `word-*.pdf`: Microsoft Word 365, "Save as PDF", in Nirmala UI
- `excel-*.pdf`: Microsoft Excel 365, in Nirmala UI, with columns narrower than
  some of what is in them
- `writer-*.pdf`: LibreOffice 7.4, in the Noto Sans of each
  script
- `chrome-*.pdf`: printed by Playwright's Chromium, in Nirmala UI and in Noto
  Sans Bengali

No author, title or company is in them, and the time zone of the dates was set
to UTC.

Nirmala UI belongs to Microsoft or its licensors and is not under this
repository's licence. It is here only as the subsets the programs put in a
document, which the font's own embedding flag (OS/2 `fsType`, "editable")
allows. Do not take it out of the PDFs. The Noto fonts have the SIL Open Font
License.

What they are for:

- In `word-telugu` and `word-sinhala` pdf.js's first item of the page is much
  shorter than its letters.
- In `word-bengali` and the Excel files the shape of a vowel sign has the name
  "space", because the program wrote the same shape for both.
- `writer-bengali` has shapes that no table gives a letter.
- `word-reph` and `chrome-reph` have the sign over a letter that is written
  before it.
- `*-telugu-names` and `word-kannada-names` have words whose last shapes have no
  width and hang over the end of the word, by up to 0.6 em.
- `word-brackets` has brackets and quotes beside Bengali: Word writes each as a
  blank glyph with its name and a second one, called a space, with its shape.
- `word-table-*` are tables. In the Hindi one pdf.js reads the gap between two
  columns after the first letter of the next cell.
- `chrome-table-*` hold a table and two lines of prose. Chrome draws every
  cluster of letters by itself, so a word is up to four pieces of text.
- `*-south` hold one line each in Telugu, Kannada, Malayalam, Gujarati and
  Punjabi. With them there is a file for every program and language that the
  pages name (`src/lib/tools/joined-scripts-copy.test.ts`).

Read by `src/lib/pdf/redact-indic-lines.test.ts`,
`src/lib/pdf/drawn-spaces.test.ts` and others: look for `@/tests/indic-lines`.
