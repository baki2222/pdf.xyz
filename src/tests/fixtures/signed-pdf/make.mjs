/**
 * Makes the signed PDFs beside this file (see README.md).
 *
 *     node src/tests/fixtures/signed-pdf/make.mjs <empty scratch folder>
 *
 * The certificates, signatures and timestamps are made by the openssl command
 * line with keys written to the scratch folder and never kept. The PDFs are
 * written here byte by byte, with none of pdf.xyz's own code, so the checker
 * is not tested against itself.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const OUT = dirname(fileURLToPath(import.meta.url));
const SCRATCH = resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw new Error("name a scratch folder for the keys");
mkdirSync(join(OUT, "certificates"), { recursive: true });
const tmp = (name) => join(SCRATCH, name);
const ssl = (...args) =>
  execFileSync("openssl", args, {
    cwd: SCRATCH,
    env: { ...process.env, MSYS_NO_PATHCONV: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
const L1 = (s) => Buffer.from(s, "latin1");
const save = (name, bytes) => writeFileSync(join(OUT, `${name}.pdf`), bytes);

/* ---------------------------------------------------------------- keys */

const VALID = [
  "-not_before",
  "20260101000000Z",
  "-not_after",
  "20360101000000Z",
];
function key(name, ...args) {
  ssl("genpkey", ...args, "-out", tmp(`${name}.key`));
}
/** A certificate; signed by `ca`, or by itself. */
function certificate(name, subject, ca, dates = VALID, ext = []) {
  const args = ["req", "-x509", "-new", "-utf8", "-key", tmp(`${name}.key`)];
  // The name goes through a file: a command line would lose other alphabets.
  const names = subject
    .split("/")
    .filter(Boolean)
    .map((p) => p.replace("=", " = "));
  writeFileSync(
    tmp("name.cnf"),
    `[req]\nprompt = no\nutf8 = yes\ndistinguished_name = dn\n${ext.length ? "" : "x509_extensions = ca\n"}[ca]\nsubjectKeyIdentifier = hash\nbasicConstraints = critical,CA:TRUE\n[dn]\n${names.join("\n")}\n`,
  );
  args.push("-config", tmp("name.cnf"), ...dates, "-out", tmp(`${name}.pem`));
  if (ca) args.push("-CA", tmp(`${ca}.pem`), "-CAkey", tmp(`${ca}.key`));
  for (const e of ext) args.push("-addext", e);
  ssl(...args);
  writeFileSync(
    join(OUT, "certificates", `${name}.crt`),
    // The repo keeps LF; openssl on Windows writes CRLF.
    readFileSync(tmp(`${name}.pem`), "latin1").replaceAll("\r\n", "\n"),
  );
}
const RSA = ["-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048"];
const ec = (curve) => [
  "-algorithm",
  "EC",
  "-pkeyopt",
  `ec_paramgen_curve:${curve}`,
];
key("ca", ...RSA);
certificate(
  "ca",
  "/C=XX/O=Test Signing Authority/CN=Test Signing Authority CA",
);
key("rsa", ...RSA);
certificate("rsa", "/C=XX/O=Example Company/CN=Rahima Akter", "ca");
key("second", ...RSA);
certificate("second", "/C=XX/O=Other Company/CN=John Second", "ca");
key("self", ...RSA);
certificate("self", "/CN=Self Made Name");
key("expired", ...RSA);
certificate("expired", "/CN=Old Certificate", "ca", [
  "-not_before",
  "20200101000000Z",
  "-not_after",
  "20210101000000Z",
]);
for (const [name, curve] of [
  ["p256", "P-256"],
  ["p384", "P-384"],
  ["p521", "P-521"],
  ["brainpool", "brainpoolP256r1"],
]) {
  key(name, ...ec(curve));
  certificate(name, `/CN=Signer ${name}`, "ca");
}
key("ed25519", "-algorithm", "ED25519");
certificate("ed25519", "/CN=Signer ed25519", "ca");
key("small", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:768");
certificate("small", "/CN=Small Key", "ca");
key("tsa", ...RSA);
certificate("tsa", "/O=Test Time Service/CN=Test Time Service", "ca", VALID, [
  "extendedKeyUsage=critical,timeStamping",
]);
key("bangla", ...RSA);
certificate(
  "bangla",
  "/CN=\u09b0\u09b9\u09bf\u09ae\u09be \u0986\u0995\u09cd\u09a4\u09be\u09b0/O=\u0989\u09a6\u09be\u09b9\u09b0\u09a3",
  "ca",
);

/* ---------------------------------------------------------- signatures */

let counter = 0;
function cms(data, by, args = []) {
  const n = (counter += 1);
  writeFileSync(tmp(`${n}.bin`), data);
  ssl(
    "cms",
    "-sign",
    "-binary",
    "-in",
    tmp(`${n}.bin`),
    "-signer",
    tmp(`${by}.pem`),
    "-inkey",
    tmp(`${by}.key`),
    "-outform",
    "DER",
    "-out",
    tmp(`${n}.der`),
    "-nosmimecap",
    ...(args.includes("-md") ? [] : ["-md", "sha256"]),
    ...args,
  );
  return readFileSync(tmp(`${n}.der`));
}
writeFileSync(
  tmp("tsa.cnf"),
  `[tsa]
default_tsa = one
[one]
serial = ./serial
crypto_device = builtin
signer_digest = sha256
default_policy = 1.2.3.4.1
digests = sha1, sha256
accuracy = secs:1
ordering = no
tsa_name = no
ess_cert_id_chain = no
ess_cert_id_alg = sha256
`,
);
writeFileSync(tmp("serial"), "01\n");
/** An RFC 3161 token for `data`. */
function timestamp(data, hash = "-sha256") {
  const n = (counter += 1);
  writeFileSync(tmp(`${n}.bin`), data);
  ssl(
    "ts",
    "-query",
    "-data",
    tmp(`${n}.bin`),
    hash,
    "-cert",
    "-no_nonce",
    "-out",
    tmp(`${n}.tsq`),
  );
  ssl(
    "ts",
    "-reply",
    "-config",
    "tsa.cnf",
    "-queryfile",
    tmp(`${n}.tsq`),
    "-signer",
    tmp("tsa.pem"),
    "-inkey",
    tmp("tsa.key"),
    "-token_out",
    "-out",
    tmp(`${n}.tok`),
  );
  return readFileSync(tmp(`${n}.tok`));
}

/* ------------------------------------------------------------------ DER */

const node = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  if (body.length < 128)
    return Buffer.concat([Buffer.from([tag, body.length]), body]);
  const size = [];
  for (let v = body.length; v; v >>= 8) size.unshift(v & 255);
  return Buffer.concat([Buffer.from([tag, 0x80 | size.length, ...size]), body]);
};
function split(der) {
  const out = [];
  let at = 0;
  while (at < der.length) {
    let n = der[at + 1];
    let head = 2;
    if (n > 128) {
      const k = n & 127;
      n = der.readUIntBE(at + 2, k);
      head = 2 + k;
    }
    out.push({
      tag: der[at],
      whole: der.subarray(at, at + head + n),
      body: der.subarray(at + head, at + head + n),
    });
    at += head + n;
  }
  return out;
}
/** Put a timestamp of the signature value into the signer's unsigned part. */
function withTimestamp(blob, makeToken = timestamp) {
  const [outer] = split(blob);
  const [type, wrapped] = split(outer.body);
  const parts = split(split(wrapped.body)[0].body);
  const infos = parts.at(-1);
  const info = split(split(infos.body)[0].body);
  const signature = info.at(-1).body;
  const attribute = node(
    0x30,
    Buffer.from("060b2a864886f70d010910020e", "hex"),
    node(0x31, makeToken(signature)),
  );
  const signer = node(0x30, ...info.map((i) => i.whole), node(0xa1, attribute));
  return node(
    0x30,
    type.whole,
    node(
      0xa0,
      node(0x30, ...parts.slice(0, -1).map((p) => p.whole), node(0x31, signer)),
    ),
  );
}

