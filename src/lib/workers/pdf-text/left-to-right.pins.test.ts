// @native-canvas
/**
 * PDF to Word reads Arabic, Hebrew, Persian and Urdu pages in their own order
 * since 2026-12-27. Every page without a letter of those must come out byte for
 * byte as the day before: its paragraphs, their boxes and the Word file.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { leftToRightDigests } from "@/tests/left-to-right-pins";

const pins = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL("../../../tests/left-to-right-pins.json", import.meta.url),
    ),
    "utf8",
  ),
) as Record<string, string>;

describe("pages without a right-to-left letter", () => {
  it("come out as they did before there was a rule for the others", async () => {
    expect(await leftToRightDigests()).toEqual(pins);
  });

  it("HEALTH: the recordings are all there, of every kind", () => {
    const names = Object.keys(pins);
    expect(names.length).toBeGreaterThanOrEqual(80);
    for (const kind of [
      "reading-order-pages.live",
      "reading-order-pages.standIn",
      "wide-spacing-pages",
      "poppler-samples.",
      "poppler-samples-image.",
      "ocr-layer-samples.",
      "fixtures/bank-statement-image-bbox.",
    ])
      expect(names.some((n) => n.startsWith(kind))).toBe(true);
    // The digest sees the page: a few recordings hold the same words at the
    // same places, the others all differ.
    expect(new Set(Object.values(pins)).size).toBeGreaterThanOrEqual(90);
  });
});
