"use client";

import { useEffect, useRef, type ReactNode } from "react";
import type { NoteFrame } from "./lazy-part";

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
      // At Escape itself, not at the `close` event: the browser hides the
      // dialog and gives the opener its focus first and sends the event a
      // moment later, so an opener pressed in between opened nothing (27 of 90
      // presses by script, 2026-12-23).
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && onClose()}
      className="bg-panel rounded-panel backdrop:bg-scrim m-auto max-w-xs p-0"
    >
      {children}
    </dialog>
  );
}

/** `lazyPart`'s second argument for a part that is a dialog. */
export const NOTE_DIALOG: NoteFrame = { frame: NoteDialog };
