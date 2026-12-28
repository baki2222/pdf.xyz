"use client";

import { useId, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  LOOK_LINE,
  lookSize,
  type FieldLook,
} from "@/lib/pdf/editor/field-look";
import {
  fillableFileField,
  type FieldFill,
  type FileField,
} from "@/lib/pdf/editor/fields";
import type { FaceWidth } from "@/lib/pdf/editor/line-push";
import type { Rect } from "@/lib/pdf/editor/model";
import { CSS_FONT_STACK } from "@/lib/pdf/editor/text";
import { cn } from "@/lib/utils";

const WHITE = "rgb(255, 255, 255)";
/** A white box says that it can be filled as one without a colour does. */
const TINT_ON_WHITE = "#e8edfa";
const OPTION = { color: "#111827", backgroundColor: "#ffffff" };

/** One of the file's own form widgets, placed on a displayed page. */
export interface PlacedWidget {
  key: string;
  field: FileField;
  /** A radio button's option. */
  option?: string;
  look: FieldLook;
  rect: Rect;
}

/**
 * The file's own form fields, filled in place: a real control over each
 * widget, at its box. What is typed is written into the field itself when
 * the file is applied (`editor/fields.ts`), with the field's appearance
 * redrawn; fields this editor cannot fill (signatures, buttons, read-only
 * ones) are outlined and left alone.
 *
 * The page's picture leaves these answers out, so the control shows each as the
 * file has it drawn: its size at the page's own scale, its side, its colours,
 * one letter to a box. In the site's own letters (dark, 12 points, never under
 * 8 pixels) a coloured box was plain, the end of a long note was out of sight,
 * and on a phone no answer fitted its box (2026-12-28).
 */
export function FormFillLayer({
  widgets,
  fills,
  scale,
  widthOf,
  onFill,
  locked = false,
}: {
  widgets: PlacedWidget[];
  fills: Readonly<Record<string, FieldFill>>;
  scale: number;
  /** The widths the export measures with, once they are here. */
  widthOf: FaceWidth | undefined;
  onFill: (name: string, value: FieldFill | null) => void;
  /** The file's author does not allow filling: outlined, not editable. */
  locked?: boolean;
}) {
  const group = useId();
  /** The field being typed in: its letters are never too small to read. */
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div
      className="pointer-events-none absolute inset-0"
      data-form-fill-layer=""
    >
      {widgets.map((w) => {
        const { field, rect, look } = w;
        const value = fills[field.name] ?? field.value;
        const cells = field.comb ? field.maxLength : undefined;
        const text = typeof value === "string" ? value : "";
        const size =
          widthOf && field.type !== "optionlist"
            ? lookSize(
                look,
                text,
                rect,
                { multiline: field.multiline, cells },
                (s) => widthOf("sans", s, 1),
              )
            : look.size || Math.min(rect.height * 0.7, 12);
        const place = {
          left: rect.x * scale,
          top: rect.y * scale,
          width: Math.max(rect.width * scale, 8),
          height: Math.max(rect.height * scale, 8),
        };
        const style = {
          ...place,
          fontSize: Math.max(open === w.key ? 8 : 0, size * scale),
          fontFamily: CSS_FONT_STACK.helvetica,
          padding: `0 ${(look.border + 1) * scale}px`,
          textAlign: look.align,
          backgroundColor: look.paper === WHITE ? TINT_ON_WHITE : look.paper,
          ...(cells
            ? {
                // Each letter in the middle of the box the file has for it.
                padding: 0,
                textIndent: `calc(${((rect.width / cells) * scale) / 2}px - 0.5ch)`,
                letterSpacing: `calc(${(rect.width / cells) * scale}px - 1ch)`,
              }
            : {}),
        };
        const set = (next: FieldFill) =>
          onFill(field.name, next === field.value ? null : next);
        // The field's look, apart from where it sits: a checkbox sits in its
        // label rather than on the page, so it takes this without `absolute`.
        const fieldSkin =
          "pointer-events-auto border border-info/40 bg-info/10 outline-accent focus:outline-2";
        const common = {
          "data-file-field": field.name,
          "aria-label": field.name,
          onPointerDown: (e: ReactPointerEvent) => e.stopPropagation(),
          onFocus: () => setOpen(w.key),
          onBlur: () => setOpen(null),
          className: `${fieldSkin} absolute`,
          // As the file has it, on the page's own paper, in either colour
          // scheme: black, when it does not say.
          style: {
            ...style,
            color: look.color ?? "#000000",
            accentColor: "#1d4ed8",
          },
        };
        const fillable = !locked && fillableFileField(field);
        if (!fillable) {
          return (
            <span
              key={w.key}
              data-file-field={field.name}
              title={
                locked
                  ? `${field.name}: the PDF's author doesn't allow filling`
                  : field.readOnly
                    ? `${field.name}: read-only`
                    : `${field.name}: can't be filled here`
              }
              className="border-line-strong pointer-events-none absolute border border-dashed"
              // Only where it is: its answer is in the picture, under this.
              style={place}
            />
          );
        }
        if (field.type === "checkbox") {
          const { style: inkStyle, className: _placed, ...rest } = common;
          return (
            <label
              key={w.key}
              className="pointer-events-auto absolute flex items-center justify-center"
              style={place}
              onPointerDown={rest.onPointerDown}
            >
              <input
                type="checkbox"
                checked={value === true}
                onChange={(e) => set(e.target.checked)}
                {...rest}
                // Inside its absolutely placed label the box is relative, and
                // never `absolute` too (cn does not merge; the conflict was
                // first drawn by a jsdom test on 2026-11-08).
                className={cn(fieldSkin, "relative m-0 size-full")}
                style={{
                  color: inkStyle.color,
                  accentColor: inkStyle.accentColor,
                }}
              />
              <span className="sr-only">{field.name}</span>
            </label>
          );
        }
        if (field.type === "radio") {
          return (
            <input
              key={w.key}
              type="radio"
              name={`${group}-${field.name}`}
              value={w.option ?? ""}
              checked={value === w.option}
              onChange={() => set(w.option ?? "")}
              {...common}
              aria-label={`${field.name}: ${w.option ?? ""}`}
              style={{ ...place, accentColor: common.style.accentColor }}
              className={cn(common.className, "m-0")}
            />
          );
        }
        if (field.type === "dropdown" || field.type === "optionlist") {
          return (
            <select
              key={w.key}
              value={typeof value === "string" ? value : ""}
              onChange={(e) => set(e.target.value)}
              {...common}
              className={cn(common.className, "rounded-none")}
            >
              {/* The list that opens is the browser's, on white. */}
              <option value="" style={OPTION}>
                —
              </option>
              {field.options.map((o) => (
                <option key={o} value={o} style={OPTION}>
                  {o}
                </option>
              ))}
            </select>
          );
        }
        return field.multiline ? (
          <textarea
            key={w.key}
            value={text}
            maxLength={field.maxLength}
            onChange={(e) => set(e.target.value)}
            {...common}
            style={{
              ...common.style,
              // Not under 2 pixels: the first line of tiny letters was cut.
              padding: Math.max(2, (look.border + 1) * scale),
              lineHeight: LOOK_LINE,
            }}
            className={cn(common.className, "resize-none")}
          />
        ) : (
          <input
            key={w.key}
            type="text"
            value={text}
            maxLength={field.maxLength}
            onChange={(e) => set(e.target.value)}
            {...common}
          />
        );
      })}
    </div>
  );
}
