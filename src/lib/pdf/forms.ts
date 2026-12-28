import {
  PDFArray,
  PDFBool,
  PDFButton,
  PDFCheckBox,
  PDFDict,
  PDFDropdown,
  PDFHexString,
  PDFName,
  PDFOptionList,
  PDFRadioGroup,
  PDFSignature,
  PDFString,
  PDFTextField,
  adjustDimsForRotation,
  cleanText,
  defaultTextFieldAppearanceProvider,
  layoutCombedText,
  lineSplit,
  reduceRotation,
  type PDFField,
  type PDFFont,
} from "pdf-lib";
import { drawFieldIn, drawMissingFields, type AutoTextLib } from "./auto-text";
import {
  drawFieldText,
  embedFieldFaces,
  type FieldFaces,
} from "./form-field-text";
import { repairFieldTree } from "./form-tree";
import { loadPdf, stampProducer } from "./stamp";
import { assertFormFieldTextDrawable } from "./unicode-font";
import { allWinAnsi } from "./winansi";
import type { PDFDocument, PDFForm } from "pdf-lib";

/**
 * Pure, in-browser AcroForm filling built on pdf-lib only — no uploads, no
 * worker. Two responsibilities:
 *
 *  1. `inspectFormFields` reads an existing PDF's AcroForm and returns safe,
 *     display-ready metadata for every field (name, type, current value, and
 *     the options for dropdowns/lists/radio groups).
 *  2. `applyFormValues` writes user-supplied values back into the *existing*
 *     fields and saves a new PDF.
 *
 * HONEST SCOPE: this fills fields that already exist. It never creates form
 * fields, and it does not support XFA forms (the dynamic XML form layer some
 * PDFs carry) — pdf-lib exposes only the classic AcroForm dictionary, so that
 * is exactly what we read and write. Field types pdf-lib cannot safely fill
 * (push buttons, signature fields) are reported as `unsupported` and left
 * untouched. A PDF with no AcroForm fields yields an empty field list — we
 * never fabricate fields or fake a "filled" result.
 */

/** The field kinds we can classify. Everything else is `unsupported`. */
export type FormFieldType =
  "text" | "checkbox" | "radio" | "dropdown" | "optionlist" | "unsupported";

/** Safe, display-ready metadata for a single AcroForm field. */
export interface FormFieldInfo {
  /** The field's fully-qualified AcroForm name (its identity for filling). */
  name: string;
  /** What the form itself calls the field for a person (`/TU`), if it does. */
  label?: string;
  type: FormFieldType;
  /** A stable, human-facing label for the widget kind (e.g. "List box"). */
  widgetLabel: string;
  /** Field is marked read-only — we surface it but never write to it. */
  readOnly: boolean;
  /** Field is marked required in the source form. */
  required: boolean;
  /** Current text value (text fields only). */
  text?: string;
  /** Text field allows multiple lines. */
  multiline?: boolean;
  /** Maximum character length enforced by the field, when set. */
  maxLength?: number;
  /** Current checked state (checkboxes only). */
  checked?: boolean;
  /** Selectable options (radio groups, dropdowns, and option lists). */
  options?: string[];
  /** Currently selected option(s). Radio groups are 0-or-1; lists may be many. */
  selected?: string[];
  /** Dropdown/option-list accepts more than one selection. */
  multiselect?: boolean;
  /** Dropdown (combo box) accepts free-text values outside its option list. */
  editable?: boolean;
}

/** The result of inspecting a PDF's AcroForm. */
export interface FormInspection {
  /** True when the PDF has an AcroForm with at least one field. */
  hasFields: boolean;
  /** Every field pdf-lib exposes, in document order. */
  fields: FormFieldInfo[];
  /** How many fields are of a type we can fill. */
  fillableCount: number;
  /** How many fields are present but of an unsupported type. */
  unsupportedCount: number;
}

