/**
 * The weight and slant of a Type 3 font for PDF to Markdown, HTML and EPUB,
 * which read a page's words but never draw it.
 */
import { loadPdf } from "./engine";
import {
  ownLooks,
  type OwnUnitFont,
  type PageOperators,
} from "./own-unit-fonts";
import { ownFacts, type OwnFacts } from "./own-unit-facts";
import type { FontStyle } from "./pdf-to-markdown-emphasis";

type NamedFont = OwnUnitFont & { name?: string };
/**
 * Loads pdf-lib and the rest of what `loadPdf` needs, pdf-lib first. It says a
 * part that did not arrive by a `PdfPartMissingError`.
 */
type LoadParts = () => Promise<[Parameters<typeof ownFacts>[0], ...unknown[]]>;
type FactsOf = (font: NamedFont) => OwnFacts;

/** A larger file is not read a second time to learn a font's weight. */
const MAX_FACT_BYTES = 32 * 1024 * 1024;

/**
 * The second look, with pdf-lib. A file that it refuses says nothing here, and
 * is read as pdf.js reads it. Everything the look needs is loaded first, so
 * that a part which did not arrive is not taken for a refusal.
 */
async function ownFactsReader(
  bytes: Uint8Array,
  loadParts: LoadParts,
): Promise<FactsOf> {
  const [lib] = await loadParts();
  return ownFacts(lib, await loadPdf(bytes).catch(() => null));
}

/** Asks about the Type 3 fonts of `bytes`, which `loadReader`'s pdf.js has open. */
export function ownStyles(
  bytes: Uint8Array,
  loadReader: () => Promise<object>,
  loadParts: LoadParts,
) {
  let facts: Promise<FactsOf> | undefined;
  // The page asked about last: its operators are gone through once.
  let looks: [page: unknown, of: ReturnType<typeof ownLooks>] | undefined;
  return async (font: NamedFont, ops: unknown): Promise<FontStyle | null> => {
    const { OPS } = (await loadReader()) as { OPS?: PageOperators };
    const page = ops as Parameters<typeof ownLooks>[1] | undefined;
    if (OPS && page?.fnArray && looks?.[0] !== page)
      looks = [page, ownLooks(OPS, page)];
    const look = looks?.[0] === page ? looks?.[1](font) : null;
    if (!look) return null;
    // A font without a descriptor has no name of its own: nothing to look up.
    const said =
      look.bold || font.name === "Type3" || bytes.length > MAX_FACT_BYTES
        ? {}
        : (await (facts ??= ownFactsReader(bytes, loadParts)))(font);
    return {
      bold: look.bold || !!said.bold,
      italic: look.italic || !!said.italic,
    };
  };
}
