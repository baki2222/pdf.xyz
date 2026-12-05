/**
 * Create Fillable Forms' per-field properties (audit create-forms#5,
 * 2026-11-29): required, read-only, a tooltip, font size (or auto),
 * alignment, comb boxes, and a date or number format.
 *
 * A leaf, so the engine that writes them, the builder that offers them and
 * the tool page that describes them read one list. The format scripts are
 * the Acrobat form-script calls (`AFDate_FormatEx`, `AFNumber_Format` and
 * their keystroke twins) that readers which run form scripts already ship;
 * a reader that does not run them shows the field as plain text. The page
 * says so.
 */

/** Text alignment as the builder offers it; the PDF's /Q is the index. */
export const FIELD_ALIGNMENTS = [
  { id: "left", label: "Left" },
  { id: "center", label: "Centre" },
  { id: "right", label: "Right" },
] as const;

export type FieldAlignment = (typeof FIELD_ALIGNMENTS)[number]["id"];

/** /Q for an alignment: 0 left, 1 centre, 2 right. */
export function quaddingOf(alignment: FieldAlignment): 0 | 1 | 2 {
  return FIELD_ALIGNMENTS.findIndex((a) => a.id === alignment) as 0 | 1 | 2;
}

/** The date layouts a date format can use, as typed into the field. */
export const DATE_PATTERNS = [
  "dd/mm/yyyy",
  "mm/dd/yyyy",
  "yyyy-mm-dd",
] as const;

export type DatePattern = (typeof DATE_PATTERNS)[number];

/** Decimal places a number format can keep. */
export const NUMBER_DECIMALS = [0, 2] as const;

export type NumberDecimals = (typeof NUMBER_DECIMALS)[number];

export type FieldFormat =
  | { kind: "date"; pattern: DatePattern }
  | { kind: "number"; decimals: NumberDecimals };

/** "Auto" is font size 0, which tells a reader to fit the text to the box. */
export const AUTO_FONT_SIZE = 0;
/** The smallest and largest fixed font sizes the builder accepts, in points. */
export const MIN_FIELD_FONT_SIZE = 6;
export const MAX_FIELD_FONT_SIZE = 72;

/** The fixed sizes the builder offers after Auto, in points. */
export const FIELD_FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 24] as const;

/**
 * The two scripts a format writes into the field's /AA: F formats what is
 * shown, K checks each keystroke. Built from the pattern, never typed per
 * case, so a new pattern cannot ship a format with no keystroke check.
 */
export function formatScripts(format: FieldFormat): { F: string; K: string } {
  if (format.kind === "date") {
    const arg = JSON.stringify(format.pattern);
    return {
      F: `AFDate_FormatEx(${arg});`,
      K: `AFDate_KeystrokeEx(${arg});`,
    };
  }
  // sepStyle 0 (1,234.56), negStyle 0 (minus sign), no currency.
  const args = `${format.decimals}, 0, 0, 0, "", true`;
  return {
    F: `AFNumber_Format(${args});`,
    K: `AFNumber_Keystroke(${args});`,
  };
}

/** Does `text` read as a date in `pattern`? (A pre-filled default is checked.) */
export function matchesDatePattern(
  text: string,
  pattern: DatePattern,
): boolean {
  const shape = pattern
    .replace("dd", "(\\d{2})")
    .replace("mm", "(\\d{2})")
    .replace("yyyy", "(\\d{4})");
  const match = new RegExp(`^${shape}$`).exec(text.trim());
  if (!match) return false;
  const parts = pattern.split(/[/-]/);
  const at = (key: string) => Number(match[parts.indexOf(key) + 1]);
  const day = at("dd");
  const month = at("mm");
  const year = at("yyyy");
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}
