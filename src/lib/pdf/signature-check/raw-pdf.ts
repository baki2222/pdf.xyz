import { isIntegrityCode } from "../digital-signatures";
import {
  StandardSecurityHandler,
  type CryptMethod,
  type EncryptParams,
} from "../security/standard-handler";
import { findMarks, LimitError, Pace, type Marks } from "./marks";
import {
  Lexer,
  NONE,
  PdfSyntaxError,
  dictOf,
  intOf,
  nameOf,
  readIndirect,
  type IndirectObject,
  type PdfDict,
  type PdfRefValue,
  type PdfString,
  type PdfStream,
  type PdfValue,
  type Tally,
} from "./values";

/**
 * A PDF's objects as its OWN cross-reference data places them, read to find
 * its signature boxes and the dictionaries in them, and for nothing else.
 *
 * Nothing here is shared with the engines that draw a page. A signature
 * check asks where a byte is, and pdf-lib and pdf.js do not say.
 *
 * When the cross-reference data cannot be followed the file is read by
 * scanning for objects.
 *
 * NO VERDICT RESTS ON THIS READING. Other programs read a damaged or crafted
 * file in their own ways, and no rule here says how. What is found is where a
 * signature stands and what is written beside it; check.ts proves the rest
 * from the bytes.
 */

export type Slot =
  | { readonly kind: 1; readonly offset: number; readonly gen: number }
  | { readonly kind: 2; readonly stream: number; readonly index: number };

/**
 * What all object streams of one file may inflate to: 32x, 32 to 128 MiB.
 * They are kept while the file is checked, so this is memory too.
 */
const inflateBudget = (fileBytes: number) =>
  Math.min(128 * 2 ** 20, Math.max(32 * 2 ** 20, 32 * fileBytes));
/** Objects a file of this size may list (one per 4 bytes, at least 65,536). */
const slotLimit = (fileBytes: number) =>
  Math.min(1_500_000, Math.max(65_536, Math.floor(fileBytes / 4)));
/** Values that may be made and kept for one reading of the file. */
const valueLimit = (fileBytes: number) =>
  Math.min(3_000_000, Math.max(500_000, Math.floor(fileBytes / 8)));
/** What one row of a cross-reference table counts for, in bytes read. */
const ROW_COST = 64;
/** One stream that is opened, in objects that are only looked at. */
const OPENED = 250;
/** Packed bytes that are unpacked in one go, to at most 1,032 times as many. */
const PIECE = 8192;
/**
 * Object streams and tables that are opened. The largest files have some ten
 * thousand, and each takes about as long as 2 kB of text.
 */
const OPENS = 25_000;
/** Rows read before the page gets a turn. */
const ROWS_IN_ONE = 100_000;

const latin1 = new TextDecoder("latin1");
export const textOf = (bytes: Uint8Array, from: number, to: number): string =>
  latin1.decode(bytes.subarray(Math.max(0, from), Math.max(0, to)));

/** One row of a table: `section` says which one it stands in. */
type Put = (num: number, slot: Slot | null, section: number) => void;

/**
 * What packed data holds, or null when it does not unpack to its end. It does
 * not come from a Blob, which takes about ten times as long to open.
 */
