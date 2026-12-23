/**
 * A small, tolerant XML reader for the four EPUB files the engine reads
 * itself: `META-INF/container.xml`, the package (OPF), the EPUB 3 navigation
 * document and the EPUB 2 NCX. Chapters are never parsed here — Chromium
 * reads those.
 *
 * Tolerant on purpose: a stray unclosed tag closes at its parent's end tag,
 * and an unknown entity is kept as written. Names keep their prefix; callers
 * match on the LOCAL name, since books disagree on prefixes but not on what
 * an `itemref` is. No DTD is read and no external entity is ever resolved.
 *
 * Reading takes time in proportion to the text, whatever the text holds: the
 * attribute scan, the end tags and the walks below are each written so that no
 * character or element is gone over again and again. Nesting is not limited
 * (a contents list whose `<li>`s are never closed nests one deeper per line, and
 * reads), so the walks keep their own stack instead of the call stack's.
 */

export interface XmlElement {
  /** Local name, lower-cased (`opf:itemref` → `itemref`). */
  name: string;
  /** Attributes by local name, lower-cased, plus each full `prefix:name`. */
  attrs: Record<string, string>;
  children: XmlNode[];
}
export type XmlNode = XmlElement | string;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, body) => {
    const b = String(body);
    if (b[0] === "#") {
      const code =
        b[1] === "x" || b[1] === "X"
          ? parseInt(b.slice(2), 16)
          : parseInt(b.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return ENTITIES[b.toLowerCase()] ?? whole;
  });
}

const localName = (qname: string) =>
  (qname.includes(":")
    ? qname.slice(qname.indexOf(":") + 1)
    : qname
  ).toLowerCase();

/** A run of attribute-name characters. */
const NAME_RUN = /[^\s=/>]+/g;
/** What stands between an attribute's name and its value. */
const EQUALS_QUOTE = /\s*=\s*(["'])/y;

/**
 * The `name="value"` pairs of a start tag. A name with no quoted value is
 * passed over WHOLE: the regular expression this replaced tried again from each
 * of its characters, which took four seconds on a name of 50,000.
 */
function* attributesOf(text: string): Generator<[name: string, value: string]> {
  // Once a kind of quote has no partner left, no later one has either.
  const closable: Record<string, boolean> = { '"': true, "'": true };
  let at = 0;
  for (;;) {
    NAME_RUN.lastIndex = at;
    const name = NAME_RUN.exec(text)?.[0];
    if (name === undefined) return;
    at = NAME_RUN.lastIndex;
    EQUALS_QUOTE.lastIndex = at;
    const quote = EQUALS_QUOTE.exec(text)?.[1];
    if (quote === undefined || !closable[quote]) continue;
    const from = EQUALS_QUOTE.lastIndex;
    const end = text.indexOf(quote, from);
    if (end < 0) {
      closable[quote] = false;
      continue;
    }
    at = end + 1;
    yield [name, text.slice(from, end)];
  }
}

/** Parse `text` into a root holding its top-level nodes. */
export function parseXml(text: string): XmlElement {
  const root: XmlElement = { name: "#root", attrs: {}, children: [] };
  const stack: XmlElement[] = [root];
  // How many of each name are open, so a stray end tag costs nothing to ignore.
  const open = new Map<string, number>();
  const top = () => stack[stack.length - 1]!;
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    if (lt < 0) {
      top().children.push(decodeEntities(text.slice(i)));
      break;
    }
    if (lt > i) top().children.push(decodeEntities(text.slice(i, lt)));
    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      i = end < 0 ? text.length : end + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt + 9);
      top().children.push(text.slice(lt + 9, end < 0 ? text.length : end));
      i = end < 0 ? text.length : end + 3;
      continue;
    }
    if (text.startsWith("<!", lt) || text.startsWith("<?", lt)) {
      // A DOCTYPE may carry an internal subset in [...]: skip past it whole.
      let j = lt + 2;
      let depth = 0;
      while (j < text.length) {
        const c = text[j];
        if (c === "[") depth += 1;
        else if (c === "]") depth -= 1;
        else if (c === ">" && depth <= 0) break;
        j += 1;
      }
      i = j + 1;
      continue;
    }
    // A tag: find its end outside quotes.
    let j = lt + 1;
    let quote = "";
    while (j < text.length) {
      const c = text[j]!;
      if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
      j += 1;
    }
    const raw = text.slice(lt + 1, j);
    i = j + 1;
    if (raw.startsWith("/")) {
      const name = localName(raw.slice(1).trim());
      // Close back to the matching open element; ignore a stray end tag.
      if (!open.get(name)) continue;
      for (let closed = ""; closed !== name;) {
        closed = stack.pop()!.name;
        open.set(closed, open.get(closed)! - 1);
      }
      continue;
    }
    const selfClosing = raw.endsWith("/");
    const body = selfClosing ? raw.slice(0, -1) : raw;
    const nameEnd = body.search(/[\s]/);
    const qname = nameEnd < 0 ? body : body.slice(0, nameEnd);
    const attrs: Record<string, string> = {};
    for (const [name, raw] of attributesOf(body.slice(qname.length))) {
      const value = decodeEntities(raw);
      attrs[name.toLowerCase()] = value;
      attrs[localName(name)] ??= value;
    }
    const el: XmlElement = { name: localName(qname), attrs, children: [] };
    top().children.push(el);
    if (!selfClosing) {
      stack.push(el);
      open.set(el.name, (open.get(el.name) ?? 0) + 1);
    }
  }
  return root;
}

