/**
 * A PDF Chromium printed, made small without losing anything.
 *
 * WHY (measured 2026-12-28): Chromium writes the tags a screen reader uses as
 * plain text, one object for each table cell and more, so a report of 1 MB came
 * back as a PDF of 13 MB, nearly all of it tags. PDF 1.5 lets objects that
 * are not streams stand together in compressed ones (ISO 32000-1, 7.5.7), with
 * the list of objects in a stream too (7.5.8). This writes the same objects
 * under the same numbers that way: their text and every stream are copied byte
 * for byte, and nothing is read for its meaning.
 *
 * NEVER A WORSE FILE. It knows the one shape Chromium writes. At anything
 * else, or when the result is not smaller, the bytes come back as they were.
 */
import { deflateSync } from "node:zlib";
import { inTurns } from "../breathe";

/**
 * Objects in one compressed stream. A reader unpacks a whole stream for the
 * first object it wants of it, and larger ones save little: the 78,000 objects
 * of that report took 1.37 MB by the 100, 1.31 by the 200, 1.28 by the 1,000.
 */
const OBJECTS_PER_STREAM = 200;

/** Not the shape Chromium writes. Never leaves this module. */
class NotOurs extends Error {}

function need(condition: unknown): asserts condition {
  if (!condition) throw new NotOurs();
}

const code = (c: string) => c.charCodeAt(0);
const [LF, CR, SPACE] = [10, 13, 32];
const [OPEN, CLOSE, ESCAPE] = [code("("), code(")"), code("\\")];
const [LESS, MORE, SLASH] = [code("<"), code(">"), code("/")];
const [SQUARE, UNSQUARE] = [code("["), code("]")];
const [DOT, DASH] = [code("."), code("-")];

const isSpace = (c: number | undefined) =>
  c === SPACE || c === LF || c === CR || c === 9 || c === 12 || c === 0;
const DELIMITERS = new Set([..."()<>[]{}/%"].map(code));
const isNumeric = (c: number | undefined) =>
  c !== undefined && ((c >= 48 && c <= 57) || c === DOT || c === DASH);
const WORDS = new Set(["true", "false", "null", "R"]);

/** Is `word` at `at`? */
const has = (pdf: Buffer, at: number, word: string) =>
  pdf.toString("latin1", at, at + word.length) === word;

/**
 * Where the one value at `at` stops: a number, a name, a string, or a list or
 * dictionary with everything in it.
 */
function endOfValue(pdf: Buffer, at: number): number {
  /** What closes each bracket still open. */
  const open: number[] = [];
  do {
    while (isSpace(pdf[at])) at += 1;
    need(at < pdf.length);
    const c = pdf[at]!;
    if (c === LESS && pdf[at + 1] === LESS) {
      open.push(MORE);
      at += 2;
    } else if (c === MORE) {
      need(pdf[at + 1] === MORE && open.pop() === MORE);
      at += 2;
    } else if (c === SQUARE) {
      open.push(UNSQUARE);
      at += 1;
    } else if (c === UNSQUARE) {
      need(open.pop() === UNSQUARE);
      at += 1;
    } else if (c === LESS) {
      at = pdf.indexOf(MORE, at) + 1;
      need(at > 0);
    } else if (c === OPEN) {
      let depth = 0;
      do {
        need(at < pdf.length);
        if (pdf[at] === ESCAPE) at += 1;
        else if (pdf[at] === OPEN) depth += 1;
        else if (pdf[at] === CLOSE) depth -= 1;
        at += 1;
      } while (depth > 0);
    } else {
      const from = at;
      const number = isNumeric(c);
      do {
        at += 1;
        need(at < pdf.length);
      } while (
        number
          ? isNumeric(pdf[at])
          : !isSpace(pdf[at]) && !DELIMITERS.has(pdf[at]!)
      );
      if (number) need(isSpace(pdf[at]) || DELIMITERS.has(pdf[at]!));
      else if (c !== SLASH) need(WORDS.has(pdf.toString("latin1", from, at)));
    }
  } while (open.length > 0);
  return at;
}

/** The one classic table at the end of the file, and its trailer. */
function* readTable(pdf: Buffer): Generator<
  void,
  {
    /** Where each object begins, by its number; the free first one is 0. */
    offsets: number[];
    /** Where the table begins, and so the last object ends. */
    at: number;
    /** The trailer's entries but /Size, as they are written. */
    trailer: string;
  }
> {
  const last = /\nstartxref\n(\d{1,10})\n%%EOF\s*$/.exec(
    pdf.toString("latin1", Math.max(0, pdf.length - 64)),
  );
  need(last);
  const at = Number(last[1]);
  const head = /^xref\n0 (\d{1,8})\n0{10} 65535 f[ \r]\n/.exec(
    pdf.toString("latin1", at, at + 40),
  );
  need(head);
  const count = Number(head[1]);
  const first = at + head[0].length;
  const end = first + 20 * (count - 1);
  // 1,000: the trailer and what follows it. Checked before `count` is used.
  need(count > 1 && end < pdf.length && end > pdf.length - 1000);
  const offsets = [0];
  for (let i = first; i < end; i += 20) {
    const entry = pdf.toString("latin1", i, i + 20);
    need(/^\d{10} 00000 n[ \r]\n$/.test(entry));
    offsets.push(Number(entry.slice(0, 10)));
    if (offsets.length % 5000 === 0) yield;
  }
  // Any other entry means a file that is encrypted, was added to, or is new to us.
  const trailer =
    /^trailer\n<<\/Size (\d+)\n(\/Root \d+ 0 R(?:\n\/Info \d+ 0 R)?)>>\nstartxref\n\d+\n%%EOF\s*$/.exec(
      pdf.toString("latin1", end),
    );
  need(trailer && Number(trailer[1]) === count);
  return { offsets, at, trailer: trailer[2]! };
}

