import type {
  PDFDict,
  PDFDocument,
  PDFField,
  PDFFont,
  PDFObject,
  PDFPage,
  PDFRef,
} from "pdf-lib";
import { drawFieldIn } from "./auto-text";
import { PdfEngineError } from "./engine";
import { repairFieldTree } from "./form-tree";
import { pageFrame, toContentSpace, type PageFrame } from "./page-frame";
import { loadPdfLib, type PdfLibModule } from "./pdf-lib";
import { loadPdf } from "./stamp";
import {
  FontUnavailableError,
  assertFormFieldTextDrawable,
  embedDrawingFont,
  formTextsDrawnOnRegeneration,
} from "./unicode-font";
import { allWinAnsi } from "./winansi";

/**
 * Create Fillable Forms' handling of the fields a PDF ALREADY has (audit
 * create-forms#6, 2026-11-29): they are listed, and each can be renamed,
 * moved or resized, deleted, or copied onto other pages. Until then the
 * builder only counted them and reserved their names, so a supplier form
 * with one misplaced box had to go elsewhere.
 *
 * Positions are the builder's: PDF points from the bottom-left corner of the
 * page AS A READER SEES IT (the visible box, turned by `/Rotate`), mapped to
 * and from content space through the same frame `createFormFields` uses.
 *
 * A copy on another page is a second WIDGET of the same field — what PDF24
 * calls a linked copy: one value, shown in each place, so typing on page 1
 * fills page 3 too. That is the honest meaning of "the same field on more
 * pages"; a field with its own value is a new field, which the builder's
 * cards already make.
 */

