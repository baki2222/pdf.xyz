import {
  createHash,
  generateKeyPairSync,
  sign as signBytes,
  type KeyObject,
} from "node:crypto";

/**
 * A one-page signed PDF whose certificate and signature value are written
 * here part by part, for the ones openssl refuses to make: a name of a
 * thousand parts, two lists of signers, a certificate swapped for another.
 * The files openssl does make are in fixtures/signed-pdf.
 */

const L1 = (s: string) => Buffer.from(s, "latin1");

/** One DER element. */
export function der(tag: number, ...parts: Uint8Array[]): Buffer {
  const body = Buffer.concat(parts);
  if (body.length < 128) return Buffer.from([tag, body.length, ...body]);
  const size: number[] = [];
  for (let v = body.length; v > 0; v = Math.floor(v / 256))
    size.unshift(v % 256);
  return Buffer.concat([Buffer.from([tag, 0x80 | size.length, ...size]), body]);
}
export function oid(dotted: string): Buffer {
  const [a, b, ...rest] = dotted.split(".").map(Number) as [number, number];
  const out = [a * 40 + b];
  for (const part of rest as number[]) {
    const digits = [part % 128];
    for (let r = Math.floor(part / 128); r > 0; r = Math.floor(r / 128))
      digits.unshift(128 | (r % 128));
    out.push(...digits);
  }
  return der(6, Buffer.from(out));
}
const int = (n: number) => der(2, Buffer.from([n]));
const method = (id: string) => der(0x30, oid(id), Buffer.from([5, 0]));
const SHA256 = "2.16.840.1.101.3.4.2.1";
const DATA = "1.2.840.113549.1.7.1";
const TIMESTAMP = "1.2.840.113549.1.9.16.1.4";
const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest();
const sha1 = (data: Uint8Array) => createHash("sha1").update(data).digest();

const RSA = { modulusLength: 2048 } as const;
const first = generateKeyPairSync("rsa", RSA);
const second = generateKeyPairSync("rsa", RSA);
const KEYS = { first, second };

export const COMMON_NAME = "2.5.4.3";
export const EMAIL = "1.2.840.113549.1.9.1";
type Names = [type: string, text: string][];
/** A name; its texts are UTF-8 strings unless another kind is given. */
export const nameOf = (names: Names, kind = 0x0c) =>
  der(
    0x30,
    ...names.map(([type, text]) =>
      der(0x31, der(0x30, oid(type), der(kind, Buffer.from(text)))),
    ),
  );

interface Certificate {
  readonly bytes: Buffer;
  readonly serial: number;
  readonly key: KeyObject;
}
const ISSUER = nameOf([[COMMON_NAME, "Test Authority"]]);
export function certificate({
  names = [[COMMON_NAME, "Rahima Akter"]],
  serial = 5,
  from = "260101000000Z",
  to = "360101000000Z",
  key = "first",
}: {
  names?: Names;
  serial?: number;
  from?: string;
  to?: string;
  key?: keyof typeof KEYS;
} = {}): Certificate {
  const { publicKey, privateKey } = KEYS[key];
  const body = der(
    0x30,
    der(0xa0, int(2)),
    int(serial),
    method("1.2.840.113549.1.1.11"),
    ISSUER,
    der(0x30, der(0x17, L1(from)), der(0x17, L1(to))),
    nameOf(names),
    publicKey.export({ type: "spki", format: "der" }),
  );
  return {
    bytes: der(
      0x30,
      body,
      method("1.2.840.113549.1.1.11"),
      der(3, Buffer.from([0]), signBytes("sha256", body, first.privateKey)),
    ),
    serial,
    key: privateKey,
  };
}

const attribute = (type: string, value: Buffer) =>
  der(0x30, oid(type), der(0x31, value));

export interface ValueOptions {
  readonly by?: Certificate;
  /** What the value holds; the signer's own certificate when not given. */
  readonly certificates?: Certificate[];
  /** The signature names its certificate by hash. */
  readonly bound?: boolean | "SHA-1";
  /** How the signed attributes are written; they are signed as DER has them. */
  readonly written?: (attributes: Buffer[]) => Buffer;
  /** The issuer that the signer names, when it is written in another way. */
  readonly issuer?: Buffer;
  /** A timestamp made by a service of this name. */
  readonly stampedBy?: string;
  /** Whole lists of signers in front of the real one. */
  readonly signersBefore?: Buffer[];
  /** Parts after the signature, inside the signer. */
  readonly afterSignature?: Buffer[];
}