async function unpack(
  data: Uint8Array,
  take: Take,
): Promise<Uint8Array | null> {
  let next = 0;
  const reader = new ReadableStream<BufferSource>({
    pull(controller) {
      controller.enqueue(data.slice(next, next + PIECE));
      next += PIECE;
      if (next >= data.length) controller.close();
    },
  })
    .pipeThrough(new DecompressionStream("deflate"))
    .getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const part = await reader.read().catch(() => null);
    if (!part) return null;
    if (part.done) break;
    try {
      take(part.value.length);
    } catch (err) {
      reader.cancel().catch(() => {});
      throw err;
    }
    parts.push(part.value);
    size += part.value.length;
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Object streams that may still be opened, and the bytes out of them. */
interface Room {
  opens: number;
  inflate: number;
}
/** Told of each piece that comes out of packed data; throws to refuse more. */
type Take = (bytes: number) => void;

function unpredict(data: Uint8Array, parms: PdfDict | null): Uint8Array {
  const read = (key: string, fallback: number) =>
    intOf(parms?.map.get(key)) ?? fallback;
  const predictor = read("Predictor", 1);
  if (predictor === 1) return data;
  if (predictor < 10 || predictor > 15)
    throw new PdfSyntaxError("unknown predictor");
  const bits = read("Colors", 1) * read("BitsPerComponent", 8);
  const bpp = Math.max(1, Math.ceil(bits / 8));
  const width = Math.ceil((bits * read("Columns", 1)) / 8);
  if (width < 1 || width > 1 << 20) throw new PdfSyntaxError("bad columns");
  const rows = data.length / (width + 1);
  // Half a row, or one of a kind that is none, is something else to each.
  if (!Number.isInteger(rows)) throw new PdfSyntaxError("half a row");
  const out = new Uint8Array(rows * width);
  for (let r = 0; r < rows; r += 1) {
    const src = r * (width + 1);
    const dst = r * width;
    const type = data[src]!;
    if (type > 4) throw new PdfSyntaxError("unknown kind of row");
    for (let i = 0; i < width; i += 1) {
      const a = i >= bpp ? out[dst + i - bpp]! : 0;
      const b = r > 0 ? out[dst - width + i]! : 0;
      const c = r > 0 && i >= bpp ? out[dst - width + i - bpp]! : 0;
      const pa = Math.abs(b - c);
      const pb = Math.abs(a - c);
      const pc = Math.abs(a + b - 2 * c);
      const add =
        type === 0
          ? 0
          : type === 1
            ? a
            : type === 2
              ? b
              : type === 3
                ? (a + b) >> 1
                : pa <= pb && pa <= pc
                  ? a
                  : pb <= pc
                    ? b
                    : c;
      out[dst + i] = (data[src + 1 + i]! + add) & 0xff;
    }
  }
  return out;
}

/** The numbers in an object stream, and where each value starts in it. */
interface Entries {
  readonly data: Uint8Array;
  readonly nums: number[];
  readonly starts: number[];
}

/** The headers of a file by their number, the last one first. */
interface Latest {
  /** The last header of each number. */
  readonly last: ReadonlyMap<number, number>;
  /** For each header the one before it with the same number, or -1. */
  readonly before: Int32Array;
}

/**
 * Where each object stands: as the tables say, or, for a version that is read
 * by scanning, the last header with its number. That is looked up when it is
 * asked for: a hundred signed versions of a file share one look at them all.
 */
class Slots {
  private readonly known = new Map<number, Slot | undefined>();
  constructor(
    private readonly headers?: Marks["headers"],
    private readonly latest?: Latest,
    private readonly end = 0,
  ) {}

  get(num: number): Slot | undefined {
    const { headers, latest, known } = this;
    if (!headers || !latest || known.has(num)) return known.get(num);
    let i = latest.last.get(num) ?? -1;
    while (i >= 0 && headers.at.at(i) >= this.end) i = latest.before[i]!;
    const slot: Slot | undefined =
      i < 0
        ? undefined
        : { kind: 1, offset: headers.at.at(i), gen: headers.gen.at(i) };
    known.set(num, slot);
    return slot;
  }
  has(num: number): boolean {
    return this.get(num) !== undefined;
  }
  set(num: number, slot: Slot): void {
    this.known.set(num, slot);
  }

  /**
   * For each place, in rising order, the last listed object that starts in
   * front of it.
   */
  async owners(places: number[], pace: Pace): Promise<(Owner | undefined)[]> {
    const { headers } = this;
    if (headers)
      return places.map((place) => {
        // Text can look like a header too, and it is not one that counts.
        const last = headers.at.below(place) - 1;
        for (let i = last; i >= 0 && i > last - 64; i -= 1) {
          const num = headers.num.at(i);
          const slot = this.get(num);
          if (slot?.kind === 1 && slot.offset === headers.at.at(i))
            return { num, offset: slot.offset };
        }
        return undefined;
      });
    const owners = new Array<Owner | undefined>(places.length);
    for (const [num, slot] of this.known) {
      if (slot?.kind !== 1) continue;
      if (pace.due(0.05)) await pace.rest();
      let low = 0;
      let high = places.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (places[mid]! < slot.offset) low = mid + 1;
        else high = mid;
      }
      if (low < places.length && (owners[low]?.offset ?? -1) < slot.offset)
        owners[low] = { num, offset: slot.offset };
    }
    for (let i = 1; i < owners.length; i += 1)
      if (!owners[i] || owners[i]!.offset < (owners[i - 1]?.offset ?? -1))
        owners[i] = owners[i - 1];
    return owners;
  }
}
interface Owner {
  readonly num: number;
  readonly offset: number;
}