export const isElement = (node: XmlNode): node is XmlElement =>
  typeof node !== "string";

/**
 * Every node under `el`, in document order. `enter` says whether to go into an
 * element's own children.
 */
function* nodesUnder(
  el: XmlElement,
  enter: (child: XmlElement) => boolean = () => true,
): Generator<XmlNode> {
  const path = [{ node: el, next: 0 }];
  while (path.length > 0) {
    const here = path[path.length - 1]!;
    const child = here.node.children[here.next];
    if (child === undefined) {
      path.pop();
      continue;
    }
    here.next += 1;
    yield child;
    if (isElement(child) && enter(child)) path.push({ node: child, next: 0 });
  }
}

/** Every descendant element named `name`, in document order. */
export function findAll(el: XmlElement, name: string): XmlElement[] {
  const out: XmlElement[] = [];
  for (const node of nodesUnder(el))
    if (isElement(node) && node.name === name) out.push(node);
  return out;
}

/**
 * {@link findAll} without the ones inside another of the same name, for a caller
 * that goes on to read each one's WHOLE content: nested ones would be read once
 * per level. What it leaves out may matter: after a tag nobody closed, every later
 * sibling is nested in it. A caller that needs those reads {@link textsIn}.
 */
export function findOutermost(el: XmlElement, name: string): XmlElement[] {
  const out: XmlElement[] = [];
  for (const node of nodesUnder(el, (child) => child.name !== name))
    if (isElement(node) && node.name === name) out.push(node);
  return out;
}

/**
 * {@link findAll} with each one's text as {@link textOf} gives it, up to `max`
 * characters. The tree is gone over once, however deep they are in one another.
 */
export function textsIn(
  el: XmlElement,
  name: string,
  max: number,
): { el: XmlElement; text: string }[] {
  const out: { el: XmlElement; text: string }[] = [];
  // Two more than asked for: a space at each end is not part of the text.
  const cut = max + 2;
  const join = (a: string, b: string) =>
    a.length >= cut || b === ""
      ? a
      : (a + (a.endsWith(" ") && b[0] === " " ? b.slice(1) : b)).slice(0, cut);
  interface Open {
    node: XmlElement;
    next: number;
    text: string;
    /** Is it, or is it inside, one of this name? Nobody asks for other text. */
    wanted: boolean;
    found?: { text: string };
  }
  const path: Open[] = [{ node: el, next: 0, text: "", wanted: false }];
  while (path.length > 0) {
    const here = path[path.length - 1]!;
    const child = here.node.children[here.next];
    here.next += 1;
    if (child === undefined) {
      path.pop();
      if (here.found)
        here.found.text =
          here.text.length < cut
            ? here.text.trim().slice(0, max)
            : here.text.trimStart().slice(0, max);
      const parent = path[path.length - 1];
      if (parent?.wanted) parent.text = join(parent.text, here.text);
    } else if (isElement(child)) {
      const found = child.name === name ? { el: child, text: "" } : undefined;
      if (found) out.push(found);
      path.push({
        node: child,
        next: 0,
        text: "",
        wanted: here.wanted || found !== undefined,
        found,
      });
    } else if (here.wanted && here.text.length < cut)
      here.text = join(here.text, child.replace(/\s+/g, " "));
  }
  return out;
}

export function findFirst(
  el: XmlElement,
  name: string,
): XmlElement | undefined {
  for (const node of nodesUnder(el))
    if (isElement(node) && node.name === name) return node;
  return undefined;
}

export const childElements = (el: XmlElement, name?: string) =>
  el.children.filter(
    (c): c is XmlElement => isElement(c) && (!name || c.name === name),
  );

/** The element's text, whitespace collapsed. */
export function textOf(el: XmlElement): string {
  const parts: string[] = [];
  for (const node of nodesUnder(el)) if (!isElement(node)) parts.push(node);
  return parts.join("").replace(/\s+/g, " ").trim();
}