/** A value the UI supplies for one field, shaped by that field's type. */
export type FieldValue = string | boolean | string[];

export type FieldApplyStatus = "applied" | "skipped" | "invalid" | "missing";

/** What happened when we tried to write one supplied value. */
export interface FieldApplyOutcome {
  name: string;
  type: FormFieldType;
  status: FieldApplyStatus;
  /** Present for `skipped`/`invalid`/`missing`: why it wasn't applied. */
  detail?: string;
}

export interface ApplyFormValuesOptions {
  /**
   * Bake the filled values into static page content so the result can no longer
   * be edited or cleared in a viewer. Best-effort: if pdf-lib can't flatten a
   * field we keep the filled (still-interactive) document rather than lose the
   * work, and report `flattened: false`.
   */
  flatten?: boolean;
}

export interface FillFormsResult {
  bytes: Uint8Array;
  /** One entry per supplied value, in the order they were provided. */
  outcomes: FieldApplyOutcome[];
  /** How many supplied values were written successfully. */
  appliedCount: number;
  /** Whether the output was flattened (only ever true when requested). */
  flattened: boolean;
  /**
   * Whether the caller asked for a flatten. Carried with the result because
   * `flattened: false` alone reads the same for "not asked" and "asked, and
   * pdf-lib could not do it" — and the second leaves a form the user believes
   * is locked fully editable. `flattenRequested && !flattened` is that case.
   */
  flattenRequested: boolean;
}

// The two pdf-lib-free helpers the UI renders with live in ./forms-meta (so the
// runner's static imports stay light); imported for internal use and re-exported
// so existing importers and tests see one unchanged surface.
import { filledFormsOutputName, isFillableType } from "./forms-meta";
export { filledFormsOutputName, isFillableType };

/** Classify a pdf-lib field into one of our supported kinds. */
export function classifyField(field: PDFField): FormFieldType {
  if (field instanceof PDFTextField) return "text";
  if (field instanceof PDFCheckBox) return "checkbox";
  if (field instanceof PDFRadioGroup) return "radio";
  if (field instanceof PDFDropdown) return "dropdown";
  if (field instanceof PDFOptionList) return "optionlist";
  return "unsupported";
}

/**
 * A stable, human-facing label for the widget kind. Derived from the classified
 * type (not `constructor.name`, which minifies away in production builds) so it
 * stays correct in the shipped bundle.
 */
function widgetLabel(field: PDFField, type: FormFieldType): string {
  switch (type) {
    case "text":
      return "Text field";
    case "checkbox":
      return "Checkbox";
    case "radio":
      return "Radio group";
    case "dropdown":
      return "Dropdown";
    case "optionlist":
      return "List box";
    default:
      if (field instanceof PDFButton) return "Push button";
      if (field instanceof PDFSignature) return "Signature field";
      return "Unsupported field";
  }
}

/** Run a pdf-lib read that could theoretically throw, with a safe fallback. */
function safe<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

/**
 * A choice field's options as `/Opt` stores them: the EXPORT value a form's
 * data carries in `/V`, and the DISPLAY text a reader shows. pdf-lib's
 * `getOptions()` returns only the display text while `getSelected()` returns
 * the stored export value, so the two never matched on a form that pairs them
 * (`[(US) (United States)]`): the pre-filled answer was refused as "Not an
 * option: US", and a new choice wrote "Bangladesh" into `/V` instead of "BD".
 */
interface ChoiceOption {
  value: string;
  display: string;
}

function choiceOptions(field: PDFDropdown | PDFOptionList): ChoiceOption[] {
  return field.acroField.getOptions().map(({ value, display }) => ({
    value: value.decodeText(),
    display: (display ?? value).decodeText(),
  }));
}

/** The display text for a stored `/V` value (a custom value is its own). */
function displayFor(options: readonly ChoiceOption[], value: string): string {
  return options.find((o) => o.value === value)?.display ?? value;
}

