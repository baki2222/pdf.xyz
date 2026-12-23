"use client";

import {
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { AlertTriangle } from "lucide-react";
import { cn } from "@/lib/utils";
import { PART_LOAD_FAILED, Spinner, TEXT_BUTTON } from "./runner/runner-kit";

/**
 * What a part says when it did not arrive the second time either (the first
 * time: `PART_LOAD_FAILED`). The connection may be back and the file
 * gone: a deploy replaces every chunk whose code changed, and only a reload
 * asks for the new names. It says what a reload costs.
 */
export const PART_STILL_MISSING =
  "This part still didn't load. Reloading the page can fix it, but closes what you have open here.";

type Loaded<P> = ComponentType<P> | { default: ComponentType<P> };

/**
 * The loader of a part a tool fetches after its page: a zoom, a picker, a
 * preview, a batch list. Goes INSIDE `dynamic(…)` or `lazy(…)`:
 *
 *   dynamic(lazyPart(() => import(…).then(({ X }) => X)), { … })
 *
 * WHY. A failed `import()` in either is a rejected promise React throws at
 * every render, so one lost request turned the whole tool into the error
 * boundary's "This tool hit an unexpected snag": the open file, the page
 * choices and the settings gone (measured on Delete Pages, 2026-12-23, with
 * the zoom dialog's chunk aborted). This loader never rejects. What it
 * resolves to when the import failed is a small stand-in, in the part's own
 * place, that says so (`role="alert"`) with a "Try again" that imports anew
 * (webpack forgets a failed chunk). The rest of the tool is not touched.
 * While it asks, the same box is a plain "Loading…" (`role="status"`), not
 * an error.
 *
 * WHEN THE RETRY WORKS the part is drawn with the props of that moment, by
 * the same stand-in, so nothing around it remounts. The focus the button took
 * goes back to where it came from, unless the part took it.
 *
 * A LATER MOUNT of a part that failed (the zoom closed and pressed again)
 * asks for it at once.
 *
 * `how`: `"dialog"` for a part that is a modal of its own with an `onClose`:
 * the message is a dialog too, which can be closed. Or a component to draw
 * instead of any message, for a part the visitor would not miss; it is never
 * swapped for the real part while it is on the page, which would remount what
 * it holds.
 *
 * The whole-tool loaders (`tool-runner.tsx`, `worker-panel-loaders.tsx`) do
 * not use it: nothing is open yet, and the error boundary's own retry reloads
 * the page. `src/tests/lazy-sites.test.ts` holds every other site to it.
 */
export function lazyPart<P extends object>(
  load: () => Promise<Loaded<P>>,
  how?: "dialog" | ComponentType<P>,
): () => Promise<{ default: ComponentType<P> }> {
  let Part: ComponentType<P> | undefined;
  let failedBefore = false;
  const ask = async () => {
    const m = await load();
    Part = "default" in m ? m.default : m;
    return { default: Part };
  };
  const Instead = how === "dialog" ? undefined : how;

  function LatePart(props: P) {
    const [state, setState] = useState<"failed" | "asking" | "again" | "here">(
      () => (Part ? "here" : failedBefore ? "asking" : "failed"),
    );
    const from = useRef<EventTarget | null>(null);
    useEffect(() => {
      failedBefore = true;
      if (state === "here" && document.activeElement === document.body)
        (from.current as HTMLElement | null)?.focus?.({ preventScroll: true });
      if (state !== "asking") return;
      let live = true;
      const settle = (next: "here" | "again") => () => {
        if (live && !Instead) setState(next);
      };
      ask().then(settle("here"), settle("again"));
      return () => {
        live = false;
      };
    }, [state]);

    if (state === "here" && Part) return <Part {...props} />;
    if (Instead) return <Instead {...props} />;
    const asking = state === "asking";
    const onClose = how && (props as { onClose?: () => void }).onClose;
    const note = (
      <p
        role={asking ? "status" : "alert"}
        className={cn(
          "rounded-panel flex items-start gap-2 border px-4 py-3 text-sm",
          asking
            ? "border-line bg-wash text-muted"
            : "border-err/40 bg-err/10 text-err",
        )}
      >
        <span className="mt-0.5 shrink-0">
          {asking ? (
            <Spinner />
          ) : (
            <AlertTriangle className="size-4" aria-hidden />
          )}
        </span>
        <span>
          {asking
            ? "Loading…"
            : state === "again"
              ? PART_STILL_MISSING
              : PART_LOAD_FAILED}{" "}
          <span className="inline-flex gap-x-3">
            {/* It stays while it asks: a removed button loses the focus. */}
            <button
              type="button"
              aria-disabled={asking}
              onFocus={(e) => (from.current = e.relatedTarget ?? from.current)}
              onClick={() => setState("asking")}
              className={TEXT_BUTTON}
            >
              Try again
            </button>
            {onClose && (
              <button type="button" onClick={onClose} className={TEXT_BUTTON}>
                Close
              </button>
            )}
          </span>
        </span>
      </p>
    );
    return onClose ? <NoteDialog onClose={onClose}>{note}</NoteDialog> : note;
  }

  return () => ask().catch(() => ({ default: LatePart }));
}

/**
 * The message for a part that is a dialog, as one: Escape, Close and a click
 * outside it shut it, as they do the larger view.
 * As it goes, focus returns to the button that opened it, also when the part
 * itself arrives: its own dialog opens after this one has let go (React runs
 * every cleanup before the new effects) and finds the opener it would have.
 */
function NoteDialog({
  onClose,
  children,
}: {
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    return () => opener?.focus({ preventScroll: true });
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label="Not loaded"
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && onClose()}
      className="bg-panel rounded-panel backdrop:bg-scrim m-auto max-w-xs p-0"
    >
      {children}
    </dialog>
  );
}