/** A table in a stream, unpacked. */
interface Table {
  readonly dict: PdfDict;
  readonly widths: readonly number[];
  /** Offset past the end of its data. */
  readonly to: number;
  /** Pairs: the first number and how many follow. */
  readonly index: readonly number[];
  readonly rows: number;
  readonly data: Uint8Array;
}

/** A file's bytes with what is found in them once, for every reading of it. */
export class Source {
  private numbers?: Promise<Latest>;
  private readonly codes = new Map<number, boolean>();
  /** Tables in streams that were unpacked, by place, and room for more. */
  readonly tables = new Map<number, Table>();
  readonly room: { left: number };
  private constructor(readonly marks: Marks) {
    this.room = { left: marks.bytes.length + 16 * 2 ** 20 };
  }
  static async of(bytes: Uint8Array): Promise<Source> {
    return new Source(await findMarks(bytes));
  }
  /** Is the `/ByteRange` at `at` one of an integrity code? Asked once. */
  isCode(at: number): boolean {
    let is = this.codes.get(at);
    if (is === undefined)
      this.codes.set(at, (is = isIntegrityCode(this.marks.bytes, at)));
    return is;
  }
  latest(): Promise<Latest> {
    return (this.numbers ??= (async () => {
      const { num } = this.marks.headers;
      const pace = new Pace(ROWS_IN_ONE);
      const last = new Map<number, number>();
      const before = new Int32Array(num.length);
      for (let i = 0; i < num.length; i += 1) {
        if (pace.due()) await pace.rest();
        before[i] = last.get(num.at(i)) ?? -1;
        last.set(num.at(i), i);
      }
      return { last, before };
    })());
  }
}

export class RawPdf {
  slots = new Slots();
  trailer: PdfDict = { t: "dict", map: new Map(), repeated: NONE };
  /**
   * Bytes that may still be read as objects. Each object is read once, so a
   * file takes about its own size; objects that overlap take far more.
   */
  private work: number;
  private readonly allowed: number;
  private readonly values: Tally;
  private readonly pace = new Pace(ROWS_IN_ONE * ROW_COST);
  readonly bytes: Uint8Array;
  /** Set for an encrypted file whose key we hold. */
  private handler: StandardSecurityHandler | null = null;
  private encryptNum = -1;
  private readonly objects = new Map<number, Promise<IndirectObject | null>>();
  private readonly packed = new Map<number, Promise<Entries>>();
  private readonly budget: Room;
  /** Scanning stopped before the last object it would have read. */
  private cut = false;
  /** No table was followed: the last object of each number was taken. */
  byScan = false;
  /** Headers gone through to read the file by scanning. */
  private looked = 0;

  /** The first `end` bytes of the file. */
  private constructor(
    readonly source: Source,
    private readonly end: number,
    /** What an earlier try at reading it cost. */
    private readonly before = 0,
  ) {
    this.bytes = source.marks.bytes.subarray(0, end);
    this.values = { left: valueLimit(end), made: 0 };
    this.budget = { inflate: inflateBudget(this.end), opens: OPENS };
    this.work = 8 * this.end + 16 * 2 ** 20;
    this.allowed = this.work + this.budget.inflate;
  }

  /**
   * Follow the file's cross-reference data, and read the whole file by
   * scanning when it cannot be followed.
   */
  static async lenient(
    source: Source,
    end = source.marks.bytes.length,
  ): Promise<RawPdf> {
    const pdf = new RawPdf(source, end);
    try {
      await pdf.follow();
      const root = pdf.trailer.map.get("Root");
      if (root?.t === "ref" && dictOf((await pdf.get(root.num))?.value))
        return pdf;
    } catch {
      // read by scanning below
    }
    return RawPdf.scanned(source, end, pdf.cost);
  }

  /** The last definition of every object, whatever the tables say. */
  static async scanned(
    source: Source,
    end = source.marks.bytes.length,
    before = 0,
  ): Promise<RawPdf> {
    const pdf = new RawPdf(source, end, before);
    pdf.byScan = true;
    await pdf.scan();
    return pdf;
  }

  /** Take `bytes` from what may still be read, before they are read. */
  private charge(bytes: number): void {
    this.work -= bytes;
    if (this.work < 0) throw new LimitError();
  }

  private lexer = (at: number, bytes = this.bytes, end = bytes.length) =>
    new Lexer(bytes, at, end, this.values);

