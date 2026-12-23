import { encodeGrayJpeg } from "@/lib/pdf/gray-jpeg";
import { exifApp1, spliceAfterSoi } from "./jpeg-fixtures";
import type { Scene } from "./scan-scene";

/**
 * A scene as a phone saves a portrait photo: its pixels lying on their side,
 * and an EXIF Orientation 6 tag that says to turn them a quarter clockwise.
 */
export function sceneJpegExif6({ width, height, rgba }: Scene): Buffer {
  const stored = new Uint8Array(width * height);
  // Shown (x, y) is stored at column y, row width - 1 - x.
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1)
      stored[(width - 1 - x) * height + y] = rgba[(y * width + x) * 4]!;
  return Buffer.from(
    spliceAfterSoi(encodeGrayJpeg(stored, height, width, 0.92), exifApp1(6)),
  );
}
