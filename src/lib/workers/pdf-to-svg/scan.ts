/**
 * Read one page of mutool's SVG into a tree (`./page-svg` writes it anew).
 *
 * A strict little XML reader, because the file comes from a visitor's PDF and
 * the result is opened in a browser: tags must nest and close, attributes must
 * be quoted, and anything else ends the page as `unreadable`. It looks no
 * entity up but the five of XML, knows no doctype and no CDATA, and hands on
 * every element and attribute it finds. Which of them may leave is decided by
 * the writer, which copies nothing.
 *
 * MUTOOL 1.21.1 WRITES THREE THINGS THAT ARE NOT XML, all allowed for here:
 *  - a layer's name and a font's name go into an attribute as they stand in the
 *    PDF, with their quotes and brackets (`data-name`, `font-family`), so where
 *    those two end is read from what mutool writes after them. A layer named
 *    `x">` and then a new line therefore ends early, and what follows in the
 *    name is read as part of the page. It can add a shape or make the page
 *    unreadable, no more: the writer copies nothing
 *    (`page-svg.test.ts`, "a layer's name that ends its own quotes");
 *  - a control character is written as `&#x0001;`, which no XML file may hold;
 *  - a soft mask ends with a stray `"/>`. It is text, and text outside a
 *    `<tspan>` is dropped.
 */

/** Why a page has no SVG of ours. */
export type PageRefusal = "unreadable" | "too_large" | "too_slow";

export class PageRefusedError extends Error {
  constructor(readonly why: PageRefusal) {
    super(`page svg: ${why}`);
    this.name = "PageRefusedError";
  }
}

export interface SvgNode {
  readonly name: string;
  readonly attrs: ReadonlyMap<string, string>;
  readonly children: SvgNode[];
  /** Character data, kept for `tspan` alone. */
  text: string;
}

/** Deeper than any real page's clips and groups; the writer walks by calls. */
export const MAX_DEPTH = 256;
/** About ten times the page of 20,000 boxes this was measured on. */
export const MAX_NODES = 400_000;

const unreadable = () => new PageRefusedError("unreadable");

/** May this code point stand in an XML 1.0 file? */
export function isXmlChar(code: number): boolean {
  return (
    code === 0x9 ||
    code === 0xa ||
    code === 0xd ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff)
  );
}

const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** One character reference, or null when it is none (then `&` is an `&`). */
function reference(body: string): string | null {
  const named = NAMED[body];
  if (named !== undefined) return named;
  const digits = /^#x([0-9a-f]{1,8})$/i.exec(body);
  const code = digits
    ? Number.parseInt(digits[1]!, 16)
    : /^#[0-9]{1,8}$/.test(body)
      ? Number(body.slice(1))
      : Number.NaN;
  if (Number.isNaN(code)) return null;
  // A space, so that the places of the letters after it still fit.
  return isXmlChar(code) ? String.fromCodePoint(code) : " ";
}

function decode(raw: string): string {
  if (!raw.includes("&")) return raw;
  let out = "";
  let at = 0;
  for (;;) {
    const amp = raw.indexOf("&", at);
    if (amp < 0) return out + raw.slice(at);
    out += raw.slice(at, amp);
    const near = raw.slice(amp + 1, amp + 12);
    const end = near.indexOf(";");
    const char = end > 0 ? reference(near.slice(0, end)) : null;
    out += char ?? "&";
    at = char === null ? amp + 1 : amp + end + 2;
  }
}

/** What mutool writes right after a font's name. */
const AFTER_FONT_NAME = [
  '" font-weight="bold"',
  '" font-style="italic"',
  '" writing-mode="tb"',
];

const isNameChar = (code: number) =>
  (code >= 97 && code <= 122) ||
  (code >= 65 && code <= 90) ||
  (code >= 48 && code <= 57) ||
  code === 45 ||
  code === 58 ||
  code === 95;
const isSpace = (code: number) => code === 32 || (code >= 9 && code <= 13);

/** The page's root element. Throws {@link PageRefusedError}. */
export function readPageSvg(raw: string): SvgNode {
  let at = 0;
  let nodes = 0;
  const open: SvgNode[] = [];
  let root: SvgNode | null = null;

  const name = () => {
    const from = at;
    while (at < raw.length && isNameChar(raw.charCodeAt(at))) at++;
    if (at === from) throw unreadable();
    return raw.slice(from, at);
  };
  const spaces = () => {
    while (at < raw.length && isSpace(raw.charCodeAt(at))) at++;
  };
  /** Where an attribute's value ends: at its quote, but for the two names. */
  const valueEnd = (element: string, attribute: string) => {
    if (element === "g" && attribute === "data-name")
      return raw.indexOf('">\n', at);
    if (element === "text" && attribute === "font-family") {
      // Searched inside this tag: a search of the whole page for each piece of
      // text would grow with the square of the page.
      const close = raw.indexOf('">', at);
      if (close < 0) return -1;
      const rest = raw.slice(at, close + 1);
      const ends = AFTER_FONT_NAME.map((s) => rest.indexOf(s)).filter(
        (n) => n >= 0,
      );
      return ends.length > 0 ? at + Math.min(...ends) : close;
    }
    return raw.indexOf('"', at);
  };

  while (at < raw.length) {
    const tag = raw.indexOf("<", at);
    const text = raw.slice(at, tag < 0 ? raw.length : tag);
    const top = open.at(-1);
    if (top?.name === "tspan") top.text += decode(text);
    else if (!top && text.trim() !== "") throw unreadable();
    if (tag < 0) break;
    at = tag + 1;

    if (raw[at] === "/") {
      at++;
      const closed = name();
      spaces();
      if (raw[at] !== ">" || open.pop()?.name !== closed) throw unreadable();
      at++;
      continue;
    }

    const element = name();
    const attrs = new Map<string, string>();
    for (;;) {
      spaces();
      const c = raw[at];
      if (c === ">" || c === "/") break;
      const attribute = name();
      if (raw[at] !== "=" || raw[at + 1] !== '"' || attrs.has(attribute))
        throw unreadable();
      at += 2;
      const end = valueEnd(element, attribute);
      if (end < 0) throw unreadable();
      attrs.set(attribute, decode(raw.slice(at, end)));
      at = end + 1;
    }
    const empty = raw[at] === "/";
    if (empty) at++;
    if (raw[at] !== ">") throw unreadable();
    at++;

    if (++nodes > MAX_NODES) throw new PageRefusedError("too_large");
    const node: SvgNode = { name: element, attrs, children: [], text: "" };
    if (top) top.children.push(node);
    else if (root) throw unreadable();
    else root = node;
    if (!empty) {
      if (open.length >= MAX_DEPTH) throw unreadable();
      open.push(node);
    }
  }
  if (!root || open.length > 0 || root.name !== "svg") throw unreadable();
  return root;
}