/** One place a field is drawn, in the builder's displayed coordinates. */
export interface FieldPlace {
  /** 1-based page. */
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A field the PDF already has, as the builder lists it. */
export interface ExistingField {
  /** The full name, periods and all. */
  name: string;
  /** The kind, in the builder's words, or "other" (signature, push button). */
  kind: "text" | "checkbox" | "dropdown" | "optionlist" | "radio" | "other";
  /** Where each of its widgets is drawn; a widget on no page is left out. */
  places: FieldPlace[];
}

/** What to do with one existing field. Absent keys change nothing. */
export interface ExistingFieldEdit {
  /** The field's current full name. */
  name: string;
  delete?: boolean;
  /** A new name; only for a field with no group (no period in its name). */
  rename?: string;
  /** A new place; only for a field drawn in exactly one place. */
  move?: FieldPlace;
  /** 1-based pages to show the field on as well, at its own position. */
  copyTo?: number[];
}

/** A problem with one edit, in words, with the field it is about. */
export interface FieldEditError {
  name: string;
  message: string;
}

const BOUND_EPS = 0.5;
/** A box this much bigger or smaller (points) has changed size. */
const SIZE_EPS = 0.5;

/** The inverse of `toContentSpace`: content point to displayed point. */
function toDisplayed(
  point: { x: number; y: number },
  frame: PageFrame,
): { x: number; y: number } {
  const { x: bx, y: by, width: w, height: h } = frame;
  switch (frame.rotation) {
    case 90:
      return { x: point.y - by, y: bx + w - point.x };
    case 180:
      return { x: bx + w - point.x, y: by + h - point.y };
    case 270:
      return { x: by + h - point.y, y: point.x - bx };
    default:
      return { x: point.x - bx, y: point.y - by };
  }
}

type Rect = { x0: number; y0: number; x1: number; y1: number };

function bounds(points: { x: number; y: number }[]): Rect {
  return {
    x0: Math.min(...points.map((p) => p.x)),
    y0: Math.min(...points.map((p) => p.y)),
    x1: Math.max(...points.map((p) => p.x)),
    y1: Math.max(...points.map((p) => p.y)),
  };
}

const round = (v: number) => Math.round(v * 100) / 100;

function kindOf(field: PDFField, lib: PdfLibModule): ExistingField["kind"] {
  if (field instanceof lib.PDFTextField) return "text";
  if (field instanceof lib.PDFCheckBox) return "checkbox";
  if (field instanceof lib.PDFDropdown) return "dropdown";
  if (field instanceof lib.PDFOptionList) return "optionlist";
  if (field instanceof lib.PDFRadioGroup) return "radio";
  return "other";
}

/** The page a widget is listed on, by its /Annots (or its /P), and its index. */
function widgetPage(
  doc: PDFDocument,
  lib: PdfLibModule,
  widgetRef: PDFRef | undefined,
  pRef: unknown,
): { page: PDFPage; index: number } | null {
  const pages = doc.getPages();
  if (widgetRef) {
    for (let i = 0; i < pages.length; i++) {
      const annots = pages[i]!.node.lookup(lib.PDFName.of("Annots"));
      if (
        annots instanceof lib.PDFArray &&
        annots.asArray().some((a) => a === widgetRef)
      )
        return { page: pages[i]!, index: i };
    }
  }
  const byP = pages.findIndex((p) => p.ref === pRef);
  return byP >= 0 ? { page: pages[byP]!, index: byP } : null;
}

/** Each widget of a field: its dict, its ref, and the page it is on. */
function widgetsOf(doc: PDFDocument, lib: PdfLibModule, field: PDFField) {
  const kids = field.acroField.Kids();
  const refs: (PDFRef | undefined)[] = kids
    ? kids.asArray().map((k) => (k instanceof lib.PDFRef ? k : undefined))
    : [field.ref];
  return field.acroField.getWidgets().map((widget, i) => {
    const ref =
      refs[i] ?? (doc.context.getObjectRef(widget.dict) as PDFRef | undefined);
    const at = widgetPage(doc, lib, ref, widget.dict.get(lib.PDFName.of("P")));
    return { widget, ref, at };
  });
}

/** List the fields a PDF has, with where each is drawn. */
export function readExistingFields(
  doc: PDFDocument,
  lib: PdfLibModule,
  frames: readonly PageFrame[],
): ExistingField[] {
  return doc
    .getForm()
    .getFields()
    .map((field) => ({
      name: field.getName(),
      kind: kindOf(field, lib),
      places: widgetsOf(doc, lib, field).flatMap(({ widget, at }) => {
        if (!at) return [];
        const frame = frames[at.index]!;
        const r = widget.getRectangle();
        const shown = bounds(
          [
            { x: r.x, y: r.y },
            { x: r.x + r.width, y: r.y },
            { x: r.x, y: r.y + r.height },
            { x: r.x + r.width, y: r.y + r.height },
          ].map((p) => toDisplayed(p, frame)),
        );
        return [
          {
            page: at.index + 1,
            x: round(shown.x0),
            y: round(shown.y0),
            width: round(shown.x1 - shown.x0),
            height: round(shown.y1 - shown.y0),
          },
        ];
      }),
    }));
}

/** The names the PDF will hold after `edits`: deleted ones gone, renames applied. */
export function namesAfterEdits(
  fields: readonly ExistingField[],
  edits: readonly ExistingFieldEdit[],
): string[] {
  const byName = new Map(edits.map((e) => [e.name, e]));
  return fields.flatMap((f) => {
    const edit = byName.get(f.name);
    if (edit?.delete) return [];
    return [edit?.rename?.trim() || f.name];
  });
}

/** Every problem with `edits`, checked against the fields and the pages. */
export function validateFieldEdits(
  fields: readonly ExistingField[],
  edits: readonly ExistingFieldEdit[],
  pageSizes: readonly { width: number; height: number }[],
  newNames: readonly string[] = [],
): FieldEditError[] {
  const errors: FieldEditError[] = [];
  const byName = new Map(fields.map((f) => [f.name, f]));
  const after = namesAfterEdits(fields, edits);
  const fits = (p: FieldPlace) => {
    const size = pageSizes[p.page - 1];
    return (
      size !== undefined &&
      p.width > 0 &&
      p.height > 0 &&
      p.x >= 0 &&
      p.y >= 0 &&
      p.x + p.width <= size.width + BOUND_EPS &&
      p.y + p.height <= size.height + BOUND_EPS
    );
  };
  for (const edit of edits) {
    const field = byName.get(edit.name);
    const push = (message: string) => errors.push({ name: edit.name, message });
    if (!field) {
      push(`There is no field named "${edit.name}" in this PDF.`);
      continue;
    }
    if (edit.delete) continue;
    const rename = edit.rename?.trim();
    if (rename !== undefined && rename !== field.name) {
      if (field.name.includes("."))
        push(`"${field.name}" is inside a group, so it can't be renamed here.`);
      else if (!rename) push("Give this field a name.");
      else if (rename.includes("."))
        push(`"${rename}" can't be used: a period would make a group.`);
      else if (
        after.filter((n) => n === rename).length > 1 ||
        newNames.includes(rename) ||
        after.some((n) => n.startsWith(`${rename}.`))
      )
        push(`A field named "${rename}" already exists — choose another name.`);
    }
    if (edit.move) {
      if (field.places.length !== 1)
        push(
          `"${field.name}" is drawn in ${field.places.length} places, so it can't be moved as one box.`,
        );
      else if (!fits(edit.move))
        push(
          `"${field.name}" would extend past page ${edit.move.page}, or that page doesn't exist.`,
        );
    }
    for (const page of edit.copyTo ?? []) {
      const from = edit.move ?? field.places[0];
      if (!from) {
        push(`"${field.name}" is on no page, so there is nothing to copy.`);
        break;
      }
      if (field.kind === "radio" || field.places.length !== 1) {
        push(
          `"${field.name}" is drawn in ${field.places.length} places, so it can't be copied as one box.`,
        );
        break;
      }
      if (!fits({ ...from, page }))
        push(
          `A copy of "${field.name}" would extend past page ${page}, or that page doesn't exist.`,
        );
    }
  }
  return errors;
}

/** Widget keys: what moves to a new widget when a merged field is split. */
const WIDGET_KEYS = [
  "Type",
  "Subtype",
  "Rect",
  "P",
  "AP",
  "AS",
  "MK",
  "F",
  "BS",
  "Border",
  "H",
  "C",
  "StructParent",
] as const;

/**
 * Apply the edits to `doc`, in place: deletions, then renames, moves and
 * copies. Call {@link validateFieldEdits} first; this assumes they passed.
 * Returns how many fields were changed, and the fields whose look must be
 * redrawn for a box that changed size or turned (see {@link redrawFields}).
 */
export function applyFieldEdits(
  doc: PDFDocument,
  lib: PdfLibModule,
  frames: readonly PageFrame[],
  edits: readonly ExistingFieldEdit[],
): { changed: number; redraw: PDFField[] } {
  const { PDFArray, PDFName, PDFNumber, PDFString } = lib;
  const form = doc.getForm();
  const pages = doc.getPages();
  const contentRect = (p: FieldPlace) => {
    const frame = frames[p.page - 1]!;
    const r = bounds(
      [
        { x: p.x, y: p.y },
        { x: p.x + p.width, y: p.y },
        { x: p.x, y: p.y + p.height },
        { x: p.x + p.width, y: p.y + p.height },
      ].map((q) => toContentSpace(q, frame)),
    );
    return doc.context.obj([r.x0, r.y0, r.x1, r.y1].map(round));
  };
  const annotsOf = (page: PDFPage) => {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (annots instanceof PDFArray) return annots;
    const fresh = doc.context.obj([]);
    page.node.set(PDFName.of("Annots"), fresh);
    return fresh;
  };
  const removeFrom = (page: PDFPage, ref: PDFRef) => {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) return;
    const at = annots.asArray().indexOf(ref);
    if (at >= 0) annots.remove(at);
  };
  /**
   * A copy of `value` that shares no dict or array with it; references stay
   * shared. pdf-lib's `clone` is shallow, and a widget copied with it SHARED
   * its /AP and /MK with the original, so redrawing the copy redrew the
   * original too (verifier finding, lane w3, 2026-11-29: a resized field
   * copied onto a turned page lost its answer from the page it was on).
   */
  const deepCopy = (value: PDFObject): PDFObject => {
    if (value instanceof lib.PDFDict) {
      const out = doc.context.obj({});
      for (const [key, v] of value.entries()) out.set(key, deepCopy(v));
      return out;
    }
    if (value instanceof PDFArray) {
      const out = doc.context.obj([]);
      for (const v of value.asArray()) out.push(deepCopy(v));
      return out;
    }
    return value;
  };
  /** Turn a widget's box with its page, as a new field's is (/MK /R). */
  const turnWith = (widget: PDFDict, rotation: number) => {
    const mk = widget.lookup(PDFName.of("MK"));
    if (mk instanceof lib.PDFDict)
      mk.set(PDFName.of("R"), PDFNumber.of(rotation));
    else if (rotation !== 0)
      widget.set(PDFName.of("MK"), doc.context.obj({ R: rotation }));
  };
  let changed = 0;
  const redraw: PDFField[] = [];
  const placesBefore = new Map(
    readExistingFields(doc, lib, frames).map((f) => [f.name, f.places]),
  );
  const byName = new Map(form.getFields().map((f) => [f.getName(), f]));
  for (const edit of edits) {
    const field = byName.get(edit.name);
    if (!field) continue;
    if (edit.delete) {
      // By hand, not `form.removeField`: pdf-lib's removes the widget's
      // OBJECT but leaves its reference in the page's /Annots (it looks the
      // widget up by its appearance), so the page pointed at nothing —
      // caught by the e2e reading the download, 2026-11-29. Every widget
      // reference leaves every page, the field leaves its parent's list,
      // and the objects go.
      const kids = field.acroField.Kids();
      const refs = kids
        ? kids.asArray().filter((k): k is PDFRef => k instanceof lib.PDFRef)
        : [field.ref];
      for (const page of pages) for (const ref of refs) removeFrom(page, ref);
      const parent = field.acroField.getParent();
      const list = parent
        ? parent.dict.lookup(PDFName.of("Kids"))
        : form.acroForm.dict.lookup(PDFName.of("Fields"));
      if (list instanceof PDFArray) {
        const at = list.asArray().indexOf(field.ref);
        if (at >= 0) list.remove(at);
      }
      for (const ref of new Set([...refs, field.ref])) doc.context.delete(ref);
      changed++;
      continue;
    }
    let touched = false;
    const rename = edit.rename?.trim();
    if (rename && rename !== edit.name) {
      field.acroField.dict.set(PDFName.of("T"), PDFString.of(rename));
      touched = true;
    }
    if (edit.move || (edit.copyTo?.length ?? 0) > 0) {
      let [first] = widgetsOf(doc, lib, field);
      if (!first?.ref || !first.at) continue;
      // A field whose dict IS its widget (no /Kids) is split in two first, so
      // a copy can be a second kid: the widget keys move to a new dict that
      // takes the field's place on its page.
      if (first.ref === field.ref) {
        const kid = doc.context.obj({});
        for (const key of WIDGET_KEYS) {
          const value = field.acroField.dict.get(PDFName.of(key));
          if (value === undefined) continue;
          kid.set(PDFName.of(key), value);
          field.acroField.dict.delete(PDFName.of(key));
        }
        kid.set(PDFName.of("Parent"), field.ref);
        const kidRef = doc.context.register(kid);
        const annots = annotsOf(first.at.page);
        const at = annots.asArray().indexOf(field.ref);
        if (at >= 0) annots.set(at, kidRef);
        else annots.push(kidRef);
        field.acroField.dict.set(PDFName.of("Kids"), doc.context.obj([kidRef]));
        [first] = widgetsOf(doc, lib, field);
        if (!first?.ref || !first.at) continue;
      }
      if (edit.move) {
        const target = pages[edit.move.page - 1]!;
        first.widget.dict.set(PDFName.of("Rect"), contentRect(edit.move));
        if (target !== first.at.page) {
          removeFrom(first.at.page, first.ref);
          annotsOf(target).push(first.ref);
          first.widget.dict.set(PDFName.of("P"), target.ref);
        }
        // The box's rotation follows its new page, as a new field's does.
        const rotation = frames[edit.move.page - 1]!.rotation;
        turnWith(first.widget.dict, rotation);
        // A reader fits the stored appearance to the box, so a box that
        // changed size or turned is redrawn (review findings 1 and 8,
        // 2026-11-29: the kept look of a filled answer was drawn twice as
        // wide). A box that only moved keeps the look it came with.
        const was = placesBefore.get(edit.name)?.[0];
        if (
          !was ||
          Math.abs(was.width - edit.move.width) > SIZE_EPS ||
          Math.abs(was.height - edit.move.height) > SIZE_EPS ||
          frames[was.page - 1]!.rotation !== rotation
        )
          redraw.push(field);
        touched = true;
      }
      const from =
        edit.move ??
        readExistingFields(doc, lib, frames).find(
          (f) => f.name === field.getName(),
        )?.places[0] ??
        null;
      for (const page of edit.copyTo ?? []) {
        if (!from) continue;
        const place = { ...from, page };
        const copy = deepCopy(first.widget.dict) as PDFDict;
        // Kept by reference, a look or /MK would still be the original's.
        for (const key of ["AP", "MK"]) {
          const value = copy.get(PDFName.of(key));
          if (value instanceof lib.PDFRef)
            copy.set(PDFName.of(key), deepCopy(doc.context.lookup(value)!));
        }
        // The copy's box turns with ITS page, and a copy turned unlike its
        // source is redrawn: the look it came with is the source's, drawn
        // for a box turned the other way (verifier finding, 2026-11-29: the
        // answer came out squeezed sideways). The same size and turn keep it.
        const rotation = frames[page - 1]!.rotation;
        turnWith(copy, rotation);
        if (
          frames[from.page - 1]!.rotation !== rotation &&
          !redraw.includes(field)
        )
          redraw.push(field);
        copy.set(PDFName.of("Rect"), contentRect(place));
        copy.set(PDFName.of("P"), pages[page - 1]!.ref);
        copy.set(PDFName.of("Parent"), field.ref);
        // Keys that must be unique to one annotation are not copied.
        copy.delete(PDFName.of("StructParent"));
        copy.delete(PDFName.of("NM"));
        const copyRef = doc.context.register(copy);
        field.acroField.dict.lookup(PDFName.of("Kids"), PDFArray).push(copyRef);
        annotsOf(pages[page - 1]!).push(copyRef);
        touched = true;
      }
    }
    if (touched) changed++;
  }
  return { changed, redraw };
}

