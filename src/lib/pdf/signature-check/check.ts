import {
  DerError,
  clock,
  expect,
  octets,
  readDer,
  sameBytes,
  time,
} from "./der";
import {
  OID,
  digestOf,
  parseCertificate,
  SeveralSigners,
  parseSignedData,
  plainText,
  readName,
  readTimestamp,
  verifySigner,
  verifyWithKey,
  type Certificate,
  type CryptoAnswer,
  type UncheckedWhy,
} from "./cms";
import { giveTurn, LimitError, Pace } from "./marks";
import { RawPdf, Source, textOf } from "./raw-pdf";
import {
  dictOf,
  intOf,
  nameOf,
  type PdfDict,
  type PdfString,
  type PdfValue,
} from "./values";

/**
 * Check every signature in a PDF, in the browser, from the file alone.
 *
 * THE CLAIM IS ABOUT BYTES, and about no page. "intact" says: every byte of
 * this file outside the signature's own value is a byte that was signed, and
 * nothing follows. It rests on six facts, and all of them are checked here:
 * the digest of the bytes that /ByteRange names is the signed one; the
 * signature over it is good, with a method that still means something; the
 * ranges start at byte 0; they leave out one gap; the gap is the hex string
 * of this signature's own /Contents ({@link signedRange}); and the last range
 * ends where the file ends. When all but the last hold, it is "added".
 *
 * NO RULE HERE SAYS WHAT ANOTHER PROGRAM SHOWS. Two did, until 2026-12-26.
 * One decided if a later addition was harmless. The other held that nothing
 * but the signature could be read out of its value, so that "Unchanged since
 * it was signed" could be said of the file. Each needed a model of how every
 * PDF program reads a file, which has no end, and each was found wrong again
 * and again. So nothing after the covered bytes is judged, one blank line
 * included, and the words name the one place that no signature can cover.
 *
 * THAT PLACE IS NEVER FIXED. No value is without a choice: the letters of its
 * hex digits can be written large or small and the signature stays good. Of
 * 592 honest signed copies none was free of that (measured 2026-12-26), so
 * there is no shorter word for "nothing at all was changed".
 *
 * It never says who signed. The name is the one in the certificate the file
 * brings, and anyone can make a certificate with any name.
 */

export type Outcome = "intact" | "added" | "changed" | "unchecked";

export type Reason =
  /** intact */
  | { readonly code: "covers-file" }
  /** added */
  | { readonly code: "added"; readonly allowed?: Allowed }
  /** changed */
  | { readonly code: "content" }
  | { readonly code: "signature" }
  | { readonly code: "certificate" }
  /** changed, or unchecked when the signature's own method is not known */
  | { readonly code: "rewritten" }
  /** Something stands in front of the PDF, and that moved every byte. */
  | { readonly code: "moved" }
  /** unchecked */
  | UncheckedWhy
  | { readonly code: "format"; readonly name: string }
  | { readonly code: "range" }
  | { readonly code: "cut-short" }
  /** Its own dictionary gives a key twice. */
  | { readonly code: "repeated" }
  | { readonly code: "several-signers" };

/** What a certifying signer allowed others to do after signing (/DocMDP). */
export type Allowed = "nothing" | "fill" | "comment";

export interface SignerDetails {
  readonly name: string | null;
  readonly organisation: string | null;
  readonly email: string | null;
  readonly issuer: string | null;
  readonly notBefore: number | null;
  readonly notAfter: number | null;
  /** The certificate names itself as its issuer. */
  readonly selfIssued: boolean;
  /**
   * The signature checks out and names this certificate by a hash that is not
   * weak. When it does not, another certificate with the same key can take its
   * place after signing, with any name in it.
   */
  readonly bound: boolean;
}

export interface SignatureReport {
  readonly id: string;
  /**
   * The signature field's own name in the file. Like the reason, the place
   * and the time below, it is read from the signed version when the outcome
   * is "added", so that a later save cannot write it.
   */
  readonly field: string | null;
  readonly kind: "signature" | "timestamp";
  readonly outcome: Outcome;
  readonly reason: Reason;
  readonly signer: SignerDetails | null;
  /** What the signer's computer said, in milliseconds. */
  readonly claimedAt: number | null;
  /** False when that time names no time zone. */
  readonly claimedZone: boolean;
  /** The certificate's dates do not include the claimed time. */
  readonly outsideDates: boolean;
  readonly timestamp: {
    readonly at: number;
    readonly service: string | null;
    readonly state: "match" | "mismatch" | "unknown";
    /** The time is outside the dates of the service's certificate. */
    readonly outsideDates: boolean;
    /** The service's certificate does not say it is for timestamps. */
    readonly otherUse: boolean;
  } | null;
  readonly why: string | null;
  readonly place: string | null;
  /**
   * Offset past the last byte the signature covers, or null when that is not
   * clear. It covers all before it, apart from its own value.
   */
  readonly covered: number | null;
  /** Offset where its own value starts, or null when `covered` is. */
  readonly from: number | null;
  /** How many signature boxes show it; null when that is not known. */
  readonly boxes: number | null;
  /** Its value goes on behind the signature, and not with zeros. */
  readonly extra: boolean;
}