/**
 * The option a supplied choice names, by its display text first (what the
 * runner shows) and then by its export value (what an API caller may send).
 */
function optionFor(
  options: readonly ChoiceOption[],
  choice: string,
): ChoiceOption | undefined {
  return (
    options.find((o) => o.display === choice) ??
    options.find((o) => o.value === choice)
  );
}

/**
 * What a field's answer is drawn with: the form's own font for text inside
 * the built-in alphabet, or the downloaded faces its letters need.
 */
type FieldInk = PDFFont | FieldFaces;
const isFaces = (ink: FieldInk): ink is FieldFaces => Array.isArray(ink);

/** What `auto-text.ts` needs of pdf-lib. */
const AUTO_TEXT_LIB: AutoTextLib = {
  PDFDict,
  PDFDropdown,
  PDFHexString,
  PDFName,
  PDFOptionList,
  PDFString,
  PDFTextField,
  adjustDimsForRotation,
  cleanText,
  defaultTextFieldAppearanceProvider,
  layoutCombedText,
  lineSplit,
  reduceRotation,
};

/** Draw a field's appearance in `ink`, whatever it showed before. */
function drawIn(field: PDFField, ink: FieldInk): void {
  if (!isFaces(ink)) drawFieldIn(AUTO_TEXT_LIB, field, ink);
  else if (
    field instanceof PDFTextField ||
    field instanceof PDFDropdown ||
    field instanceof PDFOptionList
  )
    drawFieldText(field, ink);
}

/**
 * Redraw the appearance of a field THIS fill changed, and only such a field.
 * The save that follows runs with `updateFieldAppearances: false`, because
 * pdf-lib's default regenerates every field it thinks needs it: a read-only
 * field holding Bengali with no stored appearance threw the raw `WinAnsi
 * cannot encode` and lost the run, and every untouched field without one was
 * redrawn in Helvetica over its author's font. The same rule as pdf-lib's
 * `updateFieldAppearances`, scoped to the fields we wrote.
 */
function redraw(field: PDFField, ink: FieldInk): void {
  if (field.needsAppearancesUpdate()) drawIn(field, ink);
}

/**
 * Select `choices` in a choice field so that the reader SHOWS the display text
 * and the form's data holds the EXPORT value. pdf-lib's `select()` writes the
 * string it is given into `/V`, and turns on free typing for one outside its
 * display list, so it is given the display texts, the appearance is drawn
 * from them, and only then is `/V` rewritten with the export values.
 */
function selectChoices(
  field: PDFDropdown | PDFOptionList,
  choices: readonly string[],
  ink: FieldInk,
): void {
  const options = choiceOptions(field);
  const picked = choices.map(
    (c) => optionFor(options, c) ?? { value: c, display: c },
  );
  field.select(picked.map((o) => o.display));
  redraw(field, ink);
  // Written straight into `/V`: pdf-lib's `setValues` validates against the
  // display texts and refuses an export value. `/I` (the selected indices)
  // was already set by `select()` and does not change.
  const values = picked.map((o) => PDFHexString.fromText(o.value));
  field.acroField.dict.set(
    PDFName.of("V"),
    values.length === 1 && values[0]
      ? values[0]
      : field.doc.context.obj(values),
  );
}

/**
 * Draw a choice field nobody answered from its display texts, `shown`, and
 * change none of its data. Not through `select()`: that looks the option up
 * by its name again, so the second of two options of one name came back as
 * the first (review of audit fill-forms#6, 2026-12-23), a value outside the
 * list made a fixed dropdown editable, and a list box threw on it. The
 * appearance code reads `/V`, so `/V` holds the display texts while it draws,
 * and the very object that was there is put back.
 */
