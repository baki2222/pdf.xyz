import { deflateSync } from "node:zlib";
import { JPEG_30X20 } from "./jpeg-fixtures";
import {
  signedAgain,
  signedInStream,
  signedPdf,
  type FileOptions,
} from "./signature-value-pdf";

/**
 * Small crafted PDFs, each named by how it is built, with the one right
 * answer. What the check says is about bytes, so the ways to build a file
 * that matter are few: where the range begins and ends, what it leaves out,
 * how the signature is reached, and whose signature it is.
 */
const object = (num: number, body: string) => `${num} 0 obj\n${body}\nendobj\n`;
const stream = (keys: string, body: string, length = `${body.length}`) =>
  `<< ${keys} /Length ${length} >>\nstream\n${body}\nendstream`;
const flate = (keys: string, body: string) =>
  stream(
    `${keys} /Filter /FlateDecode`,
    deflateSync(Buffer.from(body, "latin1")).toString("latin1"),
  );
const L1 = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");
const swapped = (file: Uint8Array, from: string, to: string): Uint8Array => {
  const text = L1(file);
  const at = text.lastIndexOf(from);
  if (at < 0 || from.length !== to.length) throw new Error(from);
  return new Uint8Array(
    Buffer.from(
      text.slice(0, at) + to + text.slice(at + from.length),
      "latin1",
    ),
  );
};

/** Nothing was done to these after signing, and one signature is in them. */
const FILES: Record<string, FileOptions> = {
  "as it is": {},
  "values of every kind in front of it": {
    before: object(
      9,
      "[ null true -1.5 +2 .5 5. (a (b) c) <0aF> /A#20B << >> ]",
    ),
  },
  "a number with two signs in front of it": {
    objects: { 9: "<< /Rect [--5 0 1E-05 0.0.5] >>" },
  },
  "plain data in front of it": { objects: { 9: stream("", "q Q") } },
  "packed data in front of it": { objects: { 9: flate("", "q Q") } },
  "a picture in front of it": {
    objects: {
      9: stream(
        "/Type /XObject /Subtype /Image /Filter /DCTDecode",
        L1(JPEG_30X20),
      ),
    },
  },
  "data with a wrong length in front of it": {
    objects: { 9: stream("", "q Q", "0") },
  },
  "data that does not unpack in front of it": {
    objects: { 9: stream("/Type /ObjStm /N 1 /First 5", "x") },
  },
  "packed objects in front of it": {
    objects: { 9: flate("/Type /ObjStm /N 1 /First 5", "80 0 null ") },
  },
  "a value that does not end in front of it": { before: "9 0 obj\n(text\n" },
  "an earlier version in front of it": {
    before: "trailer\n<< /Root 1 0 R >>\nstartxref\n0\n%%EOF\n",
  },
  "a comment in front of it": { before: "% words about an object\n" },
  "a comment before its value": { between: " % a comment\n" },
  "its value right behind the name": { between: "" },
  "more keys behind the value": { keys: "/Extra (more) /List [1 2]" },
  "another object behind it": { after: object(9, "1") },
  "a value that does not end behind it": { after: "9 0 obj\n(a" },
  "its value reached through a reference": { around: true },
  "its value in three boxes": { boxes: 2 },
  "no box, and no row in the table": { unlisted: true },
  "a row that says another place for an object": {
    rows: ({ from }) => `9 1\n${String(from).padStart(10, "0")} 00000 n \n`,
  },
  "a table that says a wrong place for the first object": {
    rows: () => "1 1\n0000000003 00000 n \n",
  },
  "a trailer that names no root": { trailer: "/Root null" },
  "words in front of the file": { lead: "words\n" },
};

export const CRAFTED: readonly (readonly [string, () => Uint8Array])[] =
  Object.entries(FILES).map(
    ([name, options]) => [name, () => signedPdf({}, options)] as const,
  );

/** A PDF without a signature that has `body` as object 9. */
const unsigned = (body: string): Uint8Array =>
  new Uint8Array(
    Buffer.from(
      `%PDF-1.7\n${object(1, "<< /Type /Catalog /Pages 2 0 R >>")}${object(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")}${object(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>")}${object(9, body)}trailer\n<< /Root 1 0 R >>\n`,
      "latin1",
    ),
  );
const attached = (file: Uint8Array) => stream("/Type /EmbeddedFile", L1(file));
/** The numbers of the last range. */
const range = (file: Uint8Array) =>
  [...L1(file).matchAll(/\/ByteRange \[(\d+ \d+ \d+ \d+ *)\]/g)].at(-1)![1]!;
