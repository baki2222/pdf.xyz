"use client";

import { useEffect, useId, useState } from "react";
import {
  HANDOUT_CHOICES,
  HANDOUT_CHOSEN_HINT,
  HANDOUT_HINT,
  HANDOUT_LABEL,
  HANDOUT_NONE_LABEL,
  HANDOUT_PAPERS,
  HANDOUT_PAPER_LABEL,
  type DeckHandout,
  type HandoutCount,
  type HandoutPaper,
} from "@/lib/pdf/deck-handout-options";
import type { HandoutOutcome } from "@/lib/pdf/deck-handout";
import { IMAGE_PAGE_SIZES } from "@/lib/pdf/image-page-layout";
import { downloadBytes } from "@/lib/pdf/browser";
import {
  HANDOUT_FAILED,
  NOTES_OR_HANDOUT,
} from "@/lib/workers/office-conversion/slide-export";
import { DownloadCta, ResultCard, Spinner } from "./runner/runner-kit";
import { regionalChoice, useRegionalPaper } from "./use-regional-paper";
import { workerOutput } from "./worker-panel-shell";

/*
 * PowerPoint to PDF's handout, as the visitor meets it: the choice, and the
 * result once the converted PDF is laid out. One chunk, fetched when the
 * choice is drawn, so its result part is already here when the job ends; the
 * layout itself (`@/lib/pdf/deck-handout`) is asked for at the first choice.
 */

const layout = () => import("@/lib/pdf/deck-handout");

const SELECT =
  "border-line bg-wash text-fg focus:border-accent/40 rounded-ctl min-h-11 w-full border px-3 py-1.5 text-sm outline-none aria-disabled:cursor-not-allowed aria-disabled:opacity-60";

const PAPERS = HANDOUT_PAPERS.map((id) => ({
  id,
  label: IMAGE_PAGE_SIZES.find((s) => s.id === id)!.label,
}));

export function DeckHandoutOptions({
  value,
  onChange,
  notes,
}: {
  value: DeckHandout | null;
  onChange: (value: DeckHandout | null) => void;
  /** Include speaker notes is ticked: no handout then. */
  notes: boolean;
}) {
  const id = useId();
  const regional = useRegionalPaper();
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="text-fg text-sm font-medium">
          {HANDOUT_LABEL}
        </label>
        <select
          id={id}
          value={(!notes && value?.perSheet) || ""}
          aria-disabled={notes}
          aria-describedby={`${id}-hint`}
          onChange={(e) => {
            // Off, but kept in the focus order, so its reason can be heard.
            if (notes) return;
            // Asked for now, so it is here when the deck comes back; a load
            // that fails is asked for again then.
            void layout().catch(() => {});
            onChange(
              e.target.value === ""
                ? null
                : {
                    paper: regionalChoice(PAPERS, regional),
                    rtl: false,
                    ...value,
                    perSheet: Number(e.target.value) as HandoutCount,
                  },
            );
          }}
          className={SELECT}
        >
          <option value="">{HANDOUT_NONE_LABEL}</option>
          {HANDOUT_CHOICES.map(({ count, label }) => (
            <option key={count} value={count}>
              {label}
            </option>
          ))}
        </select>
        <p id={`${id}-hint`} className="text-muted text-xs leading-relaxed">
          {notes
            ? NOTES_OR_HANDOUT
            : value
              ? HANDOUT_CHOSEN_HINT
              : HANDOUT_HINT}
        </p>
      </div>
      {value && !notes && (
        <>
          <div className="flex flex-col gap-1">
            <label
              htmlFor={`${id}-paper`}
              className="text-fg text-sm font-medium"
            >
              {HANDOUT_PAPER_LABEL}
            </label>
            <select
              id={`${id}-paper`}
              value={value.paper}
              onChange={(e) =>
                onChange({ ...value, paper: e.target.value as HandoutPaper })
              }
              className={SELECT}
            >
              {PAPERS.map((paper) => (
                <option key={paper.id} value={paper.id}>
                  {paper.label}
                </option>
              ))}
            </select>
          </div>
          {value.perSheet > 1 && (
            <label className="text-fg flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={value.rtl}
                onChange={(e) => onChange({ ...value, rtl: e.target.checked })}
                className="accent-accent size-4"
              />
              {/* HANDOUT_RTL_LABEL, typed here so the page-copy guards read
                  it in the panel's source; the panel's test finds it by the
                  constant. */}
              Right to left, for Arabic or Hebrew slides
            </label>
          )}
        </>
      )}
    </div>
  );
}

/**
 * The converted deck as a handout. The job is over and its PDF is in this
 * tab, so another choice lays the same PDF out again, with no second upload.
 * The PDF with one slide per page stays one press away, and is what is left
 * when no handout can be made.
 */
export function DeckHandoutResult({
  output,
  artifact,
  inputBytes,
  handout,
}: {
  output: Uint8Array;
  artifact: { filename: string; contentType: string };
  inputBytes?: number;
  handout: DeckHandout;
}) {
  const [made, setMade] = useState<{
    of: DeckHandout;
    from: Uint8Array;
    result: HandoutOutcome;
  } | null>(null);
  useEffect(() => {
    let live = true;
    layout()
      .then((m) => m.makeDeckHandout(output, artifact.filename, handout))
      .catch((): HandoutOutcome => ({ ok: false, note: HANDOUT_FAILED }))
      .then((result) => {
        if (live) setMade({ of: handout, from: output, result });
      });
    return () => {
      live = false;
    };
  }, [output, artifact, handout]);

  if (made?.of !== handout || made.from !== output)
    return (
      <p
        role="status"
        className="border-line bg-wash text-muted rounded-panel flex items-center gap-2 border p-4 text-sm"
      >
        <Spinner />
        Making your handout…
      </p>
    );
  const { result } = made;
  const file = result.ok ? result : { output, artifact };
  const said = result.ok ? "Your handout is ready." : "Your PDF is ready.";
  return (
    <ResultCard
      announce={result.ok ? said : `${said} ${result.note}`}
      output={workerOutput(file.output, file.artifact)}
      inputBytes={inputBytes}
    >
      <p className="text-ok text-sm">
        {said}
        {result.ok &&
          ` ${result.slides} slide${result.slides === 1 ? "" : "s"} on ${result.sheets} sheet${result.sheets === 1 ? "" : "s"}.`}
      </p>
      {!result.ok && (
        <p className="text-fg text-sm leading-relaxed">{result.note}</p>
      )}
      <DownloadCta
        onClick={() => downloadBytes(file.output, file.artifact.filename)}
      >
        Download {file.artifact.filename}
      </DownloadCta>
      {result.ok && (
        <button
          type="button"
          data-download=""
          onClick={() => downloadBytes(output, artifact.filename)}
          className="text-muted hover:text-fg min-h-11 self-start text-left text-sm font-medium underline underline-offset-4 transition"
        >
          Download one slide per page instead
        </button>
      )}
    </ResultCard>
  );
}

/** One finished row of a batch: its handout, or its PDF and why not. */
export async function handoutRow<
  R extends {
    output: Uint8Array;
    artifact: { filename: string; contentType: string };
  },
>(result: R, handout: DeckHandout): Promise<R & { note?: string }> {
  const { makeDeckHandout } = await layout();
  const made = await makeDeckHandout(
    result.output,
    result.artifact.filename,
    handout,
  );
  return made.ok
    ? {
        ...result,
        output: made.output,
        artifact: { ...result.artifact, ...made.artifact },
      }
    : { ...result, note: made.note };
}
