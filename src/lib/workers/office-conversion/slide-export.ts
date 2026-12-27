/**
 * PowerPoint to PDF's two export choices (audit wave 2 powerpoint-to-pdf#3,
 * 2026-11-29): Include speaker notes and Include hidden slides.
 *
 * LibreOffice's default Impress PDF export leaves both out, and until this
 * date the page said there was no option for either. Both are filter
 * options of the same export, `impress_pdf_Export`: `ExportNotesPages` adds,
 * after all the slides, a notes page for each printed slide (the slide
 * again, with its speaker notes under it), and `ExportHiddenSlides` prints the slides marked hidden. They
 * reach LibreOffice as JSON filter options on `--convert-to`, LibreOffice
 * 7.4's syntax, which the worker image's Debian bookworm ships (as
 * `CALC_SINGLE_PAGE_SHEETS_TARGET` already does for Excel to PDF).
 *
 * The panel offers the two boxes only while the live worker proves
 * `pptExportOptions`; an older image would ignore the keys and print the
 * default. Pure strings and plain functions: safe for the panel's chunk.
 */

export const INCLUDE_NOTES_OPTION = "includeSpeakerNotes";
export const INCLUDE_HIDDEN_SLIDES_OPTION = "includeHiddenSlides";

export const INCLUDE_NOTES_LABEL = "Include speaker notes";
export const INCLUDE_NOTES_HINT =
  "After all the slides, adds a notes page for each one: the slide again, with its speaker notes under it.";
export const INCLUDE_HIDDEN_SLIDES_LABEL = "Include hidden slides";
export const INCLUDE_HIDDEN_SLIDES_HINT =
  "Prints the slides marked hidden in the deck as well, in their place.";

/**
 * Notes pages and a handout (`src/lib/pdf/deck-handout-options.ts`) exclude
 * each other, as they do in PowerPoint's print dialog: said under whichever
 * of the two is off because the other is chosen.
 */
export const NOTES_OR_HANDOUT =
  "Choose notes pages or a handout, not both: the notes pages follow the slides in the same PDF, and a handout would shrink them like slides.";
/** Beside the converted PDF when its handout could not be made. */
export const HANDOUT_FAILED =
  "The handout could not be made, so this is the PDF with one slide per page.";
/** Under a batch that has ended: another layout costs no second upload. */
export const HANDOUT_AGAIN =
  "To change the handout, or to have one slide per page, press Run again and choose. The converted decks are still in this tab, so they are not uploaded again.";

export interface SlideExport {
  notes: boolean;
  hidden: boolean;
}

/** True when LibreOffice must be asked for more than its default export. */
export function needsSlideExport(slides: SlideExport | undefined): boolean {
  return !!slides && (slides.notes || slides.hidden);
}

export type SlideExportParse =
  { ok: true; value: SlideExport } | { ok: false; message: string };

/**
 * Read the two options from a job's raw option bag. Absent is off; any value
 * other than a boolean is refused rather than coerced, because "the string
 * 'false'" read as truthy would change a user's output.
 */
export function parseSlideExport(
  options: Record<string, unknown>,
): SlideExportParse {
  const notes = options[INCLUDE_NOTES_OPTION];
  const hidden = options[INCLUDE_HIDDEN_SLIDES_OPTION];
  for (const [key, value] of [
    [INCLUDE_NOTES_OPTION, notes],
    [INCLUDE_HIDDEN_SLIDES_OPTION, hidden],
  ] as const)
    if (value !== undefined && typeof value !== "boolean")
      return {
        ok: false,
        message: `\`options.${key}\` must be true or false.`,
      };
  return {
    ok: true,
    value: { notes: notes === true, hidden: hidden === true },
  };
}

/**
 * What follows `--convert-to` for a deck with either choice: LibreOffice's
 * Impress PDF export with exactly the asked-for filter options. No shell
 * sees this string: `execFile` passes it as one argument.
 */
export function impressPdfTarget(slides: SlideExport): string {
  const data: Record<string, { type: "boolean"; value: "true" }> = {};
  if (slides.notes) data.ExportNotesPages = { type: "boolean", value: "true" };
  if (slides.hidden)
    data.ExportHiddenSlides = { type: "boolean", value: "true" };
  return `pdf:impress_pdf_Export:${JSON.stringify(data)}`;
}

/**
 * The panel's checkboxes, as a list it maps over, each keyed by its own
 * option, so `tick-label-claims.test.ts` reads the labels the panel renders
 * from here, not typed copies of them.
 */
export const SLIDE_EXPORT_CHECKBOXES = [
  {
    option: INCLUDE_NOTES_OPTION,
    label: INCLUDE_NOTES_LABEL,
    hint: INCLUDE_NOTES_HINT,
  },
  {
    option: INCLUDE_HIDDEN_SLIDES_OPTION,
    label: INCLUDE_HIDDEN_SLIDES_LABEL,
    hint: INCLUDE_HIDDEN_SLIDES_HINT,
  },
] as const;
