/**
 * Is a legacy .doc locked with an open password (audit wave 2 word-to-pdf#8)?
 *
 * A .doc is an OLE compound file, a small file system whose `WordDocument`
 * stream starts with Word's header (the FIB). Bit 8 of the flags at offset 10
 * of that header is `fEncrypted` ([MS-DOC] 2.5.2, FibBase), set for every
 * kind of open password. LibreOffice, headless and with no password, answers
 * such a file with exit 0 and no PDF (`src/tests/doc-locked-fixtures/`), so
 * without this check the user read only "could not be converted".
 *
 * The stream is found through the compound file's own directory ([MS-CFB]),
 * never at a fixed offset: Word writes it at byte 512, LibreOffice puts a
 * short one in the mini stream further in, and an embedded Word object has a
 * `WordDocument` of its own, which is why only the ROOT storage's is read.
 *
 * Every read is bounds-checked and every chain is bounded by the file's own
 * size. `false` is "not known to be locked", never "readable": LibreOffice
 * then decides, as it did before this check.
 */

const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;
/** Sector ids from here up are markers (free, end of chain, …), not sectors. */
const FIRST_SPECIAL_SECTOR = 0xfffffffa;
/** The header lists this many FAT sectors itself; the rest are chained. */
const HEADER_FAT_SECTORS = 109;
const NO_ENTRY = 0xffffffff;
const ENTRY_BYTES = 128;
const MINI_SECTOR_BYTES = 64;
/** The FIB's magic: Word 97 and later, and Word 6 and 95. */
const FIB_MAGICS: readonly number[] = [0xa5ec, 0xa5dc];
const F_ENCRYPTED = 0x0100;

export function isEncryptedDoc(bytes: Uint8Array): boolean {
  if (bytes.length < 512 || !CFB_MAGIC.every((b, i) => bytes[i] === b))
    return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Out of the file reads as a marker, so a chain that leaves it ends there.
  const u32 = (at: number) =>
    at >= 0 && at + 4 <= bytes.length ? view.getUint32(at, true) : NO_ENTRY;
  const u16 = (at: number) =>
    at >= 0 && at + 2 <= bytes.length ? view.getUint16(at, true) : 0;

  const shift = u16(30);
  if (shift !== 9 && shift !== 12) return false;
  const size = 1 << shift;
  const sectors = Math.ceil(bytes.length / size);
  const offsetOf = (id: number) => (id + 1) * size;
  const real = (id: number) => id < FIRST_SPECIAL_SECTOR && id < sectors;

  const idsPerSector = size / 4;
  const fatSector = (n: number): number => {
    if (n < HEADER_FAT_SECTORS) return u32(76 + n * 4);
    let rest = n - HEADER_FAT_SECTORS;
    let at = u32(68);
    for (let hops = 0; real(at) && hops < sectors; hops += 1) {
      if (rest < idsPerSector - 1) return u32(offsetOf(at) + rest * 4);
      rest -= idsPerSector - 1;
      at = u32(offsetOf(at) + size - 4);
    }
    return NO_ENTRY;
  };
  const next = (id: number): number => {
    const fat = fatSector(Math.floor(id / idsPerSector));
    return real(fat) ? u32(offsetOf(fat) + (id % idsPerSector) * 4) : NO_ENTRY;
  };

  // The directory: where each 128-byte entry sits, by its id.
  const entries: number[] = [];
  let sector = u32(48);
  for (let hops = 0; real(sector) && hops < sectors; hops += 1) {
    for (let at = 0; at < size; at += ENTRY_BYTES)
      entries.push(offsetOf(sector) + at);
    sector = next(sector);
  }
  const root = entries[0];
  if (root === undefined) return false;

  // The root storage's children are a binary tree linked by entry id.
  const isWordDocument = (at: number) => {
    const name = "WordDocument";
    return (
      bytes[at + 66] === 2 &&
      u16(at + 64) === (name.length + 1) * 2 &&
      [...name].every((c, i) => u16(at + i * 2) === c.charCodeAt(0))
    );
  };
  const seen = new Set<number>();
  const queue = [u32(root + 76)];
  while (queue.length > 0) {
    const id = queue.pop()!;
    const at = entries[id];
    if (at === undefined || seen.has(id)) continue;
    seen.add(id);
    if (!isWordDocument(at)) {
      queue.push(u32(at + 68), u32(at + 72));
      continue;
    }
    const start = u32(at + 116);
    let fib: number;
    if (u32(at + 120) >= u32(56)) {
      if (!real(start)) return false;
      fib = offsetOf(start);
    } else {
      // A short stream lives in the mini stream, itself a chain of sectors.
      const inMini = start * MINI_SECTOR_BYTES;
      let holder = u32(root + 116);
      let skip = Math.floor(inMini / size);
      if (skip > sectors) return false;
      for (; skip > 0 && real(holder); skip -= 1) holder = next(holder);
      if (!real(holder)) return false;
      fib = offsetOf(holder) + (inMini % size);
    }
    return FIB_MAGICS.includes(u16(fib)) && (u16(fib + 10) & F_ENCRYPTED) !== 0;
  }
  return false;
}
