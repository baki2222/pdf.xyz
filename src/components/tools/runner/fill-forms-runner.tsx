"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import dynamic from "next/dynamic";
import { Download, Info, Lock, PenLine, TriangleAlert } from "lucide-react";
import { filledFormsOutputName, isFillableType } from "@/lib/pdf/forms-meta";
import type {
  FieldApplyStatus,
  FieldValue,
  FormFieldInfo,
  FormInspection,
  FillFormsResult,
} from "@/lib/pdf/forms";
import { downloadBytes } from "@/lib/pdf/browser";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  ErrorNote,
  ResultPanel,
  RunButton,
  RunnerSection,
  Spinner,
  TEXT_BUTTON,
  errorMessage,
  outputFile,
  useAsyncRun,
} from "./runner-kit";
import { RunBar } from "./run-bar";
import { useUnsavedGuard } from "./use-unsaved-guard";
import { FileHeader, SinglePdfRunner } from "./single-pdf-runner";
import { PrivacyLine } from "./stamp-controls";
import { ProtectionBanner } from "./protection-banner";
import type { LoadedPdf } from "./use-single-pdf";
import { useFieldPlaces } from "./use-field-places";
import { EditPdfLink } from "./edit-pdf-link";
import { lazyPart } from "../lazy-part";

/** The page with the form's boxes on it: fetched once a form is open. */
const FillFormsPage = dynamic(
  lazyPart(() => import("./fill-forms-page").then((m) => m.FillFormsPage)),
  { loading: () => null },
);

export function FillFormsRunner() {
  return (
    <SinglePdfRunner
      hint="One PDF · existing form fields are filled locally in your browser"
      handoffSlug="fill-forms"
      toolName="Fill Forms"
      // A PDF its author restricted, that still allows filling, is filled
      // and saved back under the author's own encryption.
      openProtected
    >
      {(pdf, reset) => <FormInspector pdf={pdf} onReset={reset} />}
    </SinglePdfRunner>
  );
}

/* ------------------------------------------------------------------ *
 *  Inspection stage — read the AcroForm before showing any controls.
 * ------------------------------------------------------------------ */

type InspectState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | {
      status: "ready";
      inspection: FormInspection;
      /** What each row is called before the pages are read. */
      names: Record<string, string>;
    };

