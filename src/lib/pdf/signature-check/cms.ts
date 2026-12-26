import {
  DerError,
  children,
  contents,
  derForm,
  element,
  expect,
  octets,
  oid,
  readDer,
  sameBytes,
  time,
  whole,
  type Der,
} from "./der";

/**
 * The cryptographic half of a PDF signature: a CMS SignedData blob (RFC
 * 5652), the certificate in it, and WebCrypto.
 *
 * It answers one question, "do these bytes and this signature belong
 * together?", and never "is this person real?": no certificate chain is
 * built, nothing is looked up, and the key is the one the file itself brings.
 */

const HASHES: Record<string, string> = {
  "1.2.840.113549.2.5": "MD5",
  "1.3.14.3.2.26": "SHA-1",
  "2.16.840.1.101.3.4.2.4": "SHA-224",
  "2.16.840.1.101.3.4.2.1": "SHA-256",
  "2.16.840.1.101.3.4.2.2": "SHA-384",
  "2.16.840.1.101.3.4.2.3": "SHA-512",
  "2.16.840.1.101.3.4.2.8": "SHA3-256",
  "2.16.840.1.101.3.4.2.9": "SHA3-384",
  "2.16.840.1.101.3.4.2.10": "SHA3-512",
  "1.3.36.3.2.1": "RIPEMD-160",
};
/** Signature algorithm to its hash; "" takes the signer's digest algorithm. */
const RSA_SIGNATURES: Record<string, string> = {
  "1.2.840.113549.1.1.1": "",
  "1.2.840.113549.1.1.4": "MD5",
  "1.2.840.113549.1.1.5": "SHA-1",
  "1.3.14.3.2.29": "SHA-1",
  "1.2.840.113549.1.1.14": "SHA-224",
  "1.2.840.113549.1.1.11": "SHA-256",
  "1.2.840.113549.1.1.12": "SHA-384",
  "1.2.840.113549.1.1.13": "SHA-512",
};
const EC_SIGNATURES: Record<string, string> = {
  "1.2.840.10045.2.1": "",
  "1.2.840.10045.4.1": "SHA-1",
  "1.2.840.10045.4.3.1": "SHA-224",
  "1.2.840.10045.4.3.2": "SHA-256",
  "1.2.840.10045.4.3.3": "SHA-384",
  "1.2.840.10045.4.3.4": "SHA-512",
};
const CURVES: Record<string, { name: string; size: number }> = {
  "1.2.840.10045.3.1.7": { name: "P-256", size: 32 },
  "1.3.132.0.34": { name: "P-384", size: 48 },
  "1.3.132.0.35": { name: "P-521", size: 66 },
};
const OTHER_ALGORITHMS: Record<string, string> = {
  "1.3.101.113": "Ed448",
  "1.2.840.10040.4.1": "DSA",
  "1.2.840.10040.4.3": "DSA",
  "2.16.840.1.101.3.4.3.2": "DSA",
  "1.2.156.10197.1.501": "SM2",
};
const RSA_PSS = "1.2.840.113549.1.1.10";
const ED25519 = "1.3.101.112";
/** WebCrypto's digests. */
const WEB_HASHES = new Set(["SHA-1", "SHA-256", "SHA-384", "SHA-512"]);

export const OID = {
  data: "1.2.840.113549.1.7.1",
  signedData: "1.2.840.113549.1.7.2",
  tstInfo: "1.2.840.113549.1.9.16.1.4",
  contentType: "1.2.840.113549.1.9.3",
  messageDigest: "1.2.840.113549.1.9.4",
  signingTime: "1.2.840.113549.1.9.5",
  timestampToken: "1.2.840.113549.1.9.16.2.14",
  signingCertificate: "1.2.840.113549.1.9.16.2.12",
  signingCertificateV2: "1.2.840.113549.1.9.16.2.47",
} as const;

/** Why a signature could not be checked. */
export type UncheckedWhy =
  | { readonly code: "algorithm"; readonly name: string }
  | { readonly code: "weak"; readonly name: string }
  | { readonly code: "no-certificate" }
  /** Two or more in the file could be the one that signed. */
  | { readonly code: "several-certificates" }
  | { readonly code: "damaged" }
  | { readonly code: "two-methods" }
  | { readonly code: "browser" };

export type CryptoAnswer =
  /** `bound`: it names its certificate by a hash that fits and is not weak. */
  | { readonly state: "match"; readonly bound?: boolean }
  | {
      readonly state: "mismatch";
      readonly why: "content" | "signature" | "certificate";
    }
  | { readonly state: "unknown"; readonly why: UncheckedWhy };