const flate = (bytes: Buffer, entries: string) => {
  const packed = deflateSync(bytes);
  return Buffer.concat([
    Buffer.from(
      `<<${entries}/Filter/FlateDecode/Length ${packed.length}>>stream\n`,
    ),
    packed,
    Buffer.from("\nendstream\nendobj\n"),
  ]);
};

/** A row of the new list: its kind, then what 7.5.8.3 gives that kind. */
type Entry = readonly [kind: 0 | 1 | 2, a: number, b: number];
const [KIND, A, B] = [1, 4, 2];
const ROW = KIND + A + B;

function* pack(pdf: Buffer): Generator<void, Buffer> {
  const { offsets, at: tableAt, trailer } = yield* readTable(pdf);
  const byPlace = offsets.map((_, n) => n).slice(1);
  byPlace.sort((a, b) => offsets[a]! - offsets[b]!);
  const start = offsets[byPlace[0]!]!;
  const head = pdf.toString("latin1", 0, Math.min(start, 100));
  need(start === head.length && /^%PDF-1\.[0-7]\n%[^\n]*\n$/.test(head));

  const out: Buffer[] = [];
  let size = 0;
  const put = (piece: Buffer) => {
    out.push(piece);
    size += piece.length;
  };
  // 1.5 is the first version that has these streams.
  const version = Math.max(5, Number(head[7]));
  put(Buffer.from(`%PDF-1.${version}${head.slice(8)}`, "latin1"));

  const rows: Entry[] = offsets.map(() => [0, 0, 65535]);
  const add = (entry: Entry) => rows.push(entry) - 1;
  let group: { n: number; from: number; to: number }[] = [];
  const closeGroup = () => {
    const stream = add([1, size, 0]);
    let into = 0;
    const list = group.map(({ n, from, to }, i) => {
      rows[n] = [2, stream, i];
      const place = `${n} ${into}`;
      into += to - from + 1;
      return place;
    });
    const index = Buffer.from(`${list.join(" ")}\n`);
    const text = group.flatMap(({ from, to }) => [
      pdf.subarray(from, to),
      Buffer.from("\n"),
    ]);
    put(Buffer.from(`${stream} 0 obj\n`));
    put(
      flate(
        Buffer.concat([index, ...text]),
        `/Type/ObjStm/N ${group.length}/First ${index.length}`,
      ),
    );
    group = [];
  };

  let at = start;
  for (const n of byPlace) {
    // Where the last one ended, so nothing is left out and nothing is twice.
    need(offsets[n] === at);
    const title = `${n} 0 obj\n`;
    need(has(pdf, at, title));
    const from = at + title.length;
    const to = endOfValue(pdf, from);
    if (has(pdf, to, "\nendobj\n")) {
      at = to + "\nendobj\n".length;
      group.push({ n, from, to });
      if (group.length === OBJECTS_PER_STREAM) {
        closeGroup();
        yield;
      }
    } else {
      need(has(pdf, to, " stream\n"));
      const lengths = [
        ...pdf
          .toString("latin1", from, to)
          .matchAll(/\/Length (\d+)(?=[/>\n])/g),
      ];
      need(lengths.length === 1);
      const end = to + " stream\n".length + Number(lengths[0]![1]);
      need(has(pdf, end, "\nendstream\nendobj\n"));
      rows[n] = [1, size, 0];
      put(pdf.subarray(at, (at = end + "\nendstream\nendobj\n".length)));
    }
  }
  need(at === tableAt);
  if (group.length > 0) closeGroup();

  const self = add([1, size, 0]);
  // Each row as its difference from the one above, which packs far better.
  const list = Buffer.alloc(rows.length * (1 + ROW));
  const above = Buffer.alloc(ROW);
  const row = Buffer.alloc(ROW);
  rows.forEach(([kind, a, b], i) => {
    row.writeUInt8(kind, 0);
    row.writeUInt32BE(a, KIND);
    row.writeUInt16BE(b, KIND + A);
    const into = i * (1 + ROW);
    list[into] = 2; // PNG's "Up".
    for (let k = 0; k < ROW; k += 1)
      list[into + 1 + k] = (row[k]! - above[k]!) & 255;
    row.copy(above);
  });
  const listAt = size;
  put(Buffer.from(`${self} 0 obj\n`));
  put(
    flate(
      list,
      `/Type/XRef/Size ${rows.length}/W[${KIND} ${A} ${B}]${trailer}/DecodeParms<</Predictor 12/Columns ${ROW}>>`,
    ),
  );
  put(Buffer.from(`startxref\n${listAt}\n%%EOF\n`));
  need(size < pdf.length);
  yield;
  return Buffer.concat(out);
}

function* packOrKeep(pdf: Uint8Array): Generator<void, Uint8Array> {
  try {
    const { buffer, byteOffset, byteLength } = yield* pack(
      Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength),
    );
    return new Uint8Array(buffer, byteOffset, byteLength);
  } catch {
    return pdf;
  }
}

/**
 * `pdf` packed, or `pdf` itself. In turns, so the worker's other work goes on;
 * rejects only when `signal` has aborted.
 */
export function packPrintedPdf(
  pdf: Uint8Array,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  return inTurns(packOrKeep(pdf), signal);
}
