import type {
  PDFArray as PDFArrayT,
  PDFContext,
  PDFDict as PDFDictT,
  PDFDocument,
  PDFObject,
  PDFRef as PDFRefT,
} from "pdf-lib";
import type { PdfLibModule } from "./pdf-lib";

/**
 * The document-level structure a subset of pages still needs, rebuilt in the
 * output from its parts: bookmarks, page labels, the document's metadata and
 * language, and links that go through a NAMED destination.
 *
 * `assemblePages` builds a fresh document and treats the source catalog and
 * everything it names as foreign (a copy of the catalog carries every page's
 * field values, the embedded files and the XMP stream). So none of this came
 * across: measured at 74b8c4a, Remove Pages on a bookmarked, page-labelled
 * handbook returned no bookmarks, no page labels, no author, subject,
 * keywords or language, and its table-of-contents links — hyperref and
 * Chrome's "Save as PDF" write them through named destinations — pointed at
 * names the output no longer defined. Nothing here COPIES a source object:
 * every piece is read from the source and written fresh, so the leak rules of
 * `page-copy.ts` are untouched.
 *
 * A bookmark whose own page was dropped is written only when something below
 * it lands on a KEPT page; it then opens the first such page. Otherwise it is
 * not written, and neither is anything below it — a URL or viewer-action
 * bookmark under it included, since its title describes the dropped section.
 * So a dropped page's bookmark title ships only as the heading of bookmarks to
 * kept pages. Pinned in page-copy.test.ts ("the rest leave no title behind"),
 * which reads every string in the output file for the titles that must not
 * ship. At 325da5a a URL child alone kept such a parent alive, title and all.
 *
 * A merge keeps every page of several sources, so it takes only the part of
 * this that has one honest answer for many documents: every source's
 * bookmarks, one source after another (`carryOutlines`). Page labels,
 * title and language are one source's claim about the whole file, and are
 * not carried into a merge. Measured at d4b37dd, a merge kept no bookmarks at
 * all; pinned in page-copy.test.ts ("every file's bookmarks, in file order").
 *
 * Attached files and the XMP `/Metadata` packet are carried only when the
 * caller opts in (`AssembleOptions.keepAttachments`; audit remove-pages#5,
 * 2026-12-06): Delete, Extract, Split and Organize do, rebuilding each file
 * specification and the packet from their parts, the packet's producer,
 * creator tool, dates and title rewritten to match the output. Redaction does
 * not (it never checked what an attachment holds), nor does Split in Half.
 * Until then this said both were "deliberately NOT carried", and every page
 * tool dropped an e-invoice's XML.
 *
 * Deliberately NOT carried: custom `/Info` keys, the structure tree of a
 * tagged PDF, and document JavaScript.
 * That is a subset's trade, so a plan that removes NO page never comes here:
 * Rotate PDF, and Organize when only rotations changed, rotate the file in
 * place (`organizePages`; pinned in page-copy.test.ts "removes no page" and
 * at the Rotate PDF download in runner-flows.test.tsx).
 */

/** Source page ref -> output page ref, for the pages the output kept. */
export type PageMap = Map<PDFRefT, PDFRefT>;

const MAX_DEPTH = 64;
const MAX_NODES = 100_000;

/** Decoded text of a string or name, or `undefined` for anything else. */
function textOf(lib: PdfLibModule, value: PDFObject | undefined) {
  const { PDFString, PDFHexString, PDFName } = lib;
  if (value instanceof PDFString || value instanceof PDFHexString) {
    return value.decodeText();
  }
  if (value instanceof PDFName) return value.decodeText();
  return undefined;
}

/**
 * The source's named destinations: the catalog `/Dests` dictionary (keyed by
 * NAME, PDF 1.1) and the `/Names` `/Dests` name tree (keyed by STRING). Built
 * on first use; a destination value may be an array or a dictionary whose
 * `/D` is one.
 */
export function namedDestinations(lib: PdfLibModule, src: PDFDocument) {
  // One per source: split asks once per part, and the source never changes.
  const cached = resolvers.get(src);
  if (cached) return cached;
  const resolver = buildResolver(lib, src);
  resolvers.set(src, resolver);
  return resolver;
}

const resolvers = new WeakMap<
  PDFDocument,
  (dest: PDFObject | undefined) => PDFArrayT | undefined
>();

