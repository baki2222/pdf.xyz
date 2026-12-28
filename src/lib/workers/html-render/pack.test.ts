// @vitest-environment node
import { inflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { xrefEntryLimit } from "@/lib/pdf/xref-prescan";
import {
  pdfObjects,
  printedObjects,
  printedPdf,
  type PrintedParts,
} from "@/tests/printed-pdf";
import { openStepMeter } from "@/tests/step-meter";
import { AttemptAbortedError } from "../attempt-abort";
import { SLICE_MS } from "../breathe";
import { packPrintedPdf } from "./pack";

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");
const bytesOf = (s: string) => new Uint8Array(Buffer.from(s, "latin1"));

/** The objects of a packed file but the ones that only hold the others. */
async function ownObjects(bytes: Uint8Array) {
  const { objects, root } = await pdfObjects(bytes);
  return {
    root,
    objects: Object.fromEntries(
      Object.entries(objects).filter(
        ([, o]) => !/^<<\s*\/Type \/(ObjStm|XRef)\b/.test(o),
      ),
    ),
  };
}

afterEach(() => vi.restoreAllMocks());

/** Every slice of work is used up at once, so every step gives a turn. */
function everyStepIsLong() {
  let at = 0;
  vi.spyOn(performance, "now").mockImplementation(() => (at += SLICE_MS));
}

describe("packing what Chromium printed", () => {
  it("is smaller, needs PDF 1.5, and holds the same objects under the same numbers", async () => {
    const pdf = printedPdf();
    const told = vi.fn();
    const packed = await packPrintedPdf(pdf, undefined, told);
    expect(told).not.toHaveBeenCalled();
    expect(packed.length).toBeLessThan(pdf.length / 2);
    expect(text(packed).slice(0, 9)).toBe("%PDF-1.5\n");
    const before = await pdfObjects(pdf);
    expect(Object.keys(before.objects)).toHaveLength(67);
    expect(await ownObjects(packed)).toEqual(before);
    // A later version stays.
    const newer = printedPdf({ head: "%PDF-1.7\n%\u00d3\n" });
    expect(text(await packPrintedPdf(newer)).slice(0, 9)).toBe("%PDF-1.7\n");
  });

  it("the list gives each object its place, and its turn within its stream", async () => {
    // Readers find an object by its number and forgive a wrong turn here.
    const packed = Buffer.from(
      await packPrintedPdf(printedPdf({ objects: printedObjects(300) })),
    );
    const streamAt = (at: number) => {
      const from = packed.indexOf(">>stream\n", at) + 9;
      return inflateSync(packed.subarray(from));
    };
    const listAt = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text(packed))![1]);
    const list = streamAt(listAt);
    // Eight bytes a row, each the difference from the row above.
    const rows = Array.from({ length: list.length / 8 }, () => Buffer.alloc(7));
    rows.forEach((row, i) =>
      row.forEach((_, k) => {
        row[k] = list[i * 8 + 1 + k]! + (rows[i - 1]?.[k] ?? 0);
      }),
    );
    let inStreams = 0;
    rows.forEach((row, n) => {
      const [kind, a, b] = [row[0], row.readUInt32BE(1), row.readUInt16BE(5)];
      if (n === 0) return expect([kind, a, b]).toEqual([0, 0, 65535]);
      if (kind === 1)
        return expect(text(packed.subarray(a, a + 12))).toContain(`${n} 0 obj`);
      inStreams += 1;
      const numbers = text(streamAt(rows[a]!.readUInt32BE(1))).split(" ");
      expect(Number(numbers[b * 2])).toBe(n);
    });
    expect(inStreams).toBe(306);
  });

  it("holds them all when they fill more than one stream", async () => {
    const pdf = printedPdf({ objects: printedObjects(1000) });
    const packed = await packPrintedPdf(pdf);
    expect(text(packed).match(/\/Type\/ObjStm/g)!.length).toBeGreaterThan(3);
    expect(await ownObjects(packed)).toEqual(await pdfObjects(pdf));
  });

  it("takes four times the steps for four times the objects", async () => {
    const small = printedPdf({ objects: printedObjects(1500) });
    const large = printedPdf({ objects: printedObjects(6000) });
    const meter = openStepMeter();
    try {
      await meter.measure(() => packPrintedPdf(small));
      const one = await meter.measure(() => packPrintedPdf(small));
      const four = await meter.measure(() => packPrintedPdf(large));
      expect(one.files.join()).toContain("html-render/pack.ts");
      expect(one.steps).toBeGreaterThan(1500);
      expect(four.steps / one.steps).toBeLessThan(4.5);
    } finally {
      meter.close();
    }
  });

  it("words of the format, brackets and any byte inside a string are only text", async () => {
    const strings = [
      "(\nendobj\n9 0 obj\n<</Length 3>> stream\nabc\nendstream\nendobj\n)",
      "(\nxref\n0 2\ntrailer\nstartxref\n7\n%%EOF\n)",
      "(a \\) >> ] \\\\)",
      "(in (its (own)) pair)",
      `(${Array.from({ length: 256 }, (_, i) => String.fromCharCode(i))
        .join("")
        .replace(/[()\\]/g, "\\$&")})`,
      "<65 6E>",
      "/endobj#20stream",
    ];
    const objects = [
      ...printedObjects(3),
      ...strings.map((s, i) => `${11 + i} 0 obj\n[${s} null]\nendobj\n`),
      ...strings.map((s, i) => `${18 + i} 0 obj\n${s}\nendobj\n`),
    ];
    const pdf = printedPdf({ objects });
    const packed = await packPrintedPdf(pdf);
    expect(packed).not.toBe(pdf);
    const before = await pdfObjects(pdf);
    expect(Object.keys(before.objects)).toHaveLength(24);
    expect(await ownObjects(packed)).toEqual(before);
  });

  it("holds them at each side of a full stream, and of a place that needs more bytes", async () => {
    // Six of them are not tags, and one of those is a stream.
    for (const values of [199, 200, 201, 400]) {
      const pdf = printedPdf({ objects: printedObjects(values - 6) });
      const packed = await packPrintedPdf(pdf);
      expect(text(packed).match(/\/ObjStm/g)).toHaveLength(
        Math.ceil(values / 200),
      );
      expect(await ownObjects(packed)).toEqual(await pdfObjects(pdf));
    }
    // A stream of `long` bytes puts what follows just before and past 2^16.
    for (const long of [65_300, 65_536, 65_800]) {
      const objects = printedObjects(60);
      objects.push(
        `68 0 obj\n<</Length ${long}>> stream\n${"%".repeat(long)}\nendstream\nendobj\n`,
      );
      const pdf = printedPdf({ objects });
      const packed = await packPrintedPdf(pdf);
      expect(packed).not.toBe(pdf);
      expect(await ownObjects(packed)).toEqual(await pdfObjects(pdf));
    }
  });

  it("gives everything else a turn in each part of the work", async () => {
    const pdf = printedPdf({ objects: printedObjects(6000) });
    // `inTurns` looks at the clock once as it begins, and at each step where
    // it could give a turn. A clock that stands still counts them.
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    await packPrintedPdf(pdf);
    const parts = {
      beginnings: 4,
      table: 1,
      objects: 60,
      list: 2,
      // Its head, the one stream, 31 that hold objects and the list in two
      // pieces each, and the last line.
      pieces: 1 + 1 + 32 * 2 + 1,
    };
    expect(clock).toHaveBeenCalledTimes(
      Object.values(parts).reduce((a, b) => a + b),
    );
  });

  it("stops when the attempt has been told to, and never answers with a file", async () => {
    const pdf = printedPdf({ objects: printedObjects(2000) });
    everyStepIsLong();
    // Whichever turn the word comes in.
    for (const at of [0, 1, 5, 20, 30]) {
      const attempt = new AbortController();
      let turns = 0;
      const beat = () => {
        if (turns++ === at) attempt.abort();
        else setImmediate(beat);
      };
      if (at === 0) attempt.abort();
      else setImmediate(beat);
      await expect(
        packPrintedPdf(pdf, attempt.signal),
        `turn ${at}`,
      ).rejects.toBeInstanceOf(AttemptAbortedError);
    }
    // And when no step is long, while a stream of objects is being deflated.
    vi.spyOn(performance, "now").mockReturnValue(0);
    const attempt = new AbortController();
    setImmediate(() => attempt.abort());
    await expect(packPrintedPdf(pdf, attempt.signal)).rejects.toBeInstanceOf(
      AttemptAbortedError,
    );
  });

  it("a file our own tools would then refuse stays as it was", async () => {
    const small = (count: number) => {
      let at = 15;
      const places: string[] = [];
      const objects = Array.from({ length: count }, (_, i) => {
        const object = `${i + 1} 0 obj\n0\nendobj\n`;
        places.push(`${String(at).padStart(10, "0")} 00000 n \n`);
        at += object.length;
        return object;
      }).join("");
      return bytesOf(
        `%PDF-1.4\n%abcd\n${objects}xref\n0 ${count + 1}\n0000000000 65535 f \n${places.join("")}trailer\n<</Size ${count + 1}\n/Root 1 0 R>>\nstartxref\n${at}\n%%EOF\n`,
      );
    };
    // Chromium has never printed so many objects in so few bytes.
    const most = xrefEntryLimit(0);
    const dense = small(most);
    // Compared here: showing 14 MB that differ would take minutes.
    expect((await packPrintedPdf(dense)) === dense).toBe(true);
    const fewer = small(1000);
    expect((await packPrintedPdf(fewer)).length).toBeLessThan(fewer.length / 3);
  });

  /** One thing each that Chromium does not write. */
  const swap = (from: string, to: string): PrintedParts => ({
    objects: printedObjects().map((o) => o.replace(from, to)),
  });
  const unusual: Record<string, () => Uint8Array> = {
    "no bytes": () => new Uint8Array(),
    "not a PDF": () => bytesOf("<!doctype html>".repeat(100)),
    "cut in the middle": () => printedPdf().subarray(0, 3000),
    "a list that is not where it says": () =>
      bytesOf(text(printedPdf()).replace(/startxref\n\d/, "startxref\n9")),
    "an object that is not where the list says": () =>
      bytesOf(text(printedPdf()).replace(/(\d)( 00000 n \ntrailer)/, "x$2")),
    "added to since": () =>
      printedPdf({ trailer: "/Size 68\n/Root 6 0 R\n/Prev 9" }),
    encrypted: () =>
      printedPdf({ trailer: "/Size 68\n/Root 6 0 R\n/Encrypt 1 0 R" }),
    "another count in the trailer": () =>
      printedPdf({ trailer: "/Size 69\n/Root 6 0 R" }),
    "a number used twice": () =>
      printedPdf({ objects: [printedObjects()[8]!, ...printedObjects()] }),
    "an object the list does not name": () =>
      printedPdf({ after: "99 0 obj\n<<>>\nendobj\n" }),
    "an object the list names and the file lacks": () =>
      printedPdf({ objects: printedObjects().filter((_, i) => i !== 10) }),
    "two objects in each other's place in the list": () => {
      const rows = text(printedPdf()).split(" 00000 n \n");
      [rows[10], rows[11]] = [rows[11]!, rows[10]!];
      return bytesOf(rows.join(" 00000 n \n"));
    },
    "a later generation": () => {
      const s = text(printedPdf());
      const i = s.indexOf(" 00000 n \ntrailer");
      return bytesOf(`${s.slice(0, i)} 00001${s.slice(i + 6)}`);
    },
    "a freed object": () =>
      bytesOf(text(printedPdf()).replace("n \ntrailer", "f \ntrailer")),
    "an object with no end": () => printedPdf(swap("/Lang (en)>>\nendobj", "")),
    "two values in one object": () =>
      printedPdf(swap("/Lang (en)>>", "/Lang (en)>> 5")),
    "brackets that do not pair": () => printedPdf(swap("null true]", "null>>")),
    "a dictionary closed as a list": () =>
      printedPdf(swap("/Lang (en)>>", "/Lang (en)]")),
    "something between two objects": () =>
      printedPdf(swap("/Lang (en)>>\nendobj\n", "/Lang (en)>>\nendobj\n\n")),
    "a string that does not end": () => printedPdf(swap("(en)", "(en")),
    "a word no PDF has": () => printedPdf(swap("null true", "null trve")),
    "a name with a byte no name has": () =>
      printedPdf(swap("/Marked true", "/Mark\u00e9d true")),
    "a reference to a later generation": () =>
      printedPdf(swap("/Pages 5 0 R", "/Pages 5 1 R")),
    "a comment inside": () => printedPdf(swap("null true", "%null true")),
    "a stream longer than it says": () =>
      printedPdf(swap("(Printed words)", "(Printed more words)")),
    "a stream with two lengths": () =>
      printedPdf(swap(">> stream", "\n/Length 3>> stream")),
    "a stream closed with another word": () =>
      printedPdf(swap("\nendstream", "\nEndStream")),
    "something before the first object": () =>
      printedPdf({ head: "%PDF-1.4\n%\u00d3\n\n" }),
    "nothing to gain": () =>
      printedPdf({
        objects: ["1 0 obj\n<<>>\nendobj\n"],
        trailer: "/Size 2\n/Root 1 0 R",
      }),
  };

  it.each(Object.keys(unusual))("%s: the bytes as they were", async (name) => {
    const pdf = unusual[name]!();
    let told = 0;
    expect(await packPrintedPdf(pdf, undefined, () => (told += 1))).toBe(pdf);
    // The daemon's log hears of each shape, and not of a file that is small.
    expect(told).toBe(name === "nothing to gain" ? 0 : 1);
  });

  it("200 files with something changed in them: as they were, or the same objects", async () => {
    const whole = text(printedPdf());
    /** Numbers that look random and are the same on every run. */
    let seed = 20261228;
    const upTo = (n: number) =>
      (seed = (Math.imul(seed, 48271) >>> 0) % 2147483647) % n;
    const changes: ((s: string, at: number) => string)[] = [
      (s, at) => s.slice(0, at) + s.slice(at + 1 + upTo(40)),
      (s, at) => s.slice(0, at),
      (s, at) => s.slice(0, at) + s.slice(at - upTo(at || 1)),
      // The next digit, another one: a number, a length, a place, a name.
      (s, at) =>
        s.slice(0, at) + s.slice(at).replace(/\d/, () => String(upTo(10))),
      (s, at) =>
        s.slice(0, at) + String.fromCharCode(upTo(256)) + s.slice(at + 1),
    ];
    let packed = 0;
    for (let i = 0; i < 200; i += 1) {
      const pdf = bytesOf(
        changes[i % changes.length]!(whole, upTo(whole.length)),
      );
      const answer = await packPrintedPdf(pdf);
      if (answer === pdf) continue;
      packed += 1;
      const [was, is] = await Promise.all([
        pdfObjects(pdf),
        ownObjects(answer),
      ]);
      expect(is, `change ${i}`).toEqual(was);
    }
    // Both happened: a changed digit inside a value is still a sound file.
    expect(packed).toBeGreaterThan(20);
    expect(packed).toBeLessThan(150);
  });
});