function drawUntouchedChoice(
  field: PDFDropdown | PDFOptionList,
  shown: readonly string[],
  ink: FieldInk,
): void {
  const { dict } = field.acroField;
  const key = PDFName.of("V");
  const stored = dict.get(key);
  try {
    if (shown.length > 0)
      dict.set(
        key,
        field.doc.context.obj(shown.map((s) => PDFHexString.fromText(s))),
      );
    drawIn(field, ink);
  } finally {
    if (stored === undefined) dict.delete(key);
    else dict.set(key, stored);
  }
}

/**
 * The text a supplied value makes pdf-lib draw into the field's appearance:
 * a text field's value, a dropdown's chosen display text, and EVERY option of
 * a list box (its appearance lists them all). Checkboxes and radios draw no
 * field text. Read from the value as supplied, before anything is written.
 */
function textsDrawnFor(
  field: PDFField,
  info: FormFieldInfo,
  value: FieldValue,
): string[] {
  if (info.type === "text") return [toText(value)];
  if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
    const listed = safe(() => choiceOptions(field), []);
    const shown = toChoices(value).map(
      (c) => optionFor(listed, c)?.display ?? c,
    );
    return field instanceof PDFOptionList
      ? [...listed.map((o) => o.display), ...shown]
      : shown;
  }
  return [];
}

/**
 * Point the field's /DA at the first of `faces` and list them all in the
 * form's /DR, so a reader that regenerates the field (on editing it, or when
 * the form asks it to) draws it with the same embedded face instead of the
 * form's Helvetica, which has no glyphs for these letters. The size and
 * colour stay as they were: a field that sizes its own text (size 0) still
 * does. A widget that carries a /DA of its own is what a reader follows for
 * that widget, so it is pointed at the face too.
 */
function pointDefaultAppearanceAt(
  doc: PDFDocument,
  form: PDFForm,
  field: PDFField,
  faces: FieldFaces,
): void {
  interface HasDefaultAppearance {
    getDefaultAppearance(): string | undefined;
    setDefaultAppearance(da: string): void;
  }
  const point = (holder: HasDefaultAppearance, da: string) => {
    const tf = /\/\S+\s+([\d.]+)\s+Tf/.exec(da);
    const rest = da.replace(/\/\S+\s+[\d.]+\s+Tf/, "").trim();
    holder.setDefaultAppearance(
      `/${faces[0]!.font.name} ${tf?.[1] ?? "0"} Tf ${rest || "0 g"}`.trim(),
    );
  };
  const acro = field.acroField as unknown as HasDefaultAppearance & {
    getWidgets(): (HasDefaultAppearance & { dict: PDFDict })[];
  };
  const own = acro
    .getWidgets()
    .filter((w) => w.dict !== field.acroField.dict)
    .flatMap((w) => {
      const da = safe(() => w.getDefaultAppearance(), undefined);
      return da === undefined ? [] : [[w, da] as const];
    });
  point(
    acro,
    safe(() => acro.getDefaultAppearance() ?? "", ""),
  );
  for (const [widget, da] of own) point(widget, da);
  const dict = form.acroForm.dict;
  let dr = dict.lookup(PDFName.of("DR"));
  if (!(dr instanceof PDFDict)) {
    dr = doc.context.obj({});
    dict.set(PDFName.of("DR"), dr as PDFDict);
  }
  let fonts = (dr as PDFDict).lookup(PDFName.of("Font"));
  if (!(fonts instanceof PDFDict)) {
    fonts = doc.context.obj({});
    (dr as PDFDict).set(PDFName.of("Font"), fonts as PDFDict);
  }
  for (const { font } of faces)
    (fonts as PDFDict).set(PDFName.of(font.name), font.ref);
}

/**
 * A form flagged `/NeedAppearances true` tells every reader to redraw every
 * field from its `/V` and `/DA`, ignoring the appearance drawn here. For an
 * answer this run drew with an embedded face that is wrong twice over: the
 * face is a subset holding only the typed glyphs, and a reader redrawing
 * from it does not shape (pdf.js cut a Bengali answer short and dropped a
 * conjunct), and Flatten PDF, which honours the flag, refused the file.
 *
 * So every OTHER text, dropdown and list-box field is drawn here too, each
 * with a face that covers what it shows, and the flag is cleared: from then
 * on readers show what was drawn. A field whose answer lived only in `/V`
 * keeps it on the page that way. When one of them cannot be drawn (no face
 * covers its text) the flag is kept and nothing else changes. Review
 * finding 2 (2026-11-28); pinned in `forms-unicode.test.ts`.
 */