/** The same file, with other numbers in the range of its last signature. */
const ranged = (
  file: Uint8Array,
  change: (n: number[]) => (string | number)[],
) => {
  const now = range(file);
  const next = change(now.trim().split(" ").map(Number)).join(" ");
  return swapped(file, now, next.padEnd(now.length));
};

interface Answer {
  readonly make: () => Uint8Array;
  readonly says: readonly string[];
  /** The report says that there may be a signature it could not read. */
  readonly unread?: boolean;
  /** Boxes with only the room for a signature. */
  readonly prepared?: number;
}

export const ANSWERS: Record<string, Answer> = {
  // The range.
  "a range that starts at the second byte": {
    make: () => ranged(signedPdf(), ([, a, b, c]) => [1, a! - 1, b!, c!]),
    says: ["unchecked: range"],
  },
  "a gap one byte too wide": {
    make: () => ranged(signedPdf(), ([z, a, b, c]) => [z!, a!, b! + 1, c! - 1]),
    says: ["unchecked: range"],
  },
  "a gap one byte too early": {
    make: () => ranged(signedPdf(), ([z, a, b, c]) => [z!, a! - 1, b!, c!]),
    says: ["unchecked: range"],
  },
  "a range that ends one byte early": {
    make: () => ranged(signedPdf(), ([z, a, b, c]) => [z!, a!, b!, c! - 1]),
    says: ["changed: content"],
  },
  "a range that ends past the file": {
    make: () => ranged(signedPdf(), ([z, a, b, c]) => [z!, a!, b!, c! + 1]),
    says: ["unchecked: cut-short"],
  },
  "a range of six numbers": {
    make: () => ranged(signedPdf(), (n) => [...n, 0, 0]),
    says: ["unchecked: range"],
  },
  "a range of a number with two signs": {
    make: () => ranged(signedPdf(), ([, a, b, c]) => ["--0", a!, b!, c!]),
    says: ["unchecked: range"],
  },
  "a value with a space in it": {
    make: () => swapped(signedPdf(), "0>", " >"),
    says: ["unchecked: range"],
  },
  "a value given twice": {
    make: () => signedPdf({}, { keys: "/Contents <00>" }),
    says: ["unchecked: repeated"],
  },
  // More than one version.
  "signed, and signed again": {
    make: () => signedInStream(signedPdf(), 20),
    says: ["added: added", "intact: covers-file"],
  },
  "signed again, and one more byte": {
    make: () => new Uint8Array([...signedAgain(signedPdf(), 20), 10]),
    says: ["added: added", "added: added"],
  },
  "signed again, with the first range said to be the second one": {
    make: () =>
      ranged(signedAgain(signedPdf(), 20), () =>
        range(signedPdf()).trim().split(" "),
      ),
    says: ["added: added"],
  },
  // Whose signature it is. It once read "changed", of a file nobody signed.
  "not signed, with a signed file attached": {
    make: () => unsigned(attached(signedPdf())),
    says: [],
    unread: true,
  },
  "signed, with a signed file attached": {
    make: () => signedPdf({}, { objects: { 9: attached(signedPdf()) } }),
    says: ["intact: covers-file"],
    unread: true,
  },
  "signed, with a signed file attached, and saved as a new file": {
    make: () => {
      const file = L1(signedPdf({}, { objects: { 9: attached(signedPdf()) } }));
      return new Uint8Array(
        Buffer.from(file.replace("2 0 obj", "% new\n2 0 obj"), "latin1"),
      );
    },
    says: [],
    unread: true,
  },
  // Words that look like one. From the 17th on they once made a card.
  "not signed, and 20 examples of a range on its page": {
    make: () => unsigned(stream("", "(/ByteRange [0 1 2 3]) Tj ".repeat(20))),
    says: [],
  },
  "not signed, and 20 examples of a range in a text": {
    make: () => unsigned(`(${"/ByteRange [0 1 2 3] ".repeat(20)})`),
    says: [],
  },
  // Room for a signature. It once read "could not be checked".
  "a box prepared for a signature": {
    make: () => signedPdf(() => Buffer.alloc(1)),
    says: [],
    prepared: 1,
  },
  "a value that is no signature": {
    make: () => signedPdf(() => Buffer.from("words")),
    says: ["unchecked: damaged"],
  },
};