const unknown = (why: UncheckedWhy): CryptoAnswer => ({
  state: "unknown",
  why,
});
const algorithm = (name: string) => unknown({ code: "algorithm", name });
const DAMAGED = unknown({ code: "damaged" });

export interface Certificate {
  readonly raw: Uint8Array;
  readonly serial: Uint8Array;
  readonly issuer: Uint8Array;
  readonly subject: Uint8Array;
  readonly notBefore: number | null;
  readonly notAfter: number | null;
  readonly spki: Der;
  readonly keyId: Uint8Array | null;
  /** It says that it is for making timestamps. */
  readonly timestamping: boolean;
}

export function parseCertificate(der: Der): Certificate {
  const tbs = children(expect(children(expect(der, 0x30))[0], 0x30));
  if (tbs[0]?.tag === 0xa0) tbs.shift();
  const [serial, , issuer, validity, subject, spki] = tbs;
  const dates = children(expect(validity, 0x30));
  let keyId: Uint8Array | null = null;
  let timestamping = false;
  const extensions = tbs.find((d) => d.tag === 0xa3);
  if (extensions)
    for (const ext of children(expect(children(extensions)[0], 0x30))) {
      const parts = children(expect(ext, 0x30));
      const id = oid(parts[0]);
      if (id !== "2.5.29.14" && id !== "2.5.29.37") continue;
      const value = readDer(octets(parts[parts.length - 1]!));
      if (id === "2.5.29.14") keyId = octets(value);
      else
        timestamping = children(expect(value, 0x30)).some(
          (use) => oid(use) === "1.3.6.1.5.5.7.3.8",
        );
    }
  return {
    raw: whole(der),
    serial: contents(expect(serial, 0x02)),
    issuer: whole(expect(issuer, 0x30)),
    subject: whole(expect(subject, 0x30)),
    notBefore: time(dates[0]),
    notAfter: time(dates[1]),
    spki: expect(spki, 0x30),
    keyId,
    timestamping,
  };
}

const NAME_LIMIT = 200;
/** Cleaning can take most of a text away, so more is read than is shown. */
const TEXT_LIMIT = 4000;
/**
 * Text from a file, safe to put in a sentence: no control characters, no
 * direction overrides (they can make a name read as something else), one
 * line, and not longer than a line or two. The joiners Bengali and other
 * scripts are written with stay, and so do up to four marks on one letter:
 * a pile of them draws over the lines above. Letters that are drawn as
 * nothing go, and so does a text that has nothing else.
 */