export interface SignatureCheck {
  /** The first {@link MAX_SIGNATURES} of them. */
  readonly signatures: SignatureReport[];
  /** The file has more signatures than are listed. */
  readonly more: boolean;
  /**
   * There may be a signature in the file that is not listed: a box or a list
   * of them did not read, or the bytes hold a range nothing listed has.
   */
  readonly unread: boolean;
  /** Signature boxes with no signature in them. */
  readonly emptyFields: number;
  /** Boxes with only the empty room for a signature in them. */
  readonly prepared: number;
  /**
   * Adobe software marked the form so that Reader can save it (/UR3). The
   * mark is a signature by Adobe's software and not by a person.
   */
  readonly readerRights: boolean;
}

export type SignatureCheckResult =
  | { readonly kind: "checked"; readonly check: SignatureCheck }
  | { readonly kind: "wrong-password" }
  | { readonly kind: "unsupported" }
  /** It holds more than is read here, which says nothing bad about it. */
  | { readonly kind: "limit" };

/** Signatures one file is checked for; each hashes the file once. */
export const MAX_SIGNATURES = 100;
const MAX_FIELDS = 100_000;
/** Fields, boxes and pages looked at, inline ones and repeats included. */
const MAX_STEPS = 1_000_000;
/** Signature boxes kept; far more than are checked. */
const MAX_FOUND = 2000;
/** Names of a box inside a box inside a box. */
const MAX_NAMES = 64;
/** Texts "/ByteRange" looked at, with numbers after them and without. */
const MAX_HITS = 1000;

interface Found {
  /** The same for two boxes that show one signature value. */
  readonly key: unknown;
  readonly dict: PdfDict | null;
  /** Offset of the object that holds the dictionary; -1 when packed. */
  readonly at: number;
  /** Offset past that object's value. */
  readonly to: number;
  readonly field: string | null;
  readonly loose: boolean;
}

export async function checkSignatures(
  bytes: Uint8Array,
  password = "",
): Promise<SignatureCheckResult> {
  try {
    return await check(bytes, password);
  } catch (err) {
    if (err instanceof LimitError) return { kind: "limit" };
    throw err;
  }
}

async function check(
  bytes: Uint8Array,
  password: string,
): Promise<SignatureCheckResult> {
  const file = await Source.of(bytes);
  const pdf = await RawPdf.lenient(file);
  const lock = await pdf.unlock(password);
  if (lock === "wrong-password" || lock === "unsupported")
    return { kind: lock };
  const { found, empty, prepared, rights, ...first } =
    await findSignatures(pdf);
  let shown = found;
  let { unread } = first;
  let source = pdf;
  // Nothing was found, and a range stands in the bytes that nothing found has.
  // A file that lost its end opens as the version before the signature.
  if (found.length === 0 && unread && file.marks.range.length > 0) {
    source = await RawPdf.scanned(file);
    const again =
      (await source.unlock(password)) === lock &&
      (await findSignatures(source));
    // The file as it opens does not show them. When this finds none either,
    // that is no signature to report, and there may still be one.
    shown = again ? again.found.map((f) => ({ ...f, loose: true })) : [];
    unread = shown.length === 0 || (again && again.unread);
  }
  // A PDF attached to this one brings its own signatures, and a reading by
  // scanning cannot tell them from the ones of this file. One that does not
  // fit here, behind the start of another PDF, is not held against this one.
  if (source.byScan && shown.length > 0) {
    const other = secondStart(bytes);
    const own = shown.filter(
      (f) => signedRange(bytes, f) || (f.at >= 0 ? f.at : Infinity) < other,
    );
    if (other < Infinity && own.length < shown.length) {
      shown = own;
      unread = true;
    }
  }
  // "No signature" would be false of a file that was not read to its end.
  if (pdf.exhausted || source.exhausted) throw new LimitError();
  unread ||= pdf.short || source.short;
  // One report per signature value: two boxes that show one are one signature.
  const boxes = new Map<unknown, Found[]>();
  for (const item of shown) {
    const same = boxes.get(item.key);
    if (same) same.push(item);
    else boxes.set(item.key, [item]);
  }
  const values = [...boxes.values()];
  const signatures: SignatureReport[] = [];
  const meter = { left: 4 * bytes.length + 160 * 2 ** 20 };
  for (const [i, all] of values.slice(0, MAX_SIGNATURES).entries()) {
    const id = String(i + 1);
    const one = new One(source, all);
    const verdict = await one.judge();
    const then =
      verdict[0] === "added"
        ? await versionOf(file, one.covered!, all[0]!, password, meter)
        : { pdf: source, found: all };
    signatures.push(await one.report(id, verdict, then));
    // Each one compares the whole file: let the page answer in between.
    await giveTurn();
  }
  // In the order they were saved into the file, the ones with no
  // clear place last.
  signatures.sort((a, b) => (a.covered ?? Infinity) - (b.covered ?? Infinity));
  return {
    kind: "checked",
    check: {
      signatures: signatures.map((s, i) => ({ ...s, id: String(i + 1) })),
      more: values.length > MAX_SIGNATURES,
      unread,
      emptyFields: empty,
      prepared,
      readerRights: rights > 0,
    },
  };
}

/** Where the bytes that start a PDF stand for the second time. */
function secondStart(bytes: Uint8Array): number {
  let seen = 0;
  for (let i = bytes.indexOf(0x25); i >= 0; i = bytes.indexOf(0x25, i + 1))
    if (textOf(bytes, i, i + 5) === "%PDF-" && (seen += 1) === 2) return i;
  return Infinity;
}