  private async follow(): Promise<void> {
    const { bytes, end } = this;
    const { xref } = this.source.marks;
    let last = xref.below(end - 3) - 1;
    while (
      last >= 0 &&
      textOf(bytes, xref.at(last) - 5, xref.at(last)) !== "start"
    )
      last -= 1;
    if (last < 0) throw new PdfSyntaxError("no startxref");
    const lex = this.lexer(xref.at(last) + 4);
    const sections = new Set<number>();
    /** The section that listed each number last. */
    const listed = new Map<number, number>();
    lex.white();
    let next: number | null = lex.integer();
    const limit = slotLimit(end);
    const put: Put = (num, slot, section) => {
      const before = listed.get(num);
      if (before === section)
        throw new PdfSyntaxError("an object is listed twice");
      listed.set(num, section);
      if (freed?.has(num)) {
        // Hidden from older readers: free in the table, listed in its stream.
        freed.delete(num);
        if (slot) this.slots.set(num, slot);
        return;
      }
      // Already decided by a newer section, freed ones included.
      if (before !== undefined) return;
      if (listed.size > limit) throw new LimitError();
      if (slot) this.slots.set(num, slot);
      else hidden.add(num);
    };
    let hidden = new Set<number>();
    let freed: Set<number> | null = null;
    let first = true;
    while (next !== null) {
      if (next >= end || sections.has(next))
        throw new PdfSyntaxError("the cross-reference chain is broken");
      if (sections.size > 2000)
        throw new PdfSyntaxError("too many saved versions");
      sections.add(next);
      hidden = new Set();
      const trailer: PdfDict =
        bytes[next] === 0x78
          ? await this.table(next, put)
          : await this.xrefStream(next, put);
      if (first) this.trailer = trailer;
      first = false;
      const stm = trailer.map.get("XRefStm");
      if (stm) {
        const offset = intOf(stm);
        if (offset === null || offset >= end || offset < 0)
          throw new PdfSyntaxError("bad XRefStm");
        freed = hidden;
        await this.xrefStream(offset, put);
        freed = null;
      }
      const prev = trailer.map.get("Prev");
      if (!prev) break;
      next = intOf(prev);
      if (next === null || next < 0) throw new PdfSyntaxError("bad Prev");
    }
  }

  /** Counts the tables read, so that each has a number of its own. */
  private sections = 0;

  private async table(at: number, put: Put): Promise<PdfDict> {
    const lex = this.lexer(at);
    const section = this.sections++;
    lex.keyword("xref");
    for (;;) {
      lex.white();
      if (lex.word(8) === "trailer") break;
      const first = lex.integer();
      lex.white();
      const count = lex.integer();
      lex.white();
      for (let i = 0; i < count; i += 1) {
        this.charge(ROW_COST);
        if (this.pace.due(ROW_COST)) await this.pace.rest();
        lex.white();
        const offset = lex.integer();
        lex.white();
        const gen = lex.integer();
        lex.white();
        const kind = lex.word(2);
        if (kind !== "n" && kind !== "f") lex.fail("bad table row");
        lex.at += 1;
        put(first + i, kind === "n" ? { kind: 1, offset, gen } : null, section);
      }
    }
    lex.keyword("trailer");
    const dict = lex.value();
    if (dict.t !== "dict") throw new PdfSyntaxError("bad trailer");
    return dict;
  }

