import type { PDFForm, PDFField, PDFFont, PDFTextField } from "pdf-lib";
import type { PdfLibModule } from "./pdf-lib";

/**
 * Drawing a form field whose font size is 0, "automatic" (wave 14, forms-2).
 *
 * pdf-lib reads automatic as "as large as the box allows", up to 500 pt, and
 * then writes the size it chose over the 0. A one-word answer in a notes box
 * was drawn 87 pt tall, and the longer answer typed over it later was drawn
 * at that size too, so the page showed two words of it. Here a box of several
 * lines is set in {@link MULTILINE_AUTO_SIZE} like a form reader does, smaller
 * only when the text does not fit, and the field goes on being automatic.
 *
 * The letters of the built-in alphabet are drawn here, by pdf-lib, for every
 * tool that redraws a field; the other alphabets in `form-field-text.ts`,
 * which takes its limit and its reading of the stated size from here.
 */

/** The largest size automatic text takes in a box of several lines. */
export const MULTILINE_AUTO_SIZE = 12;
/** The smallest size automatic text takes, as in pdf-lib. */
export const MIN_SIZE = 4;
/** pdf-lib's line height: the face's height and a fifth. */
export const LEADING = 1.2;
/** How much of a comb cell's height its letters may fill. */
export const COMB_FILL = 0.8;
/** Room left over by the estimate below for kerning it does not see. */
const SLACK = 0.995;

export type AutoTextLib = Pick<
  PdfLibModule,
  | "PDFDict"
  | "PDFDropdown"
  | "PDFHexString"
  | "PDFName"
  | "PDFOptionList"
  | "PDFString"
  | "PDFTextField"
  | "adjustDimsForRotation"
  | "cleanText"
  | "defaultTextFieldAppearanceProvider"
  | "layoutCombedText"
  | "lineSplit"
  | "reduceRotation"
>;

/** What reading a /DA needs. */
type AppearanceLib = Pick<
  AutoTextLib,
  "PDFDict" | "PDFHexString" | "PDFName" | "PDFString"
>;

type Widget = ReturnType<PDFField["acroField"]["getWidgets"]>[number];
type Holder = { readonly dict: Widget["dict"] };

const SIZE = /(\/\S+\s+)(-?\d*\.\d+|-?\d+)(\s+Tf)/g;

/** The size the last `Tf` of a default appearance states, if any. */
export function statedSize(da: string | undefined): number | undefined {
  const size = [...(da ?? "").matchAll(SIZE)].pop();
  return size ? Number(size[2]) : undefined;
}

const withSize = (da: string, size: number): string =>
  da.replace(SIZE, (_, font: string, __, op: string) => `${font}${size}${op}`);

function ownAppearance(
  lib: AppearanceLib,
  { dict }: Holder,
): string | undefined {
  const da = dict.lookup(lib.PDFName.of("DA"));
  return da instanceof lib.PDFString || da instanceof lib.PDFHexString
    ? da.decodeText()
    : undefined;
}

/**
 * The /DA a reader follows for `widget`: its own, its field's, or one that a
 * parent field or the form itself hands down (ISO 32000 12.7.3.3), which
 * pdf-lib does not look for.
 */
export function defaultAppearanceFor(
  lib: AppearanceLib,
  field: PDFField,
  widget: Widget,
): string | undefined {
  const own = ownAppearance(lib, widget);
  if (own !== undefined) return own;
  const { PDFDict, PDFName } = lib;
  let dict: Widget["dict"] | undefined = field.acroField.dict;
  const seen = new Set<unknown>();
  while (dict && !seen.has(dict)) {
    seen.add(dict);
    const da = ownAppearance(lib, { dict });
    if (da !== undefined) return da;
    const parent: unknown = dict.lookup(PDFName.of("Parent"));
    dict = parent instanceof PDFDict ? parent : undefined;
  }
  const form = field.doc.catalog.lookup(PDFName.of("AcroForm"));
  return form instanceof PDFDict
    ? ownAppearance(lib, { dict: form })
    : undefined;
}

/** The room pdf-lib leaves for text in `widget`, as its providers do. */
function roomIn(lib: AutoTextLib, widget: Widget, padding: number) {
  const inset = (widget.getBorderStyle()?.getWidth() ?? 0) + padding;
  const turned = lib.reduceRotation(
    widget.getAppearanceCharacteristics()?.getRotation(),
  );
  const box = lib.adjustDimsForRotation(widget.getRectangle(), turned);
  return {
    width: Math.max(0, box.width - inset * 2),
    height: Math.abs(box.height - inset * 2),
  };
}

/** The largest automatic size for `text` in a box of several lines. */
function multilineSize(
  lib: AutoTextLib,
  text: string,
  font: PDFFont,
  room: { width: number; height: number },
): number {
  const full = font.heightAtSize(1);
  return multilineAutoSize(
    lib.lineSplit(lib.cleanText(text)),
    {
      width: (piece) => font.widthOfTextAtSize(piece, 1),
      full,
      tail: full - font.heightAtSize(1, { descender: false }),
    },
    room,
  );
}

/**
 * The largest whole size from 12 down to 4 at which `lines` fit the box:
 * broken at spaces as pdf-lib breaks them, no wider and no taller than the
 * room, with the tails of the last line inside it. `face` is measured at one
 * point. The editor sizes the control over a field with it as well
 * (`editor/field-look.ts`), so that it shows what will be written.
 */
