# Pages in Arabic, Hebrew, Persian and Urdu, as pdf.js reads them

The text items of 12 pages, recorded 2026-12-27 with pdf.js 6.2 (`src/lib/pdf/text.ts`),
before `src/lib/pdf/right-to-left.ts` puts them in reading order. Read by
`src/lib/pdf/right-to-left.test.ts`, which walks this folder.

One JSON value a line. The first is the page: `from`, the program that made the
PDF; `named`, whether the file names its letters (`named-letters.ts`); and
`typed`, every paragraph and table row as it was typed, in order. Each line
after it is an item: its text, its direction, its transform, its width, its
height, its font, and 1 where a line ends.

The text was made up for this. The PDFs are not here: they hold pieces of fonts
that are not ours to give away. These files hold no font.

`limits/` holds two pages of the same kind that do not come out as they were
typed yet. `src/lib/tools/right-to-left-copy.test.ts` reads them: what the
tools' pages warn of stands for as long as these show it.