/** One signer over `data`: the `SignerInfo` alone. */
export function signerInfo(
  data: Uint8Array,
  {
    by = certificate(),
    bound,
    written = (attributes) => der(0xa0, ...attributes),
    issuer = ISSUER,
    stampedBy,
    afterSignature = [],
  }: ValueOptions = {},
  type = DATA,
): Buffer {
  const attributes = [
    attribute("1.2.840.113549.1.9.3", oid(type)),
    attribute("1.2.840.113549.1.9.4", der(4, sha256(data))),
  ];
  if (bound === "SHA-1")
    attributes.push(
      attribute(
        "1.2.840.113549.1.9.16.2.12",
        der(0x30, der(0x30, der(0x30, der(4, sha1(by.bytes))))),
      ),
    );
  else if (bound)
    attributes.push(
      attribute(
        "1.2.840.113549.1.9.16.2.47",
        der(0x30, der(0x30, der(0x30, der(4, sha256(by.bytes))))),
      ),
    );
  const value = signBytes("sha256", der(0x31, ...attributes), by.key);
  const stamp =
    stampedBy === undefined
      ? []
      : [
          der(
            0xa1,
            attribute(
              "1.2.840.113549.1.9.16.2.14",
              timestampToken(value, stampedBy),
            ),
          ),
        ];
  return der(
    0x30,
    int(1),
    der(0x30, issuer, int(by.serial)),
    method(SHA256),
    written(attributes),
    method("1.2.840.113549.1.1.1"),
    der(4, value),
    ...stamp,
    ...afterSignature,
  );
}

function signedData(
  data: Uint8Array,
  options: ValueOptions,
  type = DATA,
): Buffer {
  const by = options.by ?? certificate();
  return der(
    0x30,
    oid("1.2.840.113549.1.7.2"),
    der(
      0xa0,
      der(
        0x30,
        int(1),
        der(0x31, method(SHA256)),
        der(
          0x30,
          oid(type),
          ...(type === DATA ? [] : [der(0xa0, der(4, data))]),
        ),
        der(0xa0, ...(options.certificates ?? [by]).map((c) => c.bytes)),
        ...(options.signersBefore ?? []),
        der(0x31, signerInfo(data, { ...options, by }, type)),
      ),
    ),
  );
}

function timestampToken(stamped: Uint8Array, service: string): Buffer {
  const info = der(
    0x30,
    int(1),
    oid("1.2.3"),
    der(0x30, method(SHA256), der(4, sha256(stamped))),
    int(9),
    der(0x18, L1("20261224000000Z")),
  );
  return signedData(
    info,
    { by: certificate({ names: [[COMMON_NAME, service]], serial: 9 }) },
    TIMESTAMP,
  );
}

export interface FileOptions {
  /** Room for the signature value, in bytes. */
  readonly room?: number;
  /** More keys for the signature dictionary. */
  readonly keys?: string;
  /** More signature boxes, each of which names the value through a reference. */
  readonly boxes?: number;
  /** The first box names the value through one too. */
  readonly around?: boolean;
  /** The table does not list the signature, and no box names it. */
  readonly unlisted?: boolean;
  /** More keys for the catalog, and more objects. */
  readonly catalog?: string;
  readonly objects?: Record<number, string>;
  /** Added to the first number of the range, so that it does not fit. */
  readonly shift?: number;
  /** Text just in front of the signature's object. */
  readonly before?: string;
  /** More keys in the signature dictionary, in front of the value. */
  readonly inside?: string;
  /** What stands between the name /Contents and the value. */
  readonly between?: string;
  /** More rows for the table, from the places of the object and the value. */
  readonly rows?: (place: { at: number; from: number; to: number }) => string;
  /** Text right behind the signature's object. */
  readonly after?: string;
  /** More keys for the trailer. */
  readonly trailer?: string;
  /** Text in front of the PDF. */
  readonly lead?: string;
}