/**
 * What reading all signed versions of one file may still cost, in the units of
 * {@link RawPdf.cost}: about two seconds, whatever number of them there is.
 */
interface Meter {
  left: number;
}

/** A reading of the file, and what shows one signature in it. */
interface Version {
  readonly pdf: RawPdf;
  readonly found: readonly Found[];
}

/**
 * The first `covered` bytes read as a file of their own: what stands there
 * beside the signature, a later save cannot have written. Null when that
 * takes too long or does not show this signature. No verdict asks for it.
 */
async function versionOf(
  file: Source,
  covered: number,
  held: Found,
  password: string,
  meter: Meter,
): Promise<Version | null> {
  if (meter.left < 0) return null;
  let pdf: RawPdf | null = null;
  try {
    pdf = await RawPdf.lenient(file, covered);
    const lock = await pdf.unlock(password);
    if (lock === "wrong-password" || lock === "unsupported") return null;
    const { found, steps } = await findSignatures(pdf);
    meter.left -= 64 * steps;
    const key = found.find((f) => f.at === held.at)?.key;
    return pdf.exhausted || key === undefined
      ? null
      : { pdf, found: found.filter((f) => f.key === key) };
  } catch {
    return null;
  } finally {
    // One that did not read took its time too.
    if (pdf) meter.left -= pdf.cost;
  }
}

