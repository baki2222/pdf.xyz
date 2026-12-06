/**
 * The PDF-to-image facts other modules quote: the format a tool produces, by
 * slug, and the resolution presets. Their own module, with no imports,
 * because `./pdf-to-image` — where they lived — brings the page-range parser
 * and the file-name helpers with it: the tool route's dispatcher
 * (`tool-runner.tsx`) put those in every tool page's first load for the
 * format (~2.6 KB gz), and the catalogue in the palette's and the ticket's
 * fetch for the presets' wording. `./pdf-to-image` re-exports all of it.
 */
export type RasterFormat = "png" | "jpg";

/** Map a catalog slug to the image format its runner produces. */
export function rasterFormatForSlug(slug: string): RasterFormat {
  return slug === "pdf-to-png" ? "png" : "jpg";
}

/** A selectable render-resolution preset. */
export interface RasterResolution {
  id: string;
  label: string;
  /** Dots per inch to rasterize at (PDF user space is 72 dpi). */
  dpi: number;
}

/** Resolution presets offered in the UI, lowest → highest. */
export const RASTER_RESOLUTIONS: readonly RasterResolution[] = [
  { id: "screen", label: "Screen", dpi: 96 },
  { id: "high", label: "High", dpi: 150 },
  { id: "print", label: "Print", dpi: 300 },
];

/**
 * The "Custom" resolution (audit pdf-to-jpg#4, 2026-12-06): a whole number of
 * DPI typed into a box, from `min` to `max`. Until then only the three
 * presets above existed, though the renderer takes any DPI. The pixel cap
 * (`RASTER_MAX_DEVICE_PX`) still applies, and the result says so when it
 * does. Here, beside the presets, because the tool pages name the range.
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

/**
 * "50 to 600" — the DPIs a page can be rendered at, read before " DPI". Was
 * "96, 150 or 300", the presets alone, until Custom (2026-12-06); every preset
 * lies inside the range, which `raster-custom-dpi.test.ts` holds.
 */
export const RASTER_RESOLUTION_DPIS = `${RASTER_CUSTOM_DPI.min} to ${RASTER_CUSTOM_DPI.max}`;