/**
 * Redraw the look of each field whose box changed size or turned, for its new
 * box (review findings 1 and 8, 2026-11-29). An answer inside the built-in
 * alphabet is drawn in the form's Helvetica, any other in the embedded face
 * that draws all of it, chosen as Flatten PDF chooses. A field whose answer no
 * shipped face can draw is refused in words: kept, its old look would be
 * stretched to the new box. A font that cannot be DOWNLOADED stops the run
 * with the font module's own words. Signature fields are never redrawn.
 * Pinned in `create-forms-existing-appearance.test.ts` by reading the saved
 * appearance against the box and rendering it.
 */
async function redrawFields(
  doc: PDFDocument,
  lib: PdfLibModule,
  fields: readonly PDFField[],
): Promise<void> {
  const form = doc.getForm();
  for (const field of fields) {
    if (field instanceof lib.PDFSignature) continue;
    form.markFieldAsDirty(field.ref);
    const texts = formTextsDrawnOnRegeneration([field], lib);
    let font: PDFFont;
    let redraw: ((field: PDFField, font: PDFFont) => boolean) | undefined;
    try {
      if (allWinAnsi(texts)) {
        // Inside the built-in alphabet by the test above; asserted anyway, so
        // a change to that test cannot leak `WinAnsi cannot encode`.
        assertFormFieldTextDrawable(texts);
        font = form.getDefaultFont();
      } else {
        font = await embedDrawingFont(doc, texts);
        redraw = (await import("./form-field-text")).redrawFieldIn;
      }
    } catch (error) {
      if (
        !(error instanceof PdfEngineError) ||
        error instanceof FontUnavailableError
      )
        throw error;
      const why = error.message.replace(/\s*Rather than replace them.*$/s, "");
      throw new PdfEngineError(
        `“${field.getName()}” can't be redrawn for its new box: ${why} ` +
          "Keep its old size, on a page turned the same way, or clear its answer first.",
      );
    }
    if (!redraw?.(field, font)) drawFieldIn(lib, field, font);
  }
}