/** The same blob with its outer lengths left open, as old signers wrote. */
function openLengths(blob) {
  const open = (tag, ...parts) =>
    Buffer.concat([Buffer.from([tag, 0x80]), ...parts, Buffer.from([0, 0])]);
  const [outer] = split(blob);
  const [type, wrapped] = split(outer.body);
  const inner = split(wrapped.body)[0];
  return open(0x30, type.whole, open(0xa0, open(0x30, inner.body)));
}

/* ------------------------------------------------------------------ PDF */

const pad = (n) => String(n).padStart(10, "0");

/** A document that is only ever added to, as an incremental save does. */
class Doc {
  constructor() {
    this.objects = new Map();
    this.bytes = Buffer.alloc(0);
    this.prev = null;
    this.root = 1;
    this.next = 1;
    this.useStreams = false;
  }
  copy() {
    const d = Object.assign(new Doc(), this);
    d.objects = new Map(this.objects);
    return d;
  }
  free() {
    return this.next++;
  }
  raw(chunk) {
    this.bytes = Buffer.concat([
      this.bytes,
      Buffer.isBuffer(chunk) ? chunk : L1(chunk),
    ]);
  }
  /** Save `changed` (number to body) as a new version at the end. */
  save(changed, extra = "", { xrefOnly = {} } = {}) {
    const rows = new Map();
    for (const [num, body] of Object.entries(changed)) {
      const n = Number(num);
      this.next = Math.max(this.next, n + 1);
      this.objects.set(n, body);
      rows.set(n, this.bytes.length);
      this.raw(`${n} 0 obj\n`);
      this.raw(body);
      this.raw("\nendobj\n");
    }
    for (const [num, at] of Object.entries(xrefOnly)) rows.set(Number(num), at);
    const at = this.bytes.length;
    const prev = this.prev === null ? "" : ` /Prev ${this.prev}`;
    if (this.useStreams) {
      const self = this.free();
      rows.set(self, at);
      const nums = [...rows.keys()].sort((a, b) => a - b);
      const data = Buffer.concat(
        nums.map((n) => {
          const row = Buffer.alloc(7);
          row[0] = 1;
          row.writeUInt32BE(rows.get(n), 1);
          return row;
        }),
      );
      const packed = deflateSync(data);
      this.raw(
        `${self} 0 obj\n<< /Type /XRef /Size ${this.next} /W [1 4 2] /Index [${nums.map((n) => `${n} 1`).join(" ")}] /Root ${this.root} 0 R${prev}${extra} /Filter /FlateDecode /Length ${packed.length} >>\nstream\n`,
      );
      this.raw(packed);
      this.raw("\nendstream\nendobj\n");
    } else {
      this.raw("xref\n");
      if (this.prev === null) this.raw("0 1\n0000000000 65535 f \n");
      for (const n of [...rows.keys()].sort((a, b) => a - b))
        this.raw(`${n} 1\n${pad(rows.get(n))} 00000 n \n`);
      this.raw(
        `trailer\n<< /Size ${this.next} /Root ${this.root} 0 R${prev}${extra} >>\n`,
      );
    }
    this.raw(`startxref\n${at}\n%%EOF\n`);
    this.prev = at;
    return this;
  }
}

