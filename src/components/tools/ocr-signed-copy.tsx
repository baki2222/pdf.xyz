"use client";

import { useEffect, useId, useState } from "react";
import { FileSignature } from "lucide-react";
import { countDigitalSignatures } from "@/lib/pdf/digital-signatures";
import {
  OCR_SIGNED_COPY_NOTE,
  OCR_SIGNED_REDO_FIRST,
  OCR_SIGNED_REDO_NOTE,
  OCR_SIGNED_TICK_FIRST,
} from "@/lib/pdf/ocr-signed-copy";

/**
 * OCR PDF's choice for a digitally signed PDF (audit ocr-pdf#8): make a
 * searchable copy whose signature no longer verifies, or do not run. Its own
 * chunk, fetched when a PDF is chosen. It looks for a signature with the
 * counter the worker refuses by, so the panel and the worker answer alike;
 * an unsigned PDF, and one that cannot be read, draws nothing.
 */

/** What the panel needs from the choice. */
export interface OcrSignedState {
  /** The file the state is about: a new file starts over. */
  file: File;
  signed: boolean;
  /** The box is ticked. */
  agreed: boolean;
  /** Why Run is held under these settings, or null. Carried here so that the
   *  words stay in this chunk and the panel can put them beside Run. */
  held: (redoOcr: boolean, textOnly: boolean) => string | null;
}

const heldFor =
  (signed: boolean, agreed: boolean): OcrSignedState["held"] =>
  (redoOcr, textOnly) =>
    !signed
      ? null
      : redoOcr
        ? OCR_SIGNED_REDO_FIRST
        : textOnly || agreed
          ? null
          : OCR_SIGNED_TICK_FIRST;

export function OcrSignedCopy({
  file,
  redoOcr,
  textOnly,
  onChange,
}: {
  file: File;
  redoOcr: boolean;
  /** Plain text output: no copy is made, so there is nothing to agree to. */
  textOnly: boolean;
  onChange: (state: OcrSignedState) => void;
}) {
  const id = useId();
  const [state, setState] = useState<OcrSignedState | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      // Run waits for this answer, so a file that cannot be read answers too.
      const count = await file
        .arrayBuffer()
        .then((buffer) => countDigitalSignatures(new Uint8Array(buffer)))
        .catch(() => 0);
      if (!live) return;
      const signed = count > 0;
      const next = {
        file,
        signed,
        agreed: false,
        held: heldFor(signed, false),
      };
      setState(next);
      onChange(next);
    })();
    return () => {
      live = false;
    };
    // One look per file; `onChange` is the panel's state setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);

  const shown = state?.file === file && state.signed ? state : null;
  return (
    <>
      {/* The same element from before the answer on, so what it says is a
          change a screen reader hears: the box arrives a moment after the
          file, and Redo is far from it. */}
      <p role="status" className="sr-only">
        {shown?.held(redoOcr, textOnly)}
      </p>
      {shown && (!textOnly || redoOcr) && (
        <div
          data-ocr-signed-copy=""
          className="border-line bg-panel rounded-panel flex flex-col gap-2 border px-4 py-3.5"
        >
          {!textOnly && (
            <>
              <label className="text-fg tap-row flex items-start gap-2.5 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={shown.agreed}
                  onChange={(event) => {
                    const agreed = event.target.checked;
                    const next = {
                      ...shown,
                      agreed,
                      held: heldFor(true, agreed),
                    };
                    setState(next);
                    onChange(next);
                  }}
                  aria-describedby={`${id}-note`}
                  className="border-line-strong bg-wash accent-accent rounded-ctl mt-0.5 size-4 shrink-0"
                />
                {/* OCR_SIGNED_COPY_LABEL, literal so that tick-label-claims reads
                it; the panel's tests find the box by the constant. */}
                Make a searchable copy whose signature no longer verifies
              </label>
              <p
                id={`${id}-note`}
                className="text-muted flex items-start gap-2 text-xs leading-relaxed"
              >
                <FileSignature
                  className="text-info mt-0.5 size-4 shrink-0"
                  aria-hidden
                />
                {OCR_SIGNED_COPY_NOTE}
              </p>
            </>
          )}
          {redoOcr && (
            <p className="text-warn text-xs leading-relaxed">
              {OCR_SIGNED_REDO_NOTE}
            </p>
          )}
        </div>
      )}
    </>
  );
}
