/**
 * The self-closing start tags (`<x/>`, `<x a="b"/>`) of an XHTML chapter, found
 * in one pass (`./native.ts` rewrites them for the HTML parser).
 *
 * As one regular expression this was tried again from every `<`, and each try
 * read on through the attributes that followed: a chapter of tags that never
 * close took seconds at 50 KB and four times as long at twice that, while the
 * worker could do nothing else. Here a place where an attribute starts is
 * remembered once a tag has failed from it, so the next tag to get there stops.
 */

export interface SelfClosingTag {
  name: string;
  /** Offset just past the last attribute, before any white space and `/>`. */
  attrsEnd: number;
  /** Offset just past the `/>`. */
  end: number;
}

const TAG_OPEN = /<([a-zA-Z][\w:.-]*)/g;
const SPACE = /\s*/y;
const ATTRIBUTE_NAME = /[^\s>"'/=]+/y;
const EQUALS = /\s*=\s*/y;
const BARE_VALUE = /[^\s"'>]+/y;

/** Where `pattern` (sticky) ends when it matches at `at`; -1 when it does not. */
function past(pattern: RegExp, text: string, at: number): number {
  pattern.lastIndex = at;
  return pattern.test(text) ? pattern.lastIndex : -1;
}

/** How many tags are read between two offers to let something else run. */
const TAGS_PER_STEP = 20_000;

/** Each tag in order; `null` now and then, for a caller that takes pauses. */
export function* selfClosingTags(
  text: string,
): Generator<SelfClosingTag | null> {
  // One bit per character: a tag has failed from an attribute starting here.
  const dead = new Uint8Array((text.length >> 3) + 1);
  // Once a kind of quote has no partner left, no later one has either.
  const closable = [true, true];

  /** The tag whose name ends at `nameEnd`, or null when it does not self-close. */
  const read = (nameEnd: number) => {
    let at = nameEnd;
    for (;;) {
      const next = past(SPACE, text, at);
      if (text.startsWith("/>", next)) return { attrsEnd: at, end: next + 2 };
      if (next === at) return null;
      if (dead[next >> 3]! & (1 << (next & 7))) return null;
      // Set now, and true unless this tag succeeds; then the search goes on from
      // its end, past every bit it set.
      dead[next >> 3]! |= 1 << (next & 7);
      at = past(ATTRIBUTE_NAME, text, next);
      if (at < 0) return null;
      const value = past(EQUALS, text, at);
      if (value < 0) continue;
      const quote = text[value];
      if (quote === '"' || quote === "'") {
        const kind = quote === '"' ? 0 : 1;
        const close = closable[kind] ? text.indexOf(quote, value + 1) : -1;
        if (close < 0) {
          closable[kind] = false;
          return null;
        }
        at = close + 1;
        continue;
      }
      at = past(BARE_VALUE, text, value);
      if (at < 0) return null;
      // `<a href=x/>`: the slash is the tag's, unless it is all the value.
      if (text[at] === ">" && text[at - 1] === "/" && at - value > 1)
        return { attrsEnd: at - 1, end: at + 1 };
    }
  };

  const open = new RegExp(TAG_OPEN);
  let tags = 0;
  for (let m = open.exec(text); m; m = open.exec(text)) {
    tags += 1;
    if (tags % TAGS_PER_STEP === 0) yield null;
    const tag = read(open.lastIndex);
    if (!tag) continue;
    open.lastIndex = tag.end;
    yield { name: m[1]!, ...tag };
  }
}
