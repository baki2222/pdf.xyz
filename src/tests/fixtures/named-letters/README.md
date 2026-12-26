# Bengali and Hindi printed by Chrome

`lines.json` holds what is printed, one line each; `make.mjs` prints it with
Playwright's Chromium in the Noto Sans fonts this repository already has.
`hindi.pdf` is a tagged PDF and `bengali.pdf` is not: the marks round the
letters are not the same in the two. Remake them from the repository root with:

    node src/tests/fixtures/named-letters/make.mjs

Chromium draws a joined letter as shapes that have no letter of their own, and
says what they are in an `/ActualText` beside them.
`src/lib/pdf/named-letters.test.ts` holds that every word comes back, and
`src/lib/pdf/redact-named-letters.test.ts` that Redact finds each one and covers
its ink.

The words are chosen for what they broke while this was built: "স্কুলে" is drawn
with a gap in it, the end of "ক্ত" hangs over what follows, a line that begins
with "হু" or "স্না" was read as part of the line above, and every shape of
"প্রযুক্তি" but two is without a letter.