/** Signature fields that hold a value, then signatures no field shows. */
async function findSignatures(pdf: RawPdf) {
  const found: Found[] = [];
  let empty = 0;
  let prepared = 0;
  let steps = 0;
  let unread = false;
  const pace = new Pace(20_000);
  const step = async () => {
    steps += 1;
    if (steps > MAX_STEPS) throw new LimitError();
    if (pace.due()) await pace.rest();
  };
  /**
   * The object listed here, when it does not read. A reference to a number
   * that is used again with another generation names nothing: that is null.
   */
  const lost = async (v: PdfValue | undefined): Promise<number | null> => {
    if (v?.t !== "ref" || (await pdf.resolve(v)) !== undefined) return null;
    const last = await pdf.holder(v);
    const slot = pdf.slots.get(last.num);
    const gen = slot?.kind === 1 ? slot.gen : 0;
    return slot && gen === last.gen ? last.num : null;
  };
  /**
   * The same, when what is written there has the name every signature box has.
   * `unknown` is the answer when it cannot be looked at, or not to its end.
   */
  const looksSigned = async (v: PdfValue | undefined, unknown = true) => {
    const num = await lost(v);
    return num !== null && ((await pdf.mentions(num, SIG)) ?? unknown);
  };
  const seen = new Set<number>();
  const used = new Set<number>();
  /** Objects a signature was found in; no other field or box is kept. */
  const kept = new Set<number>();
  const forget = (v: PdfValue) => {
    if (v.t === "ref" && !kept.has(v.num) && !used.has(v.num))
      pdf.forget(v.num);
  };
  /** Where the signatures found so far, and the marks, stand in the file. */
  const spans: [number, number][] = [];
  /** The ranges they name. */
  const ranges = new Set<string | null>();
  const root = dictOf(await pdf.resolve(pdf.trailer.map.get("Root")));
  const form = dictOf(await pdf.resolve(root?.map.get("AcroForm")));
  const fields = await pdf.resolve(form?.map.get("Fields"));
  if (
    (await looksSigned(root?.map.get("AcroForm"))) ||
    (await looksSigned(form?.map.get("Fields")))
  )
    unread = true;

  interface Step {
    readonly value: PdfValue;
    readonly names: string[];
    readonly type: string | null;
    /** The signature value, and the field that has it: a parent, at times. */
    readonly held: { value: PdfValue; by: PdfValue } | undefined;
  }
  const take = async (list: Pick<Step, "value" | "held">[]) => {
    const todo: Step[] = list
      .map((item) => ({ ...item, names: [], type: null }))
      .reverse();
    let last: PdfValue | null = null;
    while (todo.length > 0) {
      const now = todo.pop()!;
      await step();
      if (last) forget(last);
      last = now.value;
      if (now.value.t === "ref") {
        if (seen.has(now.value.num)) continue;
        // One that names nothing, and not the object that has its number.
        if (
          (await pdf.resolve(now.value)) === undefined &&
          (await lost(now.value)) === null
        )
          continue;
        seen.add(now.value.num);
      }
      if (seen.size > MAX_FIELDS || found.length >= MAX_FOUND) {
        unread = true;
        return;
      }
      const field = dictOf(await pdf.resolve(now.value));
      if (!field) {
        if (
          now.type === "Sig"
            ? (await lost(now.value)) !== null
            : await looksSigned(now.value)
        )
          unread = true;
        continue;
      }
      const title = await pdf.resolve(field.map.get("T"));
      const names =
        title?.t === "str"
          ? [...now.names, pdfText(await pdf.plain(title))]
          : now.names;
      const type = nameOf(await pdf.resolve(field.map.get("FT"))) ?? now.type;
      const own = field.map.get("V");
      const held = own ? { value: own, by: now.value } : now.held;
      const kids = await pdf.resolve(field.map.get("Kids"));
      if (
        (await looksSigned(field.map.get("FT"))) ||
        (await looksSigned(field.map.get("Kids")))
      )
        unread = true;
      const named: PdfValue[] = [];
      /** Nothing below it is a part of this signature box. */
      let whole = type === "Sig" && own !== undefined;
      if (kids?.t === "arr" && names.length < MAX_NAMES)
        for (const kid of kids.items) {
          await step();
          const below = dictOf(await pdf.resolve(kid))?.map;
          if (below?.has("T")) {
            named.push(kid);
            const kind = nameOf(await pdf.resolve(below.get("FT")));
            if (kind === null || kind === "Sig") whole = false;
          } else if (
            type === "Sig" ? (await lost(kid)) !== null : await looksSigned(kid)
          )
            unread = true;
          else forget(kid);
        }
      // Deeper than any real form: what is below is not read.
      else if (kids?.t === "arr" && kids.items.length > 0) unread = true;
      if (named.length > 0) {
        for (const value of named.reverse())
          todo.push({ value, names, type, held });
        if (!whole) continue;
      }
      if (type !== "Sig") continue;
      const value = await pdf.resolve(held?.value);
      const label = plainText(names.join(".")) || null;
      // A value that is named but not there is a signature we cannot read,
      // never an empty box.
      if (!held || value?.t === "null") {
        empty += 1;
        continue;
      }
      const holder = held.value.t === "ref" ? held.value : held.by;
      const holds = holder.t === "ref" ? await pdf.holder(holder) : null;
      const object = holds && (await pdf.get(holds.num));
      if (holds && held.value.t === "ref") used.add(holds.num);
      if (holds) kept.add(holds.num);
      if (object) spans.push([object.at, object.after]);
      const dict = value?.t === "dict" ? value : null;
      ranges.add(rangeText(dict));
      if (dict && onlyRoom(dict)) {
        prepared += 1;
        continue;
      }
      found.push({
        // Each object is read once, so one dictionary is one key, by
        // whatever road a box names it.
        key: dict ?? `field ${found.length}`,
        dict,
        at: object?.at ?? -1,
        to: object?.after ?? -1,
        field: label,
        loose: false,
      });
    }
  };
  if (fields?.t === "arr")
    await take(fields.items.map((value) => ({ value, held: undefined })));

  // Signature boxes a damaged form does not list, still on a page.
  const boxes: Pick<Step, "value" | "held">[] = [];
  const pages: PdfValue[] = root?.map.get("Pages")
    ? [root.map.get("Pages")!]
    : [];
  const walked = new Set<number>();
  let last: number | null = null;
  while (pages.length > 0) {
    if (walked.size >= MAX_FIELDS) {
      unread = true;
      break;
    }
    const node = pages.pop()!;
    await step();
    // A page is asked once: a long document would be kept whole otherwise.
    if (last !== null && !used.has(last)) pdf.forget(last);
    last = null;
    // Some programs also take one that stands in the list itself.
    if (node.t === "ref") {
      if (walked.has(node.num)) continue;
      walked.add(node.num);
      last = node.num;
    } else if (node.t !== "dict") continue;
    const page = dictOf(await pdf.resolve(node));
    if (!page && (await looksSigned(node, false))) unread = true;
    const kids = await pdf.resolve(page?.map.get("Kids"));
    if (kids?.t === "arr")
      for (const kid of [...kids.items].reverse()) {
        await step();
        pages.push(kid);
      }
    const annots = await pdf.resolve(page?.map.get("Annots"));
    if (annots?.t !== "arr") continue;
    for (const item of annots.items) {
      await step();
      if (item.t === "ref" && seen.has(item.num)) continue;
      const box = dictOf(await pdf.resolve(item));
      if (!box && (await looksSigned(item, false))) unread = true;
      // The kind of a box, and its value, can stand in the fields above it.
      let from = item;
      let field = box;
      let sig: PdfValue | null = null;
      let held: Step["held"];
      for (let up = 0; field && up < MAX_NAMES; up += 1) {
        const type = field.map.get("FT");
        if (type && !sig) {
          if (nameOf(await pdf.resolve(type)) !== "Sig") break;
          sig = from;
        }
        const value = field.map.get("V");
        if (value) held ??= { value, by: from };
        if (sig && held) break;
        const parent = field.map.get("Parent");
        if (!parent || (parent.t === "ref" && seen.has(parent.num))) break;
        await step();
        from = parent;
        field = dictOf(await pdf.resolve(parent));
        if (!field && (await looksSigned(parent, false))) unread = true;
      }
      if (sig) boxes.push({ value: sig, held });
      else forget(item);
    }
  }
  if (boxes.length > 0) await take(boxes);

  // The mark that lets Reader save a form has no field, by design.
  let rights = 0;
  const perms = dictOf(await pdf.resolve(root?.map.get("Perms")));
  for (const key of ["UR3", "UR"]) {
    const mark = perms?.map.get(key);
    if (!mark) continue;
    if (mark.t === "ref" && used.has(mark.num)) continue;
    const dict = dictOf(await pdf.resolve(mark));
    const list = await pdf.resolve(dict?.map.get("Reference"));
    const how = dictOf(
      await pdf.resolve(list?.t === "arr" ? list.items[0] : list),
    );
    if (nameOf(how?.map.get("TransformMethod")) !== key) continue;
    if (mark.t === "ref") {
      const last = await pdf.holder(mark);
      const object = await pdf.get(last.num);
      used.add(last.num);
      if (object) spans.push([object.at, object.after]);
    }
    rights += 1;
    ranges.add(rangeText(dict));
  }

  // Signature dictionaries no field shows: an unlisted or removed one.
  const { range, headers } = pdf.source.marks;
  const inside = (hit: number) =>
    spans.some(([at, to]) => at <= hit && hit < to);
  /** The places of "/ByteRange", with the numbers after it when it has them. */
  const hits: { at: number; ints: string | null }[] = [];
  const kinds = { shaped: 0, bare: 0 };
  for (let i = 0; i < range.length && range.at(i) < pdf.bytes.length; i += 1) {
    if (pace.due()) await pace.rest();
    const at = range.at(i);
    const ints = rangeAt(pdf.bytes, at);
    const kind = ints === null ? "bare" : "shaped";
    if (kinds[kind] === MAX_HITS) {
      unread = true;
      continue;
    }
    kinds[kind] += 1;
    // Nobody signed that one.
    if (!pdf.source.isCode(at)) hits.push({ at, ints });
  }
  if (hits.length === 0)
    return { found, empty, prepared, rights, steps, unread };

  /** The values found so far, by what they are; made when first asked for. */
  let known: Map<string, number> | null = null;
  /** One that no box shows; a copy of a value already found is no second one. */
  const loose = async (dict: PdfDict, at: number, to: number) => {
    spans.push([at, to]);
    ranges.add(rangeText(dict));
    if (!known) {
      known = new Map();
      for (const [i, f] of found.entries()) {
        const key = await valueKey(f.dict);
        if (key !== null && !known.has(key)) known.set(key, i);
      }
    }
    const item: Found = {
      key: dict,
      dict,
      at,
      to,
      field: null,
      loose: true,
    };
    const key = await valueKey(dict);
    const copy = key === null ? undefined : known.get(key);
    if (copy === undefined) {
      if (key !== null) known.set(key, found.length);
      found.push(item);
    } else if (
      signedRange(pdf.bytes, item) &&
      !signedRange(pdf.bytes, found[copy]!)
    )
      found[copy] = item;
  };
  const owners = await pdf.slots.owners(
    hits.map((hit) => hit.at),
    pace,
  );
  const unlisted: typeof hits = [];
  for (const [i, hit] of hits.entries()) {
    await step();
    if (inside(hit.at)) continue;
    const owner = owners[i];
    if (owner && !used.has(owner.num)) {
      const object = await pdf.get(owner.num);
      const dict = object && signatureDict(object.value);
      if (dict) {
        used.add(owner.num);
        await loose(dict, object.at, object.after);
        if (inside(hit.at)) continue;
      }
    }
    unlisted.push(hit);
  }
  // And ones the file's tables have dropped, when a later save took them out.
  // Such a text can also stand in a PDF attached to this one, so it is listed
  // only where the numbers in it fit the place it has in this file.
  const tried = new Set<number>();
  const places = new Set(unlisted.map((hit) => hit.at));
  const names = new Map<number, ReadonlySet<number> | null>();
  for (const hit of unlisted) {
    await step();
    const i = headers.at.below(hit.at) - 1;
    if (inside(hit.at)) continue;
    if (i < 0) {
      if (hit.ints !== null) unread = true;
      continue;
    }
    const offset = headers.at.at(i);
    const [num, gen] = [headers.num.at(i), headers.gen.at(i)];
    if (!tried.has(offset)) {
      tried.add(offset);
      const object = pdf.unlisted({ num, gen, offset });
      const dict = object && signatureDict(object.value);
      const place = object && { dict, at: object.at, to: object.after };
      if (dict && signedRange(pdf.bytes, place!)) {
        await loose(dict, object.at, object.after);
        continue;
      }
    }
    // One that nothing listed has. A sentence on a page or in a string is no
    // part of a dictionary, and says nothing.
    if (hit.ints !== null && ranges.has(hit.ints)) continue;
    // Past the end of that object, it is in one whose start is not known.
    const body = headers.body.at(i);
    if (pdf.source.marks.endobj.next(body) < hit.at) unread = true;
    if (!names.has(i)) names.set(i, pdf.namesIn(body, places));
    // What does not read could be anything.
    if (names.get(i)?.has(hit.at) ?? true) unread = true;
  }
  return { found, empty, prepared, rights, steps, unread };
}

