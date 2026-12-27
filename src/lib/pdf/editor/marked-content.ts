import type { PDFDict, PDFDocument, PDFObject, PDFRef } from "pdf-lib";
import type { PdfLibModule } from "../pdf-lib";
import { nameOf } from "../pdf-names";
import {
  hexString,
  isName,
  isNum,
  isStr,
  num,
  parseContent,
  type ContentOp,
  type PdfDictValue,
  type PdfValue,
} from "./content-stream";
import { pageContent } from "./page-content";
import { streamBytes } from "./pdf-fonts";

/**
 * The text a PDF keeps ABOUT its text. A program that tags a page, or that
 * draws a letter from several shapes, writes beside the letters what they say:
 * /ActualText (the text itself), /Alt (a description) and /E (an abbreviation
 * in full), in the property list of the marked content they are in or in an
 * element of the structure tree. When letters are taken out of a page, those
 * strings about them go too. The ones about other letters stay.
 */
const SAYS = ["ActualText", "Alt", "E"];

/** The marked content on one page that lost letters or a picture. */
export interface TouchedContent {
  page: PDFRef;
  mcids: Set<number>;
  /** By the form it was in, which is now `copy`. */
  forms: { form: PDFRef; copy: PDFRef; mcids: Set<number> }[];
}

/** The operators that open the marked content each of `at` is in. */
export function openedAround(
  ops: readonly ContentOp[],
  at: ReadonlySet<number>,
): Set<number> {
  const out = new Set<number>();
  const open: number[] = [];
  ops.forEach(({ op }, i) => {
    if (op === "BDC" || op === "BMC") open.push(i);
    else if (op === "EMC") open.pop();
    else if (at.has(i)) for (const o of open) out.add(o);
  });
  return out;
}

const isDict = (v: PdfValue | undefined): v is PdfDictValue =>
  !!v && typeof v === "object" && !Array.isArray(v) && v.t === "dict";