function buildResolver(lib: PdfLibModule, src: PDFDocument) {
  const { PDFDict, PDFArray, PDFName, PDFString, PDFHexString } = lib;
  let byName: Map<string, PDFObject> | undefined;
  let byString: Map<string, PDFObject> | undefined;
  const build = () => {
    byName = new Map();
    byString = new Map();
    const context = src.context;
    const dests = src.catalog.lookupMaybe(PDFName.of("Dests"), PDFDict);
    for (const [key, value] of dests?.entries() ?? []) {
      byName.set(key.decodeText(), value);
    }
    const names = src.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
    const root = names?.lookupMaybe(PDFName.of("Dests"), PDFDict);
    const seen = new Set<PDFObject>();
    const walk = (node: PDFObject | undefined, depth: number) => {
      const dict = node === undefined ? undefined : context.lookup(node);
      if (!(dict instanceof PDFDict) || depth > MAX_DEPTH || seen.has(dict)) {
        return;
      }
      seen.add(dict);
      const pairs = dict.lookupMaybe(PDFName.of("Names"), PDFArray);
      for (let i = 0; pairs && i + 1 < pairs.size(); i += 2) {
        const key = context.lookup(pairs.get(i));
        if (key instanceof PDFString || key instanceof PDFHexString) {
          byString!.set(key.decodeText(), pairs.get(i + 1));
        }
        if (byString!.size > MAX_NODES) return;
      }
      const kids = dict.lookupMaybe(PDFName.of("Kids"), PDFArray);
      kids?.asArray().forEach((kid) => walk(kid, depth + 1));
    };
    walk(root, 0);
  };
  /** The explicit destination array `dest` means, in the source. */
  return (dest: PDFObject | undefined): PDFArrayT | undefined => {
    const context = src.context;
    let value = dest === undefined ? undefined : context.lookup(dest);
    if (!(value instanceof PDFArray)) {
      const key = textOf(lib, value);
      if (key === undefined) return undefined;
      if (!byName) build();
      // A name is looked up in /Dests and a string in the name tree, as the
      // spec says; each falls back to the other, as viewers do.
      const [first, second] =
        value instanceof PDFName ? [byName!, byString!] : [byString!, byName!];
      value = context.lookup(first.get(key) ?? second.get(key));
    }
    if (value instanceof PDFDict) {
      value = context.lookup(value.get(PDFName.of("D")));
    }
    return value instanceof PDFArray ? value : undefined;
  };
}

export type DestinationResolver = ReturnType<typeof namedDestinations>;

/** Where an explicit source destination goes in the output. */
export type MappedDestination =
  | { kind: "kept"; array: PDFArrayT }
  | { kind: "dropped" }
  | { kind: "unknown" };

/**
 * Map explicit source destinations into the output: `kept` with the output's
 * own array (its page is the kept page's copy), `dropped` when the page it
 * names was not kept, `unknown` when it names no page of this source at all.
 * Nothing is copied: the page becomes the output's ref, and the view
 * parameters are re-made as plain numbers and names.
 */
export function destinationMapper(
  lib: PdfLibModule,
  src: PDFDocument,
  out: PDFDocument,
  pageMap: PageMap,
) {
  const { PDFRef, PDFNumber, PDFName, PDFNull } = lib;
  const pages = src.getPages().map((page) => page.ref);
  const isPage = new Set(pages);
  return (dest: PDFArrayT | undefined): MappedDestination => {
    if (!dest || dest.size() === 0) return { kind: "unknown" };
    let target = src.context.lookup(dest.get(0));
    // pdfjs, and so many viewers, also take a 0-based page NUMBER here.
    if (target instanceof PDFNumber) {
      const page = pages[target.asNumber()];
      if (!page) return { kind: "unknown" };
      target = page;
    } else target = dest.get(0);
    if (!(target instanceof PDFRef)) return { kind: "unknown" };
    const mapped = pageMap.get(target);
    if (!mapped) {
      return isPage.has(target) ? { kind: "dropped" } : { kind: "unknown" };
    }
    const view = dest
      .asArray()
      .slice(1)
      .map((value) => {
        const resolved = src.context.lookup(value);
        if (resolved instanceof PDFNumber) {
          return PDFNumber.of(resolved.asNumber());
        }
        return resolved instanceof PDFName ? resolved : PDFNull;
      });
    return { kind: "kept", array: out.context.obj([mapped, ...view]) };
  };
}

export type DestinationMapper = ReturnType<typeof destinationMapper>;

/**
 * Rewrite links on the pages copied from `src` that go through a NAMED
 * destination into explicit ones. The output has no name tree, so a named
 * link is dead in it: pointed at the kept page's copy when its page was kept,
 * and at `sentinel` when it was not, so the assembler's repair removes it.
 */
export function resolveNamedLinks(
  lib: PdfLibModule,
  out: PDFDocument,
  resolve: DestinationResolver,
  map: DestinationMapper,
  sentinel: PDFRefT,
  outPageRefs: PDFRefT[],
): void {
  const { PDFName, PDFArray, PDFDict } = lib;
  const context = out.context;
  /** The replacement for a named `dest`, or `undefined` to leave it be. */
  const rewrite = (dest: PDFObject | undefined): PDFObject | undefined => {
    const value = dest === undefined ? undefined : context.lookup(dest);
    if (value === undefined || value instanceof PDFArray) return undefined;
    if (textOf(lib, value) === undefined) return undefined;
    const mapped = map(resolve(value));
    if (mapped.kind === "kept") return mapped.array;
    if (mapped.kind === "dropped") return context.obj([sentinel]);
    return undefined;
  };
  const fixAction = (action: PDFObject | undefined, depth = 0) => {
    const dict = action === undefined ? undefined : context.lookup(action);
    if (dict instanceof PDFArray) {
      dict.asArray().forEach((a) => fixAction(a, depth + 1));
      return;
    }
    if (!(dict instanceof PDFDict) || depth > 32) return;
    if (dict.get(PDFName.of("S")) === PDFName.of("GoTo")) {
      const next = rewrite(dict.get(PDFName.of("D")));
      if (next) dict.set(PDFName.of("D"), next);
    }
    fixAction(dict.get(PDFName.of("Next")), depth + 1);
  };
  for (const pageRef of outPageRefs) {
    const page = context.lookup(pageRef, PDFDict);
    const annots = page.lookupMaybe(PDFName.of("Annots"), PDFArray);
    for (const entry of annots?.asArray() ?? []) {
      const annot = context.lookup(entry);
      if (!(annot instanceof PDFDict)) continue;
      const next = rewrite(annot.get(PDFName.of("Dest")));
      if (next) annot.set(PDFName.of("Dest"), next);
      fixAction(annot.get(PDFName.of("A")));
    }
  }
}

