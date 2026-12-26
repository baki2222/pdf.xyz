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

interface OpenPage {
  getTextContent(options: {
    includeMarkedContent: boolean;
  }): Promise<{ items: unknown[] }>;
}

/**
 * Reads the letters that a PDF names beside its shapes, for one document at a
 * time. A page without a {@link SHAPED} letter costs one look at its text; the
 * second parser is loaded for the first page that has marks to read.
 */
export function namedLettersOf(
  bytes: Uint8Array,
  loadPart: () => Promise<
    Pick<typeof import("./named-letters"), "namedLettersReader">
  > = () => import("./named-letters"),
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
      typeof str === "string" && SHAPED.test(str);
    if (!items.some(shaped)) return null;
    const { items: marked } = await page.getTextContent({
      includeMarkedContent: true,
    });
    reader ??= loadPart().then((m) => m.namedLettersReader(bytes));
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
