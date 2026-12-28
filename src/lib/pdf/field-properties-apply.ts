import type { PDFDocument, PDFField } from "pdf-lib";
import {
  AUTO_FONT_SIZE,
  MAX_FIELD_FONT_SIZE,
  MIN_FIELD_FONT_SIZE,
  formatScripts,
  matchesDatePattern,
  quaddingOf,
  type FieldAlignment,
  type FieldFormat,
} from "./field-properties";
import type { PdfLibModule } from "./pdf-lib";

/**
 * Writing Create Fillable Forms' per-field properties (audit create-forms#5,
 * 2026-11-29) into a new field, and the checks that come first. Its own
 * chunk: `createFormFields` imports it only when a field carries one, so the
 * builder page's first load does not grow for it.
 */

/** The properties as a new field's spec carries them (all optional). */
export interface FieldPropertySpec {
  type: string;
  maxLength?: number;
  multiline?: boolean;
  defaultValue?: string;
  required?: boolean;
  readOnly?: boolean;
  tooltip?: string;
  fontSize?: number;
  alignment?: FieldAlignment;
  comb?: boolean;
  format?: FieldFormat;
}

const DRAWS_TEXT = new Set(["text", "dropdown", "optionlist"]);

/** Every reason a reader could not honour this field's properties, in words. */
export function propertyProblems(spec: FieldPropertySpec): string[] {
  const out: string[] = [];
  if (
    DRAWS_TEXT.has(spec.type) &&
    spec.fontSize !== undefined &&
    spec.fontSize !== AUTO_FONT_SIZE &&
    !(
      spec.fontSize >= MIN_FIELD_FONT_SIZE &&
      spec.fontSize <= MAX_FIELD_FONT_SIZE
    )
  ) {
    out.push(
      `Font size must be Auto, or from ${MIN_FIELD_FONT_SIZE} to ${MAX_FIELD_FONT_SIZE} pt.`,
    );
  }
  // Comb boxes: one per character, so a reader needs the count, and they
  // lay out one line.
  if (spec.type === "text" && spec.comb) {
    if (spec.maxLength === undefined) {
      out.push("Comb boxes need a max length: one box for each character.");
    } else if (spec.multiline) {
      out.push("Comb boxes can't be used with multiple lines.");
    }
  }
  // A pre-filled value must already read the way its format shows it.
  const value = spec.defaultValue?.trim();
  if (spec.type === "text" && spec.format && value) {
    if (spec.format.kind === "number" && !/^-?\d+(\.\d+)?$/.test(value)) {
      out.push(`Default text "${value}" is not a number.`);
    }
    if (
      spec.format.kind === "date" &&
      !matchesDatePattern(value, spec.format.pattern)
    ) {
      out.push(
        `Default text "${value}" is not a date in ${spec.format.pattern}.`,
      );
    }
  }
  return out;
}

/** Does this spec carry any property at all? */
export function hasProperties(spec: FieldPropertySpec): boolean {
  return (
    spec.required !== undefined ||
    spec.readOnly !== undefined ||
    spec.tooltip !== undefined ||
    spec.fontSize !== undefined ||
    spec.alignment !== undefined ||
    spec.comb !== undefined ||
    spec.format !== undefined
  );
}

type DaField = {
  acroField: {
    getDefaultAppearance(): string | undefined;
    setDefaultAppearance(da: string): void;
  };
};

/**
 * What must be set BEFORE `addToPage`, which draws the appearance from it:
 * comb boxes, alignment, and the font size in the field's /DA.
 */
export function beforeAddToPage(
  field: PDFField,
  spec: FieldPropertySpec,
  lib: PdfLibModule,
): void {
  if (field instanceof lib.PDFTextField) {
    if (spec.comb) field.enableCombing();
    if (spec.alignment) {
      const { TextAlignment } = lib;
      field.setAlignment(
        [TextAlignment.Left, TextAlignment.Center, TextAlignment.Right][
          quaddingOf(spec.alignment)
        ]!,
      );
    }
  }
  if (DRAWS_TEXT.has(spec.type) && spec.fontSize !== undefined)
    (field as unknown as DaField).acroField.setDefaultAppearance(
      `/Helv ${spec.fontSize} Tf 0 g`,
    );
}

/**
 * What is set AFTER `addToPage`: Auto's 0 back into /DA (pdf-lib writes the
 * size it fitted to the still EMPTY box there when it draws, and whoever
 * fills the field must fit the text again; a size nobody touched is Auto, as
 * its card says), required, read-only, the tooltip, and the
 * format's scripts. The tooltip goes on the field AND each widget: the spec
 * puts /TU on the field, and pdf.js reads it from the widget only (measured:
 * an empty `alternativeText` with /TU on the parent alone).
 */
export function afterAddToPage(
  field: PDFField,
  spec: FieldPropertySpec,
  lib: PdfLibModule,
  doc: PDFDocument,
): void {
  const { PDFHexString, PDFName } = lib;
  if (
    DRAWS_TEXT.has(spec.type) &&
    (spec.fontSize ?? AUTO_FONT_SIZE) === AUTO_FONT_SIZE
  ) {
    const da = (field as unknown as DaField).acroField;
    da.setDefaultAppearance(
      (da.getDefaultAppearance() ?? "").replace(
        /(\/\S+\s+)[\d.]+(\s+Tf)/,
        (_, font: string, op: string) => `${font}${AUTO_FONT_SIZE}${op}`,
      ),
    );
  }
  if (spec.required) field.enableRequired();
  if (spec.readOnly) field.enableReadOnly();
  const tooltip = spec.tooltip?.trim();
  if (tooltip)
    for (const holder of [field.acroField, ...field.acroField.getWidgets()])
      holder.dict.set(PDFName.of("TU"), PDFHexString.fromText(tooltip));
  if (spec.type === "text" && spec.format) {
    const { F, K } = formatScripts(spec.format);
    const script = (js: string) =>
      doc.context.obj({ S: "JavaScript", JS: PDFHexString.fromText(js) });
    field.acroField.dict.set(
      PDFName.of("AA"),
      doc.context.obj({ F: script(F), K: script(K) }),
    );
  }
}

/** {@link propertyProblems} over every spec, as the engine reports errors. */
export function specProblems(
  specs: readonly (FieldPropertySpec & { name: string })[],
): { index: number; name: string; message: string }[] {
  return specs.flatMap((spec, index) =>
    propertyProblems(spec).map((message) => ({
      index,
      name: spec.name.trim(),
      message,
    })),
  );
}
