// @vitest-environment node
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyBlocks } from "@/tests/packed-blocks";
import {
  signedAgain,
  signedInStream,
  signedPdf,
} from "@/tests/signature-value-pdf";
import { checkSignatures } from "./check";
import { Pace } from "./marks";
import { RawPdf, Source } from "./raw-pdf";
import { dictOf } from "./values";

/**
 * A small crafted PDF cannot ask for endless work. What a reading takes is
 * counted and has an end, and that end is no part of what is said about a
 * signature: a file whose tables ask for too much is read by scanning, and
 * the bytes a signature covers are compared all the same.
 */
const MB = 2 ** 20;
const START = "%PDF-1.7\n";
const object = (num: number, body: string) => `${num} 0 obj\n${body}\nendobj\n`;
const stream = (keys: string, body: string, length = `${body.length}`) =>
  `<< ${keys} /Length ${length} >>\nstream\n${body}\nendstream`;
const OBJECTS = "/Type /ObjStm /N 1 /First 5 /Filter /FlateDecode";
const TABLE =
  "/Type /XRef /Size 9 /W [1 2 1] /Index [90 1] /Root 1 0 R /Filter /FlateDecode";
const packed = (data: Uint8Array | string) =>
  deflateSync(data).toString("latin1");
const source = (text: string) => Source.of(Buffer.from(text, "latin1"));

const answer = async (bytes: Uint8Array): Promise<string> => {
  const result = await checkSignatures(bytes);
  return result.kind === "checked"
    ? result.check.signatures
        .map((s) => `${s.outcome}: ${s.reason.code}`)
        .join(", ")
    : result.kind;
};

