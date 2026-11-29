"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Download,
  FilePlus2,
  Info,
  Plus,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import {
  createdFormOutputName,
  createFormFields,
  parseOptions,
  readFormContext,
  validateFormFields,
  type CreateFormResult,
  type NewDropdownField,
  type NewFieldType,
  type NewFormContext,
  type NewFormField,
  type NewOptionListField,
  type NewRadioField,
  type NewTextField,
  type PageDimensions,
} from "@/lib/pdf/create-forms";
import {
  FIELD_TYPE_BUTTON_LABELS,
  FIELD_TYPE_LABELS,
  NEW_FIELD_TYPES,
} from "@/lib/pdf/offered-kinds";
import { fieldBoxes } from "@/lib/pdf/field-boxes";
import {
  namesAfterEdits,
  validateFieldEdits,
  type ExistingField,
  type ExistingFieldEdit,
  type FieldPlace,
} from "@/lib/pdf/existing-fields";
import { parsePageList } from "@/lib/pdf/ranges";
import {
  AUTO_FONT_SIZE,
  DATE_PATTERNS,
  FIELD_ALIGNMENTS,
  FIELD_FONT_SIZES as FONT_SIZES,
  NUMBER_DECIMALS,
  type DatePattern,
  type FieldAlignment,
  type FieldFormat,
  type NumberDecimals,
} from "@/lib/pdf/field-properties";
import { downloadBytes } from "@/lib/pdf/browser";
import Link from "next/link";
import { EDITOR_FIELD_LABEL } from "@/lib/pdf/editor/model";
import { EDITOR_FORMS_GROUP } from "@/lib/pdf/offered-kinds";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  ErrorNote,
  ResultPanel,
  RunButton,
  RunnerSection,
  Spinner,
  errorMessage,
  outputFile,
  useAsyncRun,
} from "./runner-kit";
import { RunBar } from "./run-bar";
import { useUnsavedGuard } from "./use-unsaved-guard";
import { FileHeader, SinglePdfRunner } from "./single-pdf-runner";
import {
  NumberField,
  PrivacyLine,
  SegmentedControl,
  TextField,
} from "./stamp-controls";
import type { LoadedPdf } from "./use-single-pdf";
import type { Finder, Found } from "./create-forms-detect";

export function CreateFormsRunner() {
  return (
    <SinglePdfRunner
      hint="One PDF · form fields are added locally in your browser"
      handoffSlug="create-forms"
      toolName="Create Fillable Forms"
    >
      {(pdf, reset) => <FormBuilderStage pdf={pdf} onReset={reset} />}
    </SinglePdfRunner>
  );
}

/* ------------------------------------------------------------------ *
 *  Load the target PDF's pages + existing fields before building.
 * ------------------------------------------------------------------ */

type ContextState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; context: NewFormContext };

/**
 * The page preview's chunk (backlog #17): requested WITH the PDF read, so it
 * costs no round trip of its own and no page pays for it before a file is
 * added. The builder works without it: the numbers are the source.
 */
type PreviewModule = typeof import("./create-forms-preview");
type PreviewState = PreviewModule | "loading" | "failed";
const loadPreview = () => import("./create-forms-preview");

/**
 * Find fields' chunk (backlog #17, S2): fetched when the button is pressed,
 * never before, and never prefetched (most visits never press it).
 */
type DetectModule = typeof import("./create-forms-detect");
const loadDetect = () => import("./create-forms-detect");

function FormBuilderStage({
  pdf,
  onReset,
}: {
  pdf: LoadedPdf;
  onReset: () => void;
}) {
  // Keyed by file upstream, so this remounts (fresh "loading") for each PDF.
  const [state, setState] = useState<ContextState>({ status: "loading" });
  const [preview, setPreview] = useState<PreviewState>("loading");

  useEffect(() => {
    if (preview !== "loading") return;
    let alive = true;
    loadPreview().then(
      (mod) => {
        if (alive) setPreview(mod);
      },
      () => {
        if (alive) setPreview("failed");
      },
    );
    return () => {
      alive = false;
    };
  }, [preview]);

  useEffect(() => {
    let alive = true;
    readFormContext(pdf.bytes)
      .then((context) => {
        if (alive) setState({ status: "ready", context });
      })
      .catch((err) => {
        if (alive) setState({ status: "error", message: errorMessage(err) });
      });
    return () => {
      alive = false;
    };
  }, [pdf.bytes]);

  if (state.status === "loading") {
    return (
      <div className="flex flex-col gap-4">
        <FileHeader pdf={pdf} />
        <div className="border-line bg-wash text-muted rounded-panel flex items-center justify-center gap-2 border px-6 py-12 text-sm">
          <Spinner />
          Reading the PDF…
        </div>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="flex flex-col gap-4">
        <FileHeader pdf={pdf} />
        <ErrorNote message={state.message} />
      </div>
    );
  }

  return (
    <FormBuilder
      pdf={pdf}
      context={state.context}
      onReset={onReset}
      preview={preview}
      onRetryPreview={() => setPreview("loading")}
    />
  );
}