const stream = (text, dict = "") => {
  const body = L1(text);
  return Buffer.concat([
    L1(`<< /Length ${body.length}${dict} >>\nstream\n`),
    body,
    L1("\nendstream"),
  ]);
};
const pageText = (line) => stream(`BT /F1 24 Tf 72 700 Td (${line}) Tj ET`);

function base(line = "We agree to pay 100 euros.", options = {}) {
  const d = new Doc();
  d.raw(L1("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n"));
  if (options.before) d.raw(options.before(d));
  d.save({
    1: `<< /Type /Catalog /Pages 2 0 R${options.catalog ?? ""} >>`,
    2: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R${options.page ?? ""} >>`,
    4: pageText(line),
    5: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...options.objects,
  });
  return d;
}

const STAMP = "/Rect [72 72 272 132]";
const NONE = "/Rect [0 0 0 0]";

/**
 * Sign the document as it stands: a new version holds the signature, its
 * field, and the page and catalog that name it. `make` gets the bytes to
 * sign and returns the blob for /Contents.
 */
function sign(d, options = {}) {
  const {
    make = (data) => cms(data, options.by ?? "rsa", options.args),
    format = "adbe.pkcs7.detached",
    name = `Signature${d.next}`,
    keys = "",
    visible = false,
    size = 3000,
    range = (from, to, end) => [0, from, to, end - to],
    contents = (hex, width) => `<${hex.padEnd(width - 2, "0")}>`,
    before = "",
    after = "",
    intoField = null,
    signedPart = (bytes, r) =>
      Buffer.concat([
        bytes.subarray(r[0], r[0] + r[1]),
        bytes.subarray(r[2], r[2] + r[3]),
      ]),
    type = "Sig",
    extra = {},
    fields = (list) => list,
  } = options;
  const value = d.free();
  const field = intoField ?? d.free();
  const width = size * 2 + 2;
  const changed = {
    [value]: `<< /Type /${type} /Filter /Adobe.PPKLite /SubFilter /${format} ${before}/ByteRange [${"*".repeat(43)}] /Contents ${"@".repeat(width)}${after} /M (D:20261223101500+06'00') ${keys} >>`,
  };
  let look = "";
  if (visible) {
    const ap = d.free();
    changed[ap] = stream(
      "0.9 0.9 1 rg 0 0 200 60 re f 0 g BT /F1 12 Tf 8 24 Td (Signed here) Tj ET",
      " /Type /XObject /Subtype /Form /BBox [0 0 200 60] /Resources << /Font << /F1 5 0 R >> >>",
    );
    look = ` /AP << /N ${ap} 0 R >>`;
  }
  const old = intoField && String(d.objects.get(intoField));
  changed[field] = old
    ? old.replace(/ >>$/, ` /V ${value} 0 R${look} >>`)
    : `<< /Type /Annot /Subtype /Widget /FT /Sig /T (${name}) /F 132 ${visible ? STAMP : NONE} /P 3 0 R /V ${value} 0 R${look} >>`;
  if (!intoField) {
    const page = String(d.objects.get(3));
    changed[3] = page.includes("/Annots [")
      ? page.replace(/\/Annots \[([^\]]*)\]/, `/Annots [$1 ${field} 0 R]`)
      : page.replace(/ >>$/, ` /Annots [${field} 0 R] >>`);
    const catalog = String(d.objects.get(1));
    changed[1] = catalog.includes("/Fields [")
      ? catalog.replace(
          /\/Fields \[([^\]]*)\]/,
          (_, list) => `/Fields [${fields(`${list} ${field} 0 R`)}]`,
        )
      : catalog.replace(
          / >>$/,
          ` /AcroForm << /Fields [${fields(`${field} 0 R`)}] /SigFlags 3 >> >>`,
        );
  }
  d.save({ ...changed, ...extra });
  const text = d.bytes.toString("latin1");
  const from = text.lastIndexOf("@".repeat(width));
  const to = from + width;
  const r = range(from, to, d.bytes.length, d);
  const stars = text.lastIndexOf("*".repeat(43));
  d.bytes.write(r.join(" ").padEnd(43), stars, "latin1");
  d.bytes.write(contents("", width), from, "latin1");
  const blob = make(signedPart(d.bytes, r));
  if (blob.length > size) throw new Error(`the signature needs ${blob.length}`);
  d.bytes.write(contents(blob.toString("hex"), width, blob), from, "latin1");
  d.objects.set(value, null);
  d.lastSignature = { value, field, from, to, range: r, blob };
  return d;
}

/* ---------------------------------------------------- files that are fine */

const signed = () =>
  sign(base(), { keys: "/Reason (I approve this) /Location (Dhaka)" });
save("rsa-sha256", signed().bytes);
save("self-signed", sign(base(), { by: "self" }).bytes);
save(
  "bangla-name",
  sign(base(), {
    by: "bangla",
    keys: `/Reason <FEFF${Buffer.from("\u0985\u09a8\u09c1\u09ae\u09cb\u09a6\u09a8", "utf16le").swap16().toString("hex")}>`,
  }).bytes,
);
save(
  "rsa-pss",
  sign(base(), { args: ["-keyopt", "rsa_padding_mode:pss"] }).bytes,
);
for (const [by, md] of [
  ["p256", "sha256"],
  ["p384", "sha384"],
  ["p521", "sha512"],
  ["ed25519", "sha512"],
])
  save(
    `ecdsa-${by}`.replace("ecdsa-ed", "ed"),
    sign(base(), { by, args: ["-md", md] }).bytes,
  );
save("no-attributes", sign(base(), { args: ["-noattr"] }).bytes);
save(
  "open-lengths",
  sign(base(), { make: (data) => openLengths(cms(data, "rsa")) }).bytes,
);
save("outside-dates", sign(base(), { by: "expired" }).bytes);
save(
  "cades-timestamp",
  sign(base(), {
    format: "ETSI.CAdES.detached",
    size: 6000,
    make: (data) => withTimestamp(cms(data, "rsa", ["-cades"])),
  }).bytes,
);
save(
  "timestamp-of-another",
  sign(base(), {
    size: 6000,
    make: (data) =>
      withTimestamp(cms(data, "rsa"), () => timestamp(L1("something else"))),
  }).bytes,
);
save(
  "nested-field",
  (() => {
    const d = base(undefined, {
      catalog: " /AcroForm << /Fields [10 0 R] /SigFlags 3 >>",
      page: " /Annots [12 0 R]",
      objects: {
        10: "<< /T (contract) /Kids [11 0 R] >>",
        11: "<< /T (buyer) /FT /Sig /Parent 10 0 R /Kids [12 0 R] >>",
        12: `<< /Type /Annot /Subtype /Widget ${NONE} /F 132 /P 3 0 R /Parent 11 0 R >>`,
      },
    });
    return sign(d, { intoField: 11 }).bytes;
  })(),
);
save(
  "xref-stream",
  (() => {
    const d = new Doc();
    d.useStreams = true;
    d.raw(L1("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n"));
    d.save({
      1: "<< /Type /Catalog /Pages 2 0 R >>",
      2: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      3: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
      4: pageText("We agree to pay 100 euros."),
      5: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    });
    sign(d);
    return sign(d, { by: "second" }).bytes;
  })(),
);
const documentTimestamp = (d) =>
  sign(d, {
    type: "DocTimeStamp",
    format: "ETSI.RFC3161",
    size: 6000,
    make: (data) => timestamp(data),
  });
save("two-signatures", sign(signed(), { by: "second" }).bytes);
save(
  "long-term",
  (() => {
    const d = signed();
    const catalog = String(d.objects.get(1));
    const cert = ssl("x509", "-in", tmp("ca.pem"), "-outform", "DER");
    const [dss, one] = [d.free(), d.free()];
    d.save({
      [one]: Buffer.concat([
        L1(`<< /Length ${cert.length} >>\nstream\n`),
        cert,
        L1("\nendstream"),
      ]),
      [dss]: `<< /Certs [${one} 0 R] >>`,
      1: catalog.replace(/ >>$/, ` /DSS ${dss} 0 R >>`),
    });
    return documentTimestamp(d).bytes;
  })(),
);
save("trailing-newlines", Buffer.concat([signed().bytes, L1("\n \n")]));

/* --------------------------------------------- old methods, still read */

const sha1 = (data) => createHash("sha1").update(data).digest();
save("sha1-detached", sign(base(), { args: ["-md", "sha1"] }).bytes);
save(
  "pkcs7-sha1",
  sign(base(), {
    format: "adbe.pkcs7.sha1",
    make: (data) => cms(sha1(data), "rsa", ["-nodetach", "-md", "sha1"]),
  }).bytes,
);
const bare = (data) => {
  writeFileSync(tmp("bare.bin"), data);
  return node(
    0x04,
    ssl("dgst", "-sha1", "-sign", tmp("rsa.key"), tmp("bare.bin")),
  );
};
const certHex = ssl("x509", "-in", tmp("rsa.pem"), "-outform", "DER").toString(
  "hex",
);
const x509 = () =>
  sign(base(), {
    format: "adbe.x509.rsa_sha1",
    keys: `/Cert <${certHex}>`,
    make: bare,
  });
save("x509-rsa-sha1", x509().bytes);
save("brainpool", sign(base(), { by: "brainpool" }).bytes);
save("sha224", sign(base(), { args: ["-md", "sha224"] }).bytes);
save("small-key", sign(base(), { by: "small" }).bytes);
save("unknown-format", sign(base(), { format: "example.unknown" }).bytes);

/* ----------------------------------------------------- changed after */

const swap = (bytes, from, to, at = 0) => {
  const out = Buffer.from(bytes);
  const i = out.indexOf(from, at, "latin1");
  if (i < 0 || from.length !== to.length)
    throw new Error(`cannot swap ${from}`);
  out.write(to, i, "latin1");
  return out;
};
save("altered-text", swap(signed().bytes, "pay 100 euros", "pay 900 euros"));
save("altered-sha1", swap(x509().bytes, "pay 100 euros", "pay 900 euros"));
save(
  "altered-signature",
  (() => {
    const d = signed();
    const { from, blob } = d.lastSignature;
    const out = Buffer.from(d.bytes);
    const at = from + 1 + (blob.length - 8) * 2;
    out.write(out[at] === 0x61 ? "b" : "a", at, "latin1");
    return out;
  })(),
);
save(
  "another-certificate",
  sign(base(), {
    make: (data) => {
      // The signer's certificate is replaced by one with the same name,
      // number and key: only the hash inside the signature tells.
      const real = cms(data, "rsa", ["-cades"]);
      const serial =
        "0x" +
        ssl("x509", "-in", tmp("rsa.pem"), "-noout", "-serial")
          .toString()
          .trim()
          .split("=")[1];
      ssl(
        "req",
        "-x509",
        "-new",
        "-key",
        tmp("rsa.key"),
        "-subj",
        "/C=XX/O=Example Company/CN=Somebody Else",
        ...VALID,
        "-CA",
        tmp("ca.pem"),
        "-CAkey",
        tmp("ca.key"),
        "-set_serial",
        serial,
        "-out",
        tmp("twin.pem"),
      );
      const twin = ssl("x509", "-in", tmp("twin.pem"), "-outform", "DER");
      const [outer] = split(real);
      const [type, wrapped] = split(outer.body);
      const parts = split(split(wrapped.body)[0].body).map((p) =>
        p.tag === 0xa0 ? node(0xa0, twin) : p.whole,
      );
      return node(0x30, type.whole, node(0xa0, node(0x30, ...parts)));
    },
    format: "ETSI.CAdES.detached",
  }).bytes,
);
save(
  "added-text",
  signed().save({ 4: pageText("We agree to pay 900 euros.") }).bytes,
);
save(
  "added-comment",
  (() => {
    const d = signed();
    const note = d.free();
    return d.save({
      [note]:
        "<< /Type /Annot /Subtype /FreeText /Rect [70 690 400 730] /Contents (We agree to pay 900 euros.) /DA (/F1 24 Tf 0 g) >>",
      3: String(d.objects.get(3)).replace(
        /\/Annots \[([^\]]*)\]/,
        `/Annots [$1 ${note} 0 R]`,
      ),
    }).bytes;
  })(),
);
save(
  "second-signature-visible",
  sign(signed(), { by: "second", visible: true }).bytes,
);
save(
  "second-in-empty-box",
  (() => {
    const d = base(undefined, {
      catalog: " /AcroForm << /Fields [10 0 R] /SigFlags 3 >>",
      page: " /Annots [10 0 R]",
      objects: {
        10: `<< /Type /Annot /Subtype /Widget /FT /Sig /T (seller) /F 4 /Rect [72 680 540 730] /P 3 0 R >>`,
      },
    });
    return sign(sign(d), { by: "second", visible: true, intoField: 10 }).bytes;
  })(),
);

/* ------------------------- ranges that do not fit, odd values */

save(
  "gap-too-wide",
  sign(base(), {
    after: " /Extra (not covered)",
    range: (from, to, end) => [0, from, to + 21, end - to - 21],
  }).bytes,
);
save(
  "not-from-zero",
  sign(base(), { range: (from, to, end) => [9, from - 9, to, end - to] }).bytes,
);
save(
  "three-ranges",
  sign(base(), {
    range: (from, to, end) => [0, 10, 10, from - 10, to, end - to],
    signedPart: (b, r) =>
      Buffer.concat([b.subarray(0, r[3] + 10), b.subarray(r[4])]),
  }).bytes,
);
save(
  "range-past-end",
  sign(base(), {
    range: (from, to, end) => [0, from, to, end - to + 5000],
    signedPart: (b, r) =>
      Buffer.concat([b.subarray(0, r[1]), b.subarray(r[2])]),
  }).bytes,
);
save("no-range", swap(signed().bytes, "/ByteRange", "/ByteRangX"));
save("zero-contents", sign(base(), { make: () => Buffer.alloc(1) }).bytes);
save("two-contents", sign(base(), { before: "/Contents <3000> " }).bytes);
save("two-ranges", sign(base(), { before: "/ByteRange [0 1 2 3] " }).bytes);
save(
  "after-signature",
  (() => {
    const d = signed();
    const { to } = d.lastSignature;
    const out = Buffer.from(d.bytes);
    out.write("41424344", to - 9, "latin1");
    return out;
  })(),
);
save(
  "carried-content",
  sign(base(), { size: 20000, make: (data) => cms(data, "rsa", ["-nodetach"]) })
    .bytes,
);
save(
  "in-two-boxes",
  (() => {
    const d = signed();
    const { value } = d.lastSignature;
    const field = d.free();
    return d.save({
      [field]: `<< /Type /Annot /Subtype /Widget /FT /Sig /T (Director) ${STAMP} /P 3 0 R /V ${value} 0 R >>`,
      3: String(d.objects.get(3)).replace(
        /\/Annots \[([^\]]*)\]/,
        `/Annots [$1 ${field} 0 R]`,
      ),
      1: String(d.objects.get(1)).replace(
        /\/Fields \[([^\]]*)\]/,
        `/Fields [$1 ${field} 0 R]`,
      ),
    }).bytes;
  })(),
);
save(
  "field-removed",
  (() => {
    const d = signed();
    return d.save({
      1: "<< /Type /Catalog /Pages 2 0 R >>",
      3: String(d.objects.get(3)).replace(/ \/Annots \[[^\]]*\]/, ""),
    }).bytes;
  })(),
);

// The range says 9 and the signature is over the file from 0.
save(
  "start-moved",
  sign(base(), {
    range: (from, to, end) => [9, from, to, end - to],
    signedPart: (b, r) =>
      Buffer.concat([b.subarray(0, r[1]), b.subarray(r[2])]),
  }).bytes,
);
save(
  "gap-too-early",
  sign(base(), {
    before: "/Extra (not covered) ",
    range: (from, to, end) => [0, from - 11, to, end - to],
  }).bytes,
);
save(
  "extra-range",
  sign(base(), {
    range: (from, to, end) => [0, from, to, end - to, 0, 0],
  }).bytes,
);
save(
  "pkcs7-sha1-sha256",
  sign(base(), {
    format: "adbe.pkcs7.sha1",
    make: (data) => cms(sha1(data), "rsa", ["-nodetach"]),
  }).bytes,
);

/* --------------------------------------------- damaged, empty, plain */

save(
  "damaged-table",
  (() => {
    // The table was already wrong when the file was signed.
    const d = base();
    sign(d, {
      signedPart: (b, r) => {
        const at = b.lastIndexOf("startxref\n") + 10;
        b.write("9", at, "latin1");
        return Buffer.concat([
          b.subarray(0, r[1]),
          b.subarray(r[2], r[2] + r[3]),
        ]);
      },
    });
    return d.bytes;
  })(),
);
save(
  "unlisted-field",
  (() => {
    return sign(base(), { fields: () => "" }).bytes;
  })(),
);
save(
  "looping-fields",
  (() => {
    const d = base(undefined, {
      catalog: " /AcroForm << /Fields [10 0 R] /SigFlags 3 >>",
      page: " /Annots [11 0 R]",
      objects: {
        10: "<< /T (loop) /Kids [10 0 R 11 0 R 99 0 R] >>",
        11: `<< /Type /Annot /Subtype /Widget ${NONE} /F 132 /P 3 0 R /T (buyer) /FT /Sig /Parent 10 0 R >>`,
      },
    });
    return sign(d, { intoField: 11 }).bytes;
  })(),
);
save("missing-value", swap(signed().bytes, "/V 6 0 R", "/V 9 9 R"));
save("no-signature", base().bytes);
save(
  "empty-box",
  base(undefined, {
    catalog: " /AcroForm << /Fields [10 0 R] >>",
    page: " /Annots [10 0 R]",
    objects: {
      10: `<< /Type /Annot /Subtype /Widget /FT /Sig /T (seller) ${STAMP} /P 3 0 R >>`,
    },
  }).bytes,
);

/* ---------------------------- more boxes, more names, more versions */

const HUNDRED = "We agree to pay 100 euros.";
const OTHER = "We agree to pay 900 euros.";
const rights = (d) => {
  sign(d, {
    keys: "/Reference [<< /Type /SigRef /TransformMethod /UR3 /TransformParams << /Type /TransformParams /V /2.2 /Form [/FillIn] >> >>]",
    fields: () => "",
  });
  return d;
};
const marked = () => {
  const d = base(undefined, {
    catalog:
      " /AcroForm << /Fields [10 0 R] /DA (/F1 12 Tf 0 g) >> /Perms << /UR3 11 0 R >>",
    page: " /Annots [10 0 R]",
    objects: {
      10: "<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /Rect [72 600 272 620] /F 4 /P 3 0 R >>",
    },
  });
  const plain = new Map(d.objects);
  d.next = 11;
  rights(d);
  d.save({
    1: plain.get(1),
    3: plain.get(3),
    12: "null",
  });
  return d;
};
save("reader-rights", marked().bytes);
save("reader-rights-signed", sign(marked()).bytes);
save(
  "two-signers",
  sign(base(), {
    size: 6000,
    args: ["-signer", tmp("second.pem"), "-inkey", tmp("second.key")],
  }).bytes,
);
save(
  "long-field-name",
  sign(base(), {
    name: `form1[0].#subform[12].Table_Approvals[0].Row1[0].${"Signature_of_Applicant_".repeat(6)}[0]`,
  }).bytes,
);
save(
  "weak-then-stamp",
  sign(sign(base(), { args: ["-md", "sha1"] }), { by: "second", visible: true })
    .bytes,
);