  /** The table in the stream at `at`, unpacked once for all versions. */
  private async unpackTable(at: number): Promise<Table> {
    const { tables, room } = this.source;
    const known = tables.get(at);
    if (known && known.to <= this.end) {
      this.charge(known.rows * ROW_COST);
      return known;
    }
    const { left } = this.values;
    // Its own number is not known here; what it costs is.
    const { value } = readIndirect(this.bytes, at, this.end, {
      spend: (bytes) => {
        this.work -= bytes;
      },
      tally: this.values,
    });
    if (value.t !== "stream" || nameOf(value.dict.map.get("Type")) !== "XRef")
      throw new PdfSyntaxError("not a cross-reference stream");
    const { map } = value.dict;
    const ints = (v: PdfValue | undefined) =>
      v?.t === "arr" ? v.items.map((i) => intOf(i) ?? -1) : null;
    const w = ints(map.get("W"));
    const size = intOf(map.get("Size")) ?? -1;
    const index = ints(map.get("Index")) ?? [0, size];
    if (
      !w ||
      w.length < 3 ||
      w.some((x) => x < 0 || x > 8) ||
      index.length % 2 !== 0 ||
      index.some((x) => x < 0)
    )
      throw new PdfSyntaxError("bad cross-reference stream");
    const width = w[0]! + w[1]! + w[2]!;
    let rows = 0;
    for (let i = 1; i < index.length; i += 2) rows += index[i]!;
    if (width === 0 || rows > slotLimit(this.end))
      throw new PdfSyntaxError("bad cross-reference stream");
    // All of them before the first is unpacked.
    this.charge(rows * ROW_COST);
    const body = this.plainBody(value, intOf(map.get("Length")));
    this.looked += OPENED;
    this.budget.opens -= 1;
    if (this.budget.opens < 0) throw new LimitError();
    let made = 0;
    const data = await this.decode(value.dict, body, (more) => {
      made += more;
      if (made > (rows + 2) * (width + 1) + 64)
        throw new PdfSyntaxError("a table is longer than its rows");
    });
    if (data.length < rows * width)
      throw new PdfSyntaxError("the cross-reference stream is short");
    const table: Table = {
      dict: value.dict,
      to: this.source.marks.endstream.next(value.start + body.length) + 9,
      widths: w,
      index,
      rows,
      data,
    };
    // Unpacked, and as values, it can be far larger than in the file.
    const kept = data.length + 64 * (left - this.values.left);
    if (kept <= room.left) {
      room.left -= kept;
      tables.set(at, table);
    }
    return table;
  }

  private async xrefStream(at: number, put: Put): Promise<PdfDict> {
    const { dict, widths, index, data } = await this.unpackTable(at);
    const [w0, w1, w2] = widths as [number, number, number];
    const width = w0 + w1 + w2;
    const field = (from: number, n: number) => {
      let v = 0;
      for (let i = 0; i < n; i += 1) v = v * 256 + data[from + i]!;
      return v;
    };
    const section = this.sections++;
    let row = 0;
    for (let i = 0; i < index.length; i += 2)
      for (let k = 0; k < index[i + 1]!; k += 1, row += 1) {
        if (this.pace.due(ROW_COST)) await this.pace.rest();
        const from = row * width;
        const type = w0 === 0 ? 1 : field(from, w0);
        const b = field(from + w0, w1);
        const c = field(from + w0 + w1, w2);
        put(
          index[i]! + k,
          type === 1
            ? { kind: 1, offset: b, gen: c }
            : type === 2
              ? { kind: 2, stream: b, index: c }
              : null,
          section,
        );
      }
    return dict;
  }

  /** The raw bytes of a stream: /Length when `endstream` follows it. */
  private plainBody(stream: PdfStream, length: number | null): Uint8Array {
    const { bytes, end } = this;
    if (length !== null && length >= 0 && stream.start + length <= end) {
      const lex = new Lexer(bytes, stream.start + length, end);
      lex.white();
      if (lex.word(10) === "endstream")
        return bytes.subarray(stream.start, stream.start + length);
    }
    let to = this.source.marks.endstream.next(stream.start);
    if (to + 9 > end) throw new PdfSyntaxError("a stream does not end");
    if (bytes[to - 1] === 10) to -= 1;
    if (bytes[to - 1] === 13) to -= 1;
    return bytes.subarray(stream.start, Math.max(stream.start, to));
  }

  /** A stream's decoded data; only the filters structure streams use. */
  private async decode(dict: PdfDict, body: Uint8Array, take: Take) {
    const filter = dict.map.get("Filter");
    const parms = dict.map.get("DecodeParms");
    const list = filter?.t === "arr" ? filter.items : filter ? [filter] : [];
    if (list.length === 0) return body;
    if (list.length > 1 || nameOf(list[0]) !== "FlateDecode")
      throw new PdfSyntaxError("unsupported structure filter");
    return unpredict(
      await this.inflate(body, take),
      dictOf(parms?.t === "arr" ? parms.items[0] : parms),
    );
  }

  /**
   * It goes in piece by piece, and `take` is told of all that comes out, so a
   * small file never makes much more than it may. Some writers count the line
   * end behind the data in /Length, and it does not unpack with that.
   */
  private async inflate(data: Uint8Array, take: Take): Promise<Uint8Array> {
    for (let end = data.length; ; end -= 1) {
      const out = await unpack(data.subarray(0, end), take);
      if (out) return out;
      const last = data[end - 1];
      if (data.length - end >= 2 || (last !== 10 && last !== 13))
        throw new PdfSyntaxError("a stream does not inflate");
    }
  }

