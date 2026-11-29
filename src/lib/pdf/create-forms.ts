import { PdfEngineError } from "./engine";
import {
  applyFieldEdits,
  namesAfterEdits,
  readExistingFields,
  validateFieldEdits,
  type ExistingField,
  type ExistingFieldEdit,
} from "./existing-fields";
import { RADIO_STACK_GAP, fieldBoxes, type FieldBox } from "./field-boxes";
import { outputName } from "./files";
import { repairFieldTree } from "./form-tree";
import { displayedSize, pageFrame, toContentSpace } from "./page-frame";
import { loadPdfLib } from "./pdf-lib";
import { loadPdf, stampProducer } from "./stamp";
import { assertFormFieldTextDrawable } from "./unicode-font";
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
import {
  FIELD_TYPE_LABELS,
  NEW_FIELD_TYPES,
  type NewFieldType,
} from "./offered-kinds";

/**
 * Pure, in-browser AcroForm *creation* built on pdf-lib only — no uploads, no
 * worker. Given an existing PDF and a list of field specs, it adds classic
 * AcroForm widgets (text inputs, checkboxes, dropdowns, radio groups, and option
 * lists) at caller-supplied coordinates and saves a new, fillable PDF.
 *
 * HONEST SCOPE: this creates the five classic AcroForm field types pdf-lib can
 * build and render reliably, with no arbitrary rich styling (fonts, borders,
 * colors). The engine takes numeric coordinates in PDF points and nothing
 * else; the builder's page preview (create-forms-preview.tsx, since
 * 2026-11-17) and Find fields (create-forms-detect.tsx, since 2026-11-18)
 * only SET those numbers — a click, a drag or an arrow key writes X and Y on
 * the card, an added suggestion becomes a card with its numbers filled in,
 * and this engine is handed the cards. It does NOT
 * create signature fields — Edit PDF's Forms group drags those out, as an
 * unsigned `/Sig` widget written through pdf-lib (editor/model.ts; until
 * 2026-11-07 this said pdf-lib could not render one, audit create-forms#1) —
 * and it does NOT produce XFA (dynamic XML) forms — only the classic AcroForm
 * dictionary every viewer understands. Coordinates are measured in PDF points
 * (1pt = 1/72") from the *bottom-left* corner of the page AS A READER SEES IT:
 * the visible (crop) box, turned by the page's `/Rotate`. They are mapped into
 * pdf-lib's unrotated draw space through page-frame.ts, and each widget is
 * given the page's rotation so its contents read upright.
 */

/*
 * The field kinds this tool can create, their labels, and the order the builder
 * offers them live in the `offered-kinds` leaf, so the tool page's count reads
 * the same list the builder iterates. Re-exported here for existing importers.
 */
export { FIELD_TYPE_LABELS, NEW_FIELD_TYPES, type NewFieldType };

/** A stable, human-facing label for a field type. */
export function describeFieldType(type: NewFieldType): string {
  return FIELD_TYPE_LABELS[type];
}

/*
 * The radio stack's default gap and the boxes every field occupies live in
 * the `field-boxes` leaf, which the builder's page preview reads too (see
 * there). Re-exported here for existing importers.
 */
export { RADIO_STACK_GAP };

/** Tolerance (points) when checking a field fits within the page box. */
const BOUND_EPS = 0.5;

/** Geometry shared by every field: where it sits on the page, in points. */
export interface NewFieldPlacement {
  /** 1-based page number the field is placed on. */
  page: number;
  /** Lower-left X in PDF points, measured from the page's bottom-left corner. */
  x: number;
  /** Lower-left Y in PDF points, measured from the page's bottom-left corner. */
  y: number;
  /** Width in points. For radio groups this is the size of a single button. */
  width: number;
  /** Height in points. For radio groups this is the size of a single button. */
  height: number;
}

/**
 * What any new field can carry besides its kind (audit create-forms#5,
 * 2026-11-29): the reader asks for it before saving, keeps it from being
 * changed, or shows a tooltip over it.
 */