const LOOK = (box, dict = "") =>
  ` /Type /XObject /Subtype /Form /BBox [${box}]${dict} /Resources << /Font << /F1 5 0 R >> >>`;
const FONTS =
  "/DR << /Font << /Helv 5 0 R /F1 5 0 R >> >> /DA (/Helv 12 Tf 0 g)";
const label = (text) => `0 g BT /F1 12 Tf 8 24 Td (${text}) Tj ET`;
save(
  "prepared-box-locked",
  (() => {
    const box =
      "<< /Type /Annot /Subtype /Widget /FT /Sig /T (seller) /F 4 /Rect [72 122 272 182] /P 3 0 R /MK << >> >>";
    const d = sign(
      base(undefined, {
        catalog: " /AcroForm << /Fields [10 0 R] /SigFlags 1 >>",
        page: " /Annots [10 0 R]",
        objects: { 10: box },
      }),
    );
    d.objects.set(10, box.replace("/F 4", "/F 132"));
    return sign(d, { by: "second", visible: true, intoField: 10 }).bytes;
  })(),
);
const answered = () =>
  base("Name:", {
    catalog: ` /AcroForm << /Fields [10 0 R 11 0 R] /SigFlags 1 ${FONTS} >>`,
    page: " /Annots [10 0 R 11 0 R]",
    objects: {
      10: "<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /V (Rahima Akter) /DA (/Helv 12 Tf 0 g) /F 4 /Rect [150 693 400 715] /P 3 0 R /AP << /N 12 0 R >> >>",
      11: "<< /Type /Annot /Subtype /Widget /FT /Tx /T (date) /DA (/Helv 12 Tf 0 g) /F 4 /Rect [150 653 400 675] /P 3 0 R >>",
      12: stream(
        "/Tx BMC q BT /F1 12 Tf 0 g 2 6 Td (Rahima Akter) Tj ET Q EMC",
        LOOK("0 0 250 22"),
      ),
    },
  });