/** The file, signed over all of it but the value. */
export function signedPdf(
  value: ValueOptions | ((data: Buffer) => Buffer) = {},
  {
    room = 6000,
    keys = "",
    boxes = 0,
    around = false,
    unlisted = false,
    catalog = "",
    objects = {},
    shift = 0,
    before = "",
    inside = "",
    between = " ",
    rows: more = () => "",
    after = "",
    trailer = "",
    lead = "",
  }: FileOptions = {},
): Uint8Array {
  const parts: Buffer[] = [];
  const at: Record<number, number> = {};
  let length = 0;
  const put = (part: string | Buffer) => {
    const bytes = typeof part === "string" ? L1(part) : part;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (num: number, body: string) => {
    at[num] = length;
    put(`${num} 0 obj\n${body}\nendobj\n`);
  };
  const extra = Array.from({ length: boxes }, (_, i) => 100 + i);
  const fields = unlisted ? [] : [7, ...extra];
  put(`${lead}%PDF-1.7\n`);
  object(
    1,
    `<< /Type /Catalog /Pages 2 0 R ${catalog} /AcroForm << /Fields [${fields.map((n) => `${n} 0 R`).join(" ")}] >> >>`,
  );
  object(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  object(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>");
  if (!unlisted)
    object(7, `<< /FT /Sig /T (Signature1) /V ${around ? 8 : 6} 0 R >>`);
  if (around) object(8, "6 0 R");
  for (const n of extra) {
    object(n, `<< /FT /Sig /T (Box${n}) /V ${1000 + n} 0 R >>`);
    object(1000 + n, "6 0 R");
  }
  for (const [n, body] of Object.entries(objects)) object(Number(n), body);
  put(before);
  const own = length;
  if (!unlisted) at[6] = length;
  put(
    "6 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [",
  );
  const range = parts.length;
  put(" ".repeat(43));
  put(`] ${inside}/Contents${between}`);
  const from = length;
  const hole = parts.length;
  put(Buffer.alloc(room * 2 + 2));
  const to = length;
  put(` ${keys} >>\nendobj\n${after}`);
  const table = length;
  const rows = Object.entries(at)
    .map(
      ([n, offset]) => `${n} 1\n${String(offset).padStart(10, "0")} 00000 n `,
    )
    .join("\n");
  put(
    `xref\n${rows}\n${more({ at: own, from, to })}trailer\n<< /Size 2000 /Root 1 0 R ${trailer} >>\nstartxref\n${table}\n%%EOF\n`,
  );
  parts[range] = L1(`0 ${from + shift} ${to} ${length - to}`.padEnd(43));
  const data = Buffer.concat([
    ...parts.slice(0, hole),
    ...parts.slice(hole + 1),
  ]);
  const blob =
    typeof value === "function" ? value(data) : signedData(data, value);
  if (blob.length > room) throw new Error(`the value needs ${blob.length}`);
  parts[hole] = L1(`<${blob.toString("hex").padEnd(room * 2, "0")}>`);
  return new Uint8Array(Buffer.concat(parts));
}

/** The file, signed once more by object `num`, which no box or table names. */
export function signedAgain(file: Uint8Array, num: number): Uint8Array {
  const room = 6000;
  const start = `${num} 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [`;
  const from = file.length + start.length + 43 + "] /Contents ".length;
  const to = from + room * 2 + 2;
  const end = " >>\nendobj\n";
  const range = `0 ${from} ${to} ${end.length}`.padEnd(43);
  const head = Buffer.concat([file, L1(`${start}${range}] /Contents `)]);
  const value = signedData(Buffer.concat([head, L1(end)]), {});
  return new Uint8Array(
    Buffer.concat([
      head,
      L1(`<${value.toString("hex").padEnd(room * 2, "0")}>${end}`),
    ]),
  );
}

/**
 * The file, signed in one more save whose table is a stream with eight bytes
 * for each place, a row for object 0 and runs of numbers. The form lists box
 * `num` and what was listed before.
 */
export function signedInStream(file: Uint8Array, num: number): Uint8Array {
  const text = Buffer.from(file).toString("latin1");
  const boxes = [...text.matchAll(/^(\d+) 0 obj\n<< \/FT \/Sig/gm)].map(
    ([, n]) => `${n} 0 R`,
  );
  const prev = parseInt(text.slice(text.lastIndexOf("startxref") + 9), 10);
  const parts: Buffer[] = [Buffer.from(file)];
  let length = file.length;
  const put = (part: string | Buffer) => {
    parts.push(typeof part === "string" ? L1(part) : part);
    length += part.length;
  };
  const rows = [[0, 0, 65535]];
  const object = (n: number, body: string) => {
    rows.push([1, length, 0]);
    put(`${n} 0 obj\n${body}`);
  };
  object(
    1,
    `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${[...boxes, `${num} 0 R`].join(" ")}] /SigFlags 3 >> >>\nendobj\n`,
  );
  object(num, `<< /FT /Sig /T (Box${num}) /V ${num + 1} 0 R >>\nendobj\n`);
  object(
    num + 1,
    "<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [",
  );
  const range = parts.length;
  put(" ".repeat(43));
  put("] /Contents ");
  const from = length;
  const hole = parts.length;
  const room = 6000;
  put(Buffer.alloc(room * 2 + 2));
  const to = length;
  put(" >>\nendobj\n");
  const table = length;
  object(
    num + 2,
    `<< /Type /XRef /W [1 8 2] /Index [0 2 ${num} 3] /Size ${num + 3} /Root 1 0 R /Prev ${prev} /Length ${5 * 11} >>\nstream\n`,
  );
  put(
    Buffer.concat(
      rows.map(([type, at, last]) => {
        const row = Buffer.alloc(11);
        row.writeUInt8(type!);
        row.writeBigUInt64BE(BigInt(at!), 1);
        row.writeUInt16BE(last!, 9);
        return row;
      }),
    ),
  );
  put(`\nendstream\nendobj\nstartxref\n${table}\n%%EOF\n`);
  parts[range] = L1(`0 ${from} ${to} ${length - to}`.padEnd(43));
  const data = Buffer.concat([
    ...parts.slice(0, hole),
    ...parts.slice(hole + 1),
  ]);
  const value = signedData(data, {}).toString("hex");
  parts[hole] = L1(`<${value.padEnd(room * 2, "0")}>`);
  return new Uint8Array(Buffer.concat(parts));
}

/** A PDF without a signature, whose form lists one box: the object given. */
export const formWithBox = (box: string): Uint8Array =>
  new Uint8Array(
    L1(
      `%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n4 0 obj\n${box}\nendobj\ntrailer\n<< /Root 1 0 R >>\n`,
    ),
  );