async function settleNeedAppearances(
  doc: PDFDocument,
  form: PDFForm,
  written: ReadonlySet<string>,
  font: PDFFont,
): Promise<void> {
  const flag = form.acroForm.dict.lookup(PDFName.of("NeedAppearances"));
  if (!(flag instanceof PDFBool) || !flag.asBoolean()) return;
  // A choice field is drawn from its DISPLAY text, as a reader shows it, and
  // its `/V` keeps the export value: drawing `/V` put "BD" on the page where
  // the reader had shown the country's name.
  const plan: { field: PDFField; ink: FieldInk; choices: string[] }[] = [];
  for (const field of form.getFields()) {
    if (written.has(field.getName())) continue;
    let texts: string[];
    let choices: string[] = [];
    if (field instanceof PDFTextField) texts = [field.getText() ?? ""];
    else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
      const options = safe(() => choiceOptions(field), []);
      choices = safe(() => field.getSelected(), []).map((v) =>
        displayFor(options, v),
      );
      texts =
        field instanceof PDFOptionList
          ? options.map((o) => o.display)
          : choices;
    } else continue;
    if (allWinAnsi(texts)) {
      plan.push({ field, ink: font, choices });
      continue;
    }
    try {
      plan.push({ field, ink: await embedFieldFaces(doc, texts), choices });
    } catch {
      return;
    }
  }
  try {
    for (const { field, ink, choices } of plan) {
      if (field instanceof PDFDropdown || field instanceof PDFOptionList)
        drawUntouchedChoice(field, choices, ink);
      else drawIn(field, ink);
      if (isFaces(ink)) pointDefaultAppearanceAt(doc, form, field, ink);
    }
  } catch {
    return;
  }
  form.acroForm.dict.delete(PDFName.of("NeedAppearances"));
}

/** The words the form holds for a person: the field's `/TU`, else its first box's. */
function ownLabel(field: PDFField): string | undefined {
  const key = PDFName.of("TU");
  for (const dict of [
    field.acroField.dict,
    field.acroField.getWidgets()[0]?.dict,
  ]) {
    const held = dict?.lookup(key);
    if (!(held instanceof PDFString || held instanceof PDFHexString)) continue;
    const words = held.decodeText().replace(/\s+/g, " ").trim();
    if (words && words !== field.getName()) return words;
  }
  return undefined;
}

/** Build safe, display-ready metadata for a single field. */
function describeField(field: PDFField): FormFieldInfo {
  const type = classifyField(field);
  const info: FormFieldInfo = {
    name: field.getName(),
    type,
    widgetLabel: widgetLabel(field, type),
    readOnly: safe(() => field.isReadOnly(), false),
    required: safe(() => field.isRequired(), false),
  };
  const label = safe(() => ownLabel(field), undefined);
  if (label) info.label = label;

  if (field instanceof PDFTextField) {
    info.text = safe(() => field.getText() ?? "", "");
    info.multiline = safe(() => field.isMultiline(), false);
    const max = safe<number | undefined>(() => field.getMaxLength(), undefined);
    if (typeof max === "number" && Number.isFinite(max)) info.maxLength = max;
  } else if (field instanceof PDFCheckBox) {
    info.checked = safe(() => field.isChecked(), false);
  } else if (field instanceof PDFRadioGroup) {
    info.options = safe(() => field.getOptions(), []);
    const selected = safe<string | undefined>(
      () => field.getSelected(),
      undefined,
    );
    info.selected = selected ? [selected] : [];
  } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
    const options = safe(() => choiceOptions(field), []);
    info.options = options.map((o) => o.display);
    info.selected = safe(() => field.getSelected(), []).map((v) =>
      displayFor(options, v),
    );
    info.multiselect = safe(() => field.isMultiselect(), false);
    if (field instanceof PDFDropdown) {
      info.editable = safe(() => field.isEditable(), false);
    }
  }

  return info;
}

