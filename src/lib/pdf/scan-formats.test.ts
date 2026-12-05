import { describe, expect, it } from "vitest";
import {
  SCAN_ACCEPT,
  SCAN_FORMAT_LIST,
  isScanPhotoFile,
  sniffScanPhoto,
} from "./scan-formats";

/**
 * Scan to PDF's photo gate (audit scan-to-pdf#3): every format the browser
 * decodes for it — JPG and PNG, and since 2026-11-29 WebP, GIF and BMP — by
 * name, by the picker's `accept`, and by the bytes. TIFF is left out: the
 * scan path decodes with `createImageBitmap`, which only Safari can do for
 * TIFF. HEIC and anything not an image stay refused.
 */
const bytes = (...parts: (string | number[])[]) =>
  Uint8Array.from(
    parts.flatMap((p) =>
      typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p,
    ),
  );

const HEADS = {
  png: bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  jpg: bytes([0xff, 0xd8, 0xff, 0xe0]),
  webp: bytes("RIFF", [1, 2, 3, 4], "WEBPVP8 "),
  gif: bytes("GIF89a", [1, 0, 1, 0]),
  bmp: bytes("BM", [0x46, 0, 0, 0, 0, 0, 0, 0, 0x36, 0]),
  tiff: bytes([0x49, 0x49, 0x2a, 0x00]),
  heic: bytes([0, 0, 0, 0x18], "ftypheic"),
  text: bytes("Hello, world"),
};

describe("Scan to PDF takes WebP, GIF and BMP photos", () => {
  it.each(["jpg", "png", "webp", "gif", "bmp"] as const)(
    "takes %s by its bytes",
    (format) => {
      expect(sniffScanPhoto(HEADS[format])).toBe(format);
    },
  );

  it.each(["tiff", "heic", "text"] as const)(
    "refuses %s by its bytes",
    (format) => {
      expect(sniffScanPhoto(HEADS[format])).toBeNull();
    },
  );

  it.each([
    ["photo.webp", ""],
    ["photo.gif", ""],
    ["photo.BMP", ""],
    ["photo", "image/webp"],
    ["photo.jpeg", ""],
    ["photo.png", "image/png"],
  ])("takes %s (%s) by its name or type", (name, type) => {
    expect(isScanPhotoFile({ name, type })).toBe(true);
  });

  it.each([
    ["scan.tif", "image/tiff"],
    ["IMG_1.heic", "image/heic"],
    ["notes.txt", "text/plain"],
  ])("refuses %s (%s) by its name or type", (name, type) => {
    expect(isScanPhotoFile({ name, type })).toBe(false);
  });

  it("offers in the picker exactly what the gate takes", () => {
    const accept = SCAN_ACCEPT.split(",");
    for (const entry of [
      "image/jpeg",
      "image/png",
      "image/webp",
      "image/gif",
      "image/bmp",
      ".webp",
      ".gif",
      ".bmp",
    ])
      expect(accept).toContain(entry);
    expect(accept.filter((e) => /tif|hei|\*/i.test(e))).toEqual([]);
    // Every entry the picker offers passes the name gate (corpus both ways).
    for (const entry of accept)
      expect(
        isScanPhotoFile(
          entry.startsWith(".")
            ? { name: `x${entry}`, type: "" }
            : { name: "x", type: entry },
        ),
      ).toBe(true);
  });

  it("names the formats as the copy says them", () => {
    expect(SCAN_FORMAT_LIST).toBe("JPG, PNG, WebP, GIF or BMP");
  });
});