save(
  "certified-then-filled",
  (() => {
    const d = sign(answered(), {
      keys: "/Reference [<< /Type /SigRef /TransformMethod /DocMDP /TransformParams << /Type /TransformParams /P 2 /V /1.2 >> >>]",
    });
    return d.save({
      11: "<< /Type /Annot /Subtype /Widget /FT /Tx /T (date) /V (23 Dec 2026) /DA (/Helv 12 Tf 0 g) /F 4 /Rect [150 653 400 675] /P 3 0 R /AP << /N 70 0 R >> >>",
      70: stream(label("23 Dec 2026"), LOOK("0 0 250 22")),
    }).bytes;
  })(),
);
save(
  "three-people",
  ["second", "p256"].reduce(
    (d, by) => sign(d, { by, visible: true }),
    sign(base(), { visible: true }),
  ).bytes,
);
/* What the certificate and the timestamp say. */
const hexSwap = (bytes, from, to) => {
  const [a, b] = [from, to].map((t) => Buffer.from(t).toString("hex"));
  if (a.length !== b.length) throw new Error("cannot swap");
  const text = bytes.toString("latin1");
  if (!text.includes(a)) throw new Error(`no ${from}`);
  return L1(text.replaceAll(a, b));
};
save("another-name", hexSwap(signed().bytes, "Rahima Akter", "Karim Hossan"));
key("fake-tsa", ...RSA);
certificate("fake-tsa", "/CN=Famous Time Service", "ca");
key("blank", ...RSA);
certificate("blank", "/CN=\u3164\u3164", "ca");
save("blank-name", sign(base(), { by: "blank" }).bytes);
save(
  "self-made-timestamp",
  sign(base(), {
    size: 6000,
    make: (data) =>
      withTimestamp(cms(data, "rsa"), (signature) => {
        const digest = createHash("sha256").update(signature).digest();
        const info = node(
          0x30,
          Buffer.from("020101" + "06042a030401", "hex"),
          node(
            0x30,
            Buffer.from("300d06096086480165030402010500", "hex"),
            node(4, digest),
          ),
          Buffer.from("020105", "hex"),
          node(0x18, L1("20180605080000Z")),
        );
        return cms(info, "fake-tsa", [
          "-nodetach",
          "-econtent_type",
          "1.2.840.113549.1.9.16.1.4",
        ]);
      }),
  }).bytes,
);
save(
  "sentence-as-format",
  sign(base(), {
    format: "XYZ.#20Unchanged#20since#20it#20was#20signed",
  }).bytes,
);
save(
  "two-methods",
  sign(base(), {
    make: (data) => {
      const blob = Buffer.from(cms(data, "rsa"));
      const at = blob.lastIndexOf(Buffer.from("2a864886f70d010101", "hex"));
      blob[at + 8] = 5;
      return blob;
    },
  }).bytes,
);
save(
  "details-saved-again",
  (() => {
    const d = sign(
      base(HUNDRED, {
        objects: { 80: "(I approve this)", 81: "(Dhaka)" },
      }),
      { keys: "/Reason 80 0 R /Location 81 0 R", name: "Buyer" },
    );
    const { field } = d.lastSignature;
    return d.save({
      80: "(I approve 900 euros)",
      81: "(London)",
      [field]: String(d.objects.get(field)).replace("(Buyer)", "(Director)"),
    }).bytes;
  })(),
);
save(
  "range-stops-early",
  sign(base(), {
    range: (from, to) => [0, from, to, 1],
    keys: "/Reason (I approve this)",
  }).bytes,
);