  /** A stream's decoded, decrypted data. */
  private async streamData(object: IndirectObject) {
    const { value } = object;
    if (value.t !== "stream") throw new PdfSyntaxError("not a stream");
    let length = value.dict.map.get("Length");
    if (length?.t === "ref") length = (await this.get(length.num))?.value;
    let body = this.plainBody(value, intOf(length));
    // Data can be many blocks of which nothing comes out.
    this.looked += OPENED + Math.ceil(body.length / 4);
    this.budget.opens -= 1;
    // One piece of it can make eight megabytes, so it is asked before that.
    if (this.budget.opens < 0 || this.budget.inflate < 0)
      throw new LimitError();
    if (this.handler)
      body = await this.handler.decrypt("stream", object.num, object.gen, body);
    return this.decode(value.dict, body, (size) => {
      this.budget.inflate -= size;
      if (this.budget.inflate < 0) throw new LimitError();
    });
  }

  private async scan(): Promise<void> {
    const { headers, trailer, kinds } = this.source.marks;
    this.slots = new Slots(headers, await this.source.latest(), this.end);
    let found: PdfDict | null = null;
    let last = trailer.below(this.end) - 1;
    for (let tries = 0; !found && last >= 0 && tries < 100; tries += 1) {
      const lex = this.lexer(trailer.at(last) + 7);
      last -= 1;
      try {
        const dict = lex.value();
        if (dict.t === "dict" && dict.map.has("Root")) found = dict;
      } catch {
        // an older trailer may still read
      }
      this.work -= lex.at - trailer.at(last + 1);
    }
    const containers: number[] = [];
    let catalog: IndirectObject | null = null;
    // Only the few of these kinds are read: the rest are looked at when a
    // box or a page names them.
    let done = -1;
    let read = 0;
    for (let k = 0; k < kinds.length && kinds.at(k) < this.end; k += 1) {
      const i = headers.at.below(kinds.at(k)) - 1;
      if (i < 0 || i === done) continue;
      done = i;
      this.looked += 1;
      if (this.pace.due(ROW_COST)) await this.pace.rest();
      const num = headers.num.at(i);
      const slot = this.slots.get(num);
      if (slot?.kind !== 1 || slot.offset !== headers.at.at(i)) continue;
      // More than are opened, and one that does not read takes its time too.
      if (++read > OPENS) {
        this.cut = true;
        break;
      }
      const object = await this.get(num);
      const dict = dictOf(object?.value);
      const kind = nameOf(dict?.map.get("Type"));
      if (kind === "ObjStm") containers.push(num);
      else if (kind === "Catalog") catalog = object;
      else if (kind === "XRef" && !found && dict?.map.has("Root")) found = dict;
      else this.forget(num);
    }
    if (found) this.trailer = found;
    const encrypt = this.trailer.map.get("Encrypt");
    if (!encrypt)
      for (const num of containers) {
        const nums = (await this.unpack(num).catch(() => null))?.nums ?? [];
        for (const [index, item] of nums.entries()) {
          if (this.pace.due(ROW_COST)) await this.pace.rest();
          const slot: Slot = { kind: 2, stream: num, index };
          if (this.slots.has(item)) continue;
          this.slots.set(item, slot);
          this.objects.delete(item);
          // One that stands in the file itself comes first.
          if (this.trailer.map.has("Root") || catalog) continue;
          const object = await this.get(item);
          if (nameOf(dictOf(object?.value)?.map.get("Type")) === "Catalog")
            catalog = object;
        }
      }
    if (!this.trailer.map.has("Root") && catalog)
      this.trailer.map.set("Root", {
        t: "ref",
        num: catalog.num,
        gen: catalog.gen,
      });
  }

  private async unpackObject(object: IndirectObject | null): Promise<Entries> {
    if (object?.value.t !== "stream")
      throw new PdfSyntaxError("no object stream");
    const { map } = object.value.dict;
    const n = intOf(map.get("N")) ?? -1;
    const first = intOf(map.get("First")) ?? -1;
    const data = await this.streamData(object);
    if (n < 0 || first < 0 || first > data.length || n > data.length)
      throw new PdfSyntaxError("bad object stream");
    if (n > slotLimit(this.end)) throw new LimitError();
    this.charge(n * ROW_COST);
    const head = new Lexer(data, 0, first);
    const nums: number[] = [];
    const starts: number[] = [];
    for (let i = 0; i < n; i += 1) {
      if (this.pace.due(ROW_COST)) await this.pace.rest();
      head.white();
      nums.push(head.integer());
      head.white();
      starts.push(first + head.integer());
    }
    return { data, nums, starts };
  }