/** The `/Info` entries a reader shows, carried as the source wrote them. */
const INFO_KEYS = ["Title", "Author", "Subject", "Keywords"];

/**
 * Carry the document's title, author, subject and keywords, its `/Lang`, its
 * bookmarks (pruned to the kept pages) and its page labels (each kept page
 * keeps its own) — and, when `keepAttachments` is set, its attached files
 * and its XMP packet ({@link carryAttachedFiles}, {@link carryXmpPacket}).
 */
export function carryDocumentStructure(
  lib: PdfLibModule,
  src: PDFDocument,
  out: PDFDocument,
  keptIndices: number[],
  resolve: DestinationResolver,
  map: DestinationMapper,
  keepAttachments = false,
): void {
  carryInfoAndLang(lib, src, out);
  carryOutlines(lib, out, [{ src, resolve, map }]);
  carryPageLabels(lib, src, out, keptIndices);
  if (keepAttachments) {
    carryAttachedFiles(lib, src, out);
    // After the /Info title above: the packet's title is rewritten to it.
    carryXmpPacket(lib, src, out);
  }
}

/**
 * The source's title, author, subject and keywords, as it wrote them, and its
 * `/Lang`. Exported (2026-12-06, audit n-up-pdf#5) for Multiple Pages per
 * Sheet, whose sheets are new pages and so take no page labels.
 */
export function carryInfoAndLang(
  lib: PdfLibModule,
  src: PDFDocument,
  out: PDFDocument,
): void {
  const { PDFDict, PDFName, PDFString, PDFHexString } = lib;
  const text = (value: PDFObject | undefined) => {
    const resolved =
      value === undefined ? undefined : src.context.lookup(value);
    return resolved instanceof PDFString || resolved instanceof PDFHexString
      ? resolved.clone()
      : undefined;
  };
  // Read, never created: pdf-lib's getInfoDict() adds one to a source that
  // has none.
  const info = src.context.lookup(src.context.trailerInfo.Info);
  if (info instanceof PDFDict) {
    let outInfo = out.context.lookup(out.context.trailerInfo.Info);
    if (!(outInfo instanceof PDFDict)) {
      outInfo = out.context.obj({});
      out.context.trailerInfo.Info = out.context.register(outInfo);
    }
    for (const key of INFO_KEYS) {
      const value = text(info.get(PDFName.of(key)));
      if (value) (outInfo as PDFDictT).set(PDFName.of(key), value);
    }
  }
  const lang = text(src.catalog.get(PDFName.of("Lang")));
  if (lang) out.catalog.set(PDFName.of("Lang"), lang);
}

/** One source of a merge, with its own named destinations and page map. */
export interface OutlineSource {
  src: PDFDocument;
  resolve: DestinationResolver;
  map: DestinationMapper;
  /**
   * A bookmark for the source itself: `title` (the file's name, which the
   * user chose to have written) opening `page`, its first page in the
   * output, with the source's own bookmarks beneath it.
   */
  wrap?: { title: string; page: PDFRefT };
}

/**
 * Write the bookmarks of every source, one source after another, as ONE
 * outline: each source's top-level bookmarks follow the previous source's,
 * each opening its own source's page in the output. No bookmark is invented
 * unless the caller asks for one: a per-file bookmark needs a title, and the
 * only one to hand is the file's local name, so it is written only for a
 * source that carries `wrap` (Merge PDF's "Add a bookmark for each file").
 * `/PageMode /UseOutlines` (open with the bookmark panel showing) is kept
 * when a source asked for it and an outline was written.
 */
export function carryOutlines(
  lib: PdfLibModule,
  out: PDFDocument,
  sources: OutlineSource[],
): void {
  const { PDFName, PDFHexString } = lib;
  const top = sources.flatMap(({ src, resolve, map, wrap }): Bookmark[] => {
    const own = readOutline(lib, src, out, resolve, map);
    if (!wrap) return own;
    return [
      {
        title: PDFHexString.fromText(wrap.title),
        dest: out.context.obj([wrap.page, PDFName.of("Fit")]),
        open: false,
        children: own,
      },
    ];
  });
  if (!writeOutline(lib, out, top)) return;
  const useOutlines = PDFName.of("UseOutlines");
  if (
    sources.some(
      ({ src }) => src.catalog.get(PDFName.of("PageMode")) === useOutlines,
    )
  ) {
    out.catalog.set(PDFName.of("PageMode"), useOutlines);
  }
}