/**
 * Inspect a PDF's AcroForm and return safe metadata for every field. A PDF with
 * no form yields `hasFields: false` and an empty list — the caller must not
 * pretend otherwise.
 */
export async function inspectFormFields(
  bytes: Uint8Array,
): Promise<FormInspection> {
  const doc = await loadPdf(bytes);
  repairFieldTree({ PDFArray, PDFDict, PDFName }, doc);
  const fields = doc.getForm().getFields().map(describeField);
  const fillableCount = fields.filter((f) => isFillableType(f.type)).length;
  return {
    hasFields: fields.length > 0,
    fields,
    fillableCount,
    unsupportedCount: fields.length - fillableCount,
  };
}

/* ------------------------------------------------------------------ *
 *  Value coercion — the UI holds loosely-typed values; the field's
 *  classified type is authoritative for how to interpret them.
 * ------------------------------------------------------------------ */

function toText(value: FieldValue): string {
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "true" : "";
  return value[0] ?? "";
}

function toBool(value: FieldValue): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    return ["true", "on", "yes", "checked", "1"].includes(
      value.trim().toLowerCase(),
    );
  }
  return value.length > 0;
}

function toChoices(value: FieldValue): string[] {
  if (Array.isArray(value))
    return value.map(String).filter((v) => v.length > 0);
  if (typeof value === "string") return value.length > 0 ? [value] : [];
  return [];
}

/** The entries a fill writes: the field's value and selection, and each widget's state and appearance. */
const FIELD_KEYS = [PDFName.of("V"), PDFName.of("I")];
const WIDGET_KEYS = [PDFName.of("AS"), PDFName.of("AP")];

/**
 * Snapshot what writing `field` can change, and return a function that puts
 * it back. A field reported `invalid` must leave as it came: before this, a
 * redraw that threw AFTER `setText`/`select` left the new `/V` behind a stale
 * appearance, so the download held a value the user was told was not applied
 * and showed something else (review of audit #15, 2026-11-06).
 */
function snapshotField(field: PDFField): () => void {
  const entries = [
    field.acroField.dict,
    ...field.acroField.getWidgets().map((w) => w.dict),
  ].flatMap((dict, i) =>
    (i === 0 ? FIELD_KEYS : WIDGET_KEYS).map(
      (key) => [dict, key, dict.get(key)] as const,
    ),
  );
  return () => {
    for (const [dict, key, value] of entries) {
      if (value === undefined) dict.delete(key);
      else dict.set(key, value);
    }
  };
}

