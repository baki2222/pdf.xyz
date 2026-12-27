# Bengali, Hindi, Hebrew and Vietnamese printed by Chrome

`lines.json` holds what is printed, one line each; `make.mjs` prints it with
Playwright's Chromium in free fonts that `node_modules` already has: Noto Sans,
Noto Sans Bengali, and for Hebrew the Liberation Sans that comes with pdf.js.
All three have the SIL Open Font License. No author, title or company is in the
files. Printed 2026-12-26, `accents.pdf` 2026-12-27.
`hindi.pdf` is a tagged PDF and `bengali.pdf` is not: the marks round the
letters are not the same in the two. Remake them from the repository root with:

    node src/tests/fixtures/named-letters/make.mjs [bengali] [hindi] [hebrew] [accents]

Chromium draws a joined letter as shapes that have no letter of their own, and
says what they are in an `/ActualText` beside them.
`src/lib/pdf/named-letters.test.ts` holds that every word comes back, and
`src/lib/pdf/redact-named-letters.test.ts` that Redact finds each one and covers
its ink.

The words are chosen for what they broke while this was built: "স্কুলে" is drawn
with a gap in it, the end of "ক্ত" hangs over what follows, a line that begins
with "হু" or "স্না" was read as part of the line above, and every shape of
"প্রযুক্তি" but two is without a letter.

`hebrew.pdf` holds what comes out of a line that is read from the right: the
letters of each word in order, and the words from the far end of the line.

`accents.pdf` is a line of Vietnamese in a font that has no "ế", so an "ê" and an
accent are drawn, and the same line in the bold that Chromium makes itself.