// --------------------------------------------------------------------------
// Bookmarks
// --------------------------------------------------------------------------

/**
 * One outline item as `writeOutline` writes it. Exported (2026-11-10) for
 * Edit PDF Bookmarks (`./bookmarks.ts`), which writes through the same
 * function rather than a second writer. `namedDest` is its only addition: a
 * destination NAME written as `/Dest` (a fresh copy of the source's key), so
 * an item that went through the name tree keeps going through it.
 * `readOutline` never sets it, so Merge, Split and Extract write what they
 * wrote before.
 */
export interface Bookmark {
  title: PDFObject;
  dest?: PDFArrayT;
  namedDest?: PDFObject;
  action?: PDFDictT;
  color?: PDFArrayT;
  flags?: PDFObject;
  open: boolean;
  children: Bookmark[];
}

/**
 * Rebuild the outline with only the bookmarks that still go somewhere: to a
 * kept page, to a URL, or to a named viewer action (next page, print) — or
 * that hold such a bookmark below them. A bookmark whose own page was dropped
 * is the exception: it is written only when a bookmark below it lands on a
 * kept page, and it opens the first one. Without one, it and everything below
 * it are not written — a URL child does not keep a dropped page's title alive.
 * Anything else — JavaScript, a launch — is not written either. Returns the
 * top-level bookmarks, read into the output's terms; `writeOutline` writes
 * them.
 */
function readOutline(
  lib: PdfLibModule,
  src: PDFDocument,
  out: PDFDocument,
  resolve: DestinationResolver,
  map: DestinationMapper,
): Bookmark[] {
  const { PDFDict, PDFName, PDFArray, PDFNumber, PDFString, PDFHexString } =
    lib;
  const context = src.context;
  const root = src.catalog.lookupMaybe(PDFName.of("Outlines"), PDFDict);
  if (!root) return [];
  const seen = new Set<PDFObject>();
  let budget = MAX_NODES;

  const readOne = (item: PDFDictT, depth: number): Bookmark | undefined => {
    const children =
      depth < MAX_DEPTH
        ? readSiblings(item.get(PDFName.of("First")), depth + 1)
        : [];
    const action = item.lookupMaybe(PDFName.of("A"), PDFDict);
    const kind = action?.get(PDFName.of("S"));
    let target: PDFObject | undefined;
    if (item.has(PDFName.of("Dest"))) target = item.get(PDFName.of("Dest"));
    else if (kind === PDFName.of("GoTo")) target = action!.get(PDFName.of("D"));
    let dest: PDFArrayT | undefined;
    let ownPageDropped = false;
    if (target !== undefined) {
      const mapped = map(resolve(target));
      if (mapped.kind === "kept") dest = mapped.array;
      ownPageDropped = mapped.kind === "dropped";
    }
    let carried: PDFDictT | undefined;
    if (!dest && action && kind === PDFName.of("URI")) {
      const uri = context.lookup(action.get(PDFName.of("URI")));
      if (uri instanceof PDFString || uri instanceof PDFHexString) {
        carried = out.context.obj({ S: "URI", URI: uri.clone() });
      }
    } else if (!dest && action && kind === PDFName.of("Named")) {
      const name = action.get(PDFName.of("N"));
      if (name instanceof PDFName) {
        carried = out.context.obj({ S: "Named", N: name });
      }
    }
    if (ownPageDropped) {
      // Its title names a page the user removed. It stays only as the heading
      // of bookmarks that land on kept pages; a URL or a viewer action below
      // it is not a reason to ship it, and goes with it.
      const inherited = firstDestination(children);
      if (!inherited) return undefined;
      // A copy: two outline items must not share one array object.
      dest = inherited.clone(out.context);
    }
    if (!dest && !carried && children.length === 0) return undefined;

    const title = context.lookup(item.get(PDFName.of("Title")));
    const flags = context.lookup(item.get(PDFName.of("F")));
    const count = context.lookup(item.get(PDFName.of("Count")));
    return {
      title:
        title instanceof PDFString || title instanceof PDFHexString
          ? title.clone()
          : PDFString.of(""),
      dest,
      action: carried,
      color: colorOf(item.lookupMaybe(PDFName.of("C"), PDFArray)),
      flags:
        flags instanceof PDFNumber ? PDFNumber.of(flags.asNumber()) : undefined,
      open: count instanceof PDFNumber && count.asNumber() > 0,
      children,
    };
  };

  const readSiblings = (first: PDFObject | undefined, depth: number) => {
    const items: Bookmark[] = [];
    let current = first === undefined ? undefined : context.lookup(first);
    while (current instanceof PDFDict && !seen.has(current) && budget-- > 0) {
      seen.add(current);
      const item = readOne(current, depth);
      if (item) items.push(item);
      const next = current.get(PDFName.of("Next"));
      current = next === undefined ? undefined : context.lookup(next);
    }
    return items;
  };

  /** An RGB colour, re-made as three plain numbers. */
  const colorOf = (color: PDFArrayT | undefined) => {
    const parts = color?.asArray().map((c) => context.lookup(c));
    if (!parts || parts.length !== 3) return undefined;
    const rgb = parts.map((c) => (c instanceof PDFNumber ? c.asNumber() : NaN));
    return rgb.every(Number.isFinite) ? out.context.obj(rgb) : undefined;
  };

  return readSiblings(root.get(PDFName.of("First")), 0);
}

