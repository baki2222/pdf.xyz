/**
 * The pieces the in-image proof (`pnpm worker:office-input-proof`) uses to
 * show that THIS image's LibreOffice converts PowerPoint Show and template
 * files like a deck (audit wave 2 powerpoint-to-pdf#2), kept here so they
 * are unit-tested where no LibreOffice runs.
 *
 * A .ppsx or .potx is a .pptx whose main part says it is a show or a
 * template in `[Content_Types].xml`, and nothing else differs; PowerPoint
 * saves them that way. {@link retagPptx} writes one from a real .pptx (the
 * image's own LibreOffice makes that from `slideDeckOdp`). A .pps or .pot is
 * a .ppt's bytes under another name, as PowerPoint 97–2003 saved them.
 */
import JSZip from "jszip";

const MAIN = "application/vnd.openxmlformats-officedocument.presentationml";

/** The main part's content type for each kind. */
export const PPTX_MAIN_TYPES = {
  presentation: `${MAIN}.presentation.main+xml`,
  slideshow: `${MAIN}.slideshow.main+xml`,
  template: `${MAIN}.template.main+xml`,
} as const;

/**
 * The .pptx as a Show (`slideshow`) or template (`template`): its main
 * part's content type swapped, every other byte of every part kept. Throws
 * when the package does not declare a presentation main part, so a proof
 * never converts a file that is not what it is named.
 */
export async function retagPptx(
  pptx: Uint8Array,
  kind: "slideshow" | "template",
): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(pptx);
  const types = await zip.file("[Content_Types].xml")?.async("string");
  if (!types || !types.includes(PPTX_MAIN_TYPES.presentation))
    throw new Error("not a .pptx: no presentation main part");
  zip.file(
    "[Content_Types].xml",
    types.split(PPTX_MAIN_TYPES.presentation).join(PPTX_MAIN_TYPES[kind]),
  );
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

export interface SlidePdfExpectation {
  pages: number;
  words: readonly string[];
  absent?: readonly string[];
  /**
   * Word → the 0-based page it must FIRST appear on (review of
   * powerpoint-to-pdf#3, 2026-11-29): where the notes pages land, which a
   * page count and a word list cannot tell apart.
   */
  firstPage?: Readonly<Record<string, number>>;
}

/**
 * Did a PDF print exactly `expected` pages, holding every word in `words`
 * and none of `absent`, each `firstPage` word first on its page? The
 * detail names what failed, never document text beyond the fixture's own
 * proof words.
 */
export function slidePdfVerdict(
  pages: readonly string[],
  expected: SlidePdfExpectation,
): { ok: boolean; detail: string } {
  const text = pages.join("\n");
  const missing = expected.words.filter((w) => !text.includes(w));
  const present = (expected.absent ?? []).filter((w) => text.includes(w));
  const misplaced = Object.entries(expected.firstPage ?? {})
    .map(([word, want]) => ({
      word,
      want,
      got: pages.findIndex((p) => p.includes(word)),
    }))
    .filter(({ want, got }) => got !== want)
    .map(
      ({ word, want, got }) =>
        `${JSON.stringify(word)} first on page ${got < 0 ? "none" : got + 1} (want ${want + 1})`,
    );
  const ok =
    pages.length === expected.pages &&
    missing.length === 0 &&
    present.length === 0 &&
    misplaced.length === 0;
  return {
    ok,
    detail: `${pages.length} page(s) (want ${expected.pages})${missing.length ? `; missing ${JSON.stringify(missing)}` : ""}${present.length ? `; should not print ${JSON.stringify(present)}` : ""}${misplaced.length ? `; ${misplaced.join("; ")}` : ""}`,
  };
}

/** One notes-and-hidden-slides run of the in-image proof. */
export interface SlideExportProofCase {
  label: string;
  /** Which file the deck is sent as: the .odp itself, or the image's .pptx of it. */
  container: "odp" | "pptx";
  slides: { notes: boolean; hidden: boolean };
  expected: SlidePdfExpectation;
}

/**
 * The runs `pnpm worker:office-input-proof` makes for Include speaker
 * notes and Include hidden slides (audit wave 2 powerpoint-to-pdf#3), here
 * so their expectations are unit-tested where no LibreOffice runs. With
 * notes, LibreOffice prints every slide first and then one notes page per
 * printed slide (the page copy says "after all the slides"), so the note's
 * words must FIRST appear on the page after the last slide. Each choice
 * runs on the .odp; notes, and notes with hidden slides, run on the
 * image's .pptx of the same deck as well (review finding 8: PowerPoint
 * files are what most people upload).
 */
export function slideExportProofCases(words: {
  slides: readonly string[];
  hidden: number;
  note: string;
}): SlideExportProofCase[] {
  const all = [...words.slides];
  const hiddenWord = all[words.hidden]!;
  const visible = all.filter((_, i) => i !== words.hidden);
  const make = (
    label: string,
    container: "odp" | "pptx",
    notes: boolean,
    hidden: boolean,
  ): SlideExportProofCase => {
    const printed = hidden ? all : visible;
    return {
      label: `${label} (${container})`,
      container,
      slides: { notes, hidden },
      expected: {
        pages: printed.length * (notes ? 2 : 1),
        words: notes ? [...printed, words.note] : printed,
        absent: [
          ...(hidden ? [] : [hiddenWord]),
          ...(notes ? [] : [words.note]),
        ],
        ...(notes ? { firstPage: { [words.note]: printed.length } } : {}),
      },
    };
  };
  return [
    make("neither", "odp", false, false),
    make("hidden slides", "odp", false, true),
    make("speaker notes", "odp", true, false),
    make("both", "odp", true, true),
    make("speaker notes", "pptx", true, false),
    make("both", "pptx", true, true),
  ];
}
