/**
 * PDF to JPG's and PDF to PNG's "Custom" resolution (audit pdf-to-jpg#4,
 * 2026-12-06): a DPI the reader types, checked here so the runner, its tests
 * and the page copy read one rule. Its own module, not `./raster-format`
 * (which the catalogue puts in every page's first load) and not
 * `./pdf-to-image`: only the runner's chunk needs the checking.
 */
import {
  RASTER_CUSTOM_DPI,
  RASTER_RESOLUTIONS,
  type RasterResolution,
} from "./raster-format";

/** The chip's id, beside the presets' ids; never remembered between visits. */
export const CUSTOM_RESOLUTION_ID = "custom";

/** The chip's label and the name the result summary uses. */
export const CUSTOM_RESOLUTION_LABEL = "Custom";

/** The number box's label, naming the range it accepts. */
export const CUSTOM_DPI_FIELD_LABEL = `DPI, from ${RASTER_CUSTOM_DPI.min} to ${RASTER_CUSTOM_DPI.max}`;

/** The plain-words note under the box when what is typed cannot be used. */
export const CUSTOM_DPI_PROBLEM = `Type a whole number from ${RASTER_CUSTOM_DPI.min} to ${RASTER_CUSTOM_DPI.max}.`;

/**
 * The DPI typed into the box, or `null` when it is not a whole number in
 * range. Spaces around it are ignored; "300 dpi", "2.5e2" and "150.5" are
 * not whole numbers as typed, and are refused rather than guessed at.
 */
export function parseCustomDpi(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,4}$/.test(trimmed)) return null;
  const dpi = Number(trimmed);
  return dpi >= RASTER_CUSTOM_DPI.min && dpi <= RASTER_CUSTOM_DPI.max
    ? dpi
    : null;
}

/** The Custom choice as a resolution the renderer and the result read. */
export function customResolution(dpi: number): RasterResolution {
  return { id: CUSTOM_RESOLUTION_ID, label: CUSTOM_RESOLUTION_LABEL, dpi };
}

/**
 * The highest preset below `dpi`, or `undefined` when none is lower — what a
 * failed ZIP or a skipped page offers after a Custom render, as the next
 * preset down does after a preset render.
 */
export function presetBelowDpi(dpi: number): RasterResolution | undefined {
  return RASTER_RESOLUTIONS.filter((r) => r.dpi < dpi).at(-1);
}
