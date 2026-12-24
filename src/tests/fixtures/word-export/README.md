# Word export fixtures

Four PDFs that the desktop Microsoft Word 365 made on 2026-12-23 with its own
"Save as PDF". One short invented paragraph each:

- `aptos-left.pdf`: Aptos, left, no structure tags
- `calibri-justified.pdf`: Calibri, justified, no structure tags
- `cambria-left-tagged.pdf`: Cambria, left, tagged
- `times-justified-tagged.pdf`: Times New Roman, justified, tagged

What they hold that a hand-made fixture would not: in every one, the
`/ToUnicode` table of the page's font names code 0 a space beside the code
the page draws for a space (code 4).

No author, title or company is in them, and the time zone of the two dates
was set to UTC. Word cut each font down
to the shapes it needed (40 to 104 of them).

## The fonts

Aptos, Calibri, Cambria, Times New Roman and Nirmala UI
(`../bengali-lines/word.pdf`) belong to Microsoft or its licensors. They are not
under this repository's licence. They are here only as the subsets Word put in
a document, which the fonts' own embedding flag (OS/2 `fsType`, "editable")
allows. Do not take them out of the PDFs.

## Making them again

Remake all sixteen combinations (Windows with Word) with:

    powershell -NoProfile -ExecutionPolicy Bypass -File src/tests/fixtures/word-export/make.ps1 -Out <folder>

and copy these four over. Read by `src/lib/pdf/editor/drawn-codes.test.ts`
and `e2e/editor-edit-text.spec.ts`.
