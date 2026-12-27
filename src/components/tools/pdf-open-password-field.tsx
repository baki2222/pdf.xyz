"use client";

import { useEffect, useId, useState, type Ref } from "react";
import { Eye, EyeOff, LockKeyhole } from "lucide-react";
import { PDF_OPEN_PASSWORD_LABEL } from "@/lib/jobs/pdf-open-password";
import { parsePassword } from "@/lib/jobs/pdf-password";
import { classifyPdfAccess } from "@/lib/pdf/encryption";
import { checkOpenPassword } from "@/lib/pdf/open-password";
import { PASSWORD_QUEUE_LIFETIME } from "@/lib/privacy/job-queue";

/**
 * The PDF password field of PDF to Word, PDF to Excel, PDF to PowerPoint and
 * Extract Tables (audit wave 2: pdf-to-word#8, pdf-to-powerpoint#7,
 * extract-tables#6, 2026-12-23). Until then a PDF that needs a password to
 * open was refused, and its owner was sent to Unlock PDF first.
 *
 * Its own chunk, loaded by `./pdf-open-password` only while the live worker
 * proves `pdfOpenPassword` and one PDF is chosen. It asks the file what a
 * viewer would (`classifyPdfAccess`) and draws the field only for a file
 * that needs a password to open. Every other file shows nothing, and its job
 * carries no password.
 *
 * Left empty, Run moves to the field and uploads nothing: without the password
 * the job could only fail (until 2026-12-27 it was sent all the same, and a
 * wrong password typed after it was told "Nothing was uploaded"). A typed password is tried in the browser first, as Unlock PDF tries one: a
 * typo is caught before anything uploads. One the browser cannot judge goes
 * to our server, which decides. It travels in the job's options, sealed
 * before the queue stores them, and is kept nowhere on this page but the box.
 */

/** What the panel's host needs from the field. */
export interface PdfOpenPasswordState {
  /** The file the state is about: a new file starts over. */
  readonly file: File;
  /** It needs a password to open, so the field is on screen. */
  readonly locked: boolean;
  /** What is typed, as typed; "" when the file needs none. */
  readonly password: string;
  /** What is typed cannot be sent (said under the field). */
  readonly blocked: boolean;
  /** Said when Run is pressed with the field left empty, or null. */
  readonly missing: string | null;
  /** The line to show instead of uploading, or null to upload. */
  readonly refuse: (bytes: Uint8Array) => Promise<string | null>;
}

export const PDF_OPEN_PASSWORD_HINT = `This PDF needs a password to open. Type it here to convert the file in one go. The file you download has no password. The password goes with your PDF to our secure server. ${PASSWORD_QUEUE_LIFETIME}`;

/** Said when Run is pressed on a locked PDF and no password is typed. */
export const PDF_OPEN_PASSWORD_MISSING_LINE =
  "This PDF needs its password. Type it above, then press the button again. Nothing was uploaded.";

/** Said when the browser found the password wrong. */
export const PDF_OPEN_PASSWORD_WRONG_LINE =
  "That password doesn't open this PDF. Check capitals, spaces and the keyboard layout, then type it again. Nothing was uploaded.";

function problemOf(password: string): string | null {
  if (password === "") return null;
  const parsed = parsePassword(
    password,
    "options.password",
    PDF_OPEN_PASSWORD_LABEL,
  );
  return parsed.ok ? null : parsed.error.body.error.message;
}

function stateOf(
  file: File,
  locked: boolean,
  password: string,
): PdfOpenPasswordState {
  return {
    file,
    locked,
    password,
    blocked: problemOf(password) !== null,
    missing: locked && password === "" ? PDF_OPEN_PASSWORD_MISSING_LINE : null,
    refuse: async (bytes) =>
      password !== "" && (await checkOpenPassword(bytes, password)) === "wrong"
        ? PDF_OPEN_PASSWORD_WRONG_LINE
        : null,
  };
}

export function PdfOpenPasswordField({
  file,
  busy,
  inputRef,
  onChange,
}: {
  file: File;
  /** A job is running: what is typed stays as it was sent. */
  busy: boolean;
  /** Where the host sends focus when Run was pressed on a locked file. */
  inputRef: Ref<HTMLInputElement>;
  onChange: (state: PdfOpenPasswordState) => void;
}) {
  const id = useId();
  const [locked, setLocked] = useState(false);
  const [password, setPassword] = useState("");
  const [reveal, setReveal] = useState(false);

  useEffect(() => {
    let live = true;
    void (async () => {
      // A press of Run may be waiting for this, so it always answers: a file
      // the probe cannot read is left to our server, as before.
      const access = await file
        .arrayBuffer()
        .then((buffer) => classifyPdfAccess(new Uint8Array(buffer)))
        .catch(() => null);
      if (!live) return;
      const needed = access?.kind === "password-required";
      setLocked(needed);
      setPassword("");
      onChange(stateOf(file, needed, ""));
    })();
    return () => {
      live = false;
    };
    // One probe per file; `onChange` is the host's state setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);

  if (!locked) return null;
  const problem = problemOf(password);
  return (
    <div
      data-pdf-open-password=""
      className="border-line bg-panel rounded-panel flex flex-col gap-3 border px-4 py-3.5"
    >
      <div className="flex flex-col gap-1">
        <label
          htmlFor={`${id}-pw`}
          className="text-fg flex items-start gap-2 text-sm font-medium"
        >
          <LockKeyhole
            className="text-info mt-0.5 size-4 shrink-0"
            aria-hidden
          />
          {PDF_OPEN_PASSWORD_LABEL}
        </label>
        <div className="relative">
          <input
            ref={inputRef}
            id={`${id}-pw`}
            type={reveal ? "text" : "password"}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={password}
            readOnly={busy}
            onChange={(e) => {
              setPassword(e.target.value);
              onChange(stateOf(file, true, e.target.value));
            }}
            aria-describedby={`${id}-hint${problem ? ` ${id}-problem` : ""}`}
            aria-invalid={problem !== null || undefined}
            className="border-line bg-canvas text-fg rounded-ctl h-11 w-full border pr-11 pl-3 text-sm"
          />
          {/* As on Unlock PDF: the wrong-password line says to check what was
              typed, so it can be looked at. */}
          <button
            type="button"
            onClick={() => setReveal((on) => !on)}
            aria-label={reveal ? "Hide password" : "Show password"}
            aria-controls={`${id}-pw`}
            className="text-muted hover:text-fg absolute inset-y-0 right-0 grid w-11 place-items-center transition"
          >
            {reveal ? (
              <EyeOff className="size-4" aria-hidden />
            ) : (
              <Eye className="size-4" aria-hidden />
            )}
          </button>
        </div>
      </div>
      <p id={`${id}-hint`} className="text-muted text-xs leading-relaxed">
        {PDF_OPEN_PASSWORD_HINT}
      </p>
      {problem && (
        <p id={`${id}-problem`} className="text-warn text-xs leading-relaxed">
          {problem}
        </p>
      )}
    </div>
  );
}
