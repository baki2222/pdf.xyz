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
import { ErrorNote } from "./runner/runner-kit";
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
/** The same, while the typed password is tried on the file. */
export const PASSWORD_CHECKING_LINE = "Checking the password.";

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
 * A typed password is tried on the file before the job starts, not inside it:
 * a job that starts drops the finished file or the earlier job on screen, and
 * a mistyped password starts none (2026-12-23).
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
  /** The panel's job, which a kept press makes busy and Cancel can drop. */
  job: WorkerJob<R>;
  /** A press is kept. */
  checking: boolean;
  /** What is being checked, or that the password is wrong or not there. */
  note: ReactNode;
  /** Run: `start` now, or once the check has answered. */
  press: (start: () => void) => void;
} {
  const [last, setLast] = useState<PdfOpenPasswordState | null>(null);
  const offered = file !== null && status?.pdfOpenPassword === true;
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
  const [waiting, setWaiting] = useState<{
    file: File;
    for: "field" | "password";
  } | null>(null);
  /** The password typed for `file` is wrong, or none was typed. */
  const [wrong, setWrong] = useState<{ file: File; message: string } | null>(
    null,
  );
  const input = useRef<HTMLInputElement>(null);
  const drop = useCallback(() => {
    kept.current = null;
    setWaiting(null);
  }, []);
  // Another file, or none, or the panel gone: the press was for the last one.
  useEffect(() => drop, [file, drop]);
  useEffect(() => {
    if (!waiting || waiting.file !== file) return;
    const forField = waiting.for === "field";
    if (forField && answer) {
      kept.current?.(answer);
      return;
    }
    const timer = forField
      ? setTimeout(() => setLate(file), fieldChunk.limitMs)
      : undefined;
    window.addEventListener("pagehide", drop);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", drop);
    };
  }, [waiting, file, answer, drop]);
  const held = waiting !== null && waiting.file === file ? waiting : null;
  // Only a failure is out of date here. A finished file, or the offer to keep
  // waiting for an earlier job, stays until a job really starts.
  const shown: { ok: boolean; stillRunning?: boolean } | null = running.outcome;
  const keeps = shown !== null && (shown.ok || shown.stillRunning === true);
  const clearFailure = () => {
    setWrong(null);
    if (!keeps) running.setOutcome(null);
  };
  const keep = (
    press: (answer: "open" | "locked") => void,
    reason: "field" | "password",
  ) => {
    kept.current = press;
    setWaiting({ file: file!, for: reason });
    clearFailure();
  };

  return {
    field: offered && Field && (
      <Field
        // A new file mounts a new field: nothing typed for another file stays.
        key={`${file.name}:${file.size}:${file.lastModified}`}
        file={file}
        busy={running.busy || held !== null}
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
    checking: held !== null,
    note: held ? (
      <p className="text-muted text-sm leading-relaxed">
        {held.for === "field" ? PDF_CHECKING_LINE : PASSWORD_CHECKING_LINE}
      </p>
    ) : wrong && wrong.file === file ? (
      <ErrorNote message={wrong.message} />
    ) : null,
    press: (start) => {
      if (file && state?.password) {
        // Kept like the other press: one more press, Cancel, another file or
        // leaving the page while it is tried ends it here.
        const mine = () => {};
        keep(mine, "password");
        void file
          .arrayBuffer()
          .then((buffer) => state.refuse(new Uint8Array(buffer)))
          .catch(() => null)
          .then((message) => {
            if (kept.current !== mine) return;
            drop();
            if (message) setWrong({ file, message });
            else start();
          });
        return;
      }
      if (file && state?.missing) {
        clearFailure();
        setWrong({ file, message: state.missing });
        input.current?.focus();
        return;
      }
      if (answer || !file) {
        start();
        return;
      }
      keep((answered) => {
        drop();
        if (answered === "locked") input.current?.focus();
        else start();
      }, "field");
      announceOutcome(PDF_CHECKING_LINE);
    },
  };
}