const takenOut = (mark) => {
  const d = signed();
  const { value, field } = d.lastSignature;
  const changed = {
    1: "<< /Type /Catalog /Pages 2 0 R >>",
    3: String(base().objects.get(3)),
    4: pageText(OTHER),
  };
  if (mark) {
    const n = d.free();
    changed[1] = `<< /Type /Catalog /Pages 2 0 R /Perms << /UR3 ${n} 0 R >> >>`;
    changed[n] = "<< /Type /Sig /Reference [<< /TransformMethod /UR3 >>] >>";
  }
  d.save(changed);
  const at = d.bytes.length;
  d.raw(
    `xref\n${[value, field].map((n) => `${n} 1\n0000000000 00001 f \n`).join("")}trailer\n<< /Size ${d.next} /Root 1 0 R /Prev ${d.prev} >>\nstartxref\n${at}\n%%EOF\n`,
  );
  d.prev = at;
  return d;
};
save("taken-out-then-signed", sign(takenOut(false), { by: "second" }).bytes);
save("taken-out-and-marked", takenOut(true).bytes);
save(
  "certified-nothing-allowed",
  sign(base(), {
    before:
      "/Reference [<< /Type /SigRef /TransformMethod /DocMDP /TransformParams << /Type /TransformParams /P 1 /V /1.2 >> >>] ",
  }).save({ 4: pageText(OTHER) }).bytes,
);
save("blank-line-in-front", Buffer.concat([L1("\r\n"), signed().bytes]));
console.log("written to", OUT);
