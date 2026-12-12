/**
 * PDF to JPG's and PDF to PNG's "Custom" resolution (audit pdf-to-jpg#4,
 * 2026-12-06): a DPI the reader types, checked here so the runner, its tests
 * and the page copy read one rule. Its own module, not `./raster-format`
 * (which the catalogue puts in every page's first load) and not
 * `./pdf-to-image`: only the runner's chunk needs the checking.
 */
import { RASTER_RESOLUTIONS, type RasterResolution } from "./raster-format";

/**
 * The "Custom" resolution (audit pdf-to-jpg#4, 2026-12-06): a whole number of
 * DPI typed into a box, from `min` to `max`. Until then only the presets
 * existed, though the renderer takes any DPI. The pixel cap
 * (`RASTER_MAX_DEVICE_PX`) still applies, and the result says so when it
 * does. Here and not in `./raster-format`, which the catalogue puts in the
 * /tools page's first load: the review of the lane measured +46 B gz there
 * when this and the choices below lived in it.
 */
export const RASTER_CUSTOM_DPI = { min: 50, max: 600 } as const;

/** "a, b or c" — a reader's list. */
function orList(items: readonly string[]): string {
  return items.length <= 1
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
}

/**
 * "Screen (96 DPI), High (150 DPI), Print (300 DPI) or Custom (50 to 600
 * DPI)" — the choices as the tool pages and guides name them, built from the
 * list the runner renders and the Custom range it checks.
 */
export const RASTER_RESOLUTION_CHOICES = orList([
  ...RASTER_RESOLUTIONS.map((r) => `${r.label} (${r.dpi} DPI)`),
  `Custom (${RASTER_CUSTOM_DPI.min} to ${RASTER_CUSTOM_DPI.max} DPI)`,
]);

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
