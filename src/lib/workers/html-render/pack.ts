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
import { promisify } from "node:util";
import { deflate } from "node:zlib";
import { xrefEntryLimit } from "@/lib/pdf/xref-prescan";
import { rethrowIfAttemptAbort, throwIfAttemptAborted } from "../attempt-abort";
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
const WORDS = new Set(["true", "false", "null"]);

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
      else {
        const word = pdf.toString("latin1", from, at);
        // Chromium writes any other byte of a name as #xx, and every
        // object's generation is 0.
        if (c === SLASH) need(/^[!-~]+$/.test(word));
        else need(word === "R" ? has(pdf, from - 3, " 0 ") : WORDS.has(word));
      }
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

/** Off the worker's one thread, which has a heartbeat to send meanwhile. */
const deflated = promisify(deflate);

const flate = async (bytes: Buffer, entries: string) => {
  const packed = await deflated(bytes);
  return Buffer.concat([
    Buffer.from(
      `<<${entries}/Filter/FlateDecode/Length ${packed.length}>>stream\n`,
    ),
    packed,
    Buffer.from("\nendstream\nendobj\n"),
  ]);
};

/** The value of object `n`, from here to there in the file. */
interface Value {
  n: number;
  from: number;
  to: number;
}

/**
 * Every object, in the order they stand in. A stream goes to `stream` with
 * all its bytes; the values of the others come back.
 */
function* readObjects(
  pdf: Buffer,
  start: number,
  end: number,
  offsets: readonly number[],
  stream: (n: number, bytes: Buffer) => void,
): Generator<void, Value[]> {
  const values: Value[] = [];
  let at = start;
  let count = 0;
  while (at < end) {
    count += 1;
    if (count % 100 === 0) yield;
    const title = /^([1-9]\d{0,7}) 0 obj\n/.exec(
      pdf.toString("latin1", at, at + 20),
    );
    need(title);
    const n = Number(title[1]);
    // Each begins where the one before ended and where the table says, so
    // nothing is left out and nothing is twice.
    need(offsets[n] === at);
    const from = at + title[0].length;
    const to = endOfValue(pdf, from);
    if (has(pdf, to, "\nendobj\n")) {
      at = to + "\nendobj\n".length;
      values.push({ n, from, to });
    } else {
      need(has(pdf, to, " stream\n"));
      const lengths = [
        ...pdf
          .toString("latin1", from, to)
          .matchAll(/\/Length (\d+)(?=[/>\n])/g),
      ];
      need(lengths.length === 1);
      const last = to + " stream\n".length + Number(lengths[0]![1]);
      need(has(pdf, last, "\nendstream\nendobj\n"));
      stream(n, pdf.subarray(at, (at = last + "\nendstream\nendobj\n".length)));
    }
  }
  need(at === end && count === offsets.length - 1);
  return values;
}

/** A row of the new list: its kind, then what 7.5.8.3 gives that kind. */
const [KIND, A, B] = [1, 4, 2];
const ROW = KIND + A + B;

/** Each row as its difference from the one above, which packs far better. */
function* differences(list: Buffer): Generator<void, Buffer> {
  const rows = list.length / ROW;
  const out = Buffer.alloc(rows * (1 + ROW));
  for (let i = 0; i < rows; i += 1) {
    const into = i * (1 + ROW);
    const from = i * ROW;
    out[into] = 2; // PNG's "Up".
    for (let k = 0; k < ROW; k += 1)
      out[into + 1 + k] =
        list[from + k]! - (i === 0 ? 0 : list[from - ROW + k]!);
    if (i % 5000 === 0) yield;
  }
  return out;
}

function* joined(pieces: readonly Buffer[], size: number) {
  const out = new Uint8Array(size);
  let at = 0;
  for (const piece of pieces) {
    out.set(piece, at);
    at += piece.length;
    yield;
  }
  return out;
}

async function pack(pdf: Buffer, signal?: AbortSignal) {
  const {
    offsets,
    at: tableAt,
    trailer,
  } = await inTurns(readTable(pdf), signal);
  const head = /^%PDF-1\.([0-7])\n%[^\n]{0,80}\n/.exec(
    pdf.toString("latin1", 0, 100),
  );
  need(head);

  const out: Buffer[] = [];
  let size = 0;
  const put = (piece: Buffer) => {
    out.push(piece);
    size += piece.length;
  };
  // 1.5 is the first version that has these streams.
  const version = Math.max(5, Number(head[1]));
  put(Buffer.from(`%PDF-1.${version}${head[0].slice(8)}`, "latin1"));

  // Room for every object, the streams that will hold them, and the list.
  const list = Buffer.alloc(
    (offsets.length + Math.ceil(offsets.length / OBJECTS_PER_STREAM) + 1) * ROW,
  );
  const place = (n: number, kind: 0 | 1 | 2, a: number, b: number) => {
    list.writeUInt8(kind, n * ROW);
    list.writeUInt32BE(a, n * ROW + KIND);
    list.writeUInt16BE(b, n * ROW + KIND + A);
  };
  place(0, 0, 0, 65535);
  let next = offsets.length;

  const values = await inTurns(
    readObjects(pdf, head[0].length, tableAt, offsets, (n, bytes) => {
      place(n, 1, size, 0);
      put(bytes);
    }),
    signal,
  );
  for (let i = 0; i < values.length; i += OBJECTS_PER_STREAM) {
    throwIfAttemptAborted(signal);
    const group = values.slice(i, i + OBJECTS_PER_STREAM);
    const stream = next++;
    let into = 0;
    const index = group.map(({ n, from, to }, turn) => {
      place(n, 2, stream, turn);
      const entry = `${n} ${into}`;
      into += to - from + 1;
      return entry;
    });
    const numbers = Buffer.from(`${index.join(" ")}\n`);
    const text = group.flatMap(({ from, to }) => [
      pdf.subarray(from, to),
      Buffer.from("\n"),
    ]);
    const body = await flate(
      Buffer.concat([numbers, ...text]),
      `/Type/ObjStm/N ${group.length}/First ${numbers.length}`,
    );
    place(stream, 1, size, 0);
    put(Buffer.from(`${stream} 0 obj\n`));
    put(body);
  }

  const self = next++;
  const listAt = size;
  place(self, 1, listAt, 0);
  const rows = await inTurns(differences(list.subarray(0, next * ROW)), signal);
  put(Buffer.from(`${self} 0 obj\n`));
  put(
    await flate(
      rows,
      `/Type/XRef/Size ${next}/W[${KIND} ${A} ${B}]${trailer}/DecodeParms<</Predictor 12/Columns ${ROW}>>`,
    ),
  );
  put(Buffer.from(`startxref\n${listAt}\n%%EOF\n`));
  // Nothing gained; or so many objects in so few bytes that our own tools
  // would take the file for one made to fill a browser, and refuse it.
  if (size >= pdf.length || next > xrefEntryLimit(size)) return null;
  return inTurns(joined(out, size), signal);
}

/**
 * `pdf` packed, or `pdf` itself. In turns, so the worker's other work goes on;
 * rejects only when `signal` has aborted. `onUnknownShape` is told when the
 * file is not as Chromium wrote them until now: every PDF is then as large
 * as it was before this, and nobody would see why.
 */
export async function packPrintedPdf(
  pdf: Uint8Array,
  signal?: AbortSignal,
  onUnknownShape?: () => void,
): Promise<Uint8Array> {
  try {
    const packed = await pack(
      Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength),
      signal,
    );
    return packed ?? pdf;
  } catch (error) {
    rethrowIfAttemptAbort(error);
    onUnknownShape?.();
    return pdf;
  }
}
