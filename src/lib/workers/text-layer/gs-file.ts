/**
 * Replacing objects inside a file Ghostscript wrote, every other byte as it
 * was.
 *
 * Such a file has one plain cross-reference table and one trailer, no
 * appended sections and no packed objects (all 1,098 recorded ones). So an
 * object can be exchanged where it stands and the table's figures moved
 * along, which keeps what a PDF/A file promises: its file ID, its metadata
 * and nothing after the end. Saving it again with a PDF library would cost
 * more and change more. A file of any other shape is refused.
 */

/** Object number → where it starts. */
export interface GsFile {
  bytes: Uint8Array;
  offsets: Map<number, number>;
  /** The same starts in order, the table's own last. */
  starts: Float64Array;
  /** Object numbers in use or free: the table's `/Size`. */
  size: number;
  xrefAt: number;
  /** Where the table's rows begin and its trailer does. */
  rowsAt: number;
  trailerAt: number;
}

const latin = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");
const view = (bytes: Uint8Array) =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const ROW = 20;
/** A trailer is a few references and an ID. */
const TAIL_BYTES = 4096;

/** Null when the file is not of the one shape this can edit. */
export function openGsFile(bytes: Uint8Array): GsFile | null {
  const tail = latin(bytes.subarray(-TAIL_BYTES));
  const end = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(tail);
  if (!end) return null;
  const xrefAt = Number(end[1]);
  const head = /^xref\r?\n0 (\d+)\r?\n/.exec(
    latin(bytes.subarray(xrefAt, xrefAt + 40)),
  );
  if (!head) return null;
  const size = Number(head[1]);
  const rowsAt = xrefAt + head[0].length;
  const trailerAt = rowsAt + size * ROW;
  if (trailerAt > bytes.length) return null;
  const trailer = latin(bytes.subarray(trailerAt));
  if (
    trailer.length > TAIL_BYTES ||
    !trailer.startsWith("trailer") ||
    !new RegExp(`/Size ${size}\\b`).test(trailer) ||
    /\/(Prev|XRefStm|Encrypt)\b/.test(trailer)
  )
    return null;
  const offsets = new Map<number, number>();
  const rows = latin(bytes.subarray(rowsAt, trailerAt));
  for (let n = 0; n < size; n += 1) {
    const row = /^(\d{10}) \d{5} ([nf])[ \r][\r\n]$/.exec(
      rows.slice(n * ROW, (n + 1) * ROW),
    );
    if (!row) return null;
    if (row[2] === "n") offsets.set(n, Number(row[1]));
  }
  const starts = Float64Array.from([...offsets.values(), xrefAt]).sort();
  return { bytes, offsets, starts, size, xrefAt, rowsAt, trailerAt };
}

/** How many of the sorted `starts` are `at` or before it. */
function countUpTo(starts: Float64Array, at: number): number {
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (starts[mid]! <= at) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Where object `n` starts and ends, `endobj` included. */
function extent(file: GsFile, n: number): [number, number] | null {
  const from = file.offsets.get(n);
  if (from === undefined) return null;
  const buffer = view(file.bytes);
  const open = `${n} 0 obj`;
  if (buffer.toString("latin1", from, from + open.length) !== open) return null;
  // The end is looked for before the next object, so that what a stream
  // holds cannot be taken for it.
  const next = file.starts[countUpTo(file.starts, from)];
  if (next === undefined) return null;
  const at = buffer.lastIndexOf("endobj", next);
  return at > from ? [from, at + "endobj".length] : null;
}

export interface Changes {
  /** Streams, by object number, that become these bytes, deflated. */
  streams: ReadonlyMap<number, Uint8Array>;
  /** Fonts, by object number, that get a new `/ToUnicode` of these bytes. */
  tables: ReadonlyMap<number, Uint8Array>;
}

const streamObject = (n: number, deflated: Uint8Array) =>
  Buffer.concat([
    Buffer.from(
      `${n} 0 obj\n<</Filter/FlateDecode/Length ${deflated.length}>>stream\n`,
      "latin1",
    ),
    deflated,
    Buffer.from("\nendstream\nendobj", "latin1"),
  ]);

/** The file with those changes, or null when one cannot be made for certain. */
export function changeGsFile(
  file: GsFile,
  changes: Changes,
): Uint8Array | null {
  const edits: { from: number; to: number; put: Buffer }[] = [];
  for (const [n, deflated] of changes.streams) {
    const at = extent(file, n);
    if (!at) return null;
    edits.push({ from: at[0], to: at[1], put: streamObject(n, deflated) });
  }
  const added: Buffer[] = [];
  for (const [font, deflated] of changes.tables) {
    const at = extent(file, font);
    if (!at) return null;
    const n = file.size + added.length;
    const text = latin(file.bytes.subarray(at[0], at[1]));
    const open = /^\d+ 0 obj\s*<</.exec(text)?.[0];
    if (!open || text.includes("/ToUnicode")) return null;
    const from = at[0] + open.length;
    edits.push({
      from,
      to: from,
      put: Buffer.from(`/ToUnicode ${n} 0 R`, "latin1"),
    });
    added.push(streamObject(n, deflated));
  }
  edits.sort((a, b) => a.from - b.from);
  for (let i = 1; i < edits.length; i += 1)
    if (edits[i]!.from < edits[i - 1]!.to) return null;

  const parts: Uint8Array[] = [];
  /** After the edit at `from`, everything is `by` further along. */
  const moved: number[] = [];
  const movedBy: number[] = [0];
  let at = 0;
  let by = 0;
  for (const { from, to, put } of edits) {
    parts.push(file.bytes.subarray(at, from), put);
    by += put.length - (to - from);
    moved.push(from);
    movedBy.push(by);
    at = to;
  }
  parts.push(file.bytes.subarray(at, file.xrefAt));
  const edited = Float64Array.from(moved);
  // An object that was itself exchanged still starts where it did.
  const shift = (offset: number) =>
    offset + movedBy[countUpTo(edited, offset - 1)]!;
  const row = (offset: number) =>
    `${String(offset).padStart(10, "0")} 00000 n \n`;

  let rows = latin(file.bytes.subarray(file.rowsAt, file.trailerAt));
  const lines: string[] = [];
  for (let n = 0; n < file.size; n += 1) {
    const offset = file.offsets.get(n);
    lines.push(
      offset === undefined
        ? rows.slice(n * ROW, (n + 1) * ROW)
        : row(shift(offset)),
    );
  }
  let end = file.xrefAt + by;
  for (const object of added) {
    lines.push(row(end));
    parts.push(object, Buffer.from("\n", "latin1"));
    end += object.length + 1;
  }
  rows = lines.join("");
  const size = file.size + added.length;
  const trailer = latin(file.bytes.subarray(file.trailerAt))
    .replace(`/Size ${file.size}`, `/Size ${size}`)
    .replace(/startxref\s+\d+/, `startxref\n${end}`);
  parts.push(Buffer.from(`xref\n0 ${size}\n${rows}${trailer}`, "latin1"));
  return new Uint8Array(Buffer.concat(parts));
}
