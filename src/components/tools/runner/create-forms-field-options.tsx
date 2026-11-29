"use client";

import { useEffect, useId, useMemo, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import {
  DATE_PATTERNS,
  FIELD_ALIGNMENTS,
  FIELD_FONT_SIZES,
  NUMBER_DECIMALS,
  type DatePattern,
  type FieldAlignment,
  type NumberDecimals,
} from "@/lib/pdf/field-properties";
import {
  propertyProblems,
  type FieldPropertySpec,
} from "@/lib/pdf/field-properties-apply";
import type { NewFieldType } from "@/lib/pdf/offered-kinds";
import { TextField } from "./stamp-controls";

/**
 * A builder card's "Field options" (audit create-forms#5, 2026-11-29), in
 * its own chunk so the builder's first load does not carry it. It also
 * checks the card's properties (`propertyProblems`, the engine's own check)
 * and hands the problems back, so the card shows them and Create form waits.
 */

/** The card fields this section reads and writes. */
export interface FieldDraft {
  type: NewFieldType;
  props: Omit<
    FieldPropertySpec,
    "type" | "maxLength" | "multiline" | "defaultValue"
  >;
}

const INPUT_CLASS =
  "w-full rounded-ctl border border-line bg-canvas px-3.5 py-2.5 text-fg outline-none transition placeholder:text-muted focus:border-accent/40 focus:ring-2 focus:ring-accent/50 text-sm";

export function FieldOptions({
  draft,
  spec,
  onChange,
  onProblems,
}: {
  draft: FieldDraft;
  spec: FieldPropertySpec;
  onChange: (patch: Partial<FieldDraft>) => void;
  onProblems: (count: number) => void;
}) {
  const problems = useMemo(() => propertyProblems(spec), [spec]);
  useEffect(() => {
    onProblems(problems.length);
  }, [problems.length, onProblems]);
  return (
    <>
      <FieldProperties draft={draft} onChange={onChange} />
      {problems.length > 0 && (
        <ul className="flex flex-col gap-1">
          {problems.map((message) => (
            <li
              key={message}
              className="text-err flex items-start gap-1.5 text-xs"
            >
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>{message}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * Required, read-only and a tooltip for every kind; font size for the kinds
 * that draw text; alignment, comb boxes and a format for a text field
 * (audit create-forms#5).
 */
function FieldProperties({
  draft,
  onChange,
}: {
  draft: FieldDraft;
  onChange: (patch: Partial<FieldDraft>) => void;
}) {
  const props = draft.props;
  const set = (patch: Partial<FieldDraft["props"]>) =>
    onChange({ props: { ...props, ...patch } });
  const drawsText =
    draft.type === "text" ||
    draft.type === "dropdown" ||
    draft.type === "optionlist";
  // Unset and 0 both read "Auto": either way the text is fitted to the box
  // when the field is made, and choosing Auto writes 0, which also tells a
  // reader that redraws the field to fit it again.
  const fontSize = props.fontSize ? `${props.fontSize}` : "auto";
  const format = props.format;
  return (
    <div className="flex flex-col gap-3">
      <span className="text-muted text-xs font-medium">Field options</span>
      <div className="grid gap-3 sm:grid-cols-2">
        <Toggle
          label="Required"
          description="The reader asks for an answer before the form is sent."
          checked={props.required === true}
          onChange={(on) => set({ required: on || undefined })}
        />
        <Toggle
          label="Read-only"
          description="Shown in the form, but it can't be changed."
          checked={props.readOnly === true}
          onChange={(on) => set({ readOnly: on || undefined })}
        />
      </div>
      <TextField
        label="Tooltip (optional)"
        value={props.tooltip ?? ""}
        onChange={(tooltip) => set({ tooltip: tooltip || undefined })}
        placeholder="Shown when the pointer rests on the field"
      />
      {drawsText && (
        <div className="grid gap-3 sm:grid-cols-2">
          <PlainSelect
            label="Font size"
            value={fontSize}
            onChange={(v) => set({ fontSize: v === "auto" ? 0 : Number(v) })}
            options={[
              { value: "auto", label: "Auto (fit the box)" },
              ...FIELD_FONT_SIZES.map((n) => ({
                value: `${n}`,
                label: `${n} pt`,
              })),
            ]}
          />
          {draft.type === "text" && (
            <PlainSelect
              label="Alignment"
              value={props.alignment ?? "left"}
              onChange={(v) =>
                set({
                  alignment: v === "left" ? undefined : (v as FieldAlignment),
                })
              }
              options={FIELD_ALIGNMENTS.map((a) => ({
                value: a.id,
                label: a.label,
              }))}
            />
          )}
        </div>
      )}
      {draft.type === "text" && (
        <>
          <Toggle
            label="Comb boxes"
            description="Spread the characters into equal boxes, one per character. Needs a max length."
            checked={props.comb === true}
            onChange={(on) => set({ comb: on || undefined })}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <PlainSelect
              label="Format"
              value={format?.kind ?? "none"}
              onChange={(v) =>
                set({
                  format:
                    v === "date"
                      ? { kind: "date", pattern: DATE_PATTERNS[0] }
                      : v === "number"
                        ? { kind: "number", decimals: 2 }
                        : undefined,
                })
              }
              options={[
                { value: "none", label: "None" },
                { value: "date", label: "Date" },
                { value: "number", label: "Number" },
              ]}
            />
            {format?.kind === "date" && (
              <PlainSelect
                label="Date layout"
                value={format.pattern}
                onChange={(v) =>
                  set({
                    format: { kind: "date", pattern: v as DatePattern },
                  })
                }
                options={DATE_PATTERNS.map((p) => ({ value: p, label: p }))}
              />
            )}
            {format?.kind === "number" && (
              <PlainSelect
                label="Decimal places"
                value={`${format.decimals}`}
                onChange={(v) =>
                  set({
                    format: {
                      kind: "number",
                      decimals: Number(v) as NumberDecimals,
                    },
                  })
                }
                options={NUMBER_DECIMALS.map((n) => ({
                  value: `${n}`,
                  label: `${n}`,
                }))}
              />
            )}
          </div>
          {format && (
            <span className="text-muted text-[11px] leading-relaxed">
              Formats work only in PDF readers that run form scripts, such as
              Adobe Acrobat Reader. Other readers accept any text in the field.
            </span>
          )}
        </>
      )}
    </div>
  );
}

function PlainSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-muted text-xs font-medium">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={INPUT_CLASS}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function Toggle({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="border-line bg-wash rounded-panel flex cursor-pointer items-start gap-3 border p-3.5">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="accent-accent mt-0.5 size-4"
      />
      <span className="flex flex-col gap-0.5">
        <span className="text-fg text-sm font-medium">{label}</span>
        {description && (
          <span className="text-muted text-xs leading-relaxed">
            {description}
          </span>
        )}
      </span>
    </label>
  );
}
