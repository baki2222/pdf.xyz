// @vitest-environment node
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  pdfObjects,
  printedObjects,
  printedPdf,
  type PrintedParts,
} from "@/tests/printed-pdf";
import { openStepMeter } from "@/tests/step-meter";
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

describe("packing what Chromium printed", () => {
  it("is smaller, needs PDF 1.5, and holds the same objects under the same numbers", async () => {
    const pdf = printedPdf();
    const packed = await packPrintedPdf(pdf);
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
    expect(await packPrintedPdf(pdf)).toBe(pdf);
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
