// @native-canvas
/**
 * Extract Tables and PDF to Excel read Arabic, Hebrew, Persian and Urdu pages
 * in their own order since 2026-12-27. Every page without a letter of those
 * must come out byte for byte as the day before, and be read once, as before.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  layoutRecordings,
  leftToRightTableDigests,
  recordedSheets,
} from "@/tests/left-to-right-table-pins";

const pins = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL("../../../tests/left-to-right-table-pins.json", import.meta.url),
    ),
    "utf8",
  ),
) as Record<string, string>;

describe("tables and sheets of pages without a right-to-left letter", () => {
  it("come out as they did before there was a rule for the others", async () => {
    expect(await leftToRightTableDigests()).toEqual(pins);
  });

  it("HEALTH: the pins hold real tables and sheets, of each kind", () => {
    const made = (start: string) =>
      Object.entries(pins).filter(
        ([name, pin]) => name.startsWith(start) && /^[0-9a-f]{16}$/.test(pin),
      ).length;
    expect(made("tables each ")).toBeGreaterThanOrEqual(30);
    expect(made("tables combine ")).toBeGreaterThanOrEqual(30);
    expect(made("tables statement ")).toBeGreaterThanOrEqual(5);
    expect(made("excel ")).toBeGreaterThanOrEqual(15);
  });

  it("PDF to Excel asks poppler once for them", async () => {
    const recordings = await layoutRecordings();
    expect(recordings.length).toBeGreaterThanOrEqual(15);
    for (const [name, layout] of recordings)
      expect((await recordedSheets({ layout })).asked, name).toEqual([
        "layout",
      ]);
  });
});
