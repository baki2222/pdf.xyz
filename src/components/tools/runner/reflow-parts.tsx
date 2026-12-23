"use client";

/**
 * What PDF to HTML and PDF to EPUB share on the page: a run that says how far
 * it is and can be stopped, and the notes on a result.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { TriangleAlert } from "lucide-react";
import { announceOutcome } from "@/components/a11y/live-region";
import {
  formAnswersNote,
  lettersNote,
  picturesLeftOutNote,
  type ReflowLosses,
} from "@/lib/pdf/reflow-options";
// Type-only: the reader loads when a run starts, not with the page.
import type { ReflowStep } from "@/lib/pdf/reflow-read";
import { buttonVariants } from "@/components/ui/button";
import { ErrorNote, RunButton, useAsyncRun } from "./runner-kit";
import { RunBar } from "./run-bar";

interface Progress {
  step: ReflowStep;
  done: number;
  total: number;
}

const STEP_LABEL: Record<ReflowStep, string> = {
  reading: "Reading the text…",
  pictures: "Saving the pictures…",
};

export function useReflowRun<T>() {
  const { busy, error, result, run, reset } = useAsyncRun<T | null>();
  const [progress, setProgress] = useState<Progress | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Stopped by the reader, told apart from an unmount.
  const cancelledRef = useRef(false);
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  const start = (
    task: (control: {
      signal: AbortSignal;
      onProgress: (step: ReflowStep, done: number, total: number) => void;
    }) => Promise<T>,
  ) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setProgress(null);
    void run(async () => {
      try {
        return await task({
          signal: controller.signal,
          onProgress: (step, done, total) => setProgress({ step, done, total }),
        });
      } catch (err) {
        if (!controller.signal.aborted) throw err;
        reset();
        announceOutcome("Converting was stopped. No file was made.");
        return null;
      }
    });
  };

  const cancel = () => {
    cancelledRef.current = true;
    abortRef.current?.abort();
  };

  // Cancel goes away with the run: the focus it had goes to the run button,
  // not to the top of the page.
  useEffect(() => {
    if (busy || !cancelledRef.current) return;
    cancelledRef.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body)
      rowRef.current?.querySelector<HTMLElement>("[data-run-trigger]")?.focus();
  }, [busy]);

  return { busy, error, result, reset, start, cancel, progress, rowRef };
}

export function ReflowRunRow({
  run: { busy, error, cancel, progress, rowRef },
  onRun,
  children,
}: {
  run: Omit<ReturnType<typeof useReflowRun>, "result" | "start">;
  onRun: () => void;
  children: ReactNode;
}) {
  return (
    <>
      {error && <ErrorNote message={error} />}
      <RunBar>
        <div
          ref={rowRef}
          className="flex flex-wrap items-start justify-end gap-3"
        >
          {busy && (
            <button
              type="button"
              onClick={cancel}
              className={buttonVariants({ variant: "secondary", size: "lg" })}
            >
              Cancel
            </button>
          )}
          <RunButton
            onClick={onRun}
            busy={busy}
            busyLabel={STEP_LABEL[progress?.step ?? "reading"]}
            progress={
              progress && {
                done: progress.done,
                total: progress.total,
                unit: "pages",
              }
            }
          >
            {children}
          </RunButton>
        </div>
      </RunBar>
    </>
  );
}

/** What is missing from the file, or may be wrong in it: a box for each. */
export function ReflowNotes({
  result: { losses, picturesLeftOut },
}: {
  result: { losses: ReflowLosses; picturesLeftOut: number };
}) {
  const answers = formAnswersNote(losses.formAnswers);
  return (
    <>
      <Note>{lettersNote(losses)}</Note>
      <Note>
        {answers && (
          <>
            {answers}{" "}
            <Link
              href="/tools/flatten-pdf"
              className="font-semibold underline underline-offset-2"
            >
              Open Flatten PDF
            </Link>
          </>
        )}
      </Note>
      <Note>{picturesLeftOutNote(picturesLeftOut)}</Note>
    </>
  );
}

function Note({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <div
      role="status"
      className="border-warn/40 bg-warn/10 text-warn rounded-panel flex items-start gap-3 border px-4 py-3.5 text-sm"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p className="leading-relaxed">{children}</p>
    </div>
  );
}
