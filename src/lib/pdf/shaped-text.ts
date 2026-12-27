import type { NamedPage } from "./named-letters";
import { PdfPartMissingError } from "./part-missing";
import type { TextItemLike } from "./text";

/**
 * U+0000, or a letter of a script that joins or reorders its letters: Hebrew
 * to Myanmar, Khmer, and the Arabic forms a shape can be named by. Only a page
 * with one of these can have letters that `./named-letters` reads better.
 */
export const SHAPED =
  /[\u0000\u0590-\u109f\u1780-\u17ff\ufb1d-\ufdff\ufe70-\ufefc]/u;

/**
 * Shapes that a font has under codes of its own, as text: beside one of the
 * letters above, or two in a row. One alone is a bullet or an icon, as most
 * files from Word and many web pages have, and so are those of the symbol
 * fonts (U+F000 to U+F0FF).
 */
export const PRIVATE_TEXT =
  /(?<=[\u0590-\u109f\u1780-\u17ff])[\ue000-\uefff\uf100-\uf8ff]|[\ue000-\uefff\uf100-\uf8ff](?=[\u0590-\u109f\u1780-\u17ff\ue000-\uefff\uf100-\uf8ff])/u;
/** One of them, whatever is beside it. */
export const PRIVATE = /[\ue000-\uefff\uf100-\uf8ff]/u;

/** What pdf.js counts no width for. */
const SIGN = /\p{Mn}/u;

/** Hebrew, Arabic and their kin, and the shapes of their letters. */
const FROM_THE_RIGHT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;

/**
 * `items` as they are read, when the page has a letter of a script written from
 * the right. Without one they are what they were, and nothing is loaded.
 */
export async function inReadingOrder(
  items: TextItemLike[],
  named: boolean,
  loadPart = () => import("./right-to-left"),
): Promise<TextItemLike[]> {
  if (!items.some(({ str }) => FROM_THE_RIGHT.test(String(str)))) return items;
  let part;
  try {
    part = await loadPart();
  } catch (cause) {
    throw new PdfPartMissingError({ cause });
  }
  return part.readingItems(items, named);
}

interface OpenPage {
  getTextContent(options: {
    includeMarkedContent: boolean;
  }): Promise<{ items: unknown[] }>;
}

/**
 * Reads the letters that a PDF names beside its shapes, for one document at a
 * time. A page without a {@link SHAPED} letter or {@link PRIVATE_TEXT} costs one
 * look at its text. One that has some is read again with its marks, and the
 * second parser is loaded for it when it has any mark, whatever that says (that
 * it names nothing is known only after the parser has read it), or when a
 * letter has a sign over it or under it: pdf.js counts no width for those, and
 * puts spaces and line ends where the page has none.
 *
 * With `everyPage` it is loaded for all such pages: Redact, which has the
 * parser anyway, wants to know which spaces are not drawn.
 */
export function namedLettersOf(
  bytes: Uint8Array,
  {
    everyPage = false,
    loadPart = () => import("./named-letters"),
  }: {
    everyPage?: boolean;
    loadPart?: () => Promise<
      Pick<
        typeof import("./named-letters"),
        "namedLettersReader" | "loadNamedLettersParts"
      >
    >;
  } = {},
) {
  let reader:
    | Promise<ReturnType<typeof import("./named-letters").namedLettersReader>>
    | undefined;
  return async (
    page: OpenPage,
    pageNumber: number,
    items: readonly TextItemLike[],
  ): Promise<NamedPage | null> => {
    const shaped = ({ str }: TextItemLike) =>
      typeof str === "string" && (SHAPED.test(str) || PRIVATE_TEXT.test(str));
    if (!items.some(shaped)) return null;
    const { items: marked } = await page.getTextContent({
      includeMarkedContent: true,
    });
    const isMark = (item: unknown) =>
      typeof (item as { type?: unknown }).type === "string";
    const signs = ({ str }: TextItemLike) =>
      typeof str === "string" && SIGN.test(str);
    if (!everyPage && !marked.some(isMark) && !items.some(signs)) return null;
    reader ??= loadPart().then(async (m) => {
      await m.loadNamedLettersParts();
      return m.namedLettersReader(bytes);
    });
    let read;
    try {
      read = await reader;
    } catch (cause) {
      // Not "the page has no text", and not today's garbled text either: the
      // next try can read it.
      reader = undefined;
      throw new PdfPartMissingError({ cause });
    }
    return read(pageNumber, items, marked);
  };
}
