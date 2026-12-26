// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { PDFDocument, rgb } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import {
  MAX_SIGNATURES,
  checkSignatures,
  pdfDate,
  pdfText,
  type SignatureReport,
} from "./check";
import { StandardSecurityHandler } from "../security/standard-handler";
import { Pace } from "../pace";
import { DerError, element, octets, readDer } from "./der";
import { RawPdf, Source } from "./raw-pdf";
import {
  COMMON_NAME,
  EMAIL,
  certificate,
  der,
  nameOf,
  oid,
  signedAgain,
  signedPdf,
  signerInfo,
} from "@/tests/signature-value-pdf";

/**
 * The property that may never fail: "intact" is never said when any byte
 * follows what the signature covers, a line end included.
 *
 * Every file in the folder is judged, and the table must name every file, so
 * a fixture cannot be added without an answer. How they were made is in the
 * folder's README.
 */
const FOLDER = join(process.cwd(), "src/tests/fixtures/signed-pdf");
const files = readdirSync(FOLDER)
  .filter((f) => f.endsWith(".pdf"))
  .map((f) => f.slice(0, -4));
const load = (name: string) =>
  new Uint8Array(readFileSync(join(FOLDER, `${name}.pdf`)));

async function check(bytes: Uint8Array, password?: string) {
  const result = await checkSignatures(bytes, password);
  if (result.kind !== "checked") throw new Error(result.kind);
  return result.check;
}
const verdict = (s: SignatureReport) => `${s.outcome}: ${s.reason.code}`;

/** Signed one after the other: only the last covers what is there now. */
const TWO_PEOPLE = ["added: added", "intact: covers-file"];

const EXPECTED: Record<string, string[]> = {
  // Nothing was done to these after signing.
  "rsa-sha256": ["intact: covers-file"],
  "rsa-pss": ["intact: covers-file"],
  "ecdsa-p256": ["intact: covers-file"],
  "ecdsa-p384": ["intact: covers-file"],
  "ecdsa-p521": ["intact: covers-file"],
  ed25519: ["intact: covers-file"],
  "self-signed": ["intact: covers-file"],
  "bangla-name": ["intact: covers-file"],
  "no-attributes": ["intact: covers-file"],
  "open-lengths": ["intact: covers-file"],
  "outside-dates": ["intact: covers-file"],
  "cades-timestamp": ["intact: covers-file"],
  "timestamp-of-another": ["intact: covers-file"],
  "nested-field": ["intact: covers-file"],
  "unlisted-field": ["intact: covers-file"],
  "looping-fields": ["intact: covers-file"],
  "long-field-name": ["intact: covers-file"],
  // Its form also holds the mark that lets Reader save it.
  "reader-rights-signed": ["intact: covers-file"],
  "damaged-table": ["intact: covers-file"],
  encrypted: ["intact: covers-file"],
  // The pages are as signed. What the certificate or the timestamp says is
  // not protected, and the page says so.
  "another-name": ["intact: covers-file"],
  "blank-name": ["intact: covers-file"],
  "self-made-timestamp": ["intact: covers-file"],

  // Honest: a second person signed, or a timestamp and certificates came.
  "two-signatures": TWO_PEOPLE,
  "xref-stream": TWO_PEOPLE,
  "long-term": TWO_PEOPLE,
  "second-signature-visible": TWO_PEOPLE,
  "second-in-empty-box": TWO_PEOPLE,
  "prepared-box-locked": TWO_PEOPLE,
  "three-people": ["added: added", ...TWO_PEOPLE],
  // Honest: a form was filled in, which the first signer allowed.
  "certified-then-filled": ["added: added"],
  "added-comment": ["added: added"],

  // Blank space alone, which is an addition like any other.
  "trailing-newlines": ["added: added"],

  // Other things that were saved into the file after signing.
  "added-text": ["added: added"],
  "details-saved-again": ["added: added"],
  "certified-nothing-allowed": ["added: added"],
  // Two boxes show one signature, or none does any more: one card.
  "in-two-boxes": ["added: added"],
  "field-removed": ["added: added"],
  // The tables do not list it any more, and its bytes are still there.
  "taken-out-then-signed": TWO_PEOPLE,
  "taken-out-and-marked": ["added: added"],

  // Changed, or the signature does not match.
  "altered-text": ["changed: content"],
  "altered-sha1": ["changed: signature"],
  "altered-signature": ["changed: signature"],
  "another-certificate": ["changed: certificate"],
  "blank-line-in-front": ["changed: moved"],
  // A value that goes on behind the signature: the covered bytes are as
  // signed, and the page says that something else is there. It was
  // "unchecked" while the word was "unchanged".
  "after-signature": ["intact: covers-file"],
  // Not clear, so not said.
  "two-methods": ["unchecked: two-methods"],
  "sentence-as-format": ["unchecked: format"],
  // MuPDF 1.21 signs with SHA-1.
  "mutool-signed": ["unchecked: weak"],
  "sha1-detached": ["unchecked: weak"],
  "pkcs7-sha1": ["unchecked: weak"],
  "x509-rsa-sha1": ["unchecked: weak"],
  "pkcs7-sha1-sha256": ["unchecked: weak"],
  "small-key": ["unchecked: weak"],
  brainpool: ["unchecked: algorithm"],
  sha224: ["unchecked: algorithm"],
  "unknown-format": ["unchecked: format"],
  "gap-too-wide": ["unchecked: range"],
  "not-from-zero": ["unchecked: range"],
  "start-moved": ["unchecked: range"],
  "gap-too-early": ["unchecked: range"],
  "extra-range": ["unchecked: range"],
  "three-ranges": ["unchecked: range"],
  // Its reason and its time stand after the end of the range.
  "range-stops-early": ["unchecked: range"],
  "range-past-end": ["unchecked: cut-short"],
  "no-range": ["unchecked: range"],
  "two-contents": ["unchecked: repeated"],
  "two-ranges": ["unchecked: repeated"],
  "carried-content": ["unchecked: damaged"],
  // The number in its box was changed after signing, so the box names a
  // value that is not there and nothing shows the signature.
  "missing-value": ["changed: content", "unchecked: damaged"],
  // A second signer does not hide that the first signature proves nothing.
  "weak-then-stamp": ["unchecked: weak", "intact: covers-file"],
  "two-signers": ["unchecked: several-signers"],
  // No signature.
  "no-signature": [],
  "empty-box": [],
  // A box with only the room for a signature. It was "unchecked: damaged"
  // until 2026-12-26, a card for a signature that nobody made.
  "zero-contents": [],
  "reader-rights": [],
};

const PASSWORD: Record<string, string> = { encrypted: "open-signed-test" };