function FormInspector({
  pdf,
  onReset,
}: {
  pdf: LoadedPdf;
  onReset: () => void;
}) {
  // FormInspector is keyed by file upstream, so it remounts (fresh "loading"
  // state) for every new PDF — the effect only needs to resolve the inspection.
  const [state, setState] = useState<InspectState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    // The class-heavy inspector (and pdf-lib under it) loads at file time,
    // not page time — this effect only runs once a file exists.
    Promise.all([import("@/lib/pdf/forms"), import("@/lib/pdf/field-labels")])
      .then(async ([{ inspectFormFields }, { rowLabels }]) => {
        const inspection = await inspectFormFields(pdf.bytes);
        const names = rowLabels(inspection.fields, {});
        if (!cancelled) setState({ status: "ready", inspection, names });
      })
      .catch((err) => {
        if (!cancelled)
          setState({ status: "error", message: errorMessage(err) });
      });
    return () => {
      cancelled = true;
    };
  }, [pdf.bytes]);

  if (state.status === "loading") {
    return (
      <div className="flex flex-col gap-4">
        <FileHeader pdf={pdf} />
        <div className="border-line bg-wash text-muted rounded-panel flex items-center justify-center gap-2 border px-6 py-12 text-sm">
          <Spinner />
          Reading form fields…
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

  if (!state.inspection.hasFields || state.inspection.fillableCount === 0) {
    return (
      <NoFieldsNotice
        pdf={pdf}
        inspection={state.inspection}
        onReset={onReset}
      />
    );
  }

  return (
    <FieldsEditor
      pdf={pdf}
      inspection={state.inspection}
      names={state.names}
      onReset={onReset}
    />
  );
}

/** Honest empty-state: this PDF has nothing we can fill. We never fake it. */
function NoFieldsNotice({
  pdf,
  inspection,
  onReset,
}: {
  pdf: LoadedPdf;
  inspection: FormInspection;
  onReset: () => void;
}) {
  const unsupportedOnly =
    inspection.hasFields && inspection.fillableCount === 0;
  return (
    <div className="flex flex-col gap-4">
      <FileHeader pdf={pdf} />
      <div className="border-warn/40 bg-warn/10 rounded-panel flex flex-col gap-3 border p-6">
        <div className="flex items-start gap-3">
          <span className="bg-warn/10 text-warn rounded-panel grid size-10 shrink-0 place-items-center">
            <TriangleAlert className="size-5" aria-hidden />
          </span>
          <div className="flex flex-col gap-1">
            <h3 className="text-fg text-base font-semibold">
              {unsupportedOnly
                ? "No fillable form fields here"
                : "No form fields detected"}
            </h3>
            <p className="text-muted text-sm leading-relaxed">
              {unsupportedOnly
                ? "This PDF only contains field types we can't fill safely (such as push buttons or signature fields)."
                : "This PDF has no interactive AcroForm, so there are no fields to fill."}
            </p>
          </div>
        </div>
        <p className="text-muted text-xs leading-relaxed">
          This tool fills a PDF&apos;s existing form fields — it never adds new
          fields or draws text onto flat pages. To place a signature or text on
          a document without form fields, use{" "}
          <span className="text-fg">Sign PDF</span>. Everything stays in your
          browser.
        </p>
        <div>
          <button
            type="button"
            onClick={onReset}
            className={buttonVariants({ variant: "secondary", size: "sm" })}
          >
            Choose another PDF
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 *  Fill stage — controls for each field, then produce the filled PDF.
 * ------------------------------------------------------------------ */

/** What a not-applied value is told when the engine gave no reason. */
const NOT_APPLIED_REASON: Record<FieldApplyStatus, string> = {
  applied: "applied",
  skipped: "skipped",
  invalid: "the value could not be written",
  missing: "no field has this name",
};

/** Build the initial working value for each fillable, editable field. */
function initialValues(fields: FormFieldInfo[]): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  for (const field of fields) {
    if (!isFillableType(field.type) || field.readOnly) continue;
    switch (field.type) {
      case "text":
      case "radio":
        out[field.name] = field.selected?.[0] ?? field.text ?? "";
        break;
      case "checkbox":
        out[field.name] = field.checked ?? false;
        break;
      case "dropdown":
        out[field.name] = field.multiselect
          ? [...(field.selected ?? [])]
          : (field.selected?.[0] ?? "");
        break;
      case "optionlist":
        out[field.name] = field.multiselect
          ? [...(field.selected ?? [])]
          : (field.selected?.[0] ?? "");
        break;
    }
  }
  return out;
}

/**
 * The required fields still empty in `values`, by name, in form order (audit
 * fill-forms#8). Empty means what each kind can hold: no text but spaces, an
 * unticked checkbox, no choice picked. Read-only fields are never counted:
 * nobody here can fill them.
 */
export function emptyRequiredFields(
  fields: readonly Pick<
    FormFieldInfo,
    "name" | "type" | "required" | "readOnly"
  >[],
  values: Record<string, FieldValue | undefined>,
): string[] {
  return fields
    .filter((f) => f.required && !f.readOnly && isFillableType(f.type))
    .filter((f) => {
      const value = values[f.name];
      if (f.type === "checkbox") return value !== true;
      if (Array.isArray(value)) return value.every((v) => v.trim() === "");
      return typeof value !== "string" || value.trim() === "";
    })
    .map((f) => f.name);
}

/**
 * Only the answers that differ from what the PDF already held. Sending an
 * unchanged field back made the engine rewrite it, and pdf-lib redraws a
 * rewritten text field in Helvetica: one typed answer restyled every text
 * field on a Courier form (audit #15, pinned in the runner test).
 */
function changedValues(
  values: Record<string, FieldValue>,
  baseline: Record<string, FieldValue>,
): Record<string, FieldValue> {
  return Object.fromEntries(
    Object.entries(values).filter(
      ([name, value]) =>
        JSON.stringify(value) !== JSON.stringify(baseline[name]),
    ),
  );
}

function FieldsEditor({
  pdf,
  inspection,
  names,
  onReset,
}: {
  pdf: LoadedPdf;
  inspection: FormInspection;
  names: Record<string, string>;
  onReset: () => void;
}) {
  const { busy, error, result, run, reset } = useAsyncRun<FillFormsResult>();
  const resultId = useId();
  const protection = pdf.protection;
  const [unlocked, setUnlocked] = useState(() => protection?.unlocked ?? false);
  // Restricted: no owner password yet, so only what the author allows.
  const restricted = protection !== undefined && !unlocked;
  const canFill = !restricted || (protection?.canFillForms ?? true);
  const [values, setValues] = useState<Record<string, FieldValue>>(() =>
    initialValues(inspection.fields),
  );
  // What the PDF already held: the baseline both for "unsaved answers" and
  // for which fields are sent to be written.
  const [baseline] = useState(() => values);
  const changed = changedValues(values, baseline);
  useUnsavedGuard(Object.keys(changed).length > 0 && !result, "your answers");
  const [flatten, setFlatten] = useState(false);

  const editable = useMemo(
    () =>
      inspection.fields.filter((f) => isFillableType(f.type) && !f.readOnly),
    [inspection.fields],
  );
  const readOnly = useMemo(
    () => inspection.fields.filter((f) => isFillableType(f.type) && f.readOnly),
    [inspection.fields],
  );
  const unsupported = useMemo(
    () => inspection.fields.filter((f) => !isFillableType(f.type)),
    [inspection.fields],
  );

  const { places, labels, failed } = useFieldPlaces(
    pdf.bytes,
    inspection.fields,
    names,
  );
  const labelOf = (name: string) => labels[name] ?? name;
  // The row in use and its box on the page point at each other.
  const [active, setActive] = useState<string | null>(null);
  const [turned, setTurned] = useState<number | null>(null);
  const [asked, setAsked] = useState(0);
  const listRef = useRef<HTMLFieldSetElement | null>(null);
  /** The row a press on the page goes to, whose focus must not turn it. */
  const pressed = useRef<string | null>(null);
  const pageOf = useMemo(
    () =>
      new Map(
        places?.fields.flatMap((f) =>
          f.kind !== "other" && f.places[0]
            ? [[f.name, f.places[0].page] as const]
            : [],
        ),
      ),
    [places],
  );
  const page =
    turned ??
    (active === null ? undefined : pageOf.get(active)) ??
    [...pageOf.values()].reduce((a, b) => Math.min(a, b), Infinity);
  const startRow = (name: string) => {
    if (name === active || name === pressed.current) return;
    pressed.current = null;
    setActive(name);
    setTurned(null);
  };
  const goTo = (name: string) => {
    setActive(name);
    // The page pressed stays: a field can have boxes on several pages.
    setTurned(page);
    pressed.current = name;
    const row = [
      ...(listRef.current?.querySelectorAll<HTMLElement>("[data-field]") ?? []),
    ].find((el) => el.dataset.field === name);
    if (!row) return;
    (
      row.querySelector<HTMLElement>("input, textarea, select") ??
      row.querySelector<HTMLElement>("button")
    )?.focus({ preventScroll: true });
    row.scrollIntoView?.({ block: "center" });
  };
  const rowProps = (field: FormFieldInfo) => ({
    field,
    label: labelOf(field.name),
    page: pageOf.get(field.name),
    active: field.name === active,
    onUse: () => startRow(field.name),
    onShow: () => {
      pressed.current = null;
      setActive(field.name);
      setTurned(null);
      setAsked((n) => n + 1);
    },
  });

  const setValue = (name: string, value: FieldValue) =>
    setValues((prev) => ({ ...prev, [name]: value }));

  // Required fields left empty are named before the run (audit
  // fill-forms#8), never silently filled past; "Fill anyway" is the person's
  // call, since a partial fill can be what they want.
  const emptyRequired = emptyRequiredFields(inspection.fields, values);
  const [askedAbout, setAskedAbout] = useState(false);
  const warnEmpty = askedAbout && emptyRequired.length > 0;

  const onFill = () => {
    if (emptyRequired.length > 0) {
      setAskedAbout(true);
      return;
    }
    onRun();
  };

  const onRun = () => {
    setAskedAbout(false);
    void run(async () => {
      const { applyFormValues } = await import("@/lib/pdf/forms");
      if (!restricted || !protection)
        return applyFormValues(pdf.bytes, changed, { flatten });
      // Flattening rewrites the page, which the author did not allow; the
      // values go into the fields, saved back under the author's encryption.
      const filled = await applyFormValues(pdf.bytes, changed, {
        flatten: false,
      });
      const saved = await protection.saveChanges(filled.bytes);
      return { ...filled, bytes: saved.bytes };
    });
  };

  if (result) {
    const notApplied = result.outcomes.filter((o) => o.status !== "applied");
    const notAppliedId = `${resultId}-not-applied`;
    // The request travels with the result (not the checkbox, which is gone by
    // now): "asked for a locked form, got an editable one" must be SAID, not
    // left as a missing " · flattened" suffix under a green "Form filled".
    // There is no link to Flatten PDF here yet. Its old reason ("it runs the
    // same pdf-lib flatten, and fails on the same file") went stale: this
    // calls pdf-lib's all-or-nothing `form.flatten()` (forms.ts), while Flatten
    // PDF goes field by field and leaves an undrawable field live and listed
    // (`flattenFormFields` in flatten.ts), so it can often flatten this copy.
    // The Flatten PDF page's FAQ tells the reader to bring the copy there.
    const flattenFailed = result.flattenRequested && !result.flattened;
    return (
      <ResultPanel
        title={flattenFailed ? "Form filled — not flattened" : "Form filled"}
        summary={
          <>
            {result.outcomes.length === 0
              ? "No answers changed"
              : `${result.appliedCount} field${result.appliedCount === 1 ? "" : "s"} filled`}
            {result.flattened ? " · flattened to static content" : ""}
            {restricted ? " · author's protection kept" : ""}
            {flattenFailed && (
              <span className="border-warn/40 bg-warn/10 text-warn rounded-panel mt-3 flex items-start gap-2 border px-3 py-2 text-xs leading-relaxed">
                <TriangleAlert
                  className="mt-0.5 size-3.5 shrink-0"
                  aria-hidden
                />
                <span>
                  Your values were filled, but this form couldn&apos;t be
                  flattened, so the fields are still editable in a viewer.
                </span>
              </span>
            )}
          </>
        }
        onReset={onReset}
        output={outputFile(result.bytes, filledFormsOutputName(pdf.file.name))}
        onAdjust={reset}
        expectedPages={pdf.pageCount}
      >
        <button
          type="button"
          onClick={() =>
            downloadBytes(result.bytes, filledFormsOutputName(pdf.file.name))
          }
          className={buttonVariants({ variant: "primary", size: "lg" })}
        >
          <Download className="size-4" aria-hidden />
          Download filled PDF
        </button>
        {notApplied.length > 0 && (
          <div className="text-muted flex flex-col gap-1 text-xs">
            <p id={notAppliedId}>
              {notApplied.length} value{notApplied.length === 1 ? "" : "s"}{" "}
              couldn&apos;t be applied and{" "}
              {notApplied.length === 1 ? "was" : "were"} left unchanged:
            </p>
            {/* Each by name, with the engine's reason (audit fill-forms#8):
                a count alone gave no way to find the field. */}
            <ul aria-labelledby={notAppliedId} className="flex flex-col gap-1">
              {notApplied.map((o) => (
                <li key={o.name}>
                  <span className="text-fg">{labelOf(o.name)}</span>:{" "}
                  {o.detail ?? NOT_APPLIED_REASON[o.status]}
                </li>
              ))}
            </ul>
          </div>
        )}
      </ResultPanel>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <FileHeader pdf={pdf} />
      {protection && (
        <ProtectionBanner
          protection={protection}
          unlocked={unlocked}
          surface="forms"
          onUnlocked={() => setUnlocked(true)}
        />
      )}

      <RunnerSection
        title="Form fields"
        aside={
          <span className="text-muted text-xs">
            {editable.length} fillable
            {unsupported.length > 0
              ? ` · ${unsupported.length} unsupported`
              : ""}
          </span>
        }
      >
        {!protection && (
          <p className="text-muted text-sm">
            Prefer to type on the page?{" "}
            <EditPdfLink file={pdf.file} fromSlug="fill-forms">
              Open it in Edit PDF
            </EditPdfLink>
          </p>
        )}
        {/* Side by side where there is room for both, the page following the
            list; one above the other on a phone. Inline styles: the shipped
            stylesheet is at its ceiling. */}
        <div className="flex flex-wrap items-start gap-4">
          <fieldset
            ref={listRef}
            disabled={!canFill}
            style={{ flex: "999 1 26rem" }}
            className={cn(
              "border-line bg-wash rounded-panel flex min-w-0 flex-col overflow-hidden border",
              !canFill && "opacity-60",
            )}
          >
            {editable.map((field) => (
              <FieldRow key={field.name} {...rowProps(field)}>
                {(labelId) => (
                  <FieldControl
                    field={field}
                    labelId={labelId}
                    value={values[field.name] ?? ""}
                    onChange={(value) => setValue(field.name, value)}
                  />
                )}
              </FieldRow>
            ))}
            {readOnly.map((field) => (
              <FieldRow key={field.name} {...rowProps(field)}>
                {() => <ReadOnlyControl field={field} />}
              </FieldRow>
            ))}
          </fieldset>
          {!failed && (places === null || pageOf.size > 0) && (
            <div
              style={{
                flex: "1 1 360px",
                maxWidth: 360,
                minHeight: 320,
                position: "sticky",
                top: "5rem",
              }}
            >
              {places && (
                <FillFormsPage
                  bytes={pdf.bytes}
                  places={places}
                  labels={labels}
                  active={active}
                  page={page}
                  onPage={setTurned}
                  onGoTo={goTo}
                  asked={asked}
                />
              )}
            </div>
          )}
        </div>
      </RunnerSection>

      {unsupported.length > 0 && (
        <UnsupportedNote fields={unsupported} labelOf={labelOf} />
      )}

      <label
        className={cn(
          "border-line bg-wash rounded-panel flex items-start gap-3 border p-4",
          restricted ? "cursor-not-allowed opacity-60" : "cursor-pointer",
        )}
      >
        <input
          type="checkbox"
          checked={flatten && !restricted}
          aria-disabled={restricted || undefined}
          onChange={(event) => {
            if (!restricted) setFlatten(event.target.checked);
          }}
          className="accent-accent mt-0.5 size-4"
        />
        <span className="flex flex-col gap-0.5">
          <span className="text-fg text-sm font-medium">
            Flatten after filling
          </span>
          <span className="text-muted text-xs leading-relaxed">
            {restricted
              ? "Flattening changes the page content, which this PDF's author doesn't allow without the owner password."
              : "Bake the values into the page so they can't be edited or cleared in a viewer. Leave off to keep the form interactive."}
          </span>
        </span>
      </label>

      {error && <ErrorNote message={error} />}

      {warnEmpty && (
        <div
          role="alert"
          className="border-warn/40 bg-warn/10 rounded-panel flex flex-col gap-3 border p-4"
        >
          <p className="text-fg flex items-start gap-2 text-sm">
            <TriangleAlert
              className="text-warn mt-0.5 size-4 shrink-0"
              aria-hidden
            />
            <span>
              {emptyRequired.length === 1
                ? "This required field is empty: "
                : `These ${emptyRequired.length} required fields are empty: `}
              {emptyRequired.map(labelOf).join(", ")}. Fill{" "}
              {emptyRequired.length === 1 ? "it" : "them"} in above, or fill the
              form anyway.
            </span>
          </p>
          <div>
            <button
              type="button"
              onClick={onRun}
              className={buttonVariants({ variant: "secondary", size: "sm" })}
            >
              Fill anyway
            </button>
          </div>
        </div>
      )}

      <PrivacyLine>
        Fields are read and filled on your device — your PDF never leaves the
        browser.
      </PrivacyLine>

      <RunBar>
        <div className="flex justify-end">
          <RunButton
            onClick={onFill}
            busy={busy}
            disabled={!canFill}
            busyLabel="Filling…"
          >
            <PenLine className="size-4" aria-hidden />
            Fill form
          </RunButton>
        </div>
      </RunBar>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 *  Field row + per-type controls
 * ------------------------------------------------------------------ */

/**
 * One field's row. What it is called (`rowLabels`) is the accessible name of
 * its control: the row gives those words an id and hands it to the control, which points
 * `aria-labelledby` at it. Before audit #16 (2026-11-06) the name was a span
 * tied to nothing, so a screen reader announced "Type here…", an unnamed
 * combo box, or "Checked" — pinned in the runner test.
 */
function FieldRow({
  field,
  label,
  page,
  active,
  onUse,
  onShow,
  children,
}: {
  field: FormFieldInfo;
  /** What the row is called. The stored name is its tooltip. */
  label: string;
  /** The page its box is on, once the pages are read. */
  page: number | undefined;
  active: boolean;
  onUse: () => void;
  /** Go to its box on the page. */
  onShow: () => void;
  children: (labelId: string) => ReactNode;
}) {
  const labelId = useId();
  return (
    <div
      data-field={field.name}
      onFocus={onUse}
      style={
        active ? { boxShadow: "inset 3px 0 0 var(--sf-accent)" } : undefined
      }
      className="grid gap-2 border-b p-3.5 last:border-b-0 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)] sm:items-center sm:gap-4"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span
          id={labelId}
          className="text-fg text-sm font-medium"
          style={{ overflowWrap: "anywhere" }}
          title={field.name}
        >
          {label}
          {field.required && " "}
          {field.required && (
            <span className="text-err" aria-label="required">
              *
            </span>
          )}
        </span>
        <span className="text-muted text-[11px] tracking-wide uppercase">
          {field.widgetLabel}
        </span>
        {page !== undefined && (
          <button
            type="button"
            onClick={onShow}
            aria-label={`Show ${label} on page ${page}`}
            // Tab goes from answer to answer, as it does in the form itself;
            // Shift+Tab from an answer comes to its own button.
            tabIndex={active ? undefined : -1}
            className={cn(TEXT_BUTTON, "text-muted self-start text-xs")}
          >
            Show on page {page}
          </button>
        )}
      </div>
      <div className="min-w-0">{children(labelId)}</div>
    </div>
  );
}

const INPUT_CLASS =
  "w-full rounded-ctl border border-line bg-canvas px-3.5 py-2.5 text-sm text-fg outline-none transition placeholder:text-muted focus:border-accent/40 focus:ring-2 focus:ring-accent/50";

function asString(value: FieldValue): string {
  return typeof value === "string"
    ? value
    : Array.isArray(value)
      ? (value[0] ?? "")
      : "";
}
function asBool(value: FieldValue): boolean {
  return value === true;
}
function asArray(value: FieldValue): string[] {
  return Array.isArray(value)
    ? value
    : typeof value === "string" && value
      ? [value]
      : [];
}

function FieldControl({
  field,
  labelId,
  value,
  onChange,
}: {
  field: FormFieldInfo;
  labelId: string;
  value: FieldValue;
  onChange: (value: FieldValue) => void;
}) {
  switch (field.type) {
    case "text":
      return (
        <TextControl
          field={field}
          labelId={labelId}
          value={asString(value)}
          onChange={onChange}
        />
      );
    case "checkbox":
      return (
        <CheckboxControl
          labelId={labelId}
          checked={asBool(value)}
          onChange={onChange}
        />
      );
    case "radio":
      return (
        <ChoiceControl
          labelId={labelId}
          options={field.options ?? []}
          selected={asString(value) ? [asString(value)] : []}
          multiple={false}
          variant="radio"
          onChange={(next) => onChange(next[0] ?? "")}
        />
      );
    case "dropdown":
      if (field.editable) {
        return (
          <ComboControl
            field={field}
            labelId={labelId}
            value={asString(value)}
            onChange={onChange}
          />
        );
      }
      if (field.multiselect) {
        return (
          <ChoiceControl
            labelId={labelId}
            options={field.options ?? []}
            selected={asArray(value)}
            multiple
            variant="checkbox"
            onChange={(next) => onChange(next)}
          />
        );
      }
      return (
        <SelectControl
          field={field}
          labelId={labelId}
          value={asString(value)}
          onChange={onChange}
        />
      );
    case "optionlist":
      return (
        <ChoiceControl
          labelId={labelId}
          options={field.options ?? []}
          selected={asArray(value)}
          multiple={field.multiselect ?? false}
          variant={field.multiselect ? "checkbox" : "radio"}
          onChange={(next) =>
            field.multiselect ? onChange(next) : onChange(next[0] ?? "")
          }
        />
      );
    default:
      return null;
  }
}

function TextControl({
  field,
  labelId,
  value,
  onChange,
}: {
  field: FormFieldInfo;
  labelId: string;
  value: string;
  onChange: (value: FieldValue) => void;
}) {
  const showCount = typeof field.maxLength === "number";
  return (
    <div className="flex flex-col gap-1">
      {field.multiline ? (
        <textarea
          aria-labelledby={labelId}
          value={value}
          maxLength={field.maxLength}
          rows={3}
          onChange={(event) => onChange(event.target.value)}
          className={cn(INPUT_CLASS, "resize-y")}
          placeholder="Type here…"
        />
      ) : (
        <input
          type="text"
          aria-labelledby={labelId}
          value={value}
          maxLength={field.maxLength}
          onChange={(event) => onChange(event.target.value)}
          className={INPUT_CLASS}
          placeholder="Type here…"
        />
      )}
      {showCount && (
        <span className="text-muted tnum self-end text-[11px]">
          {value.length}/{field.maxLength}
        </span>
      )}
    </div>
  );
}

function CheckboxControl({
  labelId,
  checked,
  onChange,
}: {
  labelId: string;
  checked: boolean;
  onChange: (value: FieldValue) => void;
}) {
  return (
    <label className="text-muted inline-flex cursor-pointer items-center gap-2 text-sm">
      <input
        type="checkbox"
        aria-labelledby={labelId}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="accent-accent size-4"
      />
      {checked ? "Checked" : "Unchecked"}
    </label>
  );
}

function SelectControl({
  field,
  labelId,
  value,
  onChange,
}: {
  field: FormFieldInfo;
  labelId: string;
  value: string;
  onChange: (value: FieldValue) => void;
}) {
  return (
    <select
      aria-labelledby={labelId}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className={INPUT_CLASS}
    >
      <option value="">— None —</option>
      {(field.options ?? []).map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  );
}

function ComboControl({
  field,
  labelId,
  value,
  onChange,
}: {
  field: FormFieldInfo;
  labelId: string;
  value: string;
  onChange: (value: FieldValue) => void;
}) {
  const listId = useId();
  return (
    <div className="flex flex-col gap-1">
      <input
        type="text"
        aria-labelledby={labelId}
        value={value}
        list={listId}
        onChange={(event) => onChange(event.target.value)}
        className={INPUT_CLASS}
        placeholder="Choose or type a value…"
      />
      <datalist id={listId}>
        {(field.options ?? []).map((option) => (
          <option key={option} value={option} />
        ))}
      </datalist>
    </div>
  );
}

/** A radio (single) or checkbox (multi) group over a fixed option set. */
function ChoiceControl({
  labelId,
  options,
  selected,
  multiple,
  variant,
  onChange,
}: {
  labelId: string;
  options: string[];
  selected: string[];
  multiple: boolean;
  variant: "radio" | "checkbox";
  onChange: (selected: string[]) => void;
}) {
  const groupName = useId();
  const set = new Set(selected);

  const toggle = (option: string) => {
    if (multiple) {
      const next = new Set(set);
      if (next.has(option)) next.delete(option);
      else next.add(option);
      onChange(options.filter((o) => next.has(o)));
    } else {
      onChange(set.has(option) ? [] : [option]);
    }
  };

  if (options.length === 0) {
    return <span className="text-muted text-xs">No options defined.</span>;
  }

  return (
    <div
      role={variant === "radio" ? "radiogroup" : "group"}
      aria-labelledby={labelId}
      className="flex flex-col gap-1.5"
    >
      {options.map((option) => {
        const active = set.has(option);
        return (
          <label
            key={option}
            className="text-muted inline-flex cursor-pointer items-center gap-2 text-sm"
          >
            <input
              type={variant}
              name={groupName}
              checked={active}
              onChange={() => toggle(option)}
              className={cn(
                "accent-accent size-4",
                variant === "radio" && "rounded-full",
              )}
            />
            {option}
          </label>
        );
      })}
      {!multiple && selected.length > 0 && (
        <button
          type="button"
          onClick={() => onChange([])}
          className="text-muted hover:text-muted self-start text-[11px] underline-offset-2 hover:underline"
        >
          Clear selection
        </button>
      )}
    </div>
  );
}

function ReadOnlyControl({ field }: { field: FormFieldInfo }) {
  const current =
    field.type === "checkbox"
      ? field.checked
        ? "Checked"
        : "Unchecked"
      : field.selected && field.selected.length > 0
        ? field.selected.join(", ")
        : (field.text ?? "");
  return (
    <div className="flex items-center gap-2">
      <span className="border-line text-muted rounded-ctl min-w-0 flex-1 truncate border px-3.5 py-2.5 text-sm">
        {current || <span className="text-muted">(empty)</span>}
      </span>
      <span className="border-line text-muted rounded-tag inline-flex shrink-0 items-center gap-1 border px-2 py-1 text-[11px]">
        <Lock className="size-3" aria-hidden />
        Read-only
      </span>
    </div>
  );
}

function UnsupportedNote({
  fields,
  labelOf,
}: {
  fields: FormFieldInfo[];
  labelOf: (name: string) => string;
}) {
  return (
    <div className="border-line bg-wash text-muted rounded-panel flex items-start gap-2 border px-4 py-3 text-xs leading-relaxed">
      <Info className="text-muted mt-0.5 size-4 shrink-0" aria-hidden />
      <span>
        {fields.length} field{fields.length === 1 ? "" : "s"} of an unsupported
        type ({[...new Set(fields.map((f) => f.widgetLabel))].join(", ")}) are
        shown for reference but left unchanged:{" "}
        <span className="text-muted">
          {fields.map((f) => labelOf(f.name)).join(", ")}
        </span>
        .
      </span>
    </div>
  );
}

export default FillFormsRunner;