export interface NewFieldProperties {
  /** The reader asks for an answer before the form is submitted. */
  required?: boolean;
  /** Shown, but not changeable in a reader. */
  readOnly?: boolean;
  /** Shown when the pointer rests on the field (/TU). */
  tooltip?: string;
}

/** Text, dropdown and list fields draw text, so they take a size. */
export interface NewTextStyle {
  /** Points; 0 is Auto (fit to the box). Unset keeps pdf-lib's own fit. */
  fontSize?: number;
}

export interface NewTextField
  extends NewFieldPlacement, NewFieldProperties, NewTextStyle {
  type: "text";
  name: string;
  /** Pre-filled text value. */
  defaultValue?: string;
  /** Allow multiple lines of text. */
  multiline?: boolean;
  /** Cap the number of characters a user may enter. */
  maxLength?: number;
  alignment?: FieldAlignment;
  /** One box per character, spread across the field; needs `maxLength`. */
  comb?: boolean;
  /** A date or number format, run by readers that run form scripts. */
  format?: FieldFormat;
}

export interface NewCheckBoxField
  extends NewFieldPlacement, NewFieldProperties {
  type: "checkbox";
  name: string;
  /** Whether the box starts checked. */
  checked?: boolean;
}

export interface NewDropdownField
  extends NewFieldPlacement, NewFieldProperties, NewTextStyle {
  type: "dropdown";
  name: string;
  /** Selectable options; at least one is required. */
  options: string[];
  /** Preselected option (must be one of `options` unless `editable`). */
  defaultValue?: string;
  /** Combo box: also accept free-typed values outside the option list. */
  editable?: boolean;
  // No `multiselect`: a dropdown is a combo box, and viewers ignore
  // MultiSelect on one (pdf.js sets `multiple` only when NOT a combo; Acrobat
  // offers no such option). Several selections are a list box's job.
}

export interface NewOptionListField
  extends NewFieldPlacement, NewFieldProperties, NewTextStyle {
  type: "optionlist";
  name: string;
  /** Selectable options; at least one is required. */
  options: string[];
  /** Preselected option (must be one of `options`). */
  defaultValue?: string;
  /** Allow selecting more than one option. */
  multiselect?: boolean;
}

export interface NewRadioField extends NewFieldPlacement, NewFieldProperties {
  type: "radio";
  name: string;
  /** The mutually-exclusive choices; at least two are required. */
  options: string[];
  /** Preselected option (must be one of `options`). */
  defaultValue?: string;
  /** Vertical gap in points between stacked buttons (defaults to {@link RADIO_STACK_GAP}). */
  gap?: number;
}

/** A single field to add to a PDF, discriminated by `type`. */
export type NewFormField =
  | NewTextField
  | NewCheckBoxField
  | NewDropdownField
  | NewOptionListField
  | NewRadioField;

/** Fields whose meaning is driven by a list of options. */
type ChoiceField = NewDropdownField | NewOptionListField | NewRadioField;

function isChoiceField(spec: NewFormField): spec is ChoiceField {
  return (
    spec.type === "dropdown" ||
    spec.type === "optionlist" ||
    spec.type === "radio"
  );
}

/**
 * The displayed size of one page, in points — the visible (crop) box, with
 * width and height swapped on a page turned a quarter by `/Rotate`.
 */
export interface PageDimensions {
  width: number;
  height: number;
}

/** Everything the builder needs to validate specs before creating anything. */
export interface NewFormContext {
  pageCount: number;
  /** Each page's size (points), in document order. */
  pageSizes: PageDimensions[];
  /** Names already used by the PDF's existing form fields (reserved). */
  existingNames: string[];
  /**
   * The existing fields with where each is drawn, for the builder's list of
   * them (audit create-forms#6).
   */
  existingFields: ExistingField[];
}