describe("the outcome for every signed file", () => {
  it("has an answer for every file in the folder, and a file for every answer", () => {
    expect(files.length).toBeGreaterThan(50);
    expect([...files].sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(files)("%s", async (name) => {
    const { signatures } = await check(load(name), PASSWORD[name]);
    expect(signatures.map(verdict)).toEqual(EXPECTED[name]);
  });
});

describe("'intact' is a statement about every byte of the file", () => {
  const withTail = (name: string, tail: string) =>
    new Uint8Array(Buffer.concat([load(name), Buffer.from(tail, "latin1")]));

  const hasSignature = files.filter((f) => EXPECTED[f]!.length > 0);
  it.each(hasSignature)(
    "%s: one more byte, and nothing in it reads intact",
    async (name) => {
      for (const tail of ["x", "%", "\f", "\n", " ", "\r", "\t", "\0"]) {
        const result = await checkSignatures(
          withTail(name, tail),
          PASSWORD[name],
        );
        const all = result.kind === "checked" ? result.check.signatures : [];
        expect(all.length).toBeGreaterThan(0);
        expect(all.map((s) => s.outcome)).not.toContain("intact");
      }
    },
  );

  // Until the third review blank space was an exception. A blank byte is a byte.
  it("blank space is no exception, however little", async () => {
    const outcomes = async (tail: string) =>
      (await check(withTail("rsa-sha256", tail))).signatures.map((s) => [
        s.outcome,
        s.covered,
      ]);
    const { length } = load("rsa-sha256");
    expect(await outcomes("")).toEqual([["intact", length]]);
    for (const tail of ["\n", " \r\n\t\0", " ".repeat(1000)])
      expect(await outcomes(tail)).toEqual([["added", length]]);
  });
});

describe("the signed version", () => {
  const ADDED = files.filter((f) => EXPECTED[f]!.includes("added: added"));

  it.each(ADDED)(
    "%s: the covered bytes, which read intact by themselves",
    async (name) => {
      const bytes = load(name);
      const text = Buffer.from(bytes).toString("latin1");
      const { signatures } = await check(bytes);
      const added = signatures.filter((s) => s.outcome === "added");
      expect(added.length).toBeGreaterThan(0);
      for (const s of added) {
        // The file says how far it goes, in its own words.
        const ends = [
          ...text.matchAll(/\/ByteRange \[0 \d+ (\d+) (\d+) *\]/g),
        ].map((m) => Number(m[1]) + Number(m[2]));
        expect(ends).toContain(s.covered);
        expect(s.covered).toBeLessThan(bytes.length);
        const part = await check(bytes.slice(0, s.covered!));
        const same = part.signatures.filter((p) => p.covered === s.covered);
        expect(same.map(verdict)).toEqual(["intact: covers-file"]);
        expect(same[0]!.signer).toEqual(s.signer);
        expect(same[0]!.field).toBe(s.field);
      }
    },
  );

  it("is one also when no box shows the signature in it", async () => {
    // Until 2026-12-26 it was not offered then: the outcome asked for a box.
    const { signatures } = await check(
      new Uint8Array([...signedAgain(signedPdf(), 20), 10]),
    );
    expect(signatures.map((s) => [s.outcome, s.boxes])).toEqual([
      ["added", 1],
      ["added", 0],
    ]);
  });

  it("knows which signature stands after what another one covers", async () => {
    const { signatures } = await check(load("two-signatures"));
    const [first, second] = signatures;
    expect(second!.from).toBeGreaterThanOrEqual(first!.covered!);
    expect(first!.from).toBeLessThan(first!.covered!);
    const [odd] = (await check(load("gap-too-wide"))).signatures;
    expect([odd!.covered, odd!.from]).toEqual([null, null]);
  });

  it("says what was typed at signing, not what a later save wrote", async () => {
    const [s] = (await check(load("details-saved-again"))).signatures;
    expect([s!.why, s!.place, s!.field]).toEqual([
      "I approve this",
      "Dhaka",
      "Buyer",
    ]);
  });
});

describe("no byte the signature covers can change under 'intact'", () => {
  it.each(["rsa-sha256", "ecdsa-p256", "two-signatures", "long-term"])(
    "%s: a changed byte anywhere in the signed part",
    async (name) => {
      const original = load(name);
      const text = Buffer.from(original).toString("latin1");
      const first = /\/ByteRange \[0 (\d+) (\d+) (\d+)/.exec(text)!;
      const [a, b, c] = [first[1], first[2], first[3]].map(Number) as [
        number,
        number,
        number,
      ];
      const signed = (at: number) => at < a || (at >= b && at < b + c);
      let tried = 0;
      for (let at = 0; at < b + c; at += 23) {
        if (!signed(at)) continue;
        const bytes = original.slice();
        bytes[at] = bytes[at]! ^ 1;
        tried += 1;
        const result = await checkSignatures(bytes);
        if (result.kind !== "checked") continue;
        // The first signature is the one that covers this byte. A damaged
        // file may list fewer; none that is left may cover it and pass.
        for (const s of result.check.signatures)
          if (s.covered !== null && s.covered > at)
            expect(`${at} ${s.outcome}`).not.toBe(`${at} intact`);
      }
      expect(tried).toBeGreaterThan(40);
    },
  );

  it.each([
    ["a line of text", "hello\n"],
    ["a comment that names a table", "% startxref 9\n"],
    ["a loose object", "4 0 obj\n<< >>\nendobj\n"],
    ["a trailer alone", "trailer\n<< /Root 9 0 R >>\n"],
    ["a second end", "startxref\n0\n%%EOF\n"],
    ["another PDF", "%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n"],
  ])("%s after the end", async (_, tail) => {
    const bytes = Buffer.concat([load("rsa-sha256"), Buffer.from(tail)]);
    const { signatures } = await check(new Uint8Array(bytes));
    expect(signatures.map((s) => s.outcome)).toEqual(["added"]);
  });

  it("does not accept bytes before the first one", async () => {
    const bytes = Buffer.concat([Buffer.from("x"), load("rsa-sha256")]);
    const result = await checkSignatures(new Uint8Array(bytes));
    if (result.kind !== "checked") return;
    for (const s of result.check.signatures)
      expect(s.outcome).not.toBe("intact");
  });
});

/**
 * A server sent a blank line, or a byte order mark, and then the PDF, and that
 * was signed. The signature covers all of it.
 */
describe("a file that was signed with something in front of the PDF", () => {
  const LEADS = ["\n", "\r\n", "\xef\xbb\xbf", "<html>"];
  it.each(LEADS)("%j", async (lead) => {
    const file = signedPdf({}, { lead });
    const read = async (bytes: Uint8Array) =>
      (await check(bytes)).signatures.map(verdict);
    // Both read "unchecked" until 2026-12-26, since programs count the places
    // in such a file in two ways. The bytes are as signed for all of them.
    expect(await read(file)).toEqual(["intact: covers-file"]);
    const [report] = (await check(file)).signatures;
    expect(report!.covered).toBe(file.length);
    expect(await read(new Uint8Array([...file, 10]))).toEqual(["added: added"]);
    // What was changed in it is still found.
    const altered = file.slice();
    altered[file.indexOf(0x37, lead.length)] = 0x36;
    expect(await read(altered)).toEqual(["changed: content"]);
  });
});

describe("a signed file that was saved again, or cut short", () => {
  const verdicts = async (bytes: Uint8Array) =>
    (await check(bytes)).signatures.map(verdict);
  const REWRITTEN = ["changed: rewritten"];

  it.each([true, false])(
    "drawn on and saved as a new file (object streams: %s)",
    async (useObjectStreams) => {
      const doc = await PDFDocument.load(load("rsa-sha256"));
      doc.getPage(0).drawText("Extra", { x: 20, y: 20, color: rgb(1, 0, 0) });
      expect(await verdicts(await doc.save({ useObjectStreams }))).toEqual(
        REWRITTEN,
      );
    },
  );

  it("merged into another file", async () => {
    const from = await PDFDocument.load(load("rsa-sha256"));
    const into = await PDFDocument.create();
    into.addPage();
    const [page] = await into.copyPages(from, [0]);
    into.addPage(page);
    expect(await verdicts(await into.save())).toEqual(REWRITTEN);
  });

  it("does not say so when the method cannot be checked", async () => {
    const doc = await PDFDocument.load(load("sha224"));
    doc.addPage();
    // Long enough for the old byte numbers to fall inside it.
    let seed = 1;
    const noise = () => (seed = (seed * 48_271) % 2_147_483_647) & 255;
    await doc.attach(new Uint8Array(20_000).map(noise), "x");
    expect(await verdicts(await doc.save())).toEqual(["unchecked: rewritten"]);
  });

  it("a download that lost its end", async () => {
    const whole = load("rsa-sha256");
    expect(await verdicts(whole.slice(0, -40))).toEqual([
      "unchecked: cut-short",
    ]);
    // Cut inside the signature itself: nothing is left to say where it was.
    // Until 2026-12-26 a card was made for it without a signature behind it,
    // and an unsigned file with many examples of a range got the same card.
    const cut = await check(whole.slice(0, Math.floor(whole.length * 0.6)));
    expect([cut.signatures, cut.unread]).toEqual([[], true]);
  });
});

describe("a small file cannot ask for endless work", () => {
  const latin1 = (text: string) => Buffer.from(text, "latin1");
  /** A form whose field list is packed, and rows for more objects. */
  function crafted(fields: string, more: { rows: number; body: string }) {
    let bytes = latin1("%PDF-1.7\n");
    const at: Record<number, number> = {};
    const put = (num: number, body: string | Buffer) => {
      at[num] = bytes.length;
      bytes = Buffer.concat([
        bytes,
        latin1(`${num} 0 obj\n`),
        Buffer.isBuffer(body) ? body : latin1(body),
        latin1("\nendobj\n"),
      ]);
    };
    const stream = (dict: string, data: Buffer) =>
      Buffer.concat([
        latin1(
          `<< ${dict} /Filter /FlateDecode /Length ${data.length} >>\nstream\n`,
        ),
        data,
        latin1("\nendstream"),
      ]);
    put(1, "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields 7 0 R >> >>");
    put(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
    put(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>");
    put(5, more.body);
    put(
      6,
      stream(
        "/Type /ObjStm /N 1 /First 4",
        deflateSync(latin1(`7 0 ${fields}`)),
      ),
    );
    const start = bytes.length;
    const rows: [number, number][] = [
      [0, 0],
      [1, at[1]!],
      [1, at[2]!],
      [1, at[3]!],
      [0, 0],
      [1, at[5]!],
      [1, at[6]!],
      [2, 6],
      [1, start],
      ...Array.from({ length: more.rows }, (): [number, number] => [1, at[5]!]),
    ];
    const table = Buffer.concat(
      rows.map(([type, value]) => {
        const row = Buffer.alloc(6);
        row[0] = type;
        row.writeUInt32BE(value, 1);
        return row;
      }),
    );
    put(
      8,
      stream(
        `/Type /XRef /Size ${100 + more.rows} /Index [0 9 100 ${more.rows}] /W [1 4 1] /Root 1 0 R`,
        deflateSync(table),
      ),
    );
    return new Uint8Array(
      Buffer.concat([bytes, latin1(`startxref\n${start}\n%%EOF\n`)]),
    );
  }

  it("lists the first signatures, and says that there are more", async () => {
    const bytes = crafted(
      `[${"<</FT/Sig/V<</ByteRange[0 1 2 3]/Contents<01>>>>>".repeat(3000)}]`,
      {
        rows: 0,
        body: "null",
      },
    );
    const { signatures, more, unread } = await check(bytes);
    expect([signatures.length, more]).toEqual([MAX_SIGNATURES, true]);
    // Not all 3,000 were looked at.
    expect(unread).toBe(true);
    expect((await check(load("two-signatures"))).more).toBe(false);
  });

  it("reads an object's number before its contents", async () => {
    // Every listed object is said to be at the start of one large one. Read
    // in full each time, that is 2,000 x 400 KB; the reader's own limit on
    // bytes read would be passed, and it would throw.
    const refs = Array.from({ length: 2000 }, (_, i) => `${100 + i} 0 R`);
    const bytes = crafted(`[${refs.join(" ")}]`, {
      rows: refs.length,
      body: `[${"0 ".repeat(200_000)}]`,
    });
    expect((await check(bytes)).signatures).toEqual([]);
  });

  it("stops at packed objects that all start at one large one", async () => {
    // 4,000 numbers for one text of 100,000: 400 MB to read, from a few KB.
    // Only the ones that a box or a page names are read.
    const count = 4000;
    const refs = (n: number) =>
      Array.from({ length: n }, (_, i) => `${10 + i} 0 R`).join(" ");
    const file = (n: number) =>
      new Uint8Array(
        Buffer.concat([
          latin1(
            `%PDF-1.7\n1 0 obj\n<< /Type /Catalog /AcroForm << /Fields [${refs(n)}] >> >>\nendobj\n6 0 obj\n${packed}`,
          ),
          data,
          latin1("\nendstream\nendobj\n"),
        ]),
      );
    const head = Array.from({ length: count }, (_, i) => `${10 + i} 0 `).join(
      "",
    );
    const data = deflateSync(latin1(`${head}(${" ".repeat(100_000)})`));
    const packed = `<< /Type /ObjStm /N ${count} /First ${head.length} /Filter /FlateDecode /Length ${data.length} >>\nstream\n`;
    expect((await check(file(0))).signatures).toEqual([]);
    expect(file(count).length).toBeLessThan(60_000);
    expect(await checkSignatures(file(count))).toEqual({ kind: "limit" });
  });

  it("stops at more values than are kept for one file", async () => {
    // Each takes many times the room of the two bytes it is written with.
    const fields = (count: number) =>
      crafted(`[${"0 ".repeat(count)}]`, { rows: 0, body: "null" });
    expect((await check(fields(100_000))).signatures).toEqual([]);
    expect(fields(700_000).length).toBeLessThan(20_000);
    expect(await checkSignatures(fields(700_000))).toEqual({ kind: "limit" });
  });

  it("is not slow with objects that lie inside each other", async () => {
    // Each one is a string that never ends. It was "limit" while every one of
    // them was read to its end.
    const count = 4000;
    const inside = Array.from(
      { length: count },
      (_, i) => `${10 + i} 0 obj\n(${" ".repeat(90)}\n`,
    ).join("");
    const bytes = latin1(
      `%PDF-1.7\n1 0 obj\n<< /Type /Catalog /AcroForm << /Fields [] >> >>\nendobj\n${inside}`,
    );
    const file = new Uint8Array(bytes);
    expect((await check(file)).signatures).toEqual([]);
    const pdf = await RawPdf.lenient(await Source.of(file));
    expect(pdf.spent).toBeLessThan(file.length);
  });
});

describe("a signature that could not be read", () => {
  const unread = async (bytes: Uint8Array) => {
    const { signatures, unread } = await check(bytes);
    return [signatures.length, unread];
  };
  const form = (fields: string, objects: string) =>
    new Uint8Array(
      Buffer.from(
        `%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${fields}] >> >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] /Annots [5 0 R] >>\nendobj\n${objects}trailer\n<< /Root 1 0 R >>\n`,
        "latin1",
      ),
    );

  it("is never no signature", async () => {
    const good = "<< /FT /Sig /T (A) >>";
    const text = "5 0 obj\n<< /Subtype /Link /Rect [0 0 1 1] >>\nendobj\n";
    expect(
      await unread(form("4 0 R", `4 0 obj\n${good}\nendobj\n${text}`)),
    ).toEqual([0, false]);
    // A box that is listed and does not read.
    expect(
      await unread(form("4 0 R", `4 0 obj\n<< /FT /Sig ) >>\nendobj\n${text}`)),
    ).toEqual([0, true]);
    // One that only a page shows.
    expect(
      await unread(form("", "5 0 obj\n<< /FT /Sig ) >>\nendobj\n")),
    ).toEqual([0, true]);
    // A damaged link is none.
    expect(
      await unread(form("", "5 0 obj\n<< /Subtype /Link ) >>\nendobj\n")),
    ).toEqual([0, false]);
  });

  it("is not said of a form that nobody signed, for a small fault in it", async () => {
    // Each of these read "may hold a signature" until 2026-12-26.
    const box = (keys: string) => `<< /FT /Tx /T (Name) ${keys} >>`;
    const objects = (four: string, head = "4 0 obj") =>
      `${head}\n${four}\nendobj\n5 0 obj\n<< /Subtype /Link >>\nendobj\n`;
    const listed = (four: string, head?: string) =>
      unread(form("4 0 R", objects(four, head)));
    const faults = [
      box("/Rect [--5 0 1 1]"),
      box("/Rect [1E-05 0 1 1]"),
      box("/Rect [0.0.5 0 1 1]"),
      box("/DA (b))"),
      "<< /T (Name) /SigFlags ) >>",
      "<< /T (Name) /V (#1) ) >>",
    ];
    for (const four of faults)
      expect(await listed(four), four).toEqual([0, false]);
    // The number is used again, with another generation.
    expect(await listed("<< /Type /Font >>", "4 1 obj")).toEqual([0, false]);
    // Such a number in a signature box: the box reads, and it is empty.
    const empty = async (fields: string, four: string) => {
      const { emptyFields, unread } = await check(form(fields, four));
      return [emptyFields, unread];
    };
    const sig = (rect: string, head: string) =>
      objects(`<< /FT /Sig /T (A) /Rect [${rect}] >>`, head);
    for (const rect of ["--5 0 1 1", "1E-05 0 1 1", "0.0.5 0 1 1"])
      expect(await empty("4 0 R", sig(rect, "4 0 obj")), rect).toEqual([
        1,
        false,
      ]);
    // Listed with the old generation too, which names nothing now.
    expect(await empty("4 0 R 4 1 R", sig("0 0 1 1", "4 1 obj"))).toEqual([
      1,
      false,
    ]);
    // The control: the same faults in what could be a signature box.
    for (const four of [
      "<< /FT /Sig /T (Name) ) >>",
      "<< /FT /S#69g /T (Name) ) >>",
      "<< /FT/Sig/T (Name) ) >>",
    ])
      expect(await listed(four), four).toEqual([0, true]);
    // A part of a signature box that does not read, with no kind of its own.
    expect(
      await unread(
        form(
          "4 0 R",
          "4 0 obj\n<< /FT /Sig /T (A) /Kids [5 0 R] >>\nendobj\n5 0 obj\n<< /V ) >>\nendobj\n",
        ),
      ),
    ).toEqual([0, true]);
  });

  it("is said of boxes inside more boxes than are followed", async () => {
    const nest = (levels: number) =>
      Array.from(
        { length: levels },
        (_, i) =>
          `${10 + i} 0 obj\n<< /T (A) ${i + 1 < levels ? `/Kids [${11 + i} 0 R]` : "/FT /Sig"} >>\nendobj\n`,
      ).join("");
    expect(await unread(form("10 0 R", nest(20)))).toEqual([0, false]);
    expect(await unread(form("10 0 R", nest(90)))).toEqual([0, true]);
  });

  it("is said beside the ones that are listed", async () => {
    const range = "/ByteRange [0 10 20 30]";
    const other = (body: string) => signedPdf({}, { objects: { 20: body } });
    expect(await unread(signedPdf())).toEqual([1, false]);
    expect(await unread(other(`<< /Other << ${range} >> >>`))).toEqual([
      1,
      true,
    ]);
    // Words on a page or in a text are no signature.
    expect(await unread(other(`(${range})`))).toEqual([1, false]);
  });

  it("is found on a page that stands in the page tree itself", async () => {
    // Most programs take a page or a tree that is not an object of its own.
    const box = "<< /Subtype /Widget /FT /Sig /T (A) >>";
    const page = "<< /Type /Page /MediaBox [0 0 9 9] /Annots [5 0 R] >>";
    const tree = `<< /Type /Pages /Kids [${page}] /Count 1 >>`;
    const empty = async (pages: string, objects: string) =>
      (
        await check(
          new Uint8Array(
            Buffer.from(
              `%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages ${pages} >>\nendobj\n${objects}5 0 obj\n${box}\nendobj\ntrailer\n<< /Root 1 0 R >>\n`,
              "latin1",
            ),
          ),
        )
      ).emptyFields;
    expect(await empty("2 0 R", `2 0 obj\n${tree}\nendobj\n`)).toBe(1);
    expect(await empty(tree, "")).toBe(1);
    expect(
      await empty("<< /Kids [2 0 R] >>", `2 0 obj\n${tree}\nendobj\n`),
    ).toBe(1);
    expect(await empty("<< /Kids [7 (A) null] >>", "")).toBe(0);
  });

  it("is found by the box above one that is no object of its own", async () => {
    const { emptyFields } = await check(
      form(
        "",
        "5 0 obj\n<< /Subtype /Widget /Parent << /FT /Sig /T (A) >> >>\nendobj\n",
      ),
    );
    expect(emptyFields).toBe(1);
  });

  it("is not said of an integrity code, which nobody signed", async () => {
    const code = (keys: string) =>
      `<< /MACLocation /Standalone /ByteRange [0 10 20 30] ${keys} >>`;
    const beside = (keys: string) =>
      unread(signedPdf({}, { objects: { 20: code(keys) } }));
    expect(await beside("/MAC <00>")).toEqual([1, false]);
    // One that has a value too is listed, however its name is written.
    expect(await beside("/Contents <00>")).toEqual([2, false]);
    expect(await beside("/#43ontents <00>")).toEqual([2, false]);
    // The file alone has none.
    const { signatures, unread: more } = await check(
      form("", `5 0 obj\n${code("/MAC <00>")}\nendobj\n`),
    );
    expect([signatures, more]).toEqual([[], false]);
  });

  it("is found by the box above the one on the page", async () => {
    // The form lists nothing, and the box takes its kind from its parent.
    const { emptyFields } = await check(
      form(
        "",
        "5 0 obj\n<< /Subtype /Widget /Parent 6 0 R >>\nendobj\n6 0 obj\n<< /FT /Sig /T (A) /Kids [5 0 R] >>\nendobj\n",
      ),
    );
    expect(emptyFields).toBe(1);
  });

  it("is found by a value above the box on the page", async () => {
    const value = "<< /Type /Sig /Contents <01> >>";
    const box = (kind: string, up: string) =>
      check(
        form(
          "",
          `5 0 obj\n<< /Subtype /Widget ${kind} /Parent 6 0 R >>\nendobj\n6 0 obj\n<< /T (A) ${up} >>\nendobj\n`,
        ),
      );
    expect((await box("/FT /Sig", `/V ${value}`)).signatures).toHaveLength(1);
    expect((await box("/FT /Sig", "")).emptyFields).toBe(1);
    expect((await box("/FT /Tx", `/V ${value}`)).signatures).toEqual([]);
  });

  it("is found in a box with fields of another kind under it", async () => {
    const value = "/V << /Type /Sig /Contents <01> >>";
    const under = (kid: string) =>
      check(
        form(
          "6 0 R",
          `5 0 obj\n<< /Subtype /Widget /T (B) ${kid} /Parent 6 0 R >>\nendobj\n6 0 obj\n<< /T (A) /FT /Sig ${value} /Kids [5 0 R] >>\nendobj\n`,
        ),
      );
    const names = async (kid: string) =>
      (await under(kid)).signatures.map((s) => s.field);
    expect(await names("/FT /Tx")).toEqual(["A"]);
    // One of the same kind is the signature itself.
    expect(await names("")).toEqual(["A.B"]);
    expect(await names("/FT /Sig")).toEqual(["A.B"]);
  });
});

describe("work for one file", () => {
  it("does not grow with texts that each run on to the end", async () => {
    // No table lists them. This was "unchecked: limit" while the answer asked
    // how other programs read each of them.
    const before = `9 0 obj (${" ".repeat(90)}\n`.repeat(4000);
    const { signatures } = await check(signedPdf({}, { before }));
    expect(signatures.map(verdict)).toEqual(["intact: covers-file"]);
    const pdf = await RawPdf.lenient(
      await Source.of(signedPdf({}, { before })),
    );
    expect(pdf.spent).toBeLessThan(before.length);
  });

  it("counts every row of a table, also when many tables name one", async () => {
    const spent = async (rows: string) =>
      (
        await RawPdf.lenient(
          await Source.of(signedPdf({}, { rows: () => rows })),
        )
      ).spent;
    const rows = `3000 1000\n${"0000000009 00000 f \n".repeat(1000)}`;
    // More than the bytes of the rows alone.
    expect((await spent(rows)) - (await spent(""))).toBeGreaterThan(60_000);

    // One stream of 60,000 empty rows, named by each of 200 tables.
    const count = 60_000;
    const body = deflateSync(Buffer.alloc(count * 3));
    const start = "%PDF-1.7\n";
    let text = `${start}5 0 obj\n<< /Type /XRef /Size ${count} /W [1 1 1] /Filter /FlateDecode /Length ${body.length} >>\nstream\n${body.toString("latin1")}\nendstream\nendobj\n1 0 obj\n<< /Type /Catalog >>\nendobj\n`;
    let prev = "";
    let last = 0;
    for (let i = 0; i < 200; i += 1) {
      last = text.length;
      text += `xref\n0 0\ntrailer\n<< /Root 1 0 R /XRefStm ${start.length} ${prev} >>\n`;
      prev = `/Prev ${last}`;
    }
    text += `startxref\n${last}\n%%EOF\n`;
    const source = await Source.of(new Uint8Array(Buffer.from(text, "latin1")));
    // The page gets a turn every 100,000 rows: twelve million rows give 120.
    const turns = vi.spyOn(Pace.prototype, "rest");
    await RawPdf.lenient(source);
    expect(turns.mock.calls.length).toBeGreaterThan(0);
    expect(turns.mock.calls.length).toBeLessThan(20);
    turns.mockRestore();
  });

  it("looks at a thousand names of a range, and says when there are more", async () => {
    const words = (count: number) =>
      check(
        signedPdf(
          {},
          {
            objects: Object.fromEntries(
              Array.from({ length: count }, (_, i) => [
                2000 + i,
                "(/ByteRange [0 1 2 3])",
              ]),
            ),
          },
        ),
      );
    expect((await words(300)).unread).toBe(false);
    expect((await words(1500)).unread).toBe(true);
  });

  it("is bounded for a table that names far more rows than it has", async () => {
    const bytes = signedPdf(
      {},
      { before: "xref\n0 999999999\n", rows: () => "" },
    );
    expect((await check(bytes)).signatures.map(verdict)).toEqual([
      "intact: covers-file",
    ]);
  });

  it("is counted for each version of the file", async () => {
    const three = (before: string) =>
      signedAgain(signedAgain(signedPdf({}, { before }), 20), 21);
    const read = async () =>
      (await check(three(""))).signatures.map((s) => [verdict(s), s.boxes]);
    const last = ["intact: covers-file", 0];
    expect(await read()).toEqual([
      ["added: added", 1],
      ["added: added", 0],
      last,
    ]);
    // One of them takes all there is, and none is left for the next. What it
    // costs is what stands beside the answer, and never the answer.
    const cost = vi.spyOn(RawPdf.prototype, "cost", "get").mockReturnValue(1e9);
    expect(await read()).toEqual([
      ["added: added", 1],
      ["added: added", null],
      last,
    ]);
    cost.mockRestore();
  });

  it("counts values and objects gone through, not only bytes", async () => {
    const costs = async (text: string, get?: number) => {
      const bytes = Buffer.from(`%PDF-1.7\n${text}`, "latin1");
      const pdf = await RawPdf.scanned(await Source.of(new Uint8Array(bytes)));
      if (get !== undefined) {
        await pdf.get(get);
        pdf.forget(get);
      }
      return pdf.cost - pdf.spent;
    };
    const list = `9 0 obj\n[${"0 ".repeat(1000)}]\nendobj\n`;
    // Those of an object that is not kept took their time as well.
    expect(await costs(list, 9)).toBeGreaterThan(16_000);
    expect(await costs(list)).toBeLessThan(100);
    // This was more than 7000 while each signed version of a file went through
    // all its objects again: 100 of them with 90,000 objects took 7 to 20
    // seconds. They now share one look, and each asks for what it needs.
    expect(await costs("9 0 obj\nendobj\n".repeat(1000))).toBeLessThan(100);
  });

  it("looks at the objects of a file once for all its versions", async () => {
    const count = 3000;
    const source = await Source.of(
      signedAgain(
        signedPdf(
          {},
          {
            before: `30 0 obj\n1\nendobj\n31 0 obj\n2\nendobj\n`.repeat(count),
          },
        ),
        30,
      ),
    );
    const { num } = source.marks.headers;
    const look = vi.spyOn(num, "at");
    const versions = source.marks.headers.at;
    const slots = async (end?: number) => {
      const pdf = await RawPdf.scanned(source, end);
      return pdf.slots.get(30);
    };
    // The last one in front of the end of each version counts.
    const last = await slots();
    expect(last).toMatchObject({
      kind: 1,
      offset: versions.at(versions.length - 1),
    });
    const once = look.mock.calls.length;
    expect(once).toBeGreaterThan(2 * count);
    const before = await slots(versions.at(versions.length - 1));
    expect(before).toMatchObject({ kind: 1 });
    expect((before as { offset: number }).offset).toBeLessThan(
      (last as { offset: number }).offset,
    );
    expect(look.mock.calls.length - once).toBeLessThan(100);
  });

  it("decrypts a text when it is asked for, and not before", async () => {
    const decrypt = vi.spyOn(StandardSecurityHandler.prototype, "decrypt");
    const texts = () =>
      decrypt.mock.calls.filter(([kind]) => kind === "string").length;
    const pdf = await RawPdf.lenient(await Source.of(load("encrypted")));
    await pdf.unlock(PASSWORD.encrypted!);
    const { num } = pdf.source.marks.headers;
    for (let i = 0; i < num.length; i += 1) await pdf.get(num.at(i));
    expect(texts()).toBe(0);
    const [s] = (await check(load("encrypted"), PASSWORD.encrypted)).signatures;
    expect(s!.field).toBe("buyer");
    expect(texts()).toBeGreaterThan(0);
    decrypt.mockRestore();
  });

  it("keeps no link or field that is no signature box", async () => {
    // 30,000 links, more values than one reading may keep.
    const count = 30_000;
    const page = (kind: string) =>
      Object.fromEntries([
        [
          3,
          `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [${Array.from({ length: count }, (_, i) => `${2000 + i} 0 R`).join(" ")}] >>`,
        ],
        ...Array.from({ length: count }, (_, i) => [
          2000 + i,
          `<< ${kind} /Rect [${i} 20 30 40] /Border [0 0 0] /C [1 0 0] /A << /S /GoTo /D (p${i}) >> /H /I >>`,
        ]),
      ]) as Record<number, string>;
    const { signatures } = await check(
      signedPdf({}, { objects: page("/Type /Annot /Subtype /Link") }),
    );
    expect(signatures.map(verdict)).toEqual(["intact: covers-file"]);
  }, 20_000);

  it("does not hold a hundred long values against each other", async () => {
    // Each is as long and starts the same, so a comparison reads all of it.
    const one = (i: number) =>
      `<< /Type /Sig /ByteRange [0 1 2 3] /Contents <${"30".repeat(9000)}${String(i).padStart(4, "0")}> >>`;
    const objects = Object.fromEntries(
      Array.from({ length: 900 }, (_, i) => [2000 + i, one(i)]),
    );
    const { signatures, more } = await check(signedPdf({}, { objects }));
    expect([signatures.length, more]).toEqual([MAX_SIGNATURES, true]);
  });

  it("keeps the answer of an ordinary file with thousands of objects", async () => {
    const objects = Object.fromEntries(
      Array.from({ length: 8000 }, (_, i) => [
        2000 + 2 * i + (i % 2),
        i % 2
          ? "<< /Type /Page /MediaBox [0 0 612 792] /Resources << >> >>"
          : `<< /Length 40 >>\nstream\n${"0".repeat(40)}\nendstream`,
      ]),
    );
    const { signatures, unread } = await check(signedPdf({}, { objects }));
    expect(signatures.map(verdict)).toEqual(["intact: covers-file"]);
    expect(unread).toBe(false);
  });
});

describe("what is said beside the outcome", () => {
  const one = async (name: string) =>
    (await check(load(name), PASSWORD[name])).signatures[0]!;

  it("reads the certificate, the reason, the place and the claimed time", async () => {
    const s = await one("rsa-sha256");
    expect(s.signer).toEqual({
      name: "Rahima Akter",
      organisation: "Example Company",
      email: null,
      issuer: "Test Signing Authority CA",
      notBefore: Date.UTC(2026, 0, 1),
      notAfter: Date.UTC(2036, 0, 1),
      selfIssued: false,
      bound: false,
    });
    expect([s.why, s.place]).toEqual(["I approve this", "Dhaka"]);
    expect(s.claimedAt).not.toBeNull();
    expect(s.timestamp).toBeNull();
    expect(s.outsideDates).toBe(false);
  });

  it("says when a certificate names itself", async () => {
    expect((await one("self-signed")).signer?.selfIssued).toBe(true);
  });

  it("reads a name and a reason in Bengali", async () => {
    const s = await one("bangla-name");
    expect(s.signer?.name).toBe("রহিমা আক্তার");
    expect(s.why).toBe("অনুমোদন");
  });

  it("says when the claimed time is outside the certificate's dates", async () => {
    expect((await one("outside-dates")).outsideDates).toBe(true);
  });

  it("tells a timestamp of this signature from one of something else", async () => {
    expect((await one("cades-timestamp")).timestamp).toMatchObject({
      service: "Test Time Service",
      state: "match",
    });
    expect((await one("timestamp-of-another")).timestamp?.state).toBe(
      "mismatch",
    );
  });

  it("says when a time service's certificate does not fit the time", async () => {
    const facts = async (name: string) => (await one(name)).timestamp;
    expect(await facts("self-made-timestamp")).toEqual({
      at: Date.UTC(2018, 5, 5, 8),
      service: "Famous Time Service",
      state: "match",
      outsideDates: true,
      otherUse: true,
    });
    expect(await facts("cades-timestamp")).toMatchObject({
      outsideDates: false,
      otherUse: false,
    });
  });

  it("gives no name when the certificate's name is drawn as nothing", async () => {
    expect((await one("blank-name")).signer).toMatchObject({
      name: null,
      issuer: "Test Signing Authority CA",
    });
  });

  it("says when the first signer allowed a form to be filled in", async () => {
    expect((await one("certified-then-filled")).reason).toEqual({
      code: "added",
      allowed: "fill",
    });
    // The strictest setting is not passed over in silence.
    expect((await one("certified-nothing-allowed")).reason).toEqual({
      code: "added",
      allowed: "nothing",
    });
    expect((await one("added-text")).reason).toEqual({ code: "added" });
  });

  it("knows if the signature names its certificate", async () => {
    // The name in this one was replaced after signing, and it still matches.
    const replaced = await one("another-name");
    expect(replaced.signer).toMatchObject({
      name: "Karim Hossan",
      bound: false,
    });
    expect((await one("cades-timestamp")).signer?.bound).toBe(true);
    // One that names another certificate is a mismatch.
    expect((await one("another-certificate")).signer?.bound).toBe(false);
  });

  it("shows a signature once, however many boxes show it later", async () => {
    const all = (await check(load("in-two-boxes"))).signatures;
    expect(all.map((s) => [s.id, s.signer?.name])).toEqual([
      ["1", "Rahima Akter"],
    ]);
  });

  it("joins the names of nested fields", async () => {
    expect((await one("nested-field")).field).toBe("contract.buyer");
  });

  it("knows the mark that lets Reader save a form from a signature", async () => {
    const plain = await check(load("reader-rights"));
    expect([plain.readerRights, plain.signatures.length]).toEqual([true, 0]);
    expect((await check(load("reader-rights-signed"))).readerRights).toBe(true);
    expect((await check(load("rsa-sha256"))).readerRights).toBe(false);
  });

  it("counts empty signature boxes without calling them signatures", async () => {
    const { emptyFields, signatures } = await check(load("empty-box"));
    expect([emptyFields, signatures.length]).toEqual([1, 0]);
  });
});

describe("a value made by hand", () => {
  const only = async (bytes: Uint8Array) => {
    const { signatures } = await check(bytes);
    expect(signatures).toHaveLength(1);
    return signatures[0]!;
  };

  it("is read like any other when nothing is odd about it", async () => {
    const s = await only(signedPdf({ bound: true, stampedBy: "A Service" }));
    expect(verdict(s)).toBe("intact: covers-file");
    expect(s.signer).toMatchObject({ name: "Rahima Akter", bound: true });
    expect(s.timestamp).toMatchObject({ service: "A Service", state: "match" });
  });

  it("is one signature, however many boxes reach it through a reference", async () => {
    // Each road to it was once a signature of its own, read again from the
    // start: a hundred cards, and a hundred times the work.
    const all = await only(signedPdf({}, { boxes: 99 }));
    expect([verdict(all), all.boxes]).toEqual(["intact: covers-file", 100]);
    // One card here too.
    const added = await only(
      new Uint8Array([...signedPdf({}, { boxes: 99 }), 10]),
    );
    expect([verdict(added), added.boxes]).toEqual(["added: added", 100]);
  });

  it("is found through a reference to a reference, with its box's name", async () => {
    const s = await only(signedPdf({}, { around: true }));
    expect([verdict(s), s.field]).toEqual([
      "intact: covers-file",
      "Signature1",
    ]);
  });

  it("with a second list of signers is not checked", async () => {
    // Two signers in one list were refused, and two in two lists were not.
    const other = certificate({
      names: [[COMMON_NAME, "First Signer"]],
      serial: 7,
      key: "second",
    });
    const both = (list: (data: Buffer) => Buffer) => {
      let before: Buffer = Buffer.alloc(0);
      // The list has to sign the bytes of the file it stands in.
      signedPdf((data) => ((before = list(data)), Buffer.alloc(1)));
      return signedPdf({
        certificates: [certificate(), other],
        signersBefore: [before],
      });
    };
    const real = both((data) => der(0x31, signerInfo(data, { by: other })));
    expect(verdict(await only(real))).toBe("unchecked: several-signers");
    const empty = both(() => der(0x31));
    expect(verdict(await only(empty))).toBe("unchecked: damaged");
  });

  it("reads when its attributes are not written as DER, and only then", async () => {
    // The signature is over their DER form, however they are written. Such a
    // file read "changed" until 2026-12-26, and nothing in it had changed.
    const wide = (body: Buffer) => [
      Buffer.from([0xa0, 0x82, body.length >> 8, body.length & 255]),
      body,
    ];
    const open = (body: Buffer) => [
      Buffer.from([0xa0, 0x80]),
      body,
      Buffer.from([0, 0]),
    ];
    const ways: ((all: Buffer[]) => Buffer)[] = [
      (all) => der(0xa0, ...all.reverse()),
      (all) => Buffer.concat(wide(Buffer.concat(all))),
      (all) => Buffer.concat(open(Buffer.concat(all.reverse()))),
    ];
    for (const written of ways) {
      const file = signedPdf({ written });
      expect(verdict(await only(file))).toBe("intact: covers-file");
      file[file.length - 1] = 32;
      expect(verdict(await only(file))).toBe("changed: content");
    }
    // The same bytes in another order say the same; other bytes do not.
    const extra = der(0x30, oid("1.2.3"), der(0x31, der(5)));
    const other = signedPdf({ written: (all) => der(0xa0, extra, ...all) });
    expect(verdict(await only(other))).toBe("changed: signature");
  });

  it("finds the certificate when the issuer is written in another string type", async () => {
    const issuer = (name: string, kind: number) =>
      only(signedPdf({ issuer: nameOf([[COMMON_NAME, name]], kind) }));
    expect(verdict(await issuer("Test Authority", 0x13))).toBe(
      "intact: covers-file",
    );
    for (const [name, kind] of [
      ["Test authority", 0x0c],
      ["Another Authority", 0x13],
    ] as const)
      expect(verdict(await issuer(name, kind))).toBe(
        "unchecked: no-certificate",
      );
  });

  it("does not take SHA-1 as proof of which certificate it names", async () => {
    const bound = async (by: true | "SHA-1") => {
      const s = await only(signedPdf({ bound: by }));
      return [verdict(s), s.signer?.bound];
    };
    expect(await bound(true)).toEqual(["intact: covers-file", true]);
    expect(await bound("SHA-1")).toEqual(["intact: covers-file", false]);
    // One that does not fit names another certificate all the same.
    const by = certificate();
    const twin = certificate({ names: [[COMMON_NAME, "Somebody Else"]] });
    const s = await only(
      signedPdf({ by, bound: "SHA-1", certificates: [twin] }),
    );
    expect(verdict(s)).toBe("changed: certificate");
  });

  it("with a part that has no place in it is not checked", async () => {
    const extra = der(4, Buffer.from("x"));
    const s = await only(signedPdf({ afterSignature: [extra] }));
    expect(verdict(s)).toBe("unchecked: damaged");
    const t = await only(
      signedPdf({ signersBefore: [der(0xa2, oid("1.2.3"))] }),
    );
    expect(verdict(t)).toBe("unchecked: damaged");
  });

  it("with two certificates that fit does not say that there is none", async () => {
    const by = certificate();
    const other = certificate({ names: [[COMMON_NAME, "Somebody Else"]] });
    const s = await only(signedPdf({ by, certificates: [by, other] }));
    expect(verdict(s)).toBe("unchecked: several-certificates");
    const none = await only(signedPdf({ certificates: [] }));
    expect(verdict(none)).toBe("unchecked: no-certificate");
    // What was signed is another file all the same.
    const file = signedPdf({ certificates: [] });
    file[file.length - 1] = 32;
    expect(verdict(await only(file))).toBe("changed: signature");
  });

  it("knows that a swapped certificate's dates and email are not protected", async () => {
    const by = certificate({
      names: [
        [COMMON_NAME, "Rahima Akter"],
        [EMAIL, "other@example.com"],
      ],
      from: "200101000000Z",
      to: "210101000000Z",
    });
    const s = await only(signedPdf({ by }));
    expect(s.signer).toMatchObject({
      email: "other@example.com",
      notAfter: Date.UTC(2021, 0, 1),
      bound: false,
    });
  });

  it("keeps a name of a thousand parts to a line or two", async () => {
    const names = Array.from({ length: 1000 }, (_, i): [string, string] => [
      COMMON_NAME,
      `Name ${i}`,
    ]);
    const s = await only(
      signedPdf({ by: certificate({ names }) }, { room: 40_000 }),
    );
    expect(s.signer!.name).toMatch(/^Name 0, Name 1, /);
    expect(s.signer!.name!.length).toBeLessThanOrEqual(201);
  });

  it("cuts a long reason before it is cleaned, and says that it is cut", async () => {
    const long = await only(
      signedPdf({}, { keys: `/Reason (Yes${" ".repeat(9000)}and no)` }),
    );
    expect(long.why).toBe("Yes…");
    const short = await only(signedPdf({}, { keys: "/Reason (Yes   and no)" }));
    expect(short.why).toBe("Yes and no");
  });

  it("is looked for in the bytes when only a mark without a signature is found", async () => {
    // The mark once counted as the signature that the bytes hold.
    const { signatures, readerRights } = await check(
      signedPdf(
        {},
        {
          unlisted: true,
          shift: 9,
          catalog: "/Perms << /UR3 8 0 R >>",
          objects: {
            8: "<< /Type /Sig /Reference [<< /TransformMethod /UR3 >>] >>",
          },
        },
      ),
    );
    expect(signatures.map((s) => s.outcome)).toEqual(["unchecked"]);
    expect(readerRights).toBe(true);
  });
});

describe("a signature that a later save took out", () => {
  it("is listed when its place in the file fits, with its signed version", async () => {
    const { signatures } = await check(load("taken-out-then-signed"));
    expect(
      signatures.map((s) => [s.signer?.name, s.outcome, s.covered]),
    ).toEqual([
      ["Rahima Akter", "added", load("rsa-sha256").length],
      ["John Second", "intact", load("taken-out-then-signed").length],
    ]);
  });

  it("is not taken from a signed PDF attached to this one", async () => {
    // Its words are in the file, and it signs nothing of this file.
    const inner = Buffer.from(load("rsa-sha256"));
    const attached = `<< /Length ${inner.length} >>\nstream\n${inner.toString("latin1")}\nendstream`;
    const { signatures } = await check(
      signedPdf({}, { objects: { 9: attached } }),
    );
    expect(signatures.map(verdict)).toEqual(["intact: covers-file"]);
  });

  it("is one signature when the same value was saved again elsewhere", async () => {
    const bytes = Buffer.from(load("rsa-sha256")).toString("latin1");
    const [, num, body] =
      /\n(\d+) 0 obj\n(<< \/Type \/Sig .*? >>)\nendobj/s.exec(bytes)!;
    const old = /startxref\n(\d+)/.exec(
      bytes.slice(bytes.lastIndexOf("startxref")),
    )![1];
    const at = bytes.length;
    const again = `${num} 0 obj\n${body}\nendobj\n`;
    const row = `${String(at).padStart(10, "0")} 00000 n `;
    const { signatures } = await check(
      new Uint8Array(
        Buffer.from(
          `${bytes}${again}xref\n${num} 1\n${row}\ntrailer\n<< /Size 99 /Root 1 0 R /Prev ${old} >>\nstartxref\n${at + again.length}\n%%EOF\n`,
          "latin1",
        ),
      ),
    );
    expect(signatures.map(verdict)).toEqual(["added: added"]);
  });
});

describe("a password", () => {
  it.each(["", "wrong"])("is asked for when %j does not open it", async (p) => {
    expect(await checkSignatures(load("encrypted"), p)).toEqual({
      kind: "wrong-password",
    });
  });
  it("can be the owner's", async () => {
    const { signatures } = await check(load("encrypted"), "owner-signed-test");
    expect(signatures.map(verdict)).toEqual(["intact: covers-file"]);
    expect(signatures[0]!.why).toBe("Signed under a password");
  });
});

describe("a string of bytes in pieces", () => {
  const nested = (levels: number) => {
    let der = element(0x04, Uint8Array.of(1, 2));
    for (let i = 0; i < levels; i += 1) der = element(0x24, der);
    return readDer(der);
  };
  it("is joined, and not when the pieces lie many levels deep", () => {
    expect([...octets(nested(2))]).toEqual([1, 2]);
    // Each level copies everything under it.
    expect(() => octets(nested(20))).toThrow(DerError);
  });
});

describe("dates and text strings", () => {
  it.each([
    ["D:20261223101500+06'00'", Date.UTC(2026, 11, 23, 4, 15), true],
    ["D:20261223101500Z", Date.UTC(2026, 11, 23, 10, 15), true],
    ["D:20261223101500", Date.UTC(2026, 11, 23, 10, 15), false],
  ])("%s", (text, at, zone) => {
    expect(pdfDate(text)).toEqual({ at, zone });
  });
  it.each(["", "yesterday", "D:2026", "D:20261399101500Z"])("%j", (text) => {
    expect(pdfDate(text)).toBeNull();
  });
  it("keeps at most four marks on one letter, and Bengali as it is", () => {
    const pile = (text: string) =>
      pdfText(new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from(text)]));
    const mark = String.fromCharCode(0x301);
    const joiner = String.fromCharCode(0x200d);
    expect(pile(`e${mark.repeat(90)}x`)).toBe(`e${mark.repeat(4)}x`);
    expect(pile(`e${(mark + joiner).repeat(90)}x`)).toHaveLength(6);
    const name = "রহিমা আক্তার র্\u200dয্যাঁ";
    expect(pile(name)).toBe(name);
  });
  it("has nothing left of a text that is drawn as nothing", () => {
    const text = (...codes: number[]) =>
      pdfText(
        new Uint8Array([
          0xfe,
          0xff,
          ...codes.flatMap((c) => [c >> 8, c & 255]),
        ]),
      );
    for (const c of [0x3164, 0x115f, 0x1160, 0xffa0, 0x2800, 0x200d, 0x301])
      expect(text(c, c), c.toString(16)).toBe("");
    expect(text(0x41, 0x3164, 0x42)).toBe("AB");
  });
  it("drops characters that could rearrange a name", () => {
    const raw = [0x41, 0x202e, 0x42, 0x7, 0x43];
    const bytes = new Uint8Array([
      0xfe,
      0xff,
      ...raw.flatMap((c) => [c >> 8, c & 255]),
    ]);
    expect(pdfText(bytes)).toMatch(/^A ?B ?C$/);
  });
});
