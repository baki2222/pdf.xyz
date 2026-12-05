"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import {
  listExistingFields,
  namesAfterEdits,
  validateFieldEdits,
  type ExistingField,
  type ExistingFieldEdit,
  type FieldPlace,
} from "@/lib/pdf/existing-fields";
import type { NewFormContext } from "@/lib/pdf/create-forms";
import { parsePageList } from "@/lib/pdf/ranges";
import { RunnerSection, errorMessage } from "./runner-kit";
import { NumberField, TextField } from "./stamp-controls";

/**
 * Create Fillable Forms' list of the fields a PDF already has (audit
 * create-forms#6, 2026-11-29), in its own chunk: fetched only for a PDF that
 * has fields, so the builder's first load does not carry it. It reads the
 * fields itself, keeps each card's edits, checks them, and hands the builder
 * the edits, how many problems they have, and the names the PDF will hold.
 */

const MAX_COORD = 20000;

/** What the builder needs back from this section. */
export interface ExistingFieldsState {
  edits: ExistingFieldEdit[];
  problems: number;
  /** The PDF's field names after the edits: what a new field must avoid. */
  reserved: string[];
}

export function ExistingFields({
  bytes,
  context,
  specs,
  onState,
}: {
  bytes: Uint8Array;
  context: NewFormContext;
  /** The builder's new fields: their names must not clash with a rename. */
  specs: readonly { name: string }[];
  onState: (state: ExistingFieldsState) => void;
}) {
  const [fields, setFields] = useState<ExistingField[] | null>(null);
  const [fieldEdits, setFieldEdits] = useState<Record<string, EditDraft>>({});
  useEffect(() => {
    let alive = true;
    listExistingFields(bytes).then(
      (list) => alive && setFields(list),
      () => alive && setFields([]),
    );
    return () => {
      alive = false;
    };
  }, [bytes]);
  const list = useMemo(() => fields ?? [], [fields]);
  const edits = useMemo(
    () => editsFrom(list, fieldEdits, context.pageCount),
    [list, fieldEdits, context.pageCount],
  );
  const editErrors = useMemo(
    () => [
      ...edits.problems,
      ...validateFieldEdits(
        list,
        edits.edits,
        context.pageSizes,
        specs.map((spec) => spec.name.trim()),
      ),
    ],
    [list, edits, context.pageSizes, specs],
  );
  useEffect(() => {
    onState({
      edits: edits.edits,
      problems: editErrors.length,
      reserved: fields
        ? namesAfterEdits(list, edits.edits)
        : context.existingNames,
    });
  }, [edits, editErrors.length, list, fields, context.existingNames, onState]);

  if (!fields || fields.length === 0) return null;
  return (
    <RunnerSection
      title="Fields already in this PDF"
      aside={
        <span className="text-muted text-xs">
          {fields.length} field{fields.length === 1 ? "" : "s"}
        </span>
      }
    >
      <div className="flex flex-col gap-4">
        <span className="text-muted text-xs leading-relaxed">
          Rename, move, resize or delete a field, or show it on more pages. A
          copy on another page is the same field, so it holds the same answer in
          every place.
        </span>
        {fields.map((field) => (
          <ExistingFieldCard
            key={field.name}
            field={field}
            context={context}
            draft={fieldEdits[field.name] ?? blankEdit(field)}
            errors={editErrors
              .filter((e) => e.name === field.name)
              .map((e) => e.message)}
            onChange={(patch) =>
              setFieldEdits((prev) => ({
                ...prev,
                [field.name]: {
                  ...(prev[field.name] ?? blankEdit(field)),
                  ...patch,
                },
              }))
            }
          />
        ))}
      </div>
    </RunnerSection>
  );
}

/** One existing field's card, as typed. */
interface EditDraft {
  delete: boolean;
  name: string;
  /** Its one place, as typed; null when it is drawn in several. */
  place: FieldPlace | null;
  /** "Also show on pages", as typed: "2-3, 5". */
  copyText: string;
}

function blankEdit(field: ExistingField): EditDraft {
  return {
    delete: false,
    name: field.name,
    place: field.places.length === 1 ? { ...field.places[0]! } : null,
    copyText: "",
  };
}