/* ------------------------------------------------------------------ *
 *  Draft model — loose, UI-friendly rows converted to strict specs.
 * ------------------------------------------------------------------ */

interface FieldDraft {
  id: string;
  type: NewFieldType;
  name: string;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Text default value, or the chosen default option for choice fields. */
  defaultValue: string;
  multiline: boolean;
  /** Text max length as raw input; blank means no limit. */
  maxLength: string;
  checked: boolean;
  /** Choice options, one per line. */
  optionsText: string;
  editable: boolean;
  multiselect: boolean;
  // Per-field properties (audit create-forms#5).
  required: boolean;
  readOnly: boolean;
  tooltip: string;
  /** "auto", or a size from FONT_SIZES as text. */
  fontSize: string;
  alignment: FieldAlignment;
  comb: boolean;
  format: "none" | FieldFormat["kind"];
  datePattern: DatePattern;
  decimals: NumberDecimals;
}

const DRAFT_WIDTH = 200;
const DRAFT_HEIGHT = 24;
/** The first card's top gap: y = 700 on a US Letter page, as it always was. */
const DRAFT_TOP_GAP = 92;
const DRAFT_STEP = 44;

/**
 * A new card, placed on page 1 AS IT IS. The position used to be a fixed
 * x 72, y 700, stepping down 44 pt per card: right for portrait Letter, but
 * past the top of a landscape Letter (612 tall) or A5 (595) page, so the
 * builder opened with "Field extends past page 1" and a disabled "Create
 * form" (audit #39, pinned in create-forms-runner.test.tsx).
 */
function makeDraft(
  id: string,
  n: number,
  page: PageDimensions | undefined,
): FieldDraft {
  const { width = 612, height = 792 } = page ?? {};
  const top = height - DRAFT_TOP_GAP;
  // Step new rows down the page so they don't all stack on one spot.
  const y = Math.max(Math.min(96, top), top - ((n - 1) % 14) * DRAFT_STEP);
  return {
    id,
    type: "text",
    name: `field_${n}`,
    page: 1,
    x: Math.max(0, Math.min(72, width - DRAFT_WIDTH)),
    y: Math.max(0, y),
    width: DRAFT_WIDTH,
    height: DRAFT_HEIGHT,
    defaultValue: "",
    multiline: false,
    maxLength: "",
    checked: false,
    optionsText: "",
    editable: false,
    multiselect: false,
    required: false,
    readOnly: false,
    tooltip: "",
    fontSize: "auto",
    alignment: "left",
    comb: false,
    format: "none",
    datePattern: DATE_PATTERNS[0],
    decimals: 2,
  };
}

/** The properties every kind carries, as the engine takes them. */
function draftProperties(d: FieldDraft) {
  const out: { required?: true; readOnly?: true; tooltip?: string } = {};
  if (d.required) out.required = true;
  if (d.readOnly) out.readOnly = true;
  if (d.tooltip.trim()) out.tooltip = d.tooltip.trim();
  return out;
}

/** Font size as the engine takes it: Auto is 0. */
function draftFontSize(d: FieldDraft): number {
  return d.fontSize === "auto" ? AUTO_FONT_SIZE : Number(d.fontSize);
}

/**
 * Clear a choice default that is no longer one of the options. A default is
 * shared across types and modes, and was cleared only when the options text
 * changed: a default typed under "Allow custom typing" outlived the toggle, or
 * a switch to List or Radio, hidden behind a select reading "— None —" while
 * the card said it "isn't one of the options" — and choosing "— None —"
 * fires no change, so the person was stuck (audit #39). Every edit of a card
 * passes through here, so no path can leave such a default behind. The match
 * is the one `validateFormFields` makes: trimmed.
 */