  private unpack(stream: number) {
    let items = this.packed.get(stream);
    if (!items) {
      items = (async () => {
        const slot = this.slots.get(stream);
        if (slot?.kind !== 1) throw new PdfSyntaxError("no object stream");
        return this.unpackObject(await this.get(stream));
      })();
      this.packed.set(stream, items);
    }
    return items;
  }

  /** Object `num`, or null: not listed, or not where the file says it is. */
  get(num: number): Promise<IndirectObject | null> {
    let object = this.objects.get(num);
    if (!object) {
      object = this.load(num).catch(() => null);
      this.objects.set(num, object);
    }
    return object;
  }

  /** Drop object `num`, and give back what its values counted for. */
  forget(num: number): void {
    this.values.left += this.made.get(num) ?? 0;
    this.made.delete(num);
    this.objects.delete(num);
  }
  /** Values made for each object that is kept. */
  private readonly made = new Map<number, number>();

  private async load(num: number): Promise<IndirectObject | null> {
    const slot = this.slots.get(num);
    if (!slot) return null;
    if (slot.kind === 2) return this.packedAt(num, slot);
    return this.readAt(num, slot.gen, slot.offset);
  }

  private async packedAt(
    num: number,
    slot: Slot & { kind: 2 },
  ): Promise<IndirectObject> {
    const { data, nums, starts } = await this.unpack(slot.stream);
    const at = starts[slot.index];
    if (at === undefined || nums[slot.index] !== num)
      throw new PdfSyntaxError("wrong packed object");
    this.charge(0);
    const lex = this.lexer(at, data);
    const before = this.values.left;
    try {
      return { num, gen: 0, at: -1, value: lex.value(), after: -1 };
    } finally {
      this.made.set(num, before - this.values.left);
      // Many of them can be said to start at one large value.
      this.work -= lex.at - at;
    }
  }

  /** An object at a place no table names, or null when it does not read. */
  unlisted(at: { num: number; gen: number; offset: number }) {
    try {
      return this.readAt(at.num, at.gen, at.offset);
    } catch {
      return null;
    }
  }

  /**
   * Which of `places` are names in the value that starts at `body`, and not
   * words in a text of it or behind it? Null when the value does not read.
   */
  namesIn(body: number, places: ReadonlySet<number>): Set<number> | null {
    this.charge(0);
    const lex = this.lexer(body);
    const seen = new Set<number>();
    lex.names = (at) => places.has(at) && seen.add(at);
    try {
      lex.value();
      return seen;
    } catch {
      return null;
    } finally {
      this.work -= lex.at - body;
    }
  }

  /**
   * Does `word` stand in a listed object that does not read? Null when that is
   * not known: the stream it is packed in does not open, or it goes on past
   * what is looked at.
   */
  async mentions(num: number, word: RegExp): Promise<boolean | null> {
    const slot = this.slots.get(num);
    const look = (bytes: Uint8Array, from: number, to: number) => {
      const end = Math.min(to, from + 8192);
      this.charge(Math.max(0, end - from));
      return word.test(textOf(bytes, from, end)) || (end < to ? null : false);
    };
    if (slot?.kind === 1)
      return look(
        this.bytes,
        slot.offset,
        Math.min(this.end, this.source.marks.endobj.next(slot.offset)),
      );
    const packed = slot && (await this.unpack(slot.stream).catch(() => null));
    if (!packed) return null;
    const from = packed.starts[slot.index] ?? 0;
    const to = packed.starts[slot.index + 1] ?? packed.data.length;
    return look(packed.data, from, to);
  }

  /** The object a reference ends at, through any that only name another. */
  async holder(ref: PdfRefValue): Promise<PdfRefValue> {
    let last = ref;
    for (let hops = 0; hops <= 8; hops += 1) {
      const object = await this.get(last.num);
      if (object?.gen !== last.gen || object.value.t !== "ref") break;
      last = object.value;
    }
    return last;
  }

