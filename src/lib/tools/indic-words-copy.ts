/**
 * What the pages of PDF to Word, PDF to Excel, PDF to PowerPoint and Extract
 * Tables say about words in Indian scripts (2026-12-27, heartbeat `indicWords`:
 * the publish workflow ships the worker image with the page). Until then such
 * words came out cut in two by spaces, and no page said so.
 *
 * Held to real files of the three programs by `./joined-scripts-copy.test.ts`,
 * one language at a time, and each limit with a file that shows it.
 */
export const INDIC_WORDS =
  "Bengali, Hindi, Tamil, Gujarati, Punjabi and Malayalam from Word, Chrome and LibreOffice come through as words, though a few joined letters can still split one. Kannada and Telugu can still show a space inside some words. Words in any of these that are turned on the page or set with wide letter spacing can too.";

/** Of a PDF by any other program. */
export const INDIC_WORDS_ELSEWHERE =
  "A PDF from another program may not say which letters its shapes are, and then a sign can be missing or in the wrong place.";
