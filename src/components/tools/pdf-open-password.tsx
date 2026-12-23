"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { announceOutcome } from "@/components/a11y/live-region";
import type { WorkerStatus } from "@/lib/workers/status";
import type { WorkerJob } from "./worker-job";
import type {
  PdfOpenPasswordField,
  PdfOpenPasswordState,
} from "./pdf-open-password-field";

/**
 * The field's chunk. Fetched here and not with `next/dynamic`, which throws a
 * failed import to the error boundary: with the chunk refused, the served
 * page replaced the whole tool with "This tool hit an unexpected snag", for
 * an ordinary PDF that needs no field (review, 2026-12-23;
 * `e2e/pdf-open-password.spec.ts`). An object, so a test can fail one load.
 */
export const fieldChunk = {
  load: () =>
    import("./pdf-open-password-field").then((m) => m.PdfOpenPasswordField),
  /** The longest a press waits for the check before its job starts anyway. */
  limitMs: 5_000,
};

/** On screen, and announced, while a press waits for the check. */
export const PDF_CHECKING_LINE = "Checking whether this PDF needs a password.";

/**
 * The PDF password field for one chosen file (`./pdf-open-password-field`,
 * its own chunk), and what the panel's Run does with it. Offered only while
 * the running worker proves it can use a password.
 *
 * RUN IS NEVER HELD FOR THE CHECK. The field's code, pdf.js and its worker
 * all download before it can answer; holding Run until then left it off for
 * every ordinary PDF (2.5 s at 1.6 Mbit/s, 7.7 s at 400 kbit/s, measured
 * 2026-12-23), and a press in that time was lost. So `press` KEEPS a press
 * made before the answer, and it ends one of these ways:
 *
 *  - the PDF opens freely, the check could not run, or `limitMs` passed: the
 *    job starts by itself, with no password. Our server says so if the PDF
 *    turns out to be locked, as it did before the field existed;
 *  - the PDF needs a password: nothing uploads, and focus goes to the field,
 *    whose hint says so;
 *  - Cancel, another file, or leaving the page: it is dropped.
 *
 * A field whose code did not load is asked for again with the next file.
 */
export function usePdfOpenPassword<R extends { ok: boolean }>(
  status: WorkerStatus | null | undefined,
  file: File | null,
  running: WorkerJob<R>,
): {
  field: ReactNode;
  /** What is typed cannot be sent (said under the field). */
  blocked: boolean;
  password: string | undefined;
  refuse: PdfOpenPasswordState["refuse"] | undefined;
  /** The panel's job, which a kept press makes busy and Cancel can drop. */
  job: WorkerJob<R>;
  /** {@link PDF_CHECKING_LINE} while a press is kept. */
  checking: ReactNode;
  /** Run: `start` now, or once the check has answered. */
  press: (start: () => void) => void;
} {
  const [last, setLast] = useState<PdfOpenPasswordState | null>(null);
  const offered = status?.pdfOpenPassword === true && file !== null;
  const state = offered && last?.file === file ? last : null;
  const [chunk, setChunk] = useState<{
    file: File;
    /** Null when it did not load. */
    Field: typeof PdfOpenPasswordField | null;
  } | null>(null);
  useEffect(() => {
    if (!offered) return;
    let live = true;
    void fieldChunk
      .load()
      .catch(() => null)
      .then((Field) => {
        if (live) setChunk({ file, Field });
      });
    return () => {
      live = false;
    };
  }, [offered, file]);
  const loaded = chunk?.file === file ? chunk : null;
  const Field = loaded?.Field;

  /** The file whose check used up `limitMs`: no press waits for it again. */
  const [late, setLate] = useState<File | null>(null);
  const answer = state
    ? state.locked
      ? "locked"
      : "open"
    : !offered || loaded?.Field === null || late === file
      ? "open"
      : null;
  // The kept press: `waiting` draws it, and the ref is spent on use, so one
  // press can never start two jobs.
  const kept = useRef<((answer: "open" | "locked") => void) | null>(null);
  const [waiting, setWaiting] = useState<File | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const drop = useCallback(() => {
    kept.current = null;
    setWaiting(null);
  }, []);
  // Another file, or none, or the panel gone: the press was for the last one.
  useEffect(() => drop, [file, drop]);
  useEffect(() => {
    if (!waiting || waiting !== file) return;
    if (answer) {
      kept.current?.(answer);
      return;
    }
    const timer = setTimeout(() => setLate(file), fieldChunk.limitMs);
    window.addEventListener("pagehide", drop);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", drop);
    };
  }, [waiting, file, answer, drop]);
  const held = waiting !== null && waiting === file;
  // Only a failure is out of date here. A finished file, or the offer to keep
  // waiting for an earlier job, stays until a job really starts.
  const shown: { ok: boolean; stillRunning?: boolean } | null = running.outcome;
  const keeps = shown !== null && (shown.ok || shown.stillRunning === true);
  const clearFailure = () => {
    if (!keeps) running.setOutcome(null);
  };

  return {
    field: offered && Field && (
      <Field
        // A new file mounts a new field: nothing typed for another file stays.
        key={`${file.name}:${file.size}:${file.lastModified}`}
        file={file}
        busy={running.busy}
        inputRef={input}
        onChange={(next) => {
          // The person typed: a refusal of the last password is out of date.
          if (state) clearFailure();
          setLast(next);
        }}
      />
    ),
    blocked: state?.blocked === true,
    password: state?.password || undefined,
    refuse: state?.password ? state.refuse : undefined,
    job: held
      ? {
          ...running,
          busy: true,
          cancel: () => {
            drop();
            const message = "Canceled. Nothing was uploaded.";
            if (keeps) announceOutcome(message);
            else running.setOutcome({ ok: false, message });
          },
        }
      : running,
    checking: held && (
      <p className="text-muted text-sm leading-relaxed">{PDF_CHECKING_LINE}</p>
    ),
    press: (start) => {
      if (answer || !file) {
        start();
        return;
      }
      kept.current = (answered) => {
        drop();
        if (answered === "locked") input.current?.focus();
        else start();
      };
      setWaiting(file);
      clearFailure();
      announceOutcome(PDF_CHECKING_LINE);
    },
  };
}
