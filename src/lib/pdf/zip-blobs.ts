/**
 * A ZIP of finished Blobs, stored as they are, that never holds more than one
 * of them in memory: each is read once for its checksum and let go, and the
 * archive is a Blob that points at the originals. `buildZip` (`./zip-archive`)
 * reads every entry before it writes the first, which for a long PDF's TIFFs
 * is the whole document twice over.
 *
 * TIFF pages are already compressed, so nothing is lost by storing them.
 * Classic ZIP: entries, sizes and offsets under 4 GB and 65,535 files, which
 * PDF to TIFF's own limits stay far below; past them it throws.
 */
import type { ZipEntry } from "./types";

const CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++)
    crc = CRC[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Bundle the files, in order. Two of one name throw: PDF to TIFF names each
 * by its page, and an archive that held both would lose one on extraction.
 */
export async function zipBlobs(
  files: readonly ZipEntry[],
  when = new Date(),
): Promise<Blob> {
  if (new Set(files.map((f) => f.name)).size !== files.length)
    throw new TypeError("zipBlobs: two files share a name");
  const time =
    (when.getHours() << 11) |
    (when.getMinutes() << 5) |
    (when.getSeconds() >> 1);
  const date =
    (Math.max(0, when.getFullYear() - 1980) << 9) |
    ((when.getMonth() + 1) << 5) |
    when.getDate();
  const parts: BlobPart[] = [];
  const central: BlobPart[] = [];
  let at = 0;
  let centralBytes = 0;
  for (const [i, file] of files.entries()) {
    const body =
      "blob" in file ? file.blob : new Blob([file.bytes as BlobPart]);
    const crc = crc32(new Uint8Array(await body.arrayBuffer()));
    const name = new TextEncoder().encode(file.name);
    // The fields a local header and its central twin share: version 2.0,
    // names in UTF-8, stored, time and date, checksum, sizes, name length.
    const shared = (view: DataView, from: number) => {
      view.setUint16(from, 20, true);
      view.setUint16(from + 2, 0x0800, true);
      view.setUint16(from + 6, time, true);
      view.setUint16(from + 8, date, true);
      view.setUint32(from + 10, crc, true);
      view.setUint32(from + 14, body.size, true);
      view.setUint32(from + 18, body.size, true);
      view.setUint16(from + 22, name.length, true);
    };
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    shared(local, 4);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    shared(entry, 6);
    entry.setUint32(42, at, true);
    parts.push(local.buffer as ArrayBuffer, name, body);
    central.push(entry.buffer as ArrayBuffer, name);
    at += 30 + name.length + body.size;
    centralBytes += 46 + name.length;
    if (at > 0xffffffff || i > 0xfffe)
      throw new RangeError("zipBlobs: too large for a ZIP");
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralBytes, true);
  end.setUint32(16, at, true);
  return new Blob([...parts, ...central, end.buffer as ArrayBuffer], {
    type: "application/zip",
  });
}