function withLiveDefault(d: FieldDraft): FieldDraft {
  const choice =
    d.type === "radio" ||
    d.type === "optionlist" ||
    (d.type === "dropdown" && !d.editable);
  const def = d.defaultValue.trim();
  if (!choice || !def) return d;
  const options = parseOptions(d.optionsText).map((o) => o.trim());
  return options.includes(def) ? d : { ...d, defaultValue: "" };
}

/** Convert a UI draft into the strict, validated spec the engine consumes. */
function draftToSpec(d: FieldDraft): NewFormField {
  const { name, page, x, y, width, height } = d;
  switch (d.type) {
    case "text": {
      const spec: NewTextField = {
        type: "text",
        name,
        page,
        x,
        y,
        width,
        height,
      };
      if (d.defaultValue) spec.defaultValue = d.defaultValue;
      if (d.multiline) spec.multiline = true;
      if (d.maxLength.trim() !== "") spec.maxLength = Number(d.maxLength);
      Object.assign(spec, draftProperties(d));
      spec.fontSize = draftFontSize(d);
      if (d.alignment !== "left") spec.alignment = d.alignment;
      if (d.comb) spec.comb = true;
      if (d.format === "date")
        spec.format = { kind: "date", pattern: d.datePattern };
      if (d.format === "number")
        spec.format = { kind: "number", decimals: d.decimals };
      return spec;
    }
    case "checkbox":
      return {
        type: "checkbox",
        name,
        page,
        x,
        y,
        width,
        height,
        checked: d.checked,
        ...draftProperties(d),
      };
    case "dropdown": {
      const spec: NewDropdownField = {
        type: "dropdown",
        name,
        page,
        x,
        y,
        width,
        height,
        options: parseOptions(d.optionsText),
      };
      if (d.editable) spec.editable = true;
      if (d.defaultValue) spec.defaultValue = d.defaultValue;
      Object.assign(spec, draftProperties(d));
      spec.fontSize = draftFontSize(d);
      return spec;
    }
    case "optionlist": {
      const spec: NewOptionListField = {
        type: "optionlist",
        name,
        page,
        x,
        y,
        width,
        height,
        options: parseOptions(d.optionsText),
      };
      if (d.multiselect) spec.multiselect = true;
      if (d.defaultValue) spec.defaultValue = d.defaultValue;
      Object.assign(spec, draftProperties(d));
      spec.fontSize = draftFontSize(d);
      return spec;
    }
    case "radio": {
      const spec: NewRadioField = {
        type: "radio",
        name,
        page,
        x,
        y,
        width,
        height,
        options: parseOptions(d.optionsText),
        ...draftProperties(d),
      };
      if (d.defaultValue) spec.defaultValue = d.defaultValue;
      return spec;
    }
  }
}

/** The kinds offered — the same list the tool page counts (`offered-kinds`). */
const TYPE_OPTIONS: { value: NewFieldType; label: string }[] =
  NEW_FIELD_TYPES.map((value) => ({
    value,
    label: FIELD_TYPE_BUTTON_LABELS[value],
  }));

const MAX_COORD = 20000;

const ADD_BUTTON =
  "border-line bg-wash text-fg hover:border-accent/40 hover:bg-accent/10 hover:text-fg rounded-ctl inline-flex items-center justify-center gap-1.5 self-start border px-3.5 py-2 text-xs font-medium transition";

/* ------------------------------------------------------------------ *
 *  Builder
 * ------------------------------------------------------------------ */