/** Write `top` as the output's outline; false when there is nothing to write. */
export function writeOutline(
  lib: PdfLibModule,
  out: PDFDocument,
  top: Bookmark[],
): boolean {
  const { PDFName } = lib;
  if (top.length === 0) return false;
  const ctx = out.context;
  /** Items shown when `items`' parent is open (spec: `/Count`). */
  const visible = (items: Bookmark[]): number =>
    items.reduce(
      (n, item) => n + 1 + (item.open ? visible(item.children) : 0),
      0,
    );
  const write = (items: Bookmark[], parent: PDFRefT): PDFRefT[] => {
    const refs = items.map(() => ctx.nextRef());
    items.forEach((item, i) => {
      const dict = ctx.obj({}) as PDFDictT;
      dict.set(PDFName.of("Title"), item.title);
      dict.set(PDFName.of("Parent"), parent);
      if (i > 0) dict.set(PDFName.of("Prev"), refs[i - 1]!);
      if (i < items.length - 1) dict.set(PDFName.of("Next"), refs[i + 1]!);
      if (item.children.length > 0) {
        const kids = write(item.children, refs[i]!);
        dict.set(PDFName.of("First"), kids[0]!);
        dict.set(PDFName.of("Last"), kids[kids.length - 1]!);
        const shown = visible(item.children);
        dict.set(PDFName.of("Count"), ctx.obj(item.open ? shown : -shown));
      }
      if (item.dest) dict.set(PDFName.of("Dest"), item.dest);
      else if (item.namedDest) dict.set(PDFName.of("Dest"), item.namedDest);
      else if (item.action) dict.set(PDFName.of("A"), item.action);
      if (item.color) dict.set(PDFName.of("C"), item.color);
      if (item.flags) dict.set(PDFName.of("F"), item.flags);
      ctx.assign(refs[i]!, dict);
    });
    return refs;
  };
  const rootRef = ctx.nextRef();
  const refs = write(top, rootRef);
  ctx.assign(
    rootRef,
    ctx.obj({
      Type: "Outlines",
      First: refs[0]!,
      Last: refs[refs.length - 1]!,
      Count: visible(top),
    }),
  );
  out.catalog.set(PDFName.of("Outlines"), rootRef);
  return true;
}

function firstDestination(items: Bookmark[]): PDFArrayT | undefined {
  for (const item of items) {
    const dest = item.dest ?? firstDestination(item.children);
    if (dest) return dest;
  }
  return undefined;
}

// --------------------------------------------------------------------------
// Page labels
// --------------------------------------------------------------------------

/** One page's label, as its parts: style, prefix, and number. */
interface PageLabel {
  style?: PDFObject;
  prefix?: PDFObject;
  prefixText?: string;
  value: number;
}

const LABEL_STYLES = ["D", "R", "r", "A", "a"];

/**
 * Give every kept page the label it had in the source — "iii" stays "iii",
 * not the label of whatever page now sits at that position — and write the
 * fewest ranges that say so: a new range wherever the style or prefix changes
 * or the numbers stop running on.
 */