/** The cards that changed, as the engine's edits, and any page-list problem. */
function editsFrom(
  fields: readonly ExistingField[],
  drafts: Readonly<Record<string, EditDraft>>,
  pageCount: number,
): {
  edits: ExistingFieldEdit[];
  problems: { name: string; message: string }[];
} {
  const edits: ExistingFieldEdit[] = [];
  const problems: { name: string; message: string }[] = [];
  for (const field of fields) {
    const d = drafts[field.name];
    if (!d) continue;
    if (d.delete) {
      edits.push({ name: field.name, delete: true });
      continue;
    }
    const edit: ExistingFieldEdit = { name: field.name };
    if (d.name.trim() !== field.name) edit.rename = d.name;
    const was = field.places[0];
    if (
      d.place &&
      was &&
      (["page", "x", "y", "width", "height"] as const).some(
        (k) => d.place![k] !== was[k],
      )
    )
      edit.move = d.place;
    if (d.copyText.trim()) {
      try {
        edit.copyTo = parsePageList(d.copyText, pageCount).map((i) => i + 1);
      } catch (err) {
        problems.push({ name: field.name, message: errorMessage(err) });
      }
    }
    if (edit.rename !== undefined || edit.move || edit.copyTo) edits.push(edit);
  }
  return { edits, problems };
}

const KIND_LABEL: Record<ExistingField["kind"], string> = {
  text: "Text",
  checkbox: "Checkbox",
  dropdown: "Dropdown",
  optionlist: "List",
  radio: "Radio group",
  other: "Other",
};

function ExistingFieldCard({
  field,
  context,
  draft,
  errors,
  onChange,
}: {
  field: ExistingField;
  context: NewFormContext;
  draft: EditDraft;
  errors: string[];
  onChange: (patch: Partial<EditDraft>) => void;
}) {
  const grouped = field.name.includes(".");
  const setPlace = (patch: Partial<FieldPlace>) =>
    draft.place && onChange({ place: { ...draft.place, ...patch } });
  return (
    <div
      data-existing-field={field.name}
      className="border-line bg-wash rounded-panel flex flex-col gap-4 border p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-fg text-sm font-medium">
          {field.name} · {KIND_LABEL[field.kind]}
        </span>
        <Toggle
          label="Delete this field"
          checked={draft.delete}
          onChange={(on) => onChange({ delete: on })}
        />
      </div>
      {!draft.delete && (
        <>
          {grouped ? (
            <span className="text-muted text-[11px] leading-relaxed">
              This field is inside a group, so its name can&apos;t be changed
              here.
            </span>
          ) : (
            <TextField
              label="Field name"
              value={draft.name}
              onChange={(name) => onChange({ name })}
            />
          )}
          {draft.place ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <NumberField
                label="Page"
                value={draft.place.page}
                min={1}
                max={Math.max(1, context.pageCount)}
                onChange={(page) => setPlace({ page })}
              />
              <NumberField
                label="X"
                value={draft.place.x}
                min={0}
                max={MAX_COORD}
                onChange={(x) => setPlace({ x })}
              />
              <NumberField
                label="Y"
                value={draft.place.y}
                min={0}
                max={MAX_COORD}
                onChange={(y) => setPlace({ y })}
              />
              <NumberField
                label="Width"
                value={draft.place.width}
                min={1}
                max={MAX_COORD}
                onChange={(width) => setPlace({ width })}
              />
              <NumberField
                label="Height"
                value={draft.place.height}
                min={1}
                max={MAX_COORD}
                onChange={(height) => setPlace({ height })}
              />
            </div>
          ) : (
            <span className="text-muted text-[11px] leading-relaxed">
              Drawn in {field.places.length} places, so it can&apos;t be moved
              or copied as one box here.
            </span>
          )}
          {draft.place && field.kind !== "radio" && (
            <TextField
              label="Also show on pages (optional)"
              value={draft.copyText}
              onChange={(copyText) => onChange({ copyText })}
              placeholder="e.g. 2-3, 5"
            />
          )}
        </>
      )}
      {errors.length > 0 && (
        <ul className="flex flex-col gap-1">
          {errors.map((message) => (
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