export function multilineAutoSize(
  lines: readonly string[],
  face: { width: (piece: string) => number; full: number; tail: number },
  room: { width: number; height: number },
): number {
  // Every width at one point: an advance grows in step with the size, so the
  // text is measured once, however many sizes are tried.
  const paragraphs = lines.map((line) =>
    (line.match(/\s+|\S+/g) ?? []).map((piece) => ({
      gap: /^\s/.test(piece),
      width: face.width(piece),
    })),
  );
  const { full, tail } = face;
  const fits = (size: number): boolean => {
    const width = (room.width / size) * SLACK;
    let lines = 0;
    for (const pieces of paragraphs) {
      lines += 1;
      let used = 0;
      let gap = 0;
      for (const piece of pieces) {
        if (piece.gap) gap = piece.width;
        else {
          if (piece.width > width) return false;
          if (used + gap + piece.width > width) {
            lines += 1;
            used = 0;
            gap = 0;
          }
          used += gap + piece.width;
          gap = 0;
        }
      }
    }
    return (lines * full * LEADING + tail) * size <= room.height;
  };
  let size = MULTILINE_AUTO_SIZE;
  while (size > MIN_SIZE && !fits(size)) size -= 1;
  return size;
}

/** Digits as tall as their cell touch its rules, so comb text stops short. */
function combSize(
  lib: AutoTextLib,
  field: PDFTextField,
  font: PDFFont,
  room: { width: number; height: number },
): number {
  const { fontSize } = lib.layoutCombedText(field.getText() ?? "", {
    font,
    bounds: { x: 0, y: 0, ...room },
    cellCount: field.getMaxLength() ?? 0,
  });
  const tallest =
    (room.height * COMB_FILL) / font.heightAtSize(1, { descender: false });
  return Math.max(MIN_SIZE, Math.min(fontSize, Math.floor(tallest)));
}

/** The size for one widget, or undefined for what pdf-lib does by itself. */
function sizeFor(
  lib: AutoTextLib,
  field: PDFTextField,
  font: PDFFont,
  widget: Widget,
  stated: number,
): number | undefined {
  if (field.isMultiline())
    return (
      stated ||
      multilineSize(lib, field.getText() ?? "", font, roomIn(lib, widget, 1))
    );
  if (field.isCombed() && !stated)
    return combSize(lib, field, font, roomIn(lib, widget, 0));
  return undefined;
}

/**
 * Draw `field`'s appearance from its value in `font`, as pdf-lib does, except
 * that text of an automatic size keeps an ordinary one in a box of several
 * lines, and that automatic is still what the field says afterwards. Any
 * other kind of field is drawn by pdf-lib unchanged.
 */
export function drawFieldIn(
  lib: AutoTextLib,
  field: PDFField,
  font: PDFFont,
): void {
  const { PDFName, PDFString } = lib;
  const DA = PDFName.of("DA");
  const set = ({ dict }: Holder, da: string) => dict.set(DA, PDFString.of(da));
  const isText = field instanceof lib.PDFTextField;
  if (
    !isText &&
    !(field instanceof lib.PDFDropdown) &&
    !(field instanceof lib.PDFOptionList)
  ) {
    field.defaultUpdateAppearances(font);
    return;
  }
  const { acroField } = field;
  const widgets = acroField.getWidgets();
  const plans = widgets.map((widget) => {
    const da = defaultAppearanceFor(lib, field, widget);
    const holder: Holder =
      ownAppearance(lib, widget) === undefined ? acroField : widget;
    return { widget, holder, da, stated: Math.abs(statedSize(da) ?? 0) };
  });

  if (!isText) field.defaultUpdateAppearances(font);
  else
    field.updateAppearances(font, (_, widget) => {
      const plan = plans.find((p) => p.widget.dict === widget.dict);
      const size = plan && sizeFor(lib, field, font, widget, plan.stated);
      if (size === undefined)
        return lib.defaultTextFieldAppearanceProvider(field, widget, font);
      // Handed over as the widget's own stated size, for the drawing only.
      const kept = widget.dict.get(DA);
      const da = plan!.da ?? "";
      set(
        widget,
        statedSize(da) === undefined
          ? `/${font.name} ${size} Tf ${da || "0 g"}`
          : withSize(da, size),
      );
      let written: string | undefined;
      let drawn;
      try {
        drawn = lib.defaultTextFieldAppearanceProvider(field, widget, font);
        written = ownAppearance(lib, widget);
      } finally {
        if (kept === undefined) widget.dict.delete(DA);
        else widget.dict.set(DA, kept);
      }
      // The font and colour it was drawn with, as pdf-lib records them.
      if (written !== undefined) set(plan!.holder, written);
      return drawn;
    });

  // Whatever size was drawn, an automatic field stays automatic: the next
  // answer is fitted again instead of being held to this one's size.
  for (const { holder, stated } of plans) {
    const da = ownAppearance(lib, holder);
    if (stated === 0 && da !== undefined) set(holder, withSize(da, 0));
  }
}

/**
 * Make a field pdf-lib just placed automatic, and draw it again that way:
 * `addToPage` draws it first, and states the size that filled the box.
 */
export function fitAutomatically(
  lib: AutoTextLib,
  field: PDFField,
  font: PDFFont,
): void {
  const { acroField } = field;
  const da = ownAppearance(lib, acroField) ?? "";
  acroField.dict.set(lib.PDFName.of("DA"), lib.PDFString.of(withSize(da, 0)));
  // The drawing being replaced is in nobody's file yet, so it goes.
  const drawn = acroField
    .getWidgets()
    .map((widget) => widget.getAppearances()?.normal)
    .flatMap((look) => (look ? [field.doc.context.getObjectRef(look)] : []));
  drawFieldIn(lib, field, font);
  for (const ref of drawn) if (ref) field.doc.context.delete(ref);
}

/** {@link drawFieldIn} for every field of a form that lacks its drawing. */
export function drawMissingFields(lib: AutoTextLib, form: PDFForm): void {
  for (const field of form.getFields())
    if (field.needsAppearancesUpdate())
      drawFieldIn(lib, field, form.getDefaultFont());
}