const nameText = (name: string) =>
  `/${name.replace(
    /[^!"$&'*-.0-;=?-Z\\^-z|~]/g,
    (c) => `#${c.charCodeAt(0).toString(16).padStart(2, "0")}`,
  )}`;

function written(v: PdfValue): string {
  if (isNum(v)) return num(v);
  if (isName(v)) return nameText(v.v);
  if (isStr(v)) return hexString(v.bytes);
  if (Array.isArray(v)) return `[${v.map(written).join(" ")}]`;
  if (isDict(v))
    return `<<${[...v.v].map(([k, x]) => `${nameText(k)} ${written(x)}`).join(" ")}>>`;
  return String(v);
}

/**
 * What to write in place of each BDC in `opened` so that it says nothing about
 * its text any more, by operator. The content's number on the page (/MCID),
 * when it has one, is added to `mcids`. A property list the page names is
 * copied without those strings under a new name, in `own()`: the stream's own
 * copy of its resources.
 */
export function silenced(
  lib: PdfLibModule,
  doc: PDFDocument,
  stream: { ops: readonly ContentOp[]; resources: PDFDict | undefined },
  opened: ReadonlySet<number>,
  mcids: Set<number>,
  own: () => PDFDict,
): Map<number, string> {
  const { PDFDict, PDFName, PDFNumber } = lib;
  const ctx = doc.context;
  const PROPERTIES = PDFName.of("Properties");
  const named = ctx.lookup(stream.resources?.get(PROPERTIES));
  const out = new Map<number, string>();
  const renamed = new Map<string, string>();
  for (const i of opened) {
    const [tag, list] = stream.ops[i]!.args.slice(-2);
    if (!isName(tag)) continue;
    if (isDict(list)) {
      const id = list.v.get("MCID");
      if (isNum(id)) mcids.add(id);
      if (!SAYS.some((key) => list.v.has(key))) continue;
      const kept = new Map([...list.v].filter(([key]) => !SAYS.includes(key)));
      out.set(i, `${written(tag)} ${written({ t: "dict", v: kept })} BDC`);
    } else if (isName(list) && named instanceof PDFDict) {
      const props = ctx.lookup(named.get(nameOf(lib, list.v)));
      if (!(props instanceof PDFDict)) continue;
      const id = ctx.lookup(props.get(PDFName.of("MCID")));
      if (id instanceof PDFNumber) mcids.add(id.asNumber());
      if (!SAYS.some((key) => props.has(PDFName.of(key)))) continue;
      let name = renamed.get(list.v);
      if (!name) {
        const copy = props.clone(ctx) as PDFDict;
        for (const key of SAYS) copy.delete(PDFName.of(key));
        const lists = ctx.lookup(own().get(PROPERTIES), PDFDict);
        for (let n = 1; ; n++)
          if (!lists.has(PDFName.of((name = `Silent${n}`)))) break;
        lists.set(PDFName.of(name), ctx.register(copy));
        renamed.set(list.v, name);
      }
      out.set(i, `${written(tag)} /${name} BDC`);
    }
  }
  if (renamed.size > 0) {
    // The old list goes, unless other content of this stream has it too.
    const lists = ctx.lookup(own().get(PROPERTIES), PDFDict);
    const used = new Set(
      stream.ops.flatMap(({ op, args }, i) => {
        const list = args[args.length - 1];
        return (op === "BDC" || op === "DP") && !out.has(i) && isName(list)
          ? [list.v]
          : [];
      }),
    );
    for (const name of renamed.keys())
      if (!used.has(name)) lists.delete(nameOf(lib, name));
  }
  return out;
}

/**
 * The structure tree, after letters went: an element that any of the touched
 * content belongs to says nothing about its text any more, and a pointer to
 * content in a form that was rewritten points at the new form, so that the old
 * one is not kept in the file by it.
 */
export function silenceStructure(
  lib: PdfLibModule,
  doc: PDFDocument,
  touched: readonly TouchedContent[],
): void {
  const { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef } = lib;
  if (!touched.some((t) => t.mcids.size > 0 || t.forms.length > 0)) return;
  const ctx = doc.context;
  const key = (name: string) => PDFName.of(name);
  const [K, PG, STM, MCID, TYPE] = ["K", "Pg", "Stm", "MCID", "Type"].map(key);
  const pages = new Map(touched.map((t) => [t.page, t]));
  const root = ctx.lookup(doc.catalog.get(key("StructTreeRoot")));
  if (!(root instanceof PDFDict)) return;

  const inForm = (stm: PDFObject, page: PDFObject | undefined, dict: PDFDict) =>
    touched
      .filter((t) => t.page === page || !(page instanceof PDFRef))
      .flatMap((t) => t.forms)
      .filter(({ form, copy }) => {
        if (form !== stm) return false;
        dict.set(STM!, copy);
        return true;
      });

  // Every element once, with its children after it: a tree may be deep.
  interface Node {
    dict: PDFDict;
    parent: Node | null;
    page: PDFObject | undefined;
  }
  const seen = new Set<PDFObject>([root]);
  const stack: Node[] = [{ dict: root, parent: null, page: undefined }];
  const silence = (from: Node) => {
    for (let node: Node | null = from; node; node = node.parent)
      for (const name of SAYS) node.dict.delete(key(name));
  };
  while (stack.length > 0) {
    const node = stack.pop()!;
    const kids = ctx.lookup(node.dict.get(K!));
    for (const raw of kids instanceof PDFArray ? kids.asArray() : [kids]) {
      const kid = ctx.lookup(raw);
      if (kid instanceof PDFNumber) {
        if (pages.get(node.page as PDFRef)?.mcids.has(kid.asNumber()))
          silence(node);
      } else if (kid instanceof PDFDict && !seen.has(kid)) {
        seen.add(kid);
        const page = kid.get(PG!) ?? node.page;
        const type = kid.get(TYPE!);
        if (type === key("OBJR")) continue;
        const id = ctx.lookup(kid.get(MCID!));
        if (id instanceof PDFNumber) {
          const stm = kid.get(STM!);
          const hit = stm
            ? inForm(stm, page, kid).some((f) => f.mcids.has(id.asNumber()))
            : pages.get(page as PDFRef)?.mcids.has(id.asNumber());
          if (hit) silence(node);
        } else stack.push({ dict: kid, parent: node, page });
      }
    }
  }
}

/**
 * Every string that the content streams of the document say about their text:
 * those of its pages, and of every form in it.
 */
export function* saidInContent(
  lib: PdfLibModule,
  doc: PDFDocument,
): Generator<string> {
  const { PDFName, PDFRawStream, PDFHexString } = lib;
  function* strings(v: PdfValue | undefined): Generator<string> {
    if (isStr(v)) {
      let hex = "";
      for (const b of v.bytes) hex += b.toString(16).padStart(2, "0");
      yield PDFHexString.of(hex).decodeText();
    } else if (Array.isArray(v)) for (const x of v) yield* strings(x);
    else if (isDict(v)) for (const x of v.v.values()) yield* strings(x);
  }
  function* said(bytes: Uint8Array): Generator<string> {
    if (!/BDC|DP/.test(new TextDecoder("latin1").decode(bytes))) return;
    for (const { op, args } of parseContent(bytes))
      if (op === "BDC" || op === "DP") yield* strings(args[args.length - 1]);
  }
  // No reader can show what cannot be decoded.
  const decoded = (read: () => Uint8Array) => {
    try {
      return read();
    } catch {
      return new Uint8Array(0);
    }
  };
  for (const page of doc.getPages())
    yield* said(decoded(() => pageContent(lib, page).bytes));
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (!(o instanceof PDFRawStream)) continue;
    if (o.dict.get(PDFName.of("Subtype")) !== PDFName.of("Form")) continue;
    yield* said(decoded(() => streamBytes(lib, o)));
  }
}