/** Read a PDF and list its fields, for the builder's own chunk. */
export async function listExistingFields(
  bytes: Uint8Array,
): Promise<ExistingField[]> {
  const lib = await loadPdfLib();
  const doc = await loadPdf(bytes);
  repairFieldTree(lib, doc);
  return readExistingFields(doc, lib, doc.getPages().map(pageFrame));
}

/**
 * Everything `createFormFields` needs from the edits, in one call: the names
 * the PDF will hold, the edits' problems (as a form-level error each), and
 * the step that applies them.
 */
export function planEdits(
  doc: PDFDocument,
  lib: PdfLibModule,
  frames: readonly PageFrame[],
  edits: readonly ExistingFieldEdit[],
  pageSizes: readonly { width: number; height: number }[],
  newNames: readonly string[],
): {
  reserved: string[];
  problems: { index: number; name: string; message: string }[];
  apply: () => Promise<number>;
} {
  const fields = readExistingFields(doc, lib, frames);
  return {
    reserved: namesAfterEdits(fields, edits),
    problems: validateFieldEdits(fields, edits, pageSizes, newNames).map(
      (e) => ({ index: -1, ...e }),
    ),
    apply: async () => {
      const { changed, redraw } = applyFieldEdits(doc, lib, frames, edits);
      await redrawFields(doc, lib, redraw);
      return changed;
    },
  };
}