export function plainText(whole: string): string {
  // Cut before it is cleaned: a file can hold a text of many megabytes.
  const text = whole.slice(0, TEXT_LIMIT);
  const clean = text
    .replace(/[\p{Cc}\u2028\u2029]/gu, " ")
    .replace(/(?![\u200c\u200d])[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "")
    .replace(/\u2800/g, " ")
    .replace(/([\p{M}\u200c\u200d]{4})[\p{M}\u200c\u200d]+/gu, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (!/[\p{L}\p{N}\p{P}\p{S}]/u.test(clean)) return "";
  const chars = Array.from(clean);
  return chars.length > NAME_LIMIT || text.length < whole.length
    ? `${chars.slice(0, NAME_LIMIT).join("")}…`
    : clean;
}

function nameText(der: Der): string {
  const body = contents(der);
  const decode = (label: string) => new TextDecoder(label).decode(body);
  if (der.tag === 0x1e) return decode("utf-16be");
  if (der.tag === 0x1c) {
    let out = "";
    for (let i = 0; i + 3 < body.length; i += 4) {
      const point =
        body[i]! * 2 ** 24 +
        (body[i + 1]! << 16) +
        (body[i + 2]! << 8) +
        body[i + 3]!;
      out += point <= 0x10ffff ? String.fromCodePoint(point) : "\ufffd";
    }
    return out;
  }
  return decode(der.tag === 0x0c ? "utf-8" : "latin1");
}

/**
 * Do two names say the same in every part, in whatever string type each is
 * written? Some signers copy the issuer's name into another one.
 */
function sameName(a: Uint8Array, b: Uint8Array): boolean {
  const parts = (name: Uint8Array) =>
    JSON.stringify(
      children(readDer(name)).map((set) =>
        children(expect(set, 0x31)).map((pair) => {
          const [type, value] = children(expect(pair, 0x30));
          return [oid(type), value ? nameText(value) : null];
        }),
      ),
    );
  try {
    return parts(a) === parts(b);
  } catch {
    return false;
  }
}

export interface NameParts {
  /** The person or body named: the common name, or the best there is. */
  readonly name: string | null;
  readonly organisation: string | null;
  readonly email: string | null;
}

export function readName(name: Uint8Array): NameParts {
  const found: Record<string, string[]> = {};
  for (const set of children(readDer(name)))
    for (const pair of children(expect(set, 0x31))) {
      const [type, value] = children(expect(pair, 0x30));
      if (value) (found[oid(type)] ??= []).push(plainText(nameText(value)));
    }
  // A certificate can give one of these thousands of times: the limit is on
  // what stands on the page, not on each.
  const get = (key: string) =>
    plainText((found[key] ?? []).filter(Boolean).slice(0, 100).join(", ")) ||
    null;
  const organisation = get("2.5.4.10");
  const email = get("1.2.840.113549.1.9.1");
  const person = [get("2.5.4.42"), get("2.5.4.4")].filter(Boolean).join(" ");
  return {
    name: get("2.5.4.3") || person || organisation || get("2.5.4.11") || email,
    organisation,
    email,
  };
}

interface Signer {
  readonly certificate: Certificate | null;
  /** Different certificates fit, so {@link certificate} is null. */
  readonly several: boolean;
  readonly digest: string;
  readonly digestOid: string;
  readonly signatureOid: string;
  readonly signatureParams: Der | undefined;
  readonly signature: Uint8Array;
  /** The signed attributes, as they were signed; null when there are none. */
  readonly signedBytes: Uint8Array | null;
  readonly signed: Map<string, Der[]>;
  readonly unsigned: Map<string, Der[]>;
}

export interface SignedData {
  readonly contentType: string;
  /** The data carried inside, or null for a detached signature. */
  readonly content: Uint8Array | null;
  readonly certificates: Certificate[];
  readonly signer: Signer;
  /** Offset past the blob in the bytes it was read from. */
  readonly to: number;
}

function attributes(der: Der | undefined): Map<string, Der[]> {
  const out = new Map<string, Der[]>();
  if (!der) return out;
  for (const attribute of children(der)) {
    const [type, values] = children(expect(attribute, 0x30));
    const key = oid(type);
    if (out.has(key)) throw new DerError("an attribute is given twice");
    out.set(key, children(expect(values, 0x31)));
  }
  return out;
}

const hashName = (der: Der | undefined): [string, string] => {
  const id = oid(children(expect(der, 0x30))[0]);
  return [HASHES[id] ?? id, id];
};

/** One signature value made by two or more signers together. */
export class SeveralSigners extends DerError {}

/** Read a SignedData blob with exactly one signer. Throws {@link DerError}. */
export function parseSignedData(bytes: Uint8Array): SignedData {
  const outer = expect(readDer(bytes), 0x30);
  const [type, wrapped, ...more] = children(outer);
  if (oid(type) !== OID.signedData) throw new DerError("not signed data");
  const [data, ...beside] = children(expect(wrapped, 0xa0));
  const parts = children(expect(data, 0x30));
  const encapsulated = children(expect(parts[2], 0x30));
  // The signature does not cover any of this, so what has no place here is
  // refused: another reader could take it for the real part.
  if (more.length > 0 || beside.length > 0 || encapsulated.length > 2)
    throw new DerError("an unexpected part");
  const content = encapsulated[1]
    ? octets(children(expect(encapsulated[1], 0xa0))[0]!)
    : null;
  const certificates: Certificate[] = [];
  const rest = parts.slice(3);
  if (rest[0]?.tag === 0xa0)
    for (const c of children(rest.shift()!))
      if (c.tag === 0x30) certificates.push(parseCertificate(c));
  if (rest[0]?.tag === 0xa1) rest.shift();
  const infos = rest.flatMap((part) => children(expect(part, 0x31)));
  if (infos.length > 1) throw new SeveralSigners("more than one signer");
  if (infos.length === 0 || rest.length > 1) throw new DerError("no signer");
  const info = children(expect(infos[0], 0x30));
  const sid = info[1]!;
  let next = 3;
  let signedAttrs: Der | undefined;
  if (info[next]?.tag === 0xa0) signedAttrs = info[next++];
  const signatureAlgorithm = children(expect(info[next++], 0x30));
  const signature = octets(info[next++]!);
  const unsignedAttrs = info[next]?.tag === 0xa1 ? info[next++] : undefined;
  if (next < info.length) throw new DerError("an unexpected part");
  const [digest, digestOid] = hashName(info[2]);

  const fits = (same: (a: Uint8Array, b: Uint8Array) => boolean) =>
    certificates.filter((c) => {
      if (sid.tag === 0x80)
        return c.keyId !== null && sameBytes(c.keyId, contents(sid));
      const [issuer, serial] = children(expect(sid, 0x30));
      return (
        sameBytes(c.serial, contents(expect(serial, 0x02))) &&
        same(c.issuer, whole(issuer!))
      );
    });
  let matches = fits(sameBytes);
  // Which one it is decides only whose key is tried: that one has to fit.
  if (matches.length === 0) matches = fits(sameName);
  // Two different certificates under one name and number: which one signed
  // is a question the file leaves open.
  const certificate =
    matches.length > 0 &&
    matches.every((m) => sameBytes(m.raw, matches[0]!.raw))
      ? matches[0]!
      : null;

  let signedBytes: Uint8Array | null = null;
  if (signedAttrs) {
    if (signedAttrs.open) signedBytes = element(0x31, contents(signedAttrs));
    else {
      signedBytes = whole(signedAttrs).slice();
      signedBytes[0] = 0x31;
    }
  }
  return {
    contentType: oid(encapsulated[0]),
    content,
    certificates,
    signer: {
      certificate,
      several: matches.length > 0 && !certificate,
      digest,
      digestOid,
      signatureOid: oid(signatureAlgorithm[0]),
      signatureParams: signatureAlgorithm[1],
      signature,
      signedBytes,
      signed: attributes(signedAttrs),
      unsigned: attributes(unsignedAttrs),
    },
    to: outer.to,
  };
}

type Bytes = Uint8Array<ArrayBuffer>;
const subtle = (): SubtleCrypto | undefined => globalThis.crypto?.subtle;

/** A WebCrypto digest, or why there is none. */
export async function digestOf(
  hash: string,
  data: Uint8Array,
): Promise<Uint8Array | UncheckedWhy> {
  if (!WEB_HASHES.has(hash)) return { code: "algorithm", name: hash };
  const web = subtle();
  if (!web) return { code: "browser" };
  return new Uint8Array(await web.digest(hash, data as Bytes));
}

/** `INTEGER` contents as exactly `size` bytes. */
function fixed(der: Der, size: number): Uint8Array {
  let b = contents(expect(der, 0x02));
  while (b.length > 1 && b[0] === 0) b = b.subarray(1);
  if (b.length > size) throw new DerError("a number is too large");
  const out = new Uint8Array(size);
  out.set(b, size - b.length);
  return out;
}

/** Below this an RSA key can be broken with ordinary computers. */
const MIN_RSA_BITS = 1024;
/** `AlgorithmIdentifier { rsaEncryption, NULL }` */
const RSA_KEY = element(
  0x30,
  Uint8Array.of(0x06, 9, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 1, 1, 1),
  Uint8Array.of(0x05, 0),
);

/**
 * Does `signature` belong to `data` under the certificate's key? A key or
 * algorithm the browser refuses is an unknown, never a mismatch.
 */
export async function verifyWithKey(
  spki: Der,
  signatureOid: string,
  params: Der | undefined,
  digest: string,
  data: Uint8Array,
  signature: Uint8Array,
): Promise<CryptoAnswer> {
  const web = subtle();
  if (!web) return unknown({ code: "browser" });
  const [keyAlgorithm, keyBits] = children(spki);
  const [keyType, keyParams] = children(expect(keyAlgorithm, 0x30));
  const keyOid = oid(keyType);
  let key: Uint8Array = whole(spki);
  let importAs: RsaHashedImportParams | EcKeyImportParams | { name: string };
  let verifyAs: AlgorithmIdentifier | RsaPssParams | EcdsaParams;
  let raw = signature;
  let weak: string | null = null;
  let label: string;

  const rsaHash = RSA_SIGNATURES[signatureOid];
  const ecHash = EC_SIGNATURES[signatureOid];
  if (rsaHash !== undefined || signatureOid === RSA_PSS) {
    if (keyOid !== "1.2.840.113549.1.1.1" && keyOid !== RSA_PSS) return DAMAGED;
    let hash = rsaHash || digest;
    let salt = 20;
    if (signatureOid === RSA_PSS) {
      hash = "SHA-1";
      let mask = "SHA-1";
      for (const field of params ? children(expect(params, 0x30)) : []) {
        const inner = children(field)[0];
        if (field.tag === 0xa0) [hash] = hashName(inner);
        else if (field.tag === 0xa1)
          [mask] = hashName(children(expect(inner, 0x30))[1]);
        else if (field.tag === 0xa2)
          salt = contents(expect(inner, 0x02)).reduce((n, b) => n * 256 + b, 0);
      }
      if (mask !== hash) return algorithm(`RSA-PSS with ${hash} and ${mask}`);
    }
    if (!WEB_HASHES.has(hash)) return algorithm(`RSA with ${hash}`);
    const modulus = contents(
      expect(
        children(readDer(contents(expect(keyBits, 0x03)).subarray(1)))[0],
        0x02,
      ),
    );
    const at = modulus.findIndex((b) => b !== 0);
    const bits =
      at < 0 ? 0 : (modulus.length - at) * 8 - Math.clz32(modulus[at]!) + 24;
    if (bits < MIN_RSA_BITS) weak = `a ${bits}-bit RSA key`;
    if (hash === "SHA-1") weak ??= "SHA-1";
    const name = signatureOid === RSA_PSS ? "RSA-PSS" : "RSASSA-PKCS1-v1_5";
    label = `RSA with ${hash}`;
    key = element(0x30, RSA_KEY, whole(keyBits!));
    importAs = { name, hash };
    verifyAs = name === "RSA-PSS" ? { name, saltLength: salt } : { name };
    // WebCrypto wants the full width; a writer may drop leading zeros.
    if (raw.length < modulus.length - at) {
      const wide = new Uint8Array(modulus.length - at);
      wide.set(raw, wide.length - raw.length);
      raw = wide;
    }
  } else if (ecHash !== undefined) {
    if (keyOid !== "1.2.840.10045.2.1") return DAMAGED;
    const hash = ecHash || digest;
    const curveOid = keyParams?.tag === 0x06 ? oid(keyParams) : "";
    const curve = CURVES[curveOid];
    if (!curve) return algorithm("ECDSA on another curve");
    if (!WEB_HASHES.has(hash)) return algorithm(`ECDSA with ${hash}`);
    if (hash === "SHA-1") weak = "SHA-1";
    label = `ECDSA on ${curve.name}`;
    const [r, s] = children(expect(readDer(signature), 0x30));
    raw = new Uint8Array(curve.size * 2);
    raw.set(fixed(r!, curve.size));
    raw.set(fixed(s!, curve.size), curve.size);
    importAs = { name: "ECDSA", namedCurve: curve.name };
    verifyAs = { name: "ECDSA", hash };
  } else if (signatureOid === ED25519) {
    if (keyOid !== ED25519) return DAMAGED;
    label = "Ed25519";
    importAs = { name: "Ed25519" };
    verifyAs = { name: "Ed25519" };
  } else {
    return algorithm(OTHER_ALGORITHMS[signatureOid] ?? signatureOid);
  }

  let matches: boolean;
  try {
    const publicKey = await web.importKey(
      "spki",
      key as Bytes,
      importAs,
      false,
      ["verify"],
    );
    matches = await web.verify(
      verifyAs,
      publicKey,
      raw as Bytes,
      data as Bytes,
    );
  } catch {
    return algorithm(label);
  }
  if (!matches) return { state: "mismatch", why: "signature" };
  return weak ? unknown({ code: "weak", name: weak }) : { state: "match" };
}

/**
 * Which certificate does a signing-certificate attribute name? A SHA-1 hash
 * that does not fit names another one. One that fits is "weak": two different
 * certificates can be made to have the same.
 */
async function named(
  signer: Signer,
): Promise<"this" | "weak" | "another" | null> {
  let found: "this" | "weak" | null = null;
  for (const [key, v2] of [
    [OID.signingCertificateV2, true],
    [OID.signingCertificate, false],
  ] as const) {
    const value = signer.signed.get(key)?.[0];
    if (!value) continue;
    const first = children(
      expect(children(expect(children(expect(value, 0x30))[0], 0x30))[0], 0x30),
    );
    let hash = v2 ? "SHA-256" : "SHA-1";
    if (v2 && first[0]?.tag === 0x30) [hash] = hashName(first.shift());
    const own = await digestOf(hash, signer.certificate!.raw);
    if (!(own instanceof Uint8Array)) continue;
    if (!sameBytes(own, octets(first[0]!))) return "another";
    if (hash !== "SHA-1") found = "this";
    else found ??= "weak";
  }
  return found;
}

const mismatch = { state: "mismatch", why: "signature" } as const;

function asDer(bytes: Uint8Array): Uint8Array | null {
  try {
    return derForm(readDer(bytes));
  } catch {
    return null;
  }
}

/**
 * Check one signer against `content`. A SHA-1 match is an unknown: two
 * different PDFs with one SHA-1 have been published, so a match no longer
 * says the file is the one that was signed. A mismatch still says it is not.
 */
export async function verifySigner(
  cms: SignedData,
  content: Uint8Array,
): Promise<CryptoAnswer> {
  const { signer } = cms;
  try {
    let weak: string | null = null;
    /** The signature is over the digest of something else. */
    let other = false;
    let data = content;
    if (signer.signedBytes) {
      const type = signer.signed.get(OID.contentType)?.[0];
      if (!type || oid(type) !== cms.contentType) return DAMAGED;
      const stated = signer.signed.get(OID.messageDigest);
      if (stated?.length !== 1) return DAMAGED;
      const actual = await digestOf(signer.digest, content);
      if (!(actual instanceof Uint8Array)) return unknown(actual);
      other = !sameBytes(actual, octets(stated[0]!));
      if (signer.digest === "SHA-1") weak = "SHA-1";
      data = signer.signedBytes;
    }
    if (!signer.certificate && other) return mismatch;
    if (!signer.certificate)
      return unknown({
        code: signer.several ? "several-certificates" : "no-certificate",
      });
    const key = signer.certificate.spki;
    const over = (bytes: Uint8Array) =>
      verifyWithKey(
        key,
        signer.signatureOid,
        signer.signatureParams,
        signer.digest,
        bytes,
        signer.signature,
      );
    let answer = await over(data);
    // The signature is over the attributes as DER has them, however they are
    // written (RFC 5652, 5.4). They are the same attributes in both forms.
    if (answer.state === "mismatch" && signer.signedBytes) {
      const der = asDer(signer.signedBytes);
      if (der && !sameBytes(der, data)) answer = await over(der);
    }
    // That what was signed is not this file is known when the signature is
    // good for what it says was signed. Without that, any of them can be wrong.
    if (other)
      return answer.state === "match" &&
        !weak &&
        (await named(signer)) !== "another"
        ? { state: "mismatch", why: "content" }
        : mismatch;
    if (answer.state === "mismatch") {
      // The signer names its hash twice. When the two names differ, one of
      // them is wrong, and the check may have used that one.
      const label =
        RSA_SIGNATURES[signer.signatureOid] ||
        EC_SIGNATURES[signer.signatureOid];
      return label && label !== signer.digest
        ? unknown({ code: "two-methods" })
        : answer;
    }
    const certificate = await named(signer);
    if (certificate === "another")
      return { state: "mismatch", why: "certificate" };
    if (answer.state === "unknown") return answer;
    if (weak) return unknown({ code: "weak", name: weak });
    return { state: "match", bound: certificate === "this" };
  } catch {
    return DAMAGED;
  }
}

export interface TimestampToken {
  /** The time the timestamp service wrote, in milliseconds. */
  readonly at: number;
  readonly service: Certificate | null;
  readonly answer: CryptoAnswer;
  readonly to: number;
}

/** An RFC 3161 token, checked against the bytes it is said to stamp. */
export async function readTimestamp(
  bytes: Uint8Array,
  stamped: Uint8Array,
): Promise<TimestampToken> {
  const cms = parseSignedData(bytes);
  if (cms.contentType !== OID.tstInfo || !cms.content)
    throw new DerError("not a timestamp");
  const info = children(expect(readDer(cms.content), 0x30));
  const imprint = children(expect(info[2], 0x30));
  const [hash] = hashName(imprint[0]);
  const at = time(info[4]);
  if (at === null) throw new DerError("no time in the timestamp");
  const own = await digestOf(hash, stamped);
  let answer: CryptoAnswer;
  if (!(own instanceof Uint8Array)) answer = unknown(own);
  else {
    answer = await verifySigner(cms, cms.content);
    if (!sameBytes(own, octets(imprint[1]!)))
      answer =
        answer.state === "match" && hash !== "SHA-1"
          ? { state: "mismatch", why: "content" }
          : mismatch;
    else if (answer.state === "match" && hash === "SHA-1")
      answer = unknown({ code: "weak", name: "SHA-1" });
  }
  return { at, service: cms.signer.certificate, answer, to: cms.to };
}
