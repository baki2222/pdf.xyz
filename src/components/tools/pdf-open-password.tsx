"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { WorkerStatus } from "@/lib/workers/status";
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
};

/**
 * The PDF password field for one chosen file (`./pdf-open-password-field`,
 * its own chunk), and what the panel's Run does with it. Offered only while
 * the running worker proves it can use a password.
 *
 * `blocked` holds Run until the field has answered for THIS file: a click
 * before that would send a locked PDF without its password. A field whose
 * code did not load never answers, so it holds nothing: the job runs with no
 * password, as it did before the field existed, and our server says so if
 * the PDF is locked. The next file chosen asks for the code again.
 */
export function usePdfOpenPassword(
  status: WorkerStatus | null | undefined,
  file: File | null,
  busy: boolean,
  /** The person typed: a refusal of the last password is out of date. */
  onEdit: () => void,
): {
  field: ReactNode;
  blocked: boolean;
  password: string | undefined;
  refuse: PdfOpenPasswordState["refuse"] | undefined;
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
  return {
    field: offered && Field && (
      <Field
        // A new file mounts a new field: nothing typed for another file stays.
        key={`${file.name}:${file.size}:${file.lastModified}`}
        file={file}
        busy={busy}
        onChange={(next) => {
          if (state) onEdit();
          setLast(next);
        }}
      />
    ),
    blocked:
      offered && loaded?.Field !== null && (state === null || state.blocked),
    password: state?.password || undefined,
    refuse: state?.password ? state.refuse : undefined,
  };
}