/** Counts how often something is unpacked, and with what. */
function watchUnpacking() {
  const seen = { opened: 0, largest: 0 };
  const Real = DecompressionStream;
  vi.stubGlobal(
    "DecompressionStream",
    class {
      readonly readable: ReadableStream;
      readonly writable: WritableStream;
      constructor(format: CompressionFormat) {
        seen.opened += 1;
        const real = new Real(format);
        const note = new TransformStream<Uint8Array, Uint8Array>({
          transform(piece, controller) {
            seen.largest = Math.max(seen.largest, piece.length);
            controller.enqueue(piece);
          },
        });
        this.writable = note.writable;
        this.readable = note.readable.pipeThrough(
          real as unknown as TransformStream<Uint8Array, Uint8Array>,
        );
      }
    },
  );
  return seen;
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("packed data that takes much and holds nothing", () => {
  /** Spaces behind an object; the last byte of the checksum is wrong. */
  const damaged = (size: number) => {
    const data = deflateSync(Buffer.from("80 0 null ".padEnd(size)));
    data[data.length - 1]! ^= 0x55;
    return data.toString("latin1");
  };
  const many = (count: number, data: string) =>
    Array.from({ length: count }, (_, i) =>
      object(200 + i, stream(OBJECTS, data)),
    ).join("");

  it("counts, also when it turns out to be damaged", async () => {
    const pdf = await RawPdf.scanned(
      await source(START + many(1, damaged(3 * MB))),
    );
    // The last piece of it is not given out: its sum is wrong.
    expect(pdf.spent).toBeGreaterThan(2 * MB);
  });

  it("is not opened when nothing is left, and goes in by pieces", async () => {
    const seen = watchUnpacking();
    const text = START + many(9, damaged(20 * MB));
    // The control: small ones are all opened.
    await RawPdf.scanned(await source(START + many(9, damaged(20))));
    expect(seen.opened).toBeGreaterThanOrEqual(9);
    seen.opened = 0;
    await RawPdf.scanned(await source(text));
    // What is left is 32 MB, and the second one passes that.
    expect(seen.opened).toBe(2);
    expect(seen.largest).toBeLessThanOrEqual(8192);
  });

  it("is opened up to a number for one file", async () => {
    const opened = vi.fn(() => {
      throw new TypeError("not one that unpacks");
    });
    vi.stubGlobal("DecompressionStream", opened);
    const file = (count: number) => source(START + many(count, "x"));
    expect((await RawPdf.scanned(await file(30))).short).toBe(false);
    expect(opened).toHaveBeenCalledTimes(30);
    opened.mockClear();
    expect((await RawPdf.scanned(await file(26_000))).short).toBe(true);
    expect(opened).toHaveBeenCalledTimes(25_000);
  });

  it("is looked for up to a number, also where nothing reads", async () => {
    const read = async (count: number) => {
      const text = Array.from(
        { length: count },
        (_, i) => `${200 + i} 0 obj << /Type /ObjStm (`,
      ).join("");
      return RawPdf.scanned(await source(START + text));
    };
    const most = await read(25_000);
    const more = await read(100_000);
    expect([most.short, more.short]).toEqual([false, true]);
    expect(more.cost).toBeLessThan(1.1 * most.cost);
  });

  it('is never the reason for "no signature"', async () => {
    // What was not opened could hold one.
    const root = object(1, "<< /Type /Catalog >>");
    const unread = async (count: number) => {
      const text = START + root + many(count, damaged(20 * MB));
      const result = await checkSignatures(Buffer.from(text, "latin1"));
      return result.kind === "checked" && result.check.unread;
    };
    expect(await unread(1)).toBe(false);
    expect(await unread(3)).toBe(true);
  });

  it("counts for the blocks in it that hold nothing", async () => {
    const cost = async (blocks: number) => {
      const data = Buffer.concat([
        Buffer.from([0x78, 0x9c]),
        emptyBlocks(blocks),
        deflateSync("80 0 null ").subarray(2),
      ]).toString("latin1");
      const pdf = await RawPdf.scanned(
        await source(START + object(42, stream(OBJECTS, data))),
      );
      expect(await pdf.get(80)).not.toBeNull();
      return pdf.cost - pdf.spent;
    };
    expect((await cost(4000)) - (await cost(4))).toBeGreaterThan(80_000);
  });

  it("changes nothing of what is said of a signature", async () => {
    // It was "unchecked: limit" while the answer needed what is in there.
    const before = many(2, damaged(40 * MB));
    expect(await answer(signedPdf({}, { before }))).toBe("intact: covers-file");
  });
});

describe("tables in streams", () => {
  const signed = (num: number) => signedInStream(signedPdf(), num);

  it("are not opened when they say themselves that they are short", async () => {
    const file = (rows: number) =>
      source(
        `${START}${object(
          60,
          stream(
            TABLE.replace("[90 1]", `[90 ${rows}]`),
            packed(Buffer.alloc(MB)),
          ),
        )}startxref\n${START.length}\n%%EOF\n`,
      );
    const seen = watchUnpacking();
    const much = await file(1);
    await RawPdf.lenient(much);
    // It has 260,000 rows and says that it has one.
    expect(much.tables.size).toBe(0);
    seen.opened = 0;
    // More rows than the file has bytes: refused before it is unpacked.
    await RawPdf.lenient(await file(9_000_000));
    expect(seen.opened).toBe(0);
  });

  it("are opened once for all versions of the file", async () => {
    let file = signed(20);
    for (let i = 0; i < 6; i += 1) file = signedAgain(file, 40 + i);
    const read = await Source.of(file);
    const tables = vi.spyOn(read.tables, "set");
    for (const end of [undefined, file.length - 5, file.length - 9])
      await RawPdf.lenient(read, end);
    expect(tables).toHaveBeenCalledTimes(1);
    expect(await answer(file)).toMatch(/^(added: added, ){7}intact/);
  });

  it("are not taken from a version that ends inside one", async () => {
    const root = object(1, "<< /Type /Catalog >>");
    const start = `startxref\n000090\n%%EOF\n`;
    const text = `${START}${root}${start}`.padEnd(89) + "\n";
    const table = object(
      60,
      stream(
        TABLE.replace("[90 1]", "[1 1]"),
        packed(Buffer.from([1, 0, START.length, 0])),
      ),
    );
    const file = await source(text + table + start);
    // The whole file is read first, and its table is kept from then on.
    for (const [end, own] of [
      [undefined, true],
      [(text + table).length, true],
      [text.length + 100, false],
    ] as const) {
      const pdf = await RawPdf.lenient(file, end);
      expect(dictOf((await pdf.get(1))?.value)).toBeTruthy();
      expect(pdf.trailer.map.has("Size"), String(end)).toBe(own);
    }
    expect(file.tables.size).toBe(1);
  });

  it("keep no more than the room there is for them", async () => {
    const small = await Source.of(signed(20));
    small.room.left = 50;
    await RawPdf.lenient(small);
    expect(small.tables.size).toBe(0);
    const control = await Source.of(signed(20));
    await RawPdf.lenient(control);
    expect(control.tables.size).toBe(1);
  });

  it("read with places of eight bytes, and one behind the other", async () => {
    // A common signing library writes them so. It once read "could not be
    // checked".
    const one = signed(30);
    const two = signedInStream(one, 40);
    expect(Buffer.from(two).toString("latin1")).toContain("/W [1 8 2]");
    expect(await answer(one)).toBe("added: added, intact: covers-file");
    expect(await answer(two)).toBe(
      "added: added, added: added, intact: covers-file",
    );
    expect(await answer(new Uint8Array([...two, 10]))).toBe(
      "added: added, added: added, added: added",
    );
  });
});

describe("a signed book of large pictures", () => {
  it("reads, and is not unpacked to say so", async () => {
    // 24 pages scanned in colour once read "too large to check": the
    // pictures are 26 MB each when they are unpacked.
    const picture = packed(Buffer.alloc(2480 * 3508 * 3, 255));
    const page = stream(
      "/Type /XObject /Subtype /Image /Width 2480 /Height 3508 /Filter /FlateDecode",
      picture,
    );
    const before = Array.from({ length: 24 }, (_, i) =>
      object(200 + i, page),
    ).join("");
    const file = signedPdf({}, { before });
    const seen = watchUnpacking();
    expect(await answer(file)).toBe("intact: covers-file");
    expect(await answer(new Uint8Array([...file, 10]))).toBe("added: added");
    expect(seen.opened).toBe(0);
  });
});

describe("the key of an encrypted PDF", () => {
  it("is not read when it is longer than any real one", async () => {
    const lock = (length: number) =>
      signedPdf(
        {},
        {
          trailer: `/ID [<00> <00>] /Encrypt << /Filter /Standard /V 1 /R 2 /P -4 /O <${"00".repeat(32)}> /U <${"00".repeat(32)}> /OE <${"00".repeat(length)}> >>`,
        },
      );
    expect(await answer(lock(127))).toBe("wrong-password");
    expect(await answer(lock(128))).toBe("unsupported");
  });
});

describe("the page gets its turns", () => {
  it("while a file with very many objects is read by scanning", async () => {
    const rests = vi.spyOn(Pace.prototype, "rest");
    const read = async (count: number) => {
      rests.mockClear();
      await RawPdf.scanned(await source(START + object(9, "1").repeat(count)));
      return rests.mock.calls.length;
    };
    expect(await read(10)).toBe(0);
    expect(await read(350_000)).toBe(3);
  });
});