  private readAt(num: number, gen: number, offset: number): IndirectObject {
    this.charge(0);
    const before = this.values.left;
    return readIndirect(this.bytes, offset, this.end, {
      num,
      gen,
      tally: this.values,
      spend: (bytes) => {
        this.work -= bytes;
        this.made.set(num, before - this.values.left);
      },
    });
  }

  /**
   * The bytes of a text, decrypted when it is asked for: a file can hold a
   * million of them, and a check needs a few. One in an object stream was
   * decrypted with it.
   */
  async plain({ bytes, owner }: PdfString): Promise<Uint8Array> {
    return this.handler && owner && owner.num !== this.encryptNum
      ? this.handler.decrypt("string", owner.num, owner.gen, bytes)
      : bytes;
  }

  /** The value itself, or what a reference to it names. */
  async resolve(value: PdfValue | undefined): Promise<PdfValue | undefined> {
    let v = value;
    for (let hops = 0; v?.t === "ref"; hops += 1) {
      if (hops > 8) return undefined;
      const object: IndirectObject | null = await this.get(v.num);
      v = object?.gen === v.gen ? object.value : undefined;
    }
    return v;
  }

  /** Is the file encrypted, and does `password` open it? */
  async unlock(
    password: string,
  ): Promise<"not-encrypted" | "open" | "wrong-password" | "unsupported"> {
    const entry = this.trailer.map.get("Encrypt");
    if (!entry || entry.t === "null") return "not-encrypted";
    if (entry.t === "ref") this.encryptNum = entry.num;
    const dict = dictOf(await this.resolve(entry));
    try {
      if (!dict) return "unsupported";
      const params = encryptParams(dict, this.trailer.map.get("ID"));
      const handler = await StandardSecurityHandler.open(params, password);
      if (!handler) return "wrong-password";
      this.handler = handler;
      this.objects.clear();
      this.packed.clear();
      return "open";
    } catch {
      return "unsupported";
    }
  }

  /** Bytes inflated and read as objects so far. */
  get spent(): number {
    return this.before + this.allowed - this.work - this.budget.inflate;
  }
  /**
   * What reading this version of the file took, in units of about ten
   * nanoseconds: a value takes far longer to make than a byte to read.
   */
  get cost(): number {
    return this.spent + 16 * this.values.made + 8 * this.looked;
  }
  /** It holds more packed data than is opened here, so some was not read. */
  get short(): boolean {
    return this.cut || this.budget.opens < 0 || this.budget.inflate < 0;
  }
  /** The file asked for more reading than any real one: some was not read. */
  get exhausted(): boolean {
    return this.work < 0 || this.values.left < 0;
  }
}

function encryptParams(dict: PdfDict, id: PdfValue | undefined): EncryptParams {
  const get = (key: string) => dict.map.get(key);
  // The longest one that is written is 127 bytes, zeros at its end included.
  // Each of them is held and compared for every version of the file.
  const str = (v: PdfValue | undefined, most = 127) => {
    if (v?.t !== "str") return new Uint8Array(0);
    if (v.bytes.length > most) throw new PdfSyntaxError("too long a key");
    return v.bytes;
  };
  if (nameOf(get("Filter")) !== "Standard")
    throw new PdfSyntaxError("not password encryption");
  const v = intOf(get("V")) ?? 0;
  const method = (key: string): CryptMethod => {
    if (v < 4) return "rc4";
    const name = nameOf(get(key)) ?? "Identity";
    if (name === "Identity") return "identity";
    const filter = dictOf(dictOf(get("CF"))?.map.get(name));
    switch (nameOf(filter?.map.get("CFM"))) {
      case "V2":
        return "rc4";
      case "AESV2":
        return "aesv2";
      case "AESV3":
        return "aesv3";
      default:
        throw new PdfSyntaxError("unknown crypt filter");
    }
  };
  const meta = get("EncryptMetadata");
  return {
    v,
    r: intOf(get("R")) ?? 0,
    lengthBits: intOf(get("Length")) ?? (v === 1 ? 40 : 128),
    o: str(get("O")),
    u: str(get("U")),
    oe: str(get("OE")),
    ue: str(get("UE")),
    perms: str(get("Perms")),
    p: (intOf(get("P")) ?? 0) | 0,
    encryptMetadata: !(meta?.t === "bool" && !meta.v),
    stream: method("StmF"),
    string: method("StrF"),
    id0: str(id?.t === "arr" ? id.items[0] : undefined, 1024),
  };
}