function carryPageLabels(
  lib: PdfLibModule,
  src: PDFDocument,
  out: PDFDocument,
  keptIndices: number[],
): void {
  const { PDFDict, PDFArray, PDFName, PDFNumber, PDFString, PDFHexString } =
    lib;
  const context: PDFContext = src.context;
  const tree = src.catalog.lookupMaybe(PDFName.of("PageLabels"), PDFDict);
  if (!tree) return;
  const ranges: { start: number; dict: PDFDictT }[] = [];
  const seen = new Set<PDFObject>();
  const walk = (node: PDFObject | undefined, depth: number) => {
    const dict = node === undefined ? undefined : context.lookup(node);
    if (!(dict instanceof PDFDict) || depth > MAX_DEPTH || seen.has(dict)) {
      return;
    }
    seen.add(dict);
    const nums = dict.lookupMaybe(PDFName.of("Nums"), PDFArray);
    for (let i = 0; nums && i + 1 < nums.size(); i += 2) {
      const key = context.lookup(nums.get(i));
      const value = context.lookup(nums.get(i + 1));
      if (
        key instanceof PDFNumber &&
        Number.isInteger(key.asNumber()) &&
        key.asNumber() >= 0 &&
        value instanceof PDFDict
      ) {
        ranges.push({ start: key.asNumber(), dict: value });
      }
    }
    const kids = dict.lookupMaybe(PDFName.of("Kids"), PDFArray);
    kids?.asArray().forEach((kid) => walk(kid, depth + 1));
  };
  walk(tree, 0);
  if (ranges.length === 0) return;
  ranges.sort((a, b) => a.start - b.start);

  const labelOf = (index: number): PageLabel => {
    let range: (typeof ranges)[number] | undefined;
    for (const candidate of ranges) {
      if (candidate.start > index) break;
      range = candidate;
    }
    // Before the first range (the spec says it starts at 0; not every writer
    // does), a viewer shows no label: pdfjs gives "".
    if (!range) return { value: index + 1 };
    const style = range.dict.get(PDFName.of("S"));
    const prefix = context.lookup(range.dict.get(PDFName.of("P")));
    const start = context.lookup(range.dict.get(PDFName.of("St")));
    const first =
      start instanceof PDFNumber &&
      Number.isInteger(start.asNumber()) &&
      start.asNumber() >= 1
        ? start.asNumber()
        : 1;
    const hasPrefix =
      prefix instanceof PDFString || prefix instanceof PDFHexString;
    return {
      style:
        style instanceof PDFName && LABEL_STYLES.includes(style.decodeText())
          ? style
          : undefined,
      prefix: hasPrefix ? prefix.clone() : undefined,
      prefixText: hasPrefix ? prefix.decodeText() : undefined,
      value: first + (index - range.start),
    };
  };

  const nums: PDFObject[] = [];
  let previous: PageLabel | undefined;
  keptIndices.forEach((sourceIndex, outIndex) => {
    const label = labelOf(sourceIndex);
    const runsOn =
      previous !== undefined &&
      previous.style === label.style &&
      previous.prefixText === label.prefixText &&
      (label.style === undefined || label.value === previous.value + 1);
    if (!runsOn) {
      const dict = out.context.obj({}) as PDFDictT;
      if (label.style) dict.set(PDFName.of("S"), label.style);
      if (label.prefix) dict.set(PDFName.of("P"), label.prefix);
      if (label.style && label.value !== 1) {
        dict.set(PDFName.of("St"), PDFNumber.of(label.value));
      }
      nums.push(PDFNumber.of(outIndex), dict);
    }
    previous = label;
  });
  out.catalog.set(
    PDFName.of("PageLabels"),
    out.context.obj({ Nums: out.context.obj(nums) }),
  );
}

// --------------------------------------------------------------------------
// Attached files and the XMP packet (opt-in: `AssembleOptions.keepAttachments`)
// --------------------------------------------------------------------------

/**
 * What the four page tools' exports write as their producer and creator
 * (the engine's `stamp`): the XMP packet is rewritten to say the same.
 * `page-copy-attachments.test.ts` holds the RELATIONSHIP, reading the
 * packet's producer against the saved file's /Info /Producer, so a change
 * to either side fails there.
 */
const XMP_PRODUCER = "pdf.xyz";

/** The most bytes of an XMP packet read for carrying; a bigger one is left. */
const MAX_XMP_BYTES = 4 * 1024 * 1024;

/**
 * A plain value of the source, re-made in the output: numbers, names,
 * strings, booleans and null, and arrays and dictionaries of them. A
 * reference is followed (to `depth`) and its value re-made inline; a stream
 * is not a plain value and is left out. Nothing here can reach a page.
 */
function plainCopy(
  lib: PdfLibModule,
  src: PDFDocument,
  out: PDFDocument,
  value: PDFObject | undefined,
  depth = 0,
): PDFObject | undefined {
  const {
    PDFArray,
    PDFBool,
    PDFDict,
    PDFHexString,
    PDFName,
    PDFNull,
    PDFNumber,
    PDFRef,
    PDFString,
  } = lib;
  if (value === undefined || depth > 8) return undefined;
  const v = value instanceof PDFRef ? src.context.lookup(value) : value;
  if (v instanceof PDFNumber) return PDFNumber.of(v.asNumber());
  if (v instanceof PDFName || v instanceof PDFBool || v === PDFNull) return v;
  if (v instanceof PDFString || v instanceof PDFHexString) return v.clone();
  if (v instanceof PDFArray) {
    const items = v
      .asArray()
      .map((item) => plainCopy(lib, src, out, item, depth + 1))
      .filter((item): item is PDFObject => item !== undefined);
    return out.context.obj(items);
  }
  if (v instanceof PDFDict && !(v instanceof lib.PDFPageLeaf)) {
    const dict = out.context.obj({}) as PDFDictT;
    for (const [key, item] of v.entries()) {
      const copied = plainCopy(lib, src, out, item, depth + 1);
      if (copied !== undefined) dict.set(key, copied);
    }
    return dict;
  }
  return undefined;
}

/** File-specification keys re-made in the output, as plain values. */
const FILESPEC_KEYS = ["F", "UF", "Desc", "AFRelationship", "Subtype"];
/** Embedded-file stream keys re-made in the output (Length is the writer's). */
const EMBEDDED_STREAM_KEYS = ["Subtype", "Filter", "DecodeParms", "Params"];

