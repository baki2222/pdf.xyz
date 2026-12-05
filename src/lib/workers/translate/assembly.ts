/**
 * Weaving the translated parts and the untranslatable gaps back into one
 * document, in plan order — as STRUCTURED PARTS first, then as Markdown.
 *
 * Moved out of `engine.ts` (2026-11-15) so the same parts can be rendered two
 * ways: `partsToMarkdown` is the ZIP's `translation.md`/`translation.txt` body,
 * byte-for-byte what the engine produced before the move
 * (`package-bytes.characterisation.test.ts` pins five shapes by SHA-256), and
 * `./typeset` draws the same parts as a reflowed PDF. One assembly, two
 * renderers: a PDF that disagreed with the ZIP about which pages are missing
 * would be a second opinion about one document.
 *
 * The gaps are POSITIONED — each one sits where its page sat, between the parts
 * that surround it — rather than listed at the end. A reader who meets a note
 * about page 7 after reading to the end has already believed the document was
 * complete; a reader who meets it in place has not.
 */
import type { DeliveryBound } from "@/lib/jobs/delivery-cap";
import type { PageSpan } from "@/lib/pdf/page-spans";
import {
  missingPageMarker,
  withheldPagesMarker,
  type DeliveryLimit,
  type TranslatePlan,
} from "./chunking";
import { pagesLabel } from "./page-labels";

/**
 * The pages the person chose (canonical physical spans), or `null` for a
 * whole-document job. REQUIRED on every part, never optional: every label a
 * part is written with derives from it (`./page-labels`), and a dropped
 * optional field is invisible at every hop (CLAUDE.md rule 5), where a
 * required one makes every constructor say what it means. Set once, in
 * {@link assembleParts}.
 */
type Chosen = { readonly chosen: readonly PageSpan[] | null };

/**
 * One translated run of pages: the model's reply with this product's page
 * markers removed (`./page-map`), trimmed. In the PDF, a chunk whose markers
 * verified arrives as one body per page; the ZIP always gets one per call.
 */
export interface TranslationBody extends Chosen {
  readonly kind: "body";
  /** Real page numbers, ascending; empty for an unchunked (single) document. */
  readonly pages: readonly number[];
  readonly text: string;
}

/** A place in the document where pages are NOT translated, and why. */
export type TranslationGap = Chosen &
  (
    | {
        readonly kind: "gap";
        readonly reason: "oversize";
        readonly pages: readonly number[];
        /** Characters on the page that exceeded one call. */
        readonly characters: number;
      }
    | {
        readonly kind: "gap";
        readonly reason: "interrupted";
        readonly pages: readonly number[];
      }
    | {
        readonly kind: "gap";
        readonly reason: "withheld";
        readonly pages: readonly number[];
        readonly boundBy: DeliveryBound;
        readonly limit: DeliveryLimit;
      }
  );

export type TranslationPart = TranslationBody | TranslationGap;

/** A translated segment, carrying the pages it was made from. */
export interface TranslatedSegment {
  readonly text: string;
  readonly pages: readonly number[];
}

/**
 * The document's parts in reading order.
 *
 * Each body is placed by ITS OWN pages. Before the move, bodies were placed by
 * plan index (`parts[i]` at `plan.chunks[i]`), and `parts` holds only the
 * non-empty translations — so when an early chunk came back empty, every later
 * body slid one chunk earlier and sat under the wrong page. Carrying the pages
 * with the text makes that impossible rather than unlikely; it changes the
 * Markdown only in that case, which the characterisation fixtures do not
 * exercise (and `assembly.test.ts` pins the corrected placement).
 *
 * `chosen` is the job's page selection (or `null`), stamped on every part so
 * each label is derived from it (`./page-labels`). The engine's two calls
 * (the PDF's parts and the ZIP's) each pass it: they are separate call sites,
 * and each has its own test.
 */
