import { describe, expect, it } from "vitest";
import {
  CUSTOM_DPI_FIELD_LABEL,
  CUSTOM_DPI_PROBLEM,
  parseCustomDpi,
  presetBelowDpi,
} from "./raster-custom-dpi";
import {
  RASTER_CUSTOM_DPI,
  RASTER_RESOLUTIONS,
  RASTER_RESOLUTION_CHOICES,
  RASTER_RESOLUTION_DPIS,
} from "./raster-format";
import { rasterPageScale } from "./render-utils";

/**
 * PDF to JPG's and PDF to PNG's Custom DPI (audit pdf-to-jpg#4). The rule is
 * one function; these hold it to its range in both directions — every value
 * it accepts is in range and renders at that DPI, every value it refuses is
 * one a reader could type and should be told about.
 */
describe("parseCustomDpi — whole numbers from 50 to 600", () => {
  const accepted: [string, number][] = [
    ["50", 50],
    ["72", 72],
    [" 220 ", 220],
    ["600", 600],
    ["0300", 300],
  ];
  const refused = [
    "",
    " ",
    "49",
    "601",
    "150.5",
    "2.5e2",
    "300 dpi",
    "-72",
    "1e3",
    "abc",
    "99999",
  ];

  it("accepts each whole number in range, as that number", () => {
    for (const [typed, dpi] of accepted)
      expect(parseCustomDpi(typed), `"${typed}"`).toBe(dpi);
  });

  it("refuses everything else, rather than guessing", () => {
    for (const typed of refused)
      expect(parseCustomDpi(typed), `"${typed}"`).toBeNull();
  });

  it("the bounds are the range the copy names, and both ends are inclusive", () => {
    const { min, max } = RASTER_CUSTOM_DPI;
    expect(parseCustomDpi(String(min))).toBe(min);
    expect(parseCustomDpi(String(max))).toBe(max);
    expect(parseCustomDpi(String(min - 1))).toBeNull();
    expect(parseCustomDpi(String(max + 1))).toBeNull();
    expect(CUSTOM_DPI_PROBLEM).toBe(
      `Type a whole number from ${min} to ${max}.`,
    );
    expect(CUSTOM_DPI_FIELD_LABEL).toContain(`${min} to ${max}`);
    expect(RASTER_RESOLUTION_CHOICES).toContain(
      `Custom (${min} to ${max} DPI)`,
    );
    expect(RASTER_RESOLUTION_DPIS).toBe(`${min} to ${max}`);
    // Positive control: the presets are still named as before, and each
    // lies inside the range the pages now state as "50 to 600 DPI".
    for (const r of RASTER_RESOLUTIONS) {
      expect(RASTER_RESOLUTION_CHOICES).toContain(`${r.label} (${r.dpi} DPI)`);
      expect(r.dpi).toBeGreaterThanOrEqual(min);
      expect(r.dpi).toBeLessThanOrEqual(max);
    }
  });

  it("an accepted DPI is the scale the renderer uses (scale x 72), uncapped on a small page", () => {
    for (const [, dpi] of accepted) {
      const fit = rasterPageScale(72, 72, dpi);
      expect(fit.dpiCapped).toBe(false);
      expect(fit.dpi).toBeCloseTo(dpi, 9);
    }
  });
});

describe("presetBelowDpi — what a smaller re-render offers after Custom", () => {
  it("is the highest preset under the typed DPI", () => {
    expect(presetBelowDpi(600)?.id).toBe("print");
    expect(presetBelowDpi(300)?.id).toBe("high");
    expect(presetBelowDpi(120)?.id).toBe("screen");
  });
  it("is nothing at or below the lowest preset", () => {
    expect(presetBelowDpi(RASTER_RESOLUTIONS[0]!.dpi)).toBeUndefined();
    expect(presetBelowDpi(50)).toBeUndefined();
  });
});