/**
 * Carry the source's attached files: the catalog's /Names /EmbeddedFiles
 * name tree and its /AF (associated files) array — where an e-invoice
 * (Factur-X, ZUGFeRD) keeps its XML. Each file specification and its
 * embedded-file stream are REBUILT from their parts (the stream's encoded
 * bytes as they are, with its filter, so the attached file is byte for byte
 * the same), never copied, so the leak rules of `page-copy.ts` are
 * untouched: a file specification's other keys (related files, a thumbnail,
 * a collection item) are not carried. A specification with no embedded
 * stream (a reference to a file elsewhere) is not carried either.
 */
export function carryAttachedFiles(
  lib: PdfLibModule,
  src: PDFDocument,
  out: PDFDocument,
): void {
  const { PDFArray, PDFDict, PDFName, PDFRawStream, PDFString, PDFHexString } =
    lib;
  const context = src.context;
  const rebuilt = new Map<PDFObject, PDFRefT | null>();
  const rebuild = (spec: PDFObject | undefined): PDFRefT | null => {
    const dict = spec === undefined ? undefined : context.lookup(spec);
    if (!(dict instanceof PDFDict)) return null;
    const known = rebuilt.get(dict);
    if (known !== undefined) return known;
    const ef = dict.lookupMaybe(PDFName.of("EF"), PDFDict);
    const raw = ef
      ? context.lookup(ef.get(PDFName.of("F")) ?? ef.get(PDFName.of("UF")))
      : undefined;
    if (!(raw instanceof PDFRawStream)) {
      rebuilt.set(dict, null);
      return null;
    }
    const streamDict = out.context.obj({ Type: "EmbeddedFile" }) as PDFDictT;
    for (const key of EMBEDDED_STREAM_KEYS) {
      const value = plainCopy(lib, src, out, raw.dict.get(PDFName.of(key)));
      if (value !== undefined) streamDict.set(PDFName.of(key), value);
    }
    const stream = out.context.register(
      PDFRawStream.of(streamDict, raw.getContents().slice()),
    );
    const outSpec = out.context.obj({ Type: "Filespec" }) as PDFDictT;
    for (const key of FILESPEC_KEYS) {
      const value = plainCopy(lib, src, out, dict.get(PDFName.of(key)));
      if (value !== undefined) outSpec.set(PDFName.of(key), value);
    }
    outSpec.set(PDFName.of("EF"), out.context.obj({ F: stream, UF: stream }));
    const ref = out.context.register(outSpec);
    rebuilt.set(dict, ref);
    return ref;
  };

  const pairs: PDFObject[] = [];
  const names = src.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  const root = names?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  const seen = new Set<PDFObject>();
  let budget = MAX_NODES;
  const walk = (node: PDFObject | undefined, depth: number) => {
    const dict = node === undefined ? undefined : context.lookup(node);
    if (!(dict instanceof PDFDict) || depth > MAX_DEPTH || seen.has(dict)) {
      return;
    }
    seen.add(dict);
    const list = dict.lookupMaybe(PDFName.of("Names"), PDFArray);
    for (let i = 0; list && i + 1 < list.size() && budget-- > 0; i += 2) {
      const key = context.lookup(list.get(i));
      if (!(key instanceof PDFString || key instanceof PDFHexString)) continue;
      const ref = rebuild(list.get(i + 1));
      if (ref) pairs.push(key.clone(), ref);
    }
    const kids = dict.lookupMaybe(PDFName.of("Kids"), PDFArray);
    kids?.asArray().forEach((kid) => walk(kid, depth + 1));
  };
  walk(root, 0);
  if (pairs.length > 0) {
    let outNames = out.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
    if (!outNames) {
      outNames = out.context.obj({}) as PDFDictT;
      out.catalog.set(PDFName.of("Names"), outNames);
    }
    outNames.set(
      PDFName.of("EmbeddedFiles"),
      out.context.obj({ Names: out.context.obj(pairs) }),
    );
  }
  const af = src.catalog.lookupMaybe(PDFName.of("AF"), PDFArray);
  const associated = (af?.asArray() ?? [])
    .slice(0, MAX_NODES)
    .map(rebuild)
    .filter((ref): ref is PDFRefT => ref !== null);
  if (associated.length > 0) {
    out.catalog.set(PDFName.of("AF"), out.context.obj(associated));
  }
}

/**
 * A property claiming the file meets a standard: PDF/A (`pdfaid:`), PDF/UA
 * (`pdfuaid:`), PDF/X (`pdfxid:`, and the older `pdfx:GTS_` keys), as an
 * element or an attribute. Each pattern starts at a literal, so a scan never
 * runs past the next match's start: linear in the packet.
 */
const STANDARD_CLAIM_ELEMENT =
  /<(pdfaid|pdfuaid|pdfxid):(\w+)>[^<]*<\/\1:\2>|<pdfx:(GTS_\w+)>[^<]*<\/pdfx:\3>/g;
const STANDARD_CLAIM_ATTR =
  /\s(?:pdfaid|pdfuaid|pdfxid|pdfx(?=:GTS_)):\w+=(?:"[^"]*"|'[^']*')/g;
/** Any claim left, in any form: such a packet is not carried. */
const STANDARD_CLAIM =
  /<(?:pdfaid|pdfuaid|pdfxid):\w|<pdfx:GTS_|\s(?:pdfaid|pdfuaid|pdfxid):\w+\s*=|\spdfx:GTS_\w+\s*=/;