export function assembleParts(
  translated: readonly TranslatedSegment[],
  plan: TranslatePlan | null,
  interruptedPages: readonly number[],
  withheld: {
    pages: readonly number[];
    boundBy: DeliveryBound;
    limit: DeliveryLimit;
  } | null,
  chosen: readonly PageSpan[] | null,
): TranslationPart[] {
  if (plan === null) {
    return [
      {
        kind: "body",
        pages: [],
        text: translated.map((t) => t.text).join("\n\n"),
        chosen,
      },
    ];
  }
  const placed: { at: number; part: TranslationPart }[] = [];
  for (const t of translated) {
    const at = t.pages[0];
    if (at !== undefined)
      placed.push({
        at,
        part: { kind: "body", pages: t.pages, text: t.text, chosen },
      });
  }
  for (const page of plan.oversize) {
    placed.push({
      at: page.pageNumber,
      part: {
        kind: "gap",
        reason: "oversize",
        pages: [page.pageNumber],
        characters: page.characters,
        chosen,
      },
    });
  }
  if (interruptedPages.length > 0) {
    placed.push({
      at: interruptedPages[0]!,
      part: {
        kind: "gap",
        reason: "interrupted",
        pages: interruptedPages,
        chosen,
      },
    });
  }
  // Positioned like every other gap: at the page where delivery stopped, not
  // appended at the end.
  if (withheld && withheld.pages.length > 0) {
    placed.push({
      at: withheld.pages[0]!,
      part: {
        kind: "gap",
        reason: "withheld",
        pages: withheld.pages,
        boundBy: withheld.boundBy,
        limit: withheld.limit,
        chosen,
      },
    });
  }
  placed.sort((a, b) => a.at - b.at);
  return placed.map((p) => p.part);
}

/**
 * The gap left where a chunk failed part-way through a document. Its page
 * list is `pagesLabel`'s, so under a selection it names only chosen pages
 * ("Pages 4, 6"); for a whole document it is `first–last`, byte for byte.
 */
export function interruptedNotice(
  pages: readonly number[],
  chosen: readonly PageSpan[] | null,
): string {
  const list = pagesLabel(pages, chosen);
  return [
    "",
    `> ⚠️ **${list} could not be translated.**`,
    "> The AI provider stopped part-way through this document. Everything above was translated; this part was not. Try translating the remaining pages again — the rest of this file is unaffected.",
    "",
  ].join("\n");
}

/** The Markdown a gap is written as in the ZIP — the pre-move helpers, unchanged. */
export function gapMarkdown(gap: TranslationGap): string {
  switch (gap.reason) {
    case "oversize":
      return missingPageMarker({
        pageNumber: gap.pages[0]!,
        characters: gap.characters,
      });
    case "interrupted":
      return interruptedNotice(gap.pages, gap.chosen);
    case "withheld":
      return withheldPagesMarker(gap.pages, gap.boundBy, gap.limit, gap.chosen);
  }
}

/** The translation as one Markdown string: today's `translation.md` body. */
export function partsToMarkdown(parts: readonly TranslationPart[]): string {
  return parts
    .map((p) => (p.kind === "body" ? p.text : gapMarkdown(p)))
    .join("\n\n");
}

/**
 * The translation as the ZIP's files carry it (audit wave 2 translate-pdf#5,
 * 2026-11-29): every body under a heading naming the source pages it was
 * made from, worded as the PDF's (`pagesLabel`, which `./typeset`'s
 * `pageRangeLabel` also is) — "Page 4" for a page whose markers verified,
 * "Pages 4–6" for a run the model did not mark, "Pages 2, 4" under a
 * selection. `md` writes it as a Markdown heading (`## Page 4`), `txt` as a
 * line of its own. A gap names its pages in its own notice and gets no
 * heading; a body with no pages (a document with no page plan) gets none.
 *
 * Until this date the ZIP was {@link partsToMarkdown}'s one undivided
 * stream, so a reader could not find which page a passage came from.
 */
export function partsToZipText(
  parts: readonly TranslationPart[],
  style: "md" | "txt",
): string {
  return parts
    .map((p) => {
      if (p.kind !== "body") return gapMarkdown(p);
      if (p.pages.length === 0) return p.text;
      const label = pagesLabel(p.pages, p.chosen);
      return `${style === "md" ? "## " : ""}${label}\n\n${p.text}`;
    })
    .join("\n\n");
}
