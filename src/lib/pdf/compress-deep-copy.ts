/**
 * What Compress PDF's deep (Ghostscript) step keeps and loses besides the
 * pictures (audit compress-pdf#8), said on the page and in the panel.
 *
 * Every name here is MEASURED: `compress-deep-kept.test.ts` holds each one to
 * the reading `pnpm worker:compress-kept` took in the worker image
 * (`compress-deep-kept.json`). Ghostscript upgrades, or the engine's flags
 * change: run it again and commit the reading.
 */

/** In the finished file as in the upload. */
export const DEEP_KEEPS = [
  "links",
  "bookmarks",
  "comments",
  "attachments",
  "page sizes",
  "title and author",
] as const;

/** Gone from the finished file. */
export const DEEP_LOSES = [
  "fillable fields",
  "accessibility tags",
  "layers",
] as const;

const list = (items: readonly string[]) =>
  new Intl.ListFormat("en", { type: "conjunction" }).format(items);

export const DEEP_KEPT_SENTENCES = `When Ghostscript does the deep step, it keeps ${list(DEEP_KEEPS)}. It removes ${list(DEEP_LOSES)}. What was typed in a field usually stays on the page as plain text, but some forms save an answer without drawing it, and that answer is lost. Keep your original if the PDF is a form or you need any of these.`;