/** A validation problem with one field spec (or the form as a whole). */
export interface FieldSpecError {
  /** Index of the offending spec in the input list; -1 for a form-level issue. */
  index: number;
  /** The field's name, when it has one. */
  name?: string;
  /** User-facing description of the problem. */
  message: string;
}

export interface CreateFormResult {
  bytes: Uint8Array;
  /** How many fields were created. */
  fieldCount: number;
  /** The names of the created fields, in order. */
  names: string[];
  /** How many fields the PDF already had were changed or deleted. */
  edited: number;
}

/** A sensible download name for the created form, derived from the source. */
export function createdFormOutputName(sourceName: string): string {
  return outputName(sourceName || "document", "form");
}

/** Split a textarea's contents into options — one per line, blanks dropped. */
export function parseOptions(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

type Placement = FieldBox;

/**
 * PDF field names are hierarchical: a period splits a name into a GROUP and the
 * field inside it, so "address.city" creates a group "address" holding a field
 * "city". A name cannot be both a field and a group — pdf-lib refuses the
 * second of "address" and "address.city", in either order, with a raw library
 * error. Returns the user-facing problem for `name` (the spec at `index`),
 * checked against every other new name and every name the PDF already has, or
 * null when it can coexist with all of them.
 */
function groupClash(
  name: string,
  index: number,
  specs: NewFormField[],
  reserved: ReadonlySet<string>,
): string | null {
  const others: { other: string; inPdf: boolean }[] = [
    ...[...reserved].map((other) => ({ other, inPdf: true })),
    ...specs.flatMap((spec, i) =>
      i === index || !spec.name.trim()
        ? []
        : [{ other: spec.name.trim(), inPdf: false }],
    ),
  ];
  for (const { other, inPdf } of others) {
    const where = inPdf ? " in this PDF" : "";
    if (other.startsWith(`${name}.`)) {
      return `"${name}" is also the group of "${other}"${where} — a period in a field name makes the part before it a group, and a group can't also be a field. Rename one of them.`;
    }
    if (name.startsWith(`${other}.`)) {
      return `"${other}" ${inPdf ? "is already a field in this PDF" : "is also a field here"}, so "${name}" can't use it as a group — a period in a field name makes the part before it a group. Rename one of them.`;
    }
  }
  return null;
}

/**
 * Validate a list of field specs against the target PDF. Returns every problem
 * found (empty array means the specs are safe to create), each tagged with the
 * offending spec's index so a builder UI can show issues inline. Checks: at
 * least one field, non-empty and unique names (including against the PDF's
 * existing fields, and the group/field hierarchy a period in a name creates),
 * in-range pages, positive sizes, on-page placement, per-type
 * option requirements, and default values that match their options.
 */
export function validateFormFields(
  specs: NewFormField[],
  pageSizes: PageDimensions[],
  reservedNames: Iterable<string> = [],
): FieldSpecError[] {
  if (specs.length === 0) {
    return [{ index: -1, message: "Add at least one field to create." }];
  }

  const errors: FieldSpecError[] = [];
  const reserved = new Set(reservedNames);

  // Count trimmed names so duplicates can be flagged on every occurrence.
  const nameCounts = new Map<string, number>();
  for (const spec of specs) {
    const name = spec.name.trim();
    if (name) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }

  specs.forEach((spec, index) => {
    const name = spec.name.trim();
    const push = (message: string) =>
      errors.push(name ? { index, name, message } : { index, message });

    // Name — required and unique.
    if (!name) {
      push("Give this field a name.");
    } else if (reserved.has(name)) {
      push(
        `A field named "${name}" already exists in this PDF — choose another name.`,
      );
    } else if ((nameCounts.get(name) ?? 0) > 1) {
      push(`Duplicate field name "${name}" — names must be unique.`);
    } else if (name.split(".").some((part) => part.length === 0)) {
      push(
        `"${name}" can't be used as a name — a period separates a group from the field inside it, so it can't start or end a name or appear twice in a row.`,
      );
    } else {
      const clash = groupClash(name, index, specs, reserved);
      if (clash) push(clash);
    }

    // Page — a whole number within the document.
    const pageValid =
      Number.isInteger(spec.page) &&
      spec.page >= 1 &&
      spec.page <= pageSizes.length;
    if (!pageValid) {
      push(
        pageSizes.length > 0
          ? `Page ${spec.page} is out of range — this PDF has ${pageSizes.length} page${pageSizes.length === 1 ? "" : "s"}.`
          : `Page ${spec.page} is out of range.`,
      );
    }

    // Size — strictly positive.
    const sizeValid = spec.width > 0 && spec.height > 0;
    if (spec.width <= 0) push("Width must be greater than 0 pt.");
    if (spec.height <= 0) push("Height must be greater than 0 pt.");

    // Placement — every widget box must fit inside the page.
    if (pageValid && sizeValid) {
      const size = pageSizes[spec.page - 1];
      if (size) {
        const fits = fieldBoxes(spec).every(
          (box) =>
            box.x >= 0 &&
            box.y >= 0 &&
            box.x + box.width <= size.width + BOUND_EPS &&
            box.y + box.height <= size.height + BOUND_EPS,
        );
        if (!fits) {
          push(
            `Field extends past page ${spec.page} (${Math.round(size.width)}×${Math.round(size.height)} pt). Adjust its position or size.`,
          );
        }
      }
    }

    // Options — required for choice fields, non-blank, and unique.
    if (isChoiceField(spec)) {
      const opts = spec.options;
      if (spec.type === "radio" && opts.length < 2) {
        push("A radio group needs at least two options.");
      } else if (spec.type !== "radio" && opts.length < 1) {
        push(`${describeFieldType(spec.type)} needs at least one option.`);
      }
      if (opts.some((o) => o.trim() === "")) {
        push("Options can't be blank.");
      }
      const seen = new Set<string>();
      const dupes = new Set<string>();
      for (const raw of opts) {
        const o = raw.trim();
        if (!o) continue;
        if (seen.has(o)) dupes.add(o);
        seen.add(o);
      }
      if (dupes.size > 0) {
        push(
          `Duplicate option${dupes.size === 1 ? "" : "s"}: ${[...dupes].join(", ")}.`,
        );
      }

      // Default selection must be a real option (unless a combo box).
      const def = spec.defaultValue?.trim();
      const editable = spec.type === "dropdown" && spec.editable === true;
      if (def && !editable && !opts.some((o) => o.trim() === def)) {
        push(`Default value "${def}" isn't one of the options.`);
      }
    }

    // Font size: Auto (0) or a size a reader can draw legibly.
    if (
      (spec.type === "text" ||
        spec.type === "dropdown" ||
        spec.type === "optionlist") &&
      spec.fontSize !== undefined &&
      spec.fontSize !== AUTO_FONT_SIZE &&
      !(
        spec.fontSize >= MIN_FIELD_FONT_SIZE &&
        spec.fontSize <= MAX_FIELD_FONT_SIZE
      )
    ) {
      push(
        `Font size must be Auto, or from ${MIN_FIELD_FONT_SIZE} to ${MAX_FIELD_FONT_SIZE} pt.`,
      );
    }

    // Comb boxes: one per character, so a reader needs the count, and they
    // lay out one line.
    if (spec.type === "text" && spec.comb) {
      if (spec.maxLength === undefined) {
        push("Comb boxes need a max length: one box for each character.");
      } else if (spec.multiline) {
        push("Comb boxes can't be used with multiple lines.");
      }
    }

    // A pre-filled value must already read the way its format shows it.
    if (spec.type === "text" && spec.format && spec.defaultValue?.trim()) {
      const value = spec.defaultValue.trim();
      if (spec.format.kind === "number" && !/^-?\d+(\.\d+)?$/.test(value)) {
        push(`Default text "${value}" is not a number.`);
      }
      if (
        spec.format.kind === "date" &&
        !matchesDatePattern(value, spec.format.pattern)
      ) {
        push(
          `Default text "${value}" is not a date in ${spec.format.pattern}.`,
        );
      }
    }

    // Text-specific limits.
    if (spec.type === "text" && spec.maxLength !== undefined) {
      if (!Number.isInteger(spec.maxLength) || spec.maxLength <= 0) {
        push("Max length must be a positive whole number.");
      } else if (
        spec.defaultValue &&
        spec.defaultValue.length > spec.maxLength
      ) {
        push(
          `Default text is longer than the ${spec.maxLength}-character limit.`,
        );
      }
    }
  });

  return errors;
}

/**
 * Read the details the builder needs from a PDF: how many pages it has, each
 * page's size (for coordinate bounds), and the names of any form fields that
 * already exist (which new fields must not collide with). Loading here also
 * surfaces a friendly error early if the file isn't a readable PDF.
 */
export async function readFormContext(
  bytes: Uint8Array,
): Promise<NewFormContext> {
  const doc = await loadPdf(bytes);
  repairFieldTree(await loadPdfLib(), doc);
  // Sizes AS DISPLAYED, from the same frames createFormFields maps through, so
  // the runner's "Page 1 is W × H pt" and its bounds describe the page the
  // user is measuring on — not the unrotated media box underneath it.
  const pageSizes = doc
    .getPages()
    .map((page) => displayedSize(pageFrame(page)));
  const existingNames = doc
    .getForm()
    .getFields()
    .map((field) => field.getName());
  const existingFields = readExistingFields(
    doc,
    await loadPdfLib(),
    doc.getPages().map(pageFrame),
  );
  return {
    pageCount: pageSizes.length,
    pageSizes,
    existingNames,
    existingFields,
  };
}

function summarizeErrors(errors: FieldSpecError[]): string {
  const first = errors[0]?.message ?? "The form fields are invalid.";
  if (errors.length === 1) return `Can't create the form: ${first}`;
  const rest = errors.length - 1;
  return `Can't create the form: ${first} (and ${rest} more issue${rest === 1 ? "" : "s"}).`;
}

/**
 * Add the given fields to an existing PDF and save a new, fillable document.
 * Coordinates are PDF points from each page's bottom-left corner. Specs are
 * validated first (against the loaded PDF's pages and existing field names); an
 * invalid spec throws a typed, user-facing {@link PdfEngineError} rather than
 * producing a corrupt form. The source PDF's own pages and any existing fields
 * are preserved untouched: appearances are drawn for the NEW fields only, and
 * the save does not regenerate anyone else's (see the save call).
 */
export async function createFormFields(
  bytes: Uint8Array,
  specs: NewFormField[],
  /** Changes to the fields the PDF already has (audit create-forms#6). */
  edits: readonly ExistingFieldEdit[] = [],
): Promise<CreateFormResult> {
  const doc = await loadPdf(bytes);
  const lib = await loadPdfLib();
  const { degrees } = lib;
  repairFieldTree(lib, doc);
  const pages = doc.getPages();
  const frames = pages.map(pageFrame);
  const pageSizes = frames.map(displayedSize);
  const form = doc.getForm();
  const existing = readExistingFields(doc, lib, frames);
  // New names are checked against the names the PDF will have AFTER the
  // edits: a deleted field frees its name, a renamed one takes its new one.
  const existingNames = namesAfterEdits(existing, edits);

  const errors =
    specs.length === 0 && edits.length > 0
      ? []
      : validateFormFields(specs, pageSizes, existingNames);
  if (errors.length > 0) {
    throw new PdfEngineError(summarizeErrors(errors));
  }
  const editErrors = validateFieldEdits(
    existing,
    edits,
    pageSizes,
    specs.map((spec) => spec.name.trim()),
  );
  if (editErrors.length > 0) {
    throw new PdfEngineError(
      summarizeErrors(editErrors.map((e) => ({ index: -1, ...e }))),
    );
  }

  // Every string that will end up inside a field's appearance stream: a text
  // field's default, and a dropdown's or list's options (a dropdown draws its
  // selection, a list draws every option). Checked here, before a single
  // widget is added, because the failure otherwise surfaces from pdf-lib's
  // appearance drawing (`addToPage`) as a raw `WinAnsi cannot encode` with the
  // form half-built. NOT checked, since audit #39 (2026-11-06): field names
  // (pdf-lib writes /T as UTF-16) and radio options (UTF-16 /Opt; a radio or
  // checkbox draws no text). Refusing them blocked a Cyrillic "Согласие" or a
  // "Да / Нет" group for no reason. Pinned both ways in create-forms.test.ts.
  assertFormFieldTextDrawable(
    specs.flatMap((spec) => {
      switch (spec.type) {
        case "text":
          return spec.defaultValue ? [spec.defaultValue] : [];
        case "dropdown":
        case "optionlist":
          return [...spec.options, spec.defaultValue ?? ""];
        default:
          return [];
      }
    }),
  );

  const { PDFHexString, PDFName, TextAlignment } = lib;
  /**
   * Font size goes in the field's /DA BEFORE `addToPage`, which draws the
   * appearance from it. pdf-lib writes its own fitted size back into /DA
   * when it draws; Auto is put back to 0 afterwards, so a reader that redraws
   * the field fits the text again instead of keeping pdf-lib's one size.
   */
  const presize = (
    field: { acroField: { setDefaultAppearance(da: string): void } },
    fontSize: number | undefined,
  ) => {
    if (fontSize !== undefined)
      field.acroField.setDefaultAppearance(`/Helv ${fontSize} Tf 0 g`);
  };
  const keepAuto = (
    field: {
      acroField: {
        getDefaultAppearance(): string | undefined;
        setDefaultAppearance(da: string): void;
      };
    },
    fontSize: number | undefined,
  ) => {
    if (fontSize !== AUTO_FONT_SIZE) return;
    const da = field.acroField.getDefaultAppearance() ?? "";
    field.acroField.setDefaultAppearance(
      da.replace(/(\/\S+\s+)[\d.]+(\s+Tf)/, `$1${AUTO_FONT_SIZE}$2`),
    );
  };
  /**
   * Required, read-only and the tooltip: field-level, any kind. The tooltip
   * is written on the field AND on each of its widgets: the spec puts /TU on
   * the field, and pdf.js reads it from the widget only (measured: an empty
   * `alternativeText` with /TU on the parent alone).
   */
  const properties = (
    field: {
      enableRequired(): void;
      enableReadOnly(): void;
      acroField: {
        dict: { set(key: unknown, value: unknown): void };
        getWidgets(): { dict: { set(key: unknown, value: unknown): void } }[];
      };
    },
    spec: NewFieldProperties,
  ) => {
    if (spec.required) field.enableRequired();
    if (spec.readOnly) field.enableReadOnly();
    const tooltip = spec.tooltip?.trim();
    if (!tooltip) return;
    for (const holder of [field.acroField, ...field.acroField.getWidgets()])
      holder.dict.set(PDFName.of("TU"), PDFHexString.fromText(tooltip));
  };

  const edited = applyFieldEdits(doc, lib, frames, edits);

  for (const spec of specs) {
    const page = pages[spec.page - 1];
    const frame = frames[spec.page - 1];
    if (!page || !frame) continue; // Unreachable after validation; satisfies the type checker.
    const name = spec.name.trim();
    // The user's box is in the DISPLAYED frame. pdf-lib takes the widget's
    // lower-left ANCHOR plus a rotation and turns the box about that anchor
    // itself (`rotateRectangle`), so only the anchor is mapped here — mapping
    // the whole rectangle as well would turn it twice. The same rotation lands
    // in the widget's /MK /R, which cancels the page's /Rotate so the field's
    // contents read upright to the viewer.
    const place = (at: Placement) => ({
      ...toContentSpace({ x: at.x, y: at.y }, frame),
      width: at.width,
      height: at.height,
      rotate: degrees(frame.rotation),
    });
    const box = place(spec);

    switch (spec.type) {
      case "text": {
        const field = form.createTextField(name);
        if (spec.multiline) field.enableMultiline();
        if (spec.maxLength !== undefined) field.setMaxLength(spec.maxLength);
        if (spec.comb) field.enableCombing();
        if (spec.alignment) {
          const q = quaddingOf(spec.alignment);
          field.setAlignment(
            [TextAlignment.Left, TextAlignment.Center, TextAlignment.Right][q]!,
          );
        }
        presize(field, spec.fontSize);
        if (spec.defaultValue) field.setText(spec.defaultValue);
        field.addToPage(page, box);
        keepAuto(field, spec.fontSize);
        properties(field, spec);
        if (spec.format) {
          const { F, K } = formatScripts(spec.format);
          const script = (js: string) =>
            doc.context.obj({
              S: "JavaScript",
              JS: PDFHexString.fromText(js),
            });
          field.acroField.dict.set(
            PDFName.of("AA"),
            doc.context.obj({ F: script(F), K: script(K) }),
          );
        }
        break;
      }
      case "checkbox": {
        const field = form.createCheckBox(name);
        field.addToPage(page, box);
        // AFTER addToPage: `check()` sets /V and turns each EXISTING widget's
        // /AS on, and `addToPage` creates its widget with /AS /Off. Checked
        // first, the box carried /V /Yes with /AS /Off — "starts checked" in
        // the data, drawn unchecked by any viewer that paints /AS.
        if (spec.checked) field.check();
        properties(field, spec);
        break;
      }
      case "dropdown": {
        const field = form.createDropdown(name);
        field.addOptions(spec.options);
        if (spec.editable) field.enableEditing();
        if (spec.defaultValue) field.select(spec.defaultValue);
        presize(field, spec.fontSize);
        field.addToPage(page, box);
        keepAuto(field, spec.fontSize);
        properties(field, spec);
        break;
      }
      case "optionlist": {
        const field = form.createOptionList(name);
        field.addOptions(spec.options);
        if (spec.multiselect) field.enableMultiselect();
        if (spec.defaultValue) field.select(spec.defaultValue);
        presize(field, spec.fontSize);
        field.addToPage(page, box);
        keepAuto(field, spec.fontSize);
        properties(field, spec);
        break;
      }
      case "radio": {
        const field = form.createRadioGroup(name);
        // Each stacked button's box is in the displayed frame too; map each.
        const boxes = fieldBoxes(spec);
        spec.options.forEach((option, i) => {
          const at = boxes[i];
          if (at) field.addOptionToPage(option, page, place(at));
        });
        if (spec.defaultValue) field.select(spec.defaultValue);
        properties(field, spec);
        break;
      }
    }
  }

  stampProducer(doc);
  // `updateFieldAppearances: false`: pdf-lib's default regenerates EVERY field
  // lacking an appearance, the PDF's existing ones included — redrawing them in
  // Helvetica, and throwing a raw `WinAnsi cannot encode` on an existing value
  // in Bengali or CJK (common from generators that set NeedAppearances and omit
  // /AP). Existing fields stay as they came. The NEW fields need nothing from
  // the save: each one's appearance is drawn by `addToPage`, AFTER its text or
  // selection is set, and a checkbox or radio only flips /AS between on/off
  // streams its widgets already have. Reorder a setter below `addToPage` and
  // that field ships blank — "each new field shows its starting value" in
  // create-forms.pdfjs.test.ts is the check.
  const out = await doc.save({ updateFieldAppearances: false });
  return {
    bytes: out,
    fieldCount: specs.length,
    names: specs.map((spec) => spec.name.trim()),
    edited,
  };
}