/**
 * Replace the text between each `open` and the next `close` after it with
 * `replace(inner)`, scanning the text once: an `open` with no `close` after
 * it ends the scan (no later one has a close either).
 */
function spliceBetween(
  text: string,
  open: string,
  close: string,
  replace: (inner: string) => string,
): string {
  let result = "";
  let at = 0;
  for (;;) {
    const start = text.indexOf(open, at);
    if (start < 0) break;
    const inner = start + open.length;
    const end = text.indexOf(close, inner);
    if (end < 0) break;
    result += text.slice(at, inner) + replace(text.slice(inner, end));
    at = end;
  }
  return result + text.slice(at);
}

/** A random (version 4) UUID; `crypto.randomUUID` needs a secure context. */
function freshUuid(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Carry the source's XMP packet (the catalog's /Metadata), rewritten where
 * it would now be false: `pdf:Producer` and `xmp:CreatorTool` name what the
 * engine stamps into /Info ({@link XMP_PRODUCER}), `xmp:ModifyDate` and
 * `xmp:MetadataDate` become now, and `dc:title` becomes the output's /Info
 * title when it has one (the title `carryDocumentStructure` carried).
 * `xmp:CreateDate` becomes the output's /Info creation date and
 * `xmpMM:InstanceID` a fresh id: this is a new file of the same document
 * (`xmpMM:DocumentID` is kept).
 *
 * A claim that the file meets a standard — PDF/A, PDF/UA, PDF/X
 * ({@link STANDARD_CLAIM}) — is taken out: the rebuilt file is checked
 * against none, and nothing carries what they need (no /OutputIntents, no
 * tags). Kept, an e-invoice came out claiming PDF/A-3B and failing it
 * (review of audit remove-pages#5, 2026-12-06). A packet still holding a
 * claim in a form the removal does not know is not carried at all.
 *
 * Every other property — an e-invoice's Factur-X description — comes
 * across as the source wrote it. A packet that does not read as XMP, or is
 * too big to read, is not carried. Every rewrite is linear in the packet
 * (`src/tests/hostile/xmp-rewrite.test.ts`): the packet is the source's,
 * up to {@link MAX_XMP_BYTES}, and deflate makes that a small file.
 */
export function carryXmpPacket(
  lib: PdfLibModule,
  src: PDFDocument,
  out: PDFDocument,
): void {
  const { PDFName, PDFRawStream, PDFDict, PDFString, PDFHexString } = lib;
  const stream = src.catalog.lookup(PDFName.of("Metadata"));
  if (!(stream instanceof PDFRawStream)) return;
  if (stream.getContentsSize() > MAX_XMP_BYTES) return;
  let xmp: string;
  try {
    const decoded = lib.decodePDFRawStream(stream).decode();
    if (decoded.byteLength > MAX_XMP_BYTES) return;
    xmp = new TextDecoder().decode(decoded);
  } catch {
    return;
  }
  if (!/<x:xmpmeta[\s>]/.test(xmp) && !/<rdf:RDF[\s>]/.test(xmp)) return;
  const now = new Date().toISOString();
  const element = (name: string, value: string) => {
    xmp = xmp
      .replace(
        new RegExp(`(<${name}>)[^<]*(</${name}>)`, "g"),
        (_, open: string, close: string) => `${open}${value}${close}`,
      )
      .replace(
        new RegExp(`(\\s${name}=")[^"]*(")`, "g"),
        (_, open: string, close: string) => `${open}${value}${close}`,
      );
  };
  element("pdf:Producer", XMP_PRODUCER);
  element("xmp:CreatorTool", XMP_PRODUCER);
  element("xmp:ModifyDate", now);
  element("xmp:MetadataDate", now);
  element(
    "xmp:CreateDate",
    (out.getCreationDate() ?? new Date()).toISOString(),
  );
  element("xmpMM:InstanceID", `uuid:${freshUuid()}`);
  xmp = xmp
    .replace(STANDARD_CLAIM_ELEMENT, "")
    .replace(STANDARD_CLAIM_ATTR, "");
  if (STANDARD_CLAIM.test(xmp)) return;
  const info = out.context.lookup(out.context.trailerInfo.Info);
  const title =
    info instanceof PDFDict ? info.lookup(PDFName.of("Title")) : undefined;
  if (title instanceof PDFString || title instanceof PDFHexString) {
    const safe = escapeXml(title.decodeText());
    // Not /(<dc:title>)([\s\S]*?)(<\/dc:title>)/g: with no closing tag,
    // every opening one scanned to the end of the packet (quadratic).
    xmp = spliceBetween(xmp, "<dc:title>", "</dc:title>", (body) =>
      body.replace(
        /(<rdf:li[^<>]*>)[^<]*(<\/rdf:li>)/g,
        (_: string, li: string, end: string) => `${li}${safe}${end}`,
      ),
    );
  }
  const packet = out.context.stream(new TextEncoder().encode(xmp), {
    Type: "Metadata",
    Subtype: "XML",
  });
  out.catalog.set(PDFName.of("Metadata"), out.context.register(packet));
}
