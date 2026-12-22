"use client";

import dynamic from "next/dynamic";
import { useState, type ReactNode } from "react";
import type { WorkerStatus } from "@/lib/workers/status";
import type { PdfOpenPasswordState } from "./pdf-open-password-field";

const Field = dynamic(
  () => import("./pdf-open-password-field").then((m) => m.PdfOpenPasswordField),
  { loading: () => null },
);

/**
 * The PDF password field for one chosen file (`./pdf-open-password-field`,
 * its own chunk), and what the panel's Run does with it. Offered only while
 * the running worker proves it can use a password.
 *
 * `blocked` holds Run until the field has answered for THIS file: a click
 * before that would send a locked PDF without its password.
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
  return {
    field: offered && (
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
    blocked: offered && (state === null || state.blocked),
    password: state?.password || undefined,
    refuse: state?.password ? state.refuse : undefined,
  };
}
