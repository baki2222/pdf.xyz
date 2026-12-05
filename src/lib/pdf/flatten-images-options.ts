/**
 * Flatten PDF's "Flatten to images" choices (audit flatten-pdf#4,
 * 2026-11-29), defined once for the engine that renders the pages, the runner
 * that offers them and the tool page that describes them.
 *
 * A leaf on purpose: the engine pulls pdf.js and pdf-lib, and the tool page's
 * copy must be able to name the resolutions without either.
 */

/** How Flatten PDF works, in the order the runner lists them. */
export const FLATTEN_METHODS = [
  { id: "fields", label: "Flatten form fields" },
  { id: "images", label: "Flatten to images" },
] as const;

export type FlattenMethod = (typeof FLATTEN_METHODS)[number]["id"];

/** The resolutions "Flatten to images" offers, lowest first. */
export const FLATTEN_IMAGE_DPIS = [100, 150, 220] as const;

export type FlattenImageDpi = (typeof FLATTEN_IMAGE_DPIS)[number];

/** The resolution selected when the choice opens. */
export const DEFAULT_FLATTEN_IMAGE_DPI: FlattenImageDpi = 150;

/** Every page picture is saved in this format. */
export const FLATTEN_IMAGE_FORMAT = "jpg" as const;

/** "100, 150 or 220 DPI" — the choices as the copy names them. */
export const FLATTEN_IMAGE_DPI_WORDS = `${FLATTEN_IMAGE_DPIS.slice(0, -1).join(", ")} or ${FLATTEN_IMAGE_DPIS.at(-1)} DPI`;
