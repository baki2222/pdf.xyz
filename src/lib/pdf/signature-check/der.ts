/**
 * The DER a certificate signature is written in, read with no library: tag,
 * length, value, and where each one sits. Old signing software writes BER
 * (lengths left open, strings in pieces), so those two forms are read too.
 * Anything else throws {@link DerError}, and the caller says "could not be
 * checked".
 */

export class DerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DerError";
  }
}

export interface Der {
  /** The identifier byte: class, constructed bit and tag number. */
  readonly tag: number;
  readonly bytes: Uint8Array;
  /** Offset of the identifier byte. */
  readonly from: number;
  readonly body: number;
  /** Offset past the contents. */
  readonly bodyEnd: number;
  /** Offset past the whole element (an open length ends with two zeros). */
  readonly to: number;
  readonly open: boolean;
}

const MAX_DEPTH = 40;

export function readDer(
  bytes: Uint8Array,
  from = 0,
  end = bytes.length,
  depth = 0,
): Der {
  if (depth > MAX_DEPTH) throw new DerError("nested too deeply");
  if (from + 2 > end) throw new DerError("cut short");
  const tag = bytes[from]!;
  if ((tag & 0x1f) === 0x1f) throw new DerError("long tag");
  let at = from + 1;
  const first = bytes[at]!;
  at += 1;
  if (first === 0x80) {
    if ((tag & 0x20) === 0) throw new DerError("open primitive");
    let next = at;
    for (;;) {
      if (next + 2 > end) throw new DerError("cut short");
      if (bytes[next] === 0 && bytes[next + 1] === 0)
        return {
          tag,
          bytes,
          from,
          body: at,
          bodyEnd: next,
          to: next + 2,
          open: true,
        };
      next = readDer(bytes, next, end, depth + 1).to;
    }
  }
  let length = first;
  if (first > 0x80) {
    const n = first & 0x7f;
    if (n > 4 || at + n > end) throw new DerError("bad length");
    length = 0;
    for (let i = 0; i < n; i += 1) length = length * 256 + bytes[at + i]!;
    at += n;
  }
  if (at + length > end) throw new DerError("cut short");
  return {
    tag,
    bytes,
    from,
    body: at,
    bodyEnd: at + length,
    to: at + length,
    open: false,
  };
}

/** The elements inside a constructed one. */
export function children(der: Der): Der[] {
  if ((der.tag & 0x20) === 0) throw new DerError("not constructed");
  const out: Der[] = [];
  let at = der.body;
  while (at < der.bodyEnd) {
    const child = readDer(der.bytes, at, der.bodyEnd, 1);
    out.push(child);
    at = child.to;
  }
  return out;
}

export function expect(der: Der | undefined, tag: number): Der {
  if (der?.tag !== tag) throw new DerError(`expected tag ${tag}`);
  return der;
}

export const contents = (der: Der): Uint8Array =>
  der.bytes.subarray(der.body, der.bodyEnd);

/** The element as written, identifier and length included. */
export const whole = (der: Der): Uint8Array =>
  der.bytes.subarray(der.from, der.to);

/** Pieces inside pieces inside pieces: each level copies all of them. */
const MAX_PIECES_DEPTH = 3;

/** An OCTET STRING's bytes, joined when it was written in pieces. */
export function octets(der: Der, depth = 0): Uint8Array {
  if ((der.tag & 0x20) === 0) return contents(der);
  if (depth > MAX_PIECES_DEPTH) throw new DerError("nested too deeply");
  const parts = children(der).map((c) => octets(expectOctets(c), depth + 1));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
function expectOctets(der: Der): Der {
  if (der.tag !== 0x04 && der.tag !== 0x24) throw new DerError("not octets");
  return der;
}

/**
 * The element as DER has it: the shortest lengths, none left open, and the
 * members of a SET in rising order. What stands in the innermost elements is
 * kept as it is.
 */
export function derForm(der: Der, depth = 0): Uint8Array {
  if (depth > MAX_DEPTH) throw new DerError("nested too deeply");
  if ((der.tag & 0x20) === 0) return element(der.tag, contents(der));
  const parts = children(der).map((child) => derForm(child, depth + 1));
  if (der.tag === 0x31) parts.sort(byBytes);
  return element(der.tag, ...parts);
}
function byBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

export function oid(der: Der | undefined): string {
  const b = contents(expect(der, 0x06));
  if (b.length === 0 || b.length > 64 || b[b.length - 1]! & 0x80)
    throw new DerError("bad object identifier");
  const parts: number[] = [];
  let v = 0;
  for (const byte of b) {
    v = v * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) {
      parts.push(v);
      v = 0;
    }
  }
  const first = parts[0]!;
  const top = Math.min(2, Math.floor(first / 40));
  return [top, first - top * 40, ...parts.slice(1)].join(".");
}

/** UTCTime or GeneralizedTime as milliseconds, or null. */
export function time(der: Der | undefined): number | null {
  if (!der || (der.tag !== 0x17 && der.tag !== 0x18)) return null;
  const text = String.fromCharCode(...contents(der).subarray(0, 32));
  const m = (
    der.tag === 0x17
      ? /^(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?()(Z|[+-]\d{4})$/
      : /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?(?:[.,](\d+))?(Z|[+-]\d{4})$/
  ).exec(text);
  if (!m) return null;
  let year = Number(m[1]);
  if (der.tag === 0x17) year += year < 50 ? 2000 : 1900;
  return clock(year, m[2]!, m[3]!, m[4]!, m[5]!, m[6] ?? "00", m[8]!);
}

/** A date from its written parts; null for one no calendar has. */
export function clock(
  year: number,
  month: string,
  day: string,
  hour: string,
  minute: string,
  second: string,
  zone: string,
): number | null {
  const parts = [month, day, hour, minute, second].map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const at = Date.UTC(
    year,
    parts[0] - 1,
    parts[1],
    parts[2],
    parts[3],
    parts[4],
  );
  const back = new Date(at);
  if (
    Number.isNaN(at) ||
    back.getUTCMonth() !== parts[0] - 1 ||
    back.getUTCDate() !== parts[1] ||
    parts[2] > 23 ||
    parts[3] > 59
  )
    return null;
  if (zone === "Z") return at;
  const off = Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3, 5));
  return at - (zone[0] === "-" ? -1 : 1) * off * 60_000;
}

export const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** One element built from its parts, always with a definite length. */
export function element(tag: number, ...parts: Uint8Array[]): Uint8Array {
  const n = parts.reduce((sum, p) => sum + p.length, 0);
  const head = [tag];
  if (n < 128) head.push(n);
  else {
    const size: number[] = [];
    for (let v = n; v > 0; v = Math.floor(v / 256)) size.unshift(v % 256);
    head.push(0x80 | size.length, ...size);
  }
  const out = new Uint8Array(head.length + n);
  out.set(head);
  let at = head.length;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
