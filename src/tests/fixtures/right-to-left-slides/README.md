# Pages in Arabic, Hebrew, Persian and Urdu, as they are painted

What the page reader of PDF to PowerPoint (`pdf-office-export/page-scan.ts`)
has of 14 pages before their lines are put in reading order, recorded
2026-12-27 and 28: every letter with its place and its width. Each program paints such
a line in its own way, and these files are how the rules of
`pdf-office-export/right-to-left-lines.ts` are shown to hold for all of them.

- Word and LibreOffice paint a line in pieces, the rightmost first.
- Word and PowerPoint paint a shape of two letters as the two on one place, and
  sometimes a space as wide between them. A space beside an English word may
  stand on the other side of it, or not be painted at all.
- Word leaves out the invisible sign that parts two Persian letters.
- Chrome paints a vowel sign before its letter.

Each `<program>-<language>.glyphs.txt` is JSON:

- `typed`: every paragraph and cell as it was typed. A date in a page from Word
  is written as Word DREW it, `2027/02/04`: it turns a date round at its
  slashes, and the page shows that.
  An amount in shekels is written the way PowerPoint draws it as the page does:
  it takes `₪` for a Hebrew letter, so its place in the text is not the typed one.
- `byUnicode`: the page is from a program that draws a number at the start of
  an Arabic paragraph as Unicode has it (`pdf-text/reading-numbers.ts`).
- `styles`: the font, colour and link of the letters.
- `lines`: the reader's lines in the order they are painted. A line is a list of
  parts, each `[baseline, size, style, letter, left, width, letter, ...]`.

The four on numbers (`-numbers`, `-wrapped`) are the pages of the same name in
`right-to-left`.

The text was made up for this. Chrome 149 printed an HTML page, LibreOffice 7.4
converted one, and desktop Word and PowerPoint saved a document as PDF. The PDFs
are not here: they hold pieces of Microsoft's fonts. These files hold no font.

Read by `src/tests/painted-right-to-left.ts`, which walks this folder.