/** Apply one supplied value to one already-resolved field. */
function applyToField(
  field: PDFField,
  info: FormFieldInfo,
  value: FieldValue,
  ink: FieldInk,
): FieldApplyOutcome {
  const { name, type } = info;

  if (type === "unsupported") {
    return {
      name,
      type,
      status: "skipped",
      detail: `${info.widgetLabel} can't be filled`,
    };
  }
  if (info.readOnly) {
    return { name, type, status: "skipped", detail: "Read-only field" };
  }

  const options = info.options ?? [];
  const restore = snapshotField(field);

  try {
    switch (type) {
      case "text": {
        const text = toText(value);
        if (info.maxLength !== undefined && text.length > info.maxLength) {
          return {
            name,
            type,
            status: "invalid",
            detail: `Exceeds the ${info.maxLength}-character limit`,
          };
        }
        (field as PDFTextField).setText(text);
        redraw(field, ink);
        return { name, type, status: "applied" };
      }
      case "checkbox": {
        const checkbox = field as PDFCheckBox;
        const set = toBool(value)
          ? () => checkbox.check()
          : () => checkbox.uncheck();
        set();
        redraw(field, ink);
        // Set again once drawn: a widget with no appearance has no on-state
        // name, so the first write left its /AS at Off while /V said checked,
        // and the box showed empty. Now the drawn on-state exists to point at.
        set();
        return { name, type, status: "applied" };
      }
      case "radio": {
        const group = field as PDFRadioGroup;
        const choice = toText(value);
        if (choice === "") {
          group.clear();
          redraw(field, ink);
          return { name, type, status: "applied" };
        }
        if (!options.includes(choice)) {
          return {
            name,
            type,
            status: "invalid",
            detail: `"${choice}" is not an option`,
          };
        }
        group.select(choice);
        redraw(field, ink);
        return { name, type, status: "applied" };
      }
      case "dropdown": {
        const dropdown = field as PDFDropdown;
        let choices = toChoices(value);
        if (!info.multiselect && choices.length > 1)
          choices = choices.slice(0, 1);
        if (choices.length === 0) {
          dropdown.clear();
          redraw(field, ink);
          return { name, type, status: "applied" };
        }
        // A non-editable dropdown must only take listed options; pdf-lib would
        // otherwise silently accept an off-list value and corrupt the choice.
        if (!info.editable) {
          const listed = choiceOptions(dropdown);
          const unknown = choices.filter((c) => !optionFor(listed, c));
          if (unknown.length > 0) {
            return {
              name,
              type,
              status: "invalid",
              detail: `Not an option: ${unknown.join(", ")}`,
            };
          }
        }
        selectChoices(dropdown, choices, ink);
        return { name, type, status: "applied" };
      }
      case "optionlist": {
        const list = field as PDFOptionList;
        let choices = toChoices(value);
        if (!info.multiselect && choices.length > 1)
          choices = choices.slice(0, 1);
        if (choices.length === 0) {
          list.clear();
          redraw(field, ink);
          return { name, type, status: "applied" };
        }
        const listed = choiceOptions(list);
        const unknown = choices.filter((c) => !optionFor(listed, c));
        if (unknown.length > 0) {
          return {
            name,
            type,
            status: "invalid",
            detail: `Not an option: ${unknown.join(", ")}`,
          };
        }
        selectChoices(list, choices, ink);
        return { name, type, status: "applied" };
      }
      default:
        return { name, type, status: "skipped" };
    }
  } catch (err) {
    restore();
    return {
      name,
      type,
      status: "invalid",
      detail: err instanceof Error ? err.message : "Could not set value",
    };
  }
}

/**
 * Write user-supplied values into a PDF's *existing* AcroForm fields and save a
 * new document. `values` is keyed by field name; each field is filled according
 * to its own type, so an off-list dropdown value or an over-length text value is
 * reported as `invalid` and skipped rather than silently corrupting the form.
 * Fields never mentioned in `values` are left exactly as they were.
 */
