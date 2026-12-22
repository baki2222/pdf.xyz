/**
 * A small PNG reader for tests, written apart from the encoder it checks:
 * the chunks a downloaded PNG holds, as pixel values. Filter type 0 only,
 * which is what `encodePng` writes; any other filter throws.
 */
import { inflateSync } from "node:zlib";

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

export interface ReadPng {
  width: number;
  height: number;
  bitDepth: number;
  channels: number;
  /** The pixel's samples, each at the file's own depth. */
  at(x: number, y: number): number[];
}

export function readPng(bytes: Uint8Array): ReadPng {
  const b = Buffer.from(bytes);
  if (b.toString("latin1", 1, 4) !== "PNG") throw new Error("not a PNG");
  const width = b.readUInt32BE(16);
  const height = b.readUInt32BE(20);
  const bitDepth = b[24]!;
  const channels = CHANNELS[b[25]!];
  if (!channels) throw new Error(`PNG colour type ${b[25]}`);
  const idat: Buffer[] = [];
  for (let at = 8; at < b.length;) {
    const length = b.readUInt32BE(at);
    if (b.toString("latin1", at + 4, at + 8) === "IDAT")
      idat.push(b.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const rows = inflateSync(Buffer.concat(idat));
  const stride = 1 + Math.ceil((width * channels * bitDepth) / 8);
  if (rows.length !== stride * height)
    throw new Error(`PNG holds ${rows.length} bytes, not ${stride * height}`);
  for (let y = 0; y < height; y++)
    if (rows[y * stride] !== 0) throw new Error("PNG row filter");
  return {
    width,
    height,
    bitDepth,
    channels,
    at: (x, y) =>
      Array.from({ length: channels }, (_, c) => {
        const i = x * channels + c;
        const row = y * stride + 1;
        if (bitDepth === 16) return rows.readUInt16BE(row + i * 2);
        if (bitDepth === 8) return rows[row + i]!;
        return (rows[row + (i >> 3)]! >> (7 - (i & 7))) & 1;
      }),
  };
}