/** The numbers after a "/ByteRange", when they are pairs of them. */
function rangeAt(bytes: Uint8Array, at: number): string | null {
  // The name is at most three times as long, spelled with "#".
  const text = textOf(bytes, at, at + 250);
  const list = /^\/[^\s[\]()<>/%]+\s*\[\s*(\d+(?:\s+\d+)*)\s*\]/.exec(
    text,
  )?.[1];
  const ints = list?.split(/\s+/) ?? [];
  return ints.length >= 4 && ints.length % 2 === 0
    ? ints.map(Number).join(" ")
    : null;
}

/** The name /Sig, its letters written as they are or by their numbers. */
const SIG = /\/(?:S|#53)(?:i|#69)(?:g|#67)(?![^\s()<>[\]{}/%])/;

/** A signature dictionary that is made, and has no signature in it yet. */
function onlyRoom(dict: PdfDict): boolean {
  if (dict.repeated.size > 0) return false;
  const stored = dict.map.get("Contents");
  if (stored) return stored.t === "str" && stored.bytes.every((b) => b === 0);
  return !dict.map.has("ByteRange");
}

const signatureDict = (value: PdfValue): PdfDict | null =>
  value.t === "dict" && value.map.has("ByteRange") && value.map.has("Contents")
    ? value
    : null;

/** The numbers of a /ByteRange as one text, or null. */
const rangeText = (dict: PdfDict | null): string | null => {
  const list = dict?.map.get("ByteRange");
  return list?.t === "arr" ? list.items.map(intOf).join(" ") : null;
};

/**
 * The same text for the same signature value over the same bytes, written in
 * two places; null when there is nothing to compare. A digest of the value,
 * so that many long ones are not held against each other.
 */
async function valueKey(dict: PdfDict | null): Promise<string | null> {
  const stored = dict?.map.get("Contents");
  const range = rangeText(dict);
  if (range === null || stored?.t !== "str") return null;
  const digest = await digestOf("SHA-256", stored.bytes);
  return digest instanceof Uint8Array ? `${range}|${digest.join(" ")}` : null;
}

/** A PDF text string: UTF-16, UTF-8 or the Latin default. */
export function pdfText(b: Uint8Array): string {
  const utf16 =
    b[0] === 0xfe && b[1] === 0xff
      ? "utf-16be"
      : b[0] === 0xff && b[1] === 0xfe
        ? "utf-16le"
        : null;
  if (utf16) return plainText(new TextDecoder(utf16).decode(b));
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf)
    return plainText(new TextDecoder("utf-8").decode(b));
  return plainText(new TextDecoder("latin1").decode(b));
}