export async function applyFormValues(
  bytes: Uint8Array,
  values: Record<string, FieldValue>,
  options: ApplyFormValuesOptions = {},
): Promise<FillFormsResult> {
  const doc = await loadPdf(bytes);
  repairFieldTree({ PDFArray, PDFDict, PDFName }, doc);
  const form = doc.getForm();
  const fields = form.getFields();
  const byName = new Map(
    fields.map((field) => [
      field.getName(),
      { field, info: describeField(field) },
    ]),
  );

  // Before anything is written: which face draws each field. A value inside
  // the built-in alphabet keeps the form's own Helvetica. A value outside it
  // (audit fill-forms#6: Cyrillic, Greek, Bengali, Chinese, Ł, č) gets an
  // embedded Unicode face, chosen from ALL the text that field will draw, so
  // pdf-lib never reaches Helvetica with it — where it failed inside
  // `doc.save()` with the raw `WinAnsi cannot encode "গ" (0x0997)`. A value
  // no shipped face can draw (right-to-left Arabic, a script with no face) is
  // refused for THAT field, in the font module's words, and left unchanged.
  // A value that needs two faces (Bengali beside Chinese) gets both.
  const unicodeFaces = new Map<string, FieldFaces>();
  const faceProblems = new Map<string, string>();
  const helveticaTexts: string[] = [];
  for (const [name, value] of Object.entries(values)) {
    const entry = byName.get(name);
    if (!entry || entry.info.readOnly || !isFillableType(entry.info.type))
      continue;
    const texts = textsDrawnFor(entry.field, entry.info, value);
    if (allWinAnsi(texts)) {
      helveticaTexts.push(...texts);
      continue;
    }
    try {
      unicodeFaces.set(name, await embedFieldFaces(doc, texts));
    } catch (err) {
      faceProblems.set(
        name,
        err instanceof Error ? err.message : "This text cannot be drawn",
      );
    }
  }
  // What the form's Helvetica is handed is inside its alphabet by the split
  // above; asserted anyway, so a change to the split cannot quietly send it
  // Bengali.
  assertFormFieldTextDrawable(helveticaTexts);
  const font = form.getDefaultFont();

  const outcomes: FieldApplyOutcome[] = [];
  for (const [name, value] of Object.entries(values)) {
    const entry = byName.get(name);
    if (!entry) {
      outcomes.push({
        name,
        type: "unsupported",
        status: "missing",
        detail: "No such field",
      });
      continue;
    }
    const problem = faceProblems.get(name);
    if (problem) {
      outcomes.push({
        name,
        type: entry.info.type,
        status: "invalid",
        detail: problem,
      });
      continue;
    }
    const faces = unicodeFaces.get(name);
    const outcome = applyToField(entry.field, entry.info, value, faces ?? font);
    if (faces && outcome.status === "applied")
      pointDefaultAppearanceAt(doc, form, entry.field, faces);
    outcomes.push(outcome);
  }

  const wroteFace = outcomes.some(
    (o) => o.status === "applied" && unicodeFaces.has(o.name),
  );
  if (wroteFace) {
    const written = new Set(
      outcomes.filter((o) => o.status === "applied").map((o) => o.name),
    );
    await settleNeedAppearances(doc, form, written, font);
  }

  stampProducer(doc);
  // Only the fields written above were redrawn (see `redraw`); every other
  // field leaves exactly as it came — except on a form flagged
  // /NeedAppearances that this run gave an embedded face, where
  // `settleNeedAppearances` draws them all. Pinned by the "audit #15" tests
  // and by "a form flagged /NeedAppearances" in `forms-unicode.test.ts`.
  const filledBytes = await doc.save({ updateFieldAppearances: false });
  const appliedCount = outcomes.filter((o) => o.status === "applied").length;
  const flattenRequested = options.flatten === true;
  const unflattened = {
    bytes: filledBytes,
    outcomes,
    appliedCount,
    flattened: false,
    flattenRequested,
  };

  // Flatten from a saved snapshot so a flatten failure can always fall back to
  // the valid, filled document instead of a half-mutated one. The fallback is
  // NOT silent: `flattenRequested` stays true, and the runner says the fields
  // are still editable (pdf-lib throws here on real forms, e.g. a widget that
  // no page lists).
  if (flattenRequested && fields.length > 0) {
    try {
      const flatDoc = await loadPdf(filledBytes);
      // pdf-lib draws what still lacks a drawing before it flattens, and it
      // would set an automatic text as large as its box.
      const flatForm = flatDoc.getForm();
      drawMissingFields(AUTO_TEXT_LIB, flatForm);
      flatForm.flatten();
      stampProducer(flatDoc);
      return { ...unflattened, bytes: await flatDoc.save(), flattened: true };
    } catch {
      return unflattened;
    }
  }

  return unflattened;
}