function FormBuilder({
  pdf,
  context,
  onReset,
  preview,
  onRetryPreview,
}: {
  pdf: LoadedPdf;
  context: NewFormContext;
  onReset: () => void;
  preview: PreviewState;
  onRetryPreview: () => void;
}) {
  const { busy, error, result, run, reset } = useAsyncRun<CreateFormResult>();
  const counter = useRef(1);
  const firstPage = context.pageSizes[0];
  const [drafts, setDrafts] = useState<FieldDraft[]>(() => [
    makeDraft("f1", 1, firstPage),
  ]);
  // Anything changed from the one blank field the builder starts with.
  const [pristine] = useState(() => JSON.stringify(drafts));
  const untouched = JSON.stringify(drafts) === pristine;
  // Find fields' suggestions: their own state, never drafts, so neither the
  // card checks below nor "Create form" can see one until it is added.
  const [found, setFound] = useState<Found>({ list: [], note: null });
  // The chunk once loaded; null if it failed (a press tries again).
  const [detect, setDetect] = useState<DetectModule | null>();
  const [runId, setRunId] = useState(0);
  useUnsavedGuard(
    (!untouched || found.list.length > 0) && !result,
    "your form fields",
  );

  const specs = useMemo(() => drafts.map(draftToSpec), [drafts]);
  // Changes to the fields the PDF already has (audit create-forms#6).
  const [fieldEdits, setFieldEdits] = useState<Record<string, EditDraft>>({});
  const edits = useMemo(
    () => editsFrom(context.existingFields, fieldEdits, context.pageCount),
    [context.existingFields, fieldEdits, context.pageCount],
  );
  const editErrors = useMemo(() => {
    const out = validateFieldEdits(
      context.existingFields,
      edits.edits,
      context.pageSizes,
      specs.map((spec) => spec.name.trim()),
    );
    return [...edits.problems, ...out];
  }, [context.existingFields, context.pageSizes, edits, specs]);
  const reserved = useMemo(
    () => namesAfterEdits(context.existingFields, edits.edits),
    [context.existingFields, edits.edits],
  );
  const errors = useMemo(
    () =>
      validateFormFields(specs, context.pageSizes, reserved).filter(
        // Saving only edits to existing fields needs no new field.
        (e) =>
          !(e.index === -1 && specs.length === 0 && edits.edits.length > 0),
      ),
    [specs, context.pageSizes, reserved, edits.edits.length],
  );
  const errorsByIndex = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const err of errors) {
      const list = map.get(err.index) ?? [];
      list.push(err.message);
      map.set(err.index, list);
    }
    return map;
  }, [errors]);
  const formErrors = errorsByIndex.get(-1) ?? [];

  // The card the preview shows the page of. Pressing or focusing a card
  // selects it, and so does pressing its box on the preview. Or one of Find
  // fields' suggestions, by its key (never a card id: "f1", "f2"...).
  const [selectedId, setSelectedId] = useState<string | null>("f1");
  const picked = found.list.find((p) => p.key === selectedId);
  const selected = picked
    ? null
    : (drafts.find((d) => d.id === selectedId) ?? drafts[0] ?? null);
  const shownPage = picked
    ? picked.page
    : selected &&
        Number.isInteger(selected.page) &&
        selected.page >= 1 &&
        selected.page <= context.pageCount
      ? selected.page
      : 1;
  // What Find fields' chunk reads and changes: the panel, Add and the
  // preview's third state are there, not in this page's first load.
  const finder: Finder<FieldDraft> = {
    bytes: pdf.bytes,
    drafts,
    setDrafts,
    untouched,
    make: (id) => makeDraft(id, 1, firstPage),
    context,
    validate: validateFormFields,
    found,
    setFound,
    selected: selectedId,
    select: setSelectedId,
  };
  const findFields = () => {
    setRunId((n) => n + 1);
    if (!detect) loadDetect().then(setDetect, () => setDetect(null));
  };

  const addField = () => {
    counter.current += 1;
    const n = counter.current;
    setDrafts((prev) => [...prev, makeDraft(`f${n}`, n, firstPage)]);
    setSelectedId(`f${n}`);
  };
  const removeField = (id: string) =>
    setDrafts((prev) => prev.filter((d) => d.id !== id));
  const updateField = (id: string, patch: Partial<FieldDraft>) =>
    setDrafts((prev) =>
      prev.map((d) => (d.id === id ? withLiveDefault({ ...d, ...patch }) : d)),
    );

  const onRun = () => {
    void run(async () =>
      createFormFields(pdf.bytes, drafts.map(draftToSpec), edits.edits),
    );
  };

  if (result) {
    return (
      <ResultPanel
        title="Fillable form ready"
        summary={
          <>
            {result.fieldCount} field{result.fieldCount === 1 ? "" : "s"} added
            to your PDF
            {result.edited > 0
              ? ` · ${result.edited} existing field${result.edited === 1 ? "" : "s"} changed`
              : ""}
          </>
        }
        onReset={onReset}
        output={outputFile(result.bytes, createdFormOutputName(pdf.file.name))}
        onAdjust={reset}
        expectedPages={pdf.pageCount}
      >
        <button
          type="button"
          onClick={() =>
            downloadBytes(result.bytes, createdFormOutputName(pdf.file.name))
          }
          className={buttonVariants({ variant: "primary", size: "lg" })}
        >
          <Download className="size-4" aria-hidden />
          Download form PDF
        </button>
        <p className="text-muted text-xs">
          Open it in any PDF viewer, or use{" "}
          <span className="text-fg">Fill Forms</span> to complete the new
          fields.
        </p>
      </ResultPanel>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <FileHeader pdf={pdf} />

      <CoordinateHelp context={context} />

      <RunnerSection
        title="Page preview"
        aside={
          selected ? (
            <span className="text-muted text-xs">
              Showing page {shownPage}, where{" "}
              {selected.name.trim() || "the unnamed field"} is
            </span>
          ) : undefined
        }
      >
        {typeof preview === "object" ? (
          <preview.CreateFormsPreview
            bytes={pdf.bytes}
            page={shownPage}
            pageCount={context.pageCount}
            size={
              context.pageSizes[shownPage - 1] ?? { width: 612, height: 792 }
            }
            fields={drafts
              .map((d, i) => ({ d, spec: specs[i]! }))
              .filter(({ d }) => d.page === shownPage)
              .map(({ d, spec }) => ({
                id: d.id,
                name: d.name,
                type: d.type,
                kind: FIELD_TYPE_LABELS[d.type],
                x: d.x,
                y: d.y,
                boxes: fieldBoxes(spec),
              }))}
            selectedId={selected?.id ?? null}
            onSelect={setSelectedId}
            onMove={(id, at) => updateField(id, at)}
            find={detect && { detect, finder }}
          />
        ) : preview === "failed" ? (
          <ErrorNote
            message="The page preview didn't load. You can still place every field with the numbers on its card."
            action={
              <button
                type="button"
                onClick={onRetryPreview}
                className="font-semibold underline underline-offset-2"
              >
                Try again
              </button>
            }
          />
        ) : (
          <p className="text-muted inline-flex items-center gap-2 text-sm">
            <Spinner /> Loading the page preview…
          </p>
        )}
      </RunnerSection>

      {runId > 0 &&
        (detect ? (
          <detect.FoundFields key={runId} f={finder} />
        ) : detect === null ? (
          <ErrorNote message="Find fields didn't load." />
        ) : (
          // The chunk is on its way: the press shows at once, in the
          // preview's own loading markup (gzip finds it twice). Inside S2's
          // 0.3 KB only so: a role, a reset of the failure note on a retry
          // and "use Add field" on that note cost 50 B gz between them, and
          // the panel that replaces this line is the live region (review
          // round 7, measured on the merged build).
          <p className="text-muted inline-flex items-center gap-2 text-sm">
            <Spinner /> Loading Find fields…
          </p>
        ))}

      <RunnerSection
        title="Form fields"
        aside={
          <span className="text-muted text-xs">
            {drafts.length} field{drafts.length === 1 ? "" : "s"}
          </span>
        }
      >
        <div className="flex flex-col gap-4">
          {drafts.map((draft, index) => (
            <FieldCard
              key={draft.id}
              draft={draft}
              selected={draft.id === selected?.id}
              onSelect={() => setSelectedId(draft.id)}
              context={context}
              errors={errorsByIndex.get(index) ?? []}
              onChange={(patch) => updateField(draft.id, patch)}
              onRemove={() => removeField(draft.id)}
            />
          ))}
          {drafts.length === 0 && (
            <p className="border-line-strong bg-wash text-muted rounded-panel border border-dashed px-4 py-8 text-center text-sm">
              No fields yet — add one to start building your form.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={addField} className={ADD_BUTTON}>
              <Plus className="size-4" aria-hidden />
              Add field
            </button>
            <button type="button" onClick={findFields} className={ADD_BUTTON}>
              Find fields
            </button>
          </div>
        </div>
      </RunnerSection>

      {context.existingFields.length > 0 && (
        <RunnerSection
          title="Fields already in this PDF"
          aside={
            <span className="text-muted text-xs">
              {context.existingFields.length} field
              {context.existingFields.length === 1 ? "" : "s"}
            </span>
          }
        >
          <div className="flex flex-col gap-4">
            <span className="text-muted text-xs leading-relaxed">
              Rename, move, resize or delete a field, or show it on more pages.
              A copy on another page is the same field, so it holds the same
              answer in every place.
            </span>
            {context.existingFields.map((field) => (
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
      )}

      {formErrors.map((message) => (
        <ErrorNote key={message} message={message} />
      ))}
      {error && <ErrorNote message={error} />}

      <PrivacyLine>
        Fields are added on your device — your PDF never leaves the browser.
      </PrivacyLine>

      <RunBar>
        <div className="flex flex-wrap items-center justify-end gap-3">
          {detect && <detect.RunNote f={finder} />}
          {errors.length + editErrors.length > 0 &&
            (drafts.length > 0 || edits.edits.length > 0) && (
              <span className="text-warn text-xs">
                Fix {errors.length + editErrors.length} issue
                {errors.length + editErrors.length === 1 ? "" : "s"} above to
                continue.
              </span>
            )}
          <RunButton
            onClick={onRun}
            busy={busy}
            disabled={
              errors.length > 0 ||
              editErrors.length > 0 ||
              (drafts.length === 0 && edits.edits.length === 0)
            }
            busyLabel="Creating…"
          >
            <FilePlus2 className="size-4" aria-hidden />
            Create form
          </RunButton>
        </div>
      </RunBar>
    </div>
  );
}

/*
 * Edit PDF drags out the same field types plus a signature field (audit
 * create-forms#1); the help box names it as the catalogue does. WAS read
 * from the tool directory (`getToolEntry`), which put every tool's row in
 * this page's first load for one link; since 2026-11-09 it is here, and
 * `linked-tool-names.test.ts` holds it to the catalogue (a rename or a
 * removal turns it red, as the lookup threw before).
 */
export const CREATE_FORMS_EDIT_PDF = {
  slug: "edit-pdf",
  name: "Edit PDF",
} as const;
const EDIT_PDF = CREATE_FORMS_EDIT_PDF;

/* ------------------------------------------------------------------ *
 *  Existing fields (audit create-forms#6)
 * ------------------------------------------------------------------ */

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

/* ------------------------------------------------------------------ *
 *  Coordinate help
 * ------------------------------------------------------------------ */

function CoordinateHelp({ context }: { context: NewFormContext }) {
  const first = context.pageSizes[0];
  return (
    <div className="border-line bg-wash rounded-panel flex items-start gap-3 border px-4 py-3.5">
      <Info className="text-accent mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="text-muted flex flex-col gap-1 text-xs leading-relaxed">
        <span>
          Positions are <span className="text-fg">PDF points</span> (1 pt =
          1/72&quot;), measured from the{" "}
          <span className="text-fg">bottom-left</span> corner of the page as
          it&apos;s displayed — X goes right, Y goes up.
          {first
            ? ` Page 1 is ${Math.round(first.width)} × ${Math.round(first.height)} pt.`
            : ""}
        </span>
        <span className="text-muted">
          Type the numbers on a field&apos;s card, or set X and Y on the page
          preview: click where the field&apos;s bottom-left corner should go,
          drag its box, or use the arrow keys. Find fields suggests fields to
          check. Need a {EDITOR_FIELD_LABEL.signature.toLowerCase()}?{" "}
          <Link
            href={`/tools/${EDIT_PDF.slug}`}
            className="text-fg font-medium underline underline-offset-2"
          >
            {EDIT_PDF.name}
          </Link>{" "}
          adds one under {EDITOR_FORMS_GROUP}, in your browser too.
          {context.existingNames.length > 0
            ? ` This PDF already has ${context.existingNames.length} field${
                context.existingNames.length === 1 ? "" : "s"
              } — new names must differ.`
            : ""}
        </span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 *  Field card
 * ------------------------------------------------------------------ */

// The size is not in the base: the options box sets its own (text-xs), and
// cn() joins rather than merges, so a base size would ship beside it.
const INPUT_BASE =
  "w-full rounded-ctl border border-line bg-canvas px-3.5 py-2.5 text-fg outline-none transition placeholder:text-muted focus:border-accent/40 focus:ring-2 focus:ring-accent/50";
const INPUT_CLASS = `${INPUT_BASE} text-sm`;

function FieldCard({
  draft,
  selected,
  onSelect,
  context,
  errors,
  onChange,
  onRemove,
}: {
  draft: FieldDraft;
  /** The card whose page the preview shows (outlined in the accent). */
  selected: boolean;
  onSelect: () => void;
  context: NewFormContext;
  errors: string[];
  onChange: (patch: Partial<FieldDraft>) => void;
  onRemove: () => void;
}) {
  const size =
    Number.isInteger(draft.page) &&
    draft.page >= 1 &&
    draft.page <= context.pageCount
      ? context.pageSizes[draft.page - 1]
      : undefined;
  const pageHint = size
    ? `Page ${draft.page} · ${Math.round(size.width)} × ${Math.round(size.height)} pt`
    : `Page ${draft.page} · out of range`;

  return (
    <div
      data-field-card={draft.id}
      className="border-line bg-wash rounded-panel flex flex-col gap-4 border p-4 sm:p-5"
      // The raw `--sf-accent` token, not the accent's theme variable:
      // Tailwind emits a theme variable once any scanned file names it (a
      // comment included), and naming it here grew the shipped stylesheet,
      // at its ceiling, by 32 B for one border.
      style={selected ? { borderColor: "var(--sf-accent)" } : undefined}
      onFocusCapture={onSelect}
      onPointerDownCapture={onSelect}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          label="Field type"
          value={draft.type}
          onChange={(type) => onChange({ type })}
          options={TYPE_OPTIONS}
        />
        <button
          type="button"
          onClick={onRemove}
          className="border-line text-muted hover:border-err/40 hover:bg-err/10 hover:text-err rounded-ctl inline-flex items-center gap-1.5 border px-2.5 py-1.5 text-xs transition"
          aria-label="Remove field"
        >
          <Trash2 className="size-3.5" aria-hidden />
          Remove
        </button>
      </div>

      <TextField
        label="Field name"
        value={draft.name}
        onChange={(name) => onChange({ name })}
        placeholder="e.g. full_name"
      />

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted text-xs font-medium">Placement</span>
          <span
            className={cn("text-[11px]", size ? "text-muted" : "text-warn")}
          >
            {pageHint}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <NumberField
            label="Page"
            value={draft.page}
            min={1}
            max={Math.max(1, context.pageCount)}
            onChange={(page) => onChange({ page })}
          />
          <NumberField
            label="X"
            value={draft.x}
            min={0}
            max={MAX_COORD}
            onChange={(x) => onChange({ x })}
          />
          <NumberField
            label="Y"
            value={draft.y}
            min={0}
            max={MAX_COORD}
            onChange={(y) => onChange({ y })}
          />
          <NumberField
            label={draft.type === "radio" ? "Button W" : "Width"}
            value={draft.width}
            min={1}
            max={MAX_COORD}
            onChange={(width) => onChange({ width })}
          />
          <NumberField
            label={draft.type === "radio" ? "Button H" : "Height"}
            value={draft.height}
            min={1}
            max={MAX_COORD}
            onChange={(height) => onChange({ height })}
          />
        </div>
      </div>

      <TypeOptions draft={draft} onChange={onChange} />

      <FieldProperties draft={draft} onChange={onChange} />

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

/* ------------------------------------------------------------------ *
 *  Per-type option editors
 * ------------------------------------------------------------------ */

function TypeOptions({
  draft,
  onChange,
}: {
  draft: FieldDraft;
  onChange: (patch: Partial<FieldDraft>) => void;
}) {
  const options = parseOptions(draft.optionsText);
  // A default the new options no longer name is cleared by `withLiveDefault`.
  const setOptions = (optionsText: string) => onChange({ optionsText });

  switch (draft.type) {
    case "text":
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label="Default text (optional)"
            value={draft.defaultValue}
            onChange={(defaultValue) => onChange({ defaultValue })}
            placeholder="Pre-filled value"
          />
          <TextField
            label="Max length (optional)"
            value={draft.maxLength}
            onChange={(maxLength) =>
              onChange({ maxLength: maxLength.replace(/[^0-9]/g, "") })
            }
            placeholder="No limit"
          />
          <div className="sm:col-span-2">
            <Toggle
              label="Multiple lines"
              description="Let the field hold several lines of text."
              checked={draft.multiline}
              onChange={(multiline) => onChange({ multiline })}
            />
          </div>
        </div>
      );
    case "checkbox":
      return (
        <Toggle
          label="Checked by default"
          description="Start the checkbox ticked in the exported form."
          checked={draft.checked}
          onChange={(checked) => onChange({ checked })}
        />
      );
    case "dropdown":
      return (
        <div className="flex flex-col gap-3">
          <OptionsEditor value={draft.optionsText} onChange={setOptions} />
          {/* No "Allow multiple selections" here: a dropdown is a combo box,
              and viewers ignore MultiSelect on one (audit #39). List offers
              it, and honours it. */}
          <Toggle
            label="Allow custom typing"
            description="Combo box: accept values outside the list."
            checked={draft.editable}
            onChange={(editable) => onChange({ editable })}
          />
          {draft.editable ? (
            <TextField
              label="Default value (optional)"
              value={draft.defaultValue}
              onChange={(defaultValue) => onChange({ defaultValue })}
              placeholder="Any value"
            />
          ) : (
            <DefaultSelect
              options={options}
              value={draft.defaultValue}
              onChange={(defaultValue) => onChange({ defaultValue })}
            />
          )}
        </div>
      );
    case "optionlist":
      return (
        <div className="flex flex-col gap-3">
          <OptionsEditor value={draft.optionsText} onChange={setOptions} />
          <Toggle
            label="Allow multiple selections"
            checked={draft.multiselect}
            onChange={(multiselect) => onChange({ multiselect })}
          />
          <DefaultSelect
            options={options}
            value={draft.defaultValue}
            onChange={(defaultValue) => onChange({ defaultValue })}
          />
        </div>
      );
    case "radio":
      return (
        <div className="flex flex-col gap-3">
          <OptionsEditor
            value={draft.optionsText}
            onChange={setOptions}
            hint="Buttons stack downward from (X, Y); each uses the width & height above."
          />
          <DefaultSelect
            options={options}
            value={draft.defaultValue}
            onChange={(defaultValue) => onChange({ defaultValue })}
          />
        </div>
      );
  }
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
  const drawsText =
    draft.type === "text" ||
    draft.type === "dropdown" ||
    draft.type === "optionlist";
  return (
    <div className="flex flex-col gap-3">
      <span className="text-muted text-xs font-medium">Field options</span>
      <div className="grid gap-3 sm:grid-cols-2">
        <Toggle
          label="Required"
          description="The reader asks for an answer before the form is sent."
          checked={draft.required}
          onChange={(required) => onChange({ required })}
        />
        <Toggle
          label="Read-only"
          description="Shown in the form, but it can't be changed."
          checked={draft.readOnly}
          onChange={(readOnly) => onChange({ readOnly })}
        />
      </div>
      <TextField
        label="Tooltip (optional)"
        value={draft.tooltip}
        onChange={(tooltip) => onChange({ tooltip })}
        placeholder="Shown when the pointer rests on the field"
      />
      {drawsText && (
        <div className="grid gap-3 sm:grid-cols-2">
          <PlainSelect
            label="Font size"
            value={draft.fontSize}
            onChange={(fontSize) => onChange({ fontSize })}
            options={[
              { value: "auto", label: "Auto (fit the box)" },
              ...FONT_SIZES.map((n) => ({ value: `${n}`, label: `${n} pt` })),
            ]}
          />
          {draft.type === "text" && (
            <PlainSelect
              label="Alignment"
              value={draft.alignment}
              onChange={(alignment) =>
                onChange({ alignment: alignment as FieldAlignment })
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
            checked={draft.comb}
            onChange={(comb) => onChange({ comb })}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <PlainSelect
              label="Format"
              value={draft.format}
              onChange={(format) =>
                onChange({ format: format as FieldDraft["format"] })
              }
              options={[
                { value: "none", label: "None" },
                { value: "date", label: "Date" },
                { value: "number", label: "Number" },
              ]}
            />
            {draft.format === "date" && (
              <PlainSelect
                label="Date layout"
                value={draft.datePattern}
                onChange={(datePattern) =>
                  onChange({ datePattern: datePattern as DatePattern })
                }
                options={DATE_PATTERNS.map((p) => ({ value: p, label: p }))}
              />
            )}
            {draft.format === "number" && (
              <PlainSelect
                label="Decimal places"
                value={`${draft.decimals}`}
                onChange={(decimals) =>
                  onChange({ decimals: Number(decimals) as NumberDecimals })
                }
                options={NUMBER_DECIMALS.map((n) => ({
                  value: `${n}`,
                  label: `${n}`,
                }))}
              />
            )}
          </div>
          {draft.format !== "none" && (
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

function OptionsEditor({
  value,
  onChange,
  hint,
}: {
  value: string;
  onChange: (value: string) => void;
  hint?: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-muted text-xs font-medium">
        Options — one per line
      </label>
      <textarea
        id={id}
        value={value}
        rows={4}
        onChange={(event) => onChange(event.target.value)}
        className={cn(INPUT_BASE, "resize-y font-mono text-xs")}
        placeholder={"Option A\nOption B\nOption C"}
      />
      {hint && (
        <span className="text-muted text-[11px] leading-relaxed">{hint}</span>
      )}
    </div>
  );
}

function DefaultSelect({
  options,
  value,
  onChange,
}: {
  options: string[];
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-muted text-xs font-medium">
        Default selection (optional)
      </label>
      <select
        id={id}
        value={options.includes(value) ? value : ""}
        onChange={(event) => onChange(event.target.value)}
        className={INPUT_CLASS}
        aria-disabled={options.length === 0 || undefined}
      >
        <option value="">— None —</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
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
