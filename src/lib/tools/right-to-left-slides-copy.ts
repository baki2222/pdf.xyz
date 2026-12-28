/**
 * What the pages of PDF to PowerPoint say about Arabic, Hebrew, Persian and
 * Urdu (2026-12-27, heartbeat `pptxRightToLeft`: the publish workflow ships the
 * worker image with the page). Until then each word of them was back to front
 * on the slide, and no page said so.
 *
 * Held to pages of four programs by "PDF to PowerPoint: text that reads from
 * the right" in `./claims-vs-capability.test.ts`. What PowerPoint does with a
 * line's width and with a shekel sign was measured in PowerPoint 16 for Windows
 * on 2026-12-27; no test here can see it.
 */
export const RIGHT_TO_LEFT_SLIDES =
  "Arabic, Hebrew, Persian and Urdu text comes onto the slides in reading order, from right to left, so you can search it and copy it. Each of its lines is a text box of its own, held at its right edge.";

/**
 * Numbers at the start or end of a line, in Word, Excel and PowerPoint alike
 * (2026-12-28). Measured in the three programs on pages from those that it
 * names: `./claims-vs-capability.test.ts` holds a recorded page of each.
 */
export const RIGHT_TO_LEFT_NUMBERS =
  "A phone number, date or amount at the start or end of a line stands as the page shows it when Word, Chrome or LibreOffice made the PDF. If another program made it, or saved it again, check those numbers.";

/** What is not perfect about it. */
export const RIGHT_TO_LEFT_SLIDES_LIMITS = `PowerPoint can set such a line wider or narrower than the PDF does. ${RIGHT_TO_LEFT_NUMBERS} When you copy an amount from a slide, its shekel sign, or the percent sign of Arabic digits, can be on the other side. In a line that mixes these scripts with English, a number, a bracket or a phrase can stand out of its place, and a page of many thousands of loose pieces of text can stay in the order it is drawn in. So check names, dates and amounts against the PDF.`;