/** `D:20261223101500+06'00'`; `zone` is false when it names none. */
export function pdfDate(text: string): { at: number; zone: boolean } | null {
  const m =
    /^(?:D:)?(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?(Z|[+-]\d\d)?'?(\d\d)?'?/.exec(
      text,
    );
  if (!m) return null;
  const zone = !m[7] || m[7] === "Z" ? "Z" : `${m[7]}${m[8] ?? "00"}`;
  const at = clock(
    Number(m[1]),
    m[2]!,
    m[3]!,
    m[4]!,
    m[5]!,
    m[6] ?? "00",
    zone,
  );
  return at === null ? null : { at, zone: m[7] !== undefined };
}

const FORMATS = new Set([
  "adbe.pkcs7.detached",
  "ETSI.CAdES.detached",
  "adbe.pkcs7.sha1",
  "adbe.x509.rsa_sha1",
  "ETSI.RFC3161",
]);

type Range = readonly [number, number, number, number];

/**
 * The /ByteRange, when it is exactly: from byte 0 to this dictionary's own
 * /Contents string, and from just after it to a point inside the file. The
 * string is where it really is, so a range that leaves out anything more, or
 * another signature's string, is refused.
 */
function signedRange(
  bytes: Uint8Array,
  { dict, at, to: past }: Pick<Found, "dict" | "at" | "to">,
): Range | null {
  const list = dict?.map.get("ByteRange");
  const stored = dict?.map.get("Contents");
  if (list?.t !== "arr" || list.items.length !== 4 || at < 0) return null;
  if (stored?.t !== "str" || !stored.hex) return null;
  const { from, to } = stored;
  const n = list.items.map((v) => intOf(v) ?? -1) as unknown as Range;
  if (n.some((v) => v < 0 || v > bytes.length)) return null;
  const [start, first, second, length] = n;
  const end = second + length;
  if (start !== 0 || end > bytes.length) return null;
  // The brackets may be inside the signed part or outside it.
  if (first !== from && first !== from + 1) return null;
  if (second !== to && second !== to - 1) return null;
  // The dictionary, with its reason, place and time, is all in front of the
  // end, and the string is its own.
  if (past > end || from < at || to > past) return null;
  for (let i = from + 1; i < to - 1; i += 1) {
    const c = bytes[i]!;
    const digit =
      (c >= 0x30 && c <= 0x39) ||
      (c >= 0x41 && c <= 0x46) ||
      (c >= 0x61 && c <= 0x66);
    if (!digit) return null;
  }
  return n;
}

/** Text beside the signature in `dict`, as the version `pdf` has it. */
async function typed(
  { pdf, dict }: { pdf: RawPdf; dict: PdfDict | null },
  key: string,
): Promise<string | null> {
  const v = await pdf.resolve(dict?.map.get(key));
  return v?.t === "str" ? pdfText(await pdf.plain(v)) || null : null;
}

/** What the signer allowed others to do later (/DocMDP). */
async function allowed(
  pdf: RawPdf,
  dict: PdfDict | null,
): Promise<Allowed | undefined> {
  const list = await pdf.resolve(dict?.map.get("Reference"));
  for (const item of list?.t === "arr" ? list.items.slice(0, 8) : []) {
    const how = dictOf(await pdf.resolve(item));
    if (nameOf(await pdf.resolve(how?.map.get("TransformMethod"))) !== "DocMDP")
      continue;
    const rules = dictOf(await pdf.resolve(how!.map.get("TransformParams")));
    if (!rules) return undefined;
    const p = rules.map.get("P");
    const level = p ? intOf(await pdf.resolve(p)) : 2;
    return ([, "nothing", "fill", "comment"] as const)[level ?? 0];
  }
  return undefined;
}

class One {
  private signer: SignerDetails | null = null;
  private claimedAt: number | null = null;
  private claimedZone = true;
  private timestamp: SignatureReport["timestamp"] = null;
  private extra = false;
  covered: number | null = null;
  private from: number | null = null;
  private readonly item: Found;

  constructor(
    private readonly pdf: RawPdf,
    /** Every box that shows it, or the one place it stands in. */
    all: readonly Found[],
  ) {
    this.item = all[0]!;
  }

  /**
   * The verdict, and what stands beside the signature in `then`. Without that
   * version the page gives none of it: a later save could have written it.
   */
  async report(
    id: string,
    [outcome, reason]: readonly [Outcome, Reason],
    then: Version | null,
  ): Promise<SignatureReport> {
    const item = then?.found[0];
    const text = async (key: string) =>
      then && item ? typed({ pdf: then.pdf, dict: item.dict }, key) : null;
    const may =
      then && outcome === "added" && (await allowed(then.pdf, item!.dict));
    // The time in the signature itself, when it has one, comes first.
    const date = this.format() === "ETSI.RFC3161" ? null : await text("M");
    if (this.claimedAt === null && date) {
      const read = pdfDate(date);
      this.claimedAt = read?.at ?? null;
      this.claimedZone = read?.zone ?? true;
    }
    const { notBefore, notAfter } = this.signer ?? {};
    const at = this.claimedAt;
    return {
      id,
      field: item?.field ?? null,
      kind: this.format() === "ETSI.RFC3161" ? "timestamp" : "signature",
      outcome,
      reason: may ? { code: "added", allowed: may } : reason,
      signer: this.signer,
      claimedAt: at,
      claimedZone: this.claimedZone,
      outsideDates:
        at !== null &&
        this.claimedZone &&
        ((typeof notBefore === "number" && at < notBefore) ||
          (typeof notAfter === "number" && at > notAfter)),
      timestamp: this.timestamp,
      why: await text("Reason"),
      place: await text("Location"),
      covered: this.covered,
      from: this.from,
      boxes: then && then.found.filter((f) => !f.loose).length,
      extra: this.extra,
    };
  }

  private format = () => nameOf(this.item.dict?.map.get("SubFilter"));

  private unchecked = (reason: Reason): [Outcome, Reason] => [
    "unchecked",
    reason,
  ];

  async judge(): Promise<[Outcome, Reason]> {
    const { item } = this;
    const { dict } = item;
    if (!dict) return this.unchecked({ code: "damaged" });
    // The blob is read first: whatever the outcome, the page can then show
    // whose name is in it.
    const format = this.format();
    const stored = dict.map.get("Contents");
    let blob: Blob | null = null;
    let unread: Reason = { code: "damaged" };
    if (stored?.t === "str" && format && FORMATS.has(format))
      blob = await this.open(format, stored.bytes).catch((err: unknown) => {
        if (err instanceof SeveralSigners) unread = { code: "several-signers" };
        return null;
      });

    if (dict.repeated.size > 0) return this.unchecked({ code: "repeated" });
    if (stored?.t !== "str") return this.unchecked({ code: "damaged" });
    const range = signedRange(this.pdf.bytes, item);
    if (!range) return this.misplaced(dict, stored, blob);
    const end = range[2] + range[3];
    this.covered = end;
    this.from = range[1];
    if (!format || !FORMATS.has(format))
      return this.unchecked({ code: "format", name: plainText(format ?? "") });
    if (!blob) return this.unchecked(unread);
    const answer = await blob.check(range).catch((): CryptoAnswer => ({
      state: "unknown",
      why: { code: "damaged" },
    }));
    if (answer.state === "mismatch") return ["changed", { code: answer.why }];
    if (answer.state === "unknown") return this.unchecked(answer.why);
    this.signer = this.signer && { ...this.signer, bound: !!answer.bound };
    // Zeros fill the space a signer reserved.
    this.extra = stored.bytes.subarray(blob.to).some((b) => b !== 0);
    return end < this.pdf.bytes.length
      ? ["added", { code: "added" }]
      : ["intact", { code: "covers-file" }];
  }

  /**
   * Why {@link signedRange} refused. Some ways to get here have a sentence
   * of their own. A program that saves a signed PDF again as a new file moves
   * the signature and leaves the numbers: the gap they name is still as wide
   * as the signature, somewhere else. A server that sends a blank line first
   * moves it by that much. And a file that lost its end has the signature in
   * its place and fewer bytes than it says were signed.
   */
  private async misplaced(
    dict: PdfDict,
    stored: PdfString,
    blob: Blob | null,
  ): Promise<[Outcome, Reason]> {
    const list = dict.map.get("ByteRange");
    const n = list?.t === "arr" ? list.items.map((v) => intOf(v) ?? -1) : [];
    const odd = this.unchecked({ code: "range" });
    if (n.length !== 4) return odd;
    const range = n as unknown as Range;
    const [start, first, second, length] = range;
    if (start !== 0 || first < 1 || length < 1) return odd;
    const from = this.item.at < 0 ? -1 : stored.from;
    const digits = stored.bytes.length * 2;
    const gap = second - first;
    if (gap !== digits && gap !== digits + 1 && gap !== digits + 2) return odd;
    const { bytes } = this.pdf;
    if (first === from || first === from + 1)
      return second + length > bytes.length
        ? this.unchecked({ code: "cut-short" })
        : odd;
    const lead = textOf(bytes, 0, 1024).indexOf("%PDF-");
    const moved =
      lead > 0 && (first === from - lead || first === from - lead + 1);
    const rewritten: Reason = { code: moved ? "moved" : "rewritten" };
    if (second + length > bytes.length) return ["changed", rewritten];
    // The bytes the signature names are in the file. They are hashed, so
    // that "it no longer fits" is a finding and not a guess.
    const answer = await blob?.check(range).catch((): CryptoAnswer => ({
      state: "unknown",
      why: { code: "damaged" },
    }));
    if (answer?.state === "mismatch") return ["changed", rewritten];
    return answer?.state === "match" ||
      (answer?.state === "unknown" && answer.why.code === "weak")
      ? odd
      : this.unchecked(rewritten);
  }

  private signed(range: Range): Uint8Array {
    const { bytes } = this.pdf;
    const out = new Uint8Array(range[1] + range[3]);
    out.set(bytes.subarray(0, range[1]));
    out.set(bytes.subarray(range[2], range[2] + range[3]), range[1]);
    return out;
  }

  private async open(format: string, stored: Uint8Array): Promise<Blob> {
    if (format === "adbe.x509.rsa_sha1") return this.openX509(stored);
    if (format === "ETSI.RFC3161") {
      const cms = parseSignedData(stored);
      this.signer = describe(cms.signer.certificate);
      // Read against nothing first, for its time; checked below.
      const token = await readTimestamp(stored, new Uint8Array(0));
      this.claimedAt = null;
      this.timestamp = {
        at: token.at,
        service: this.signer?.name ?? null,
        state: "unknown",
        ...serviceFacts(cms.signer.certificate, token.at),
      };
      return {
        to: cms.to,
        check: async (range) => {
          const { answer } = await readTimestamp(stored, this.signed(range));
          this.timestamp = { ...this.timestamp!, state: answer.state };
          return answer;
        },
      };
    }
    const cms = parseSignedData(stored);
    const { signer } = cms;
    this.signer = describe(signer.certificate);
    const claimed = time(signer.signed.get(OID.signingTime)?.[0]);
    if (claimed !== null) {
      this.claimedAt = claimed;
      this.claimedZone = true;
    }
    const token = signer.unsigned.get(OID.timestampToken)?.[0];
    if (token)
      try {
        const read = await readTimestamp(
          token.bytes.subarray(token.from, token.to),
          signer.signature,
        );
        this.timestamp = {
          at: read.at,
          service: describe(read.service)?.name ?? null,
          state: read.answer.state,
          ...serviceFacts(read.service, read.at),
        };
      } catch {
        // A timestamp that does not read is not shown.
      }
    return {
      to: cms.to,
      check: async (range) => {
        if (cms.contentType !== OID.data)
          return { state: "unknown", why: { code: "damaged" } };
        if (format === "adbe.pkcs7.sha1") {
          // The signed content is the file's SHA-1, carried inside.
          const own = await digestOf("SHA-1", this.signed(range));
          if (!(own instanceof Uint8Array))
            return { state: "unknown", why: own };
          if (!cms.content || cms.content.length !== 20)
            return { state: "unknown", why: { code: "damaged" } };
          const answer = await verifySigner(cms, cms.content);
          if (!sameBytes(own, cms.content))
            return {
              state: "mismatch",
              why: answer.state === "match" ? "content" : "signature",
            };
          return answer.state === "match"
            ? { state: "unknown", why: { code: "weak", name: "SHA-1" } }
            : answer;
        }
        // Content carried inside a detached signature would be what was
        // signed, in place of the file.
        if (cms.content) return { state: "unknown", why: { code: "damaged" } };
        return verifySigner(cms, this.signed(range));
      },
    };
  }

  /** `adbe.x509.rsa_sha1`: a bare RSA signature, its certificate beside it. */
  private async openX509(stored: Uint8Array): Promise<Blob> {
    const cert = await this.pdf.resolve(this.item.dict!.map.get("Cert"));
    const first = await this.pdf.resolve(
      cert?.t === "arr" ? cert.items[0] : cert,
    );
    if (first?.t !== "str") throw new DerError("no certificate");
    const certificate = parseCertificate(readDer(await this.pdf.plain(first)));
    this.signer = describe(certificate);
    const outer = readDer(stored);
    const signature = octets(expect(outer, 0x04));
    return {
      to: outer.to,
      check: (range) =>
        verifyWithKey(
          certificate.spki,
          "1.2.840.113549.1.1.5",
          undefined,
          "SHA-1",
          this.signed(range),
          signature,
        ),
    };
  }
}

interface Blob {
  /** Offset past the signature in the stored string. */
  readonly to: number;
  check(range: Range): Promise<CryptoAnswer>;
}

const serviceFacts = (service: Certificate | null, at: number) => ({
  outsideDates:
    (service?.notBefore != null && at < service.notBefore) ||
    (service?.notAfter != null && at > service.notAfter),
  otherUse: service !== null && !service.timestamping,
});

function describe(certificate: Certificate | null): SignerDetails | null {
  if (!certificate) return null;
  const subject = readName(certificate.subject);
  const issuer = readName(certificate.issuer);
  return {
    ...subject,
    issuer: issuer.name,
    notBefore: certificate.notBefore,
    notAfter: certificate.notAfter,
    selfIssued: sameBytes(certificate.subject, certificate.issuer),
    bound: false,
  };
}
