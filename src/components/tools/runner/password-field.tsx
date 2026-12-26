"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";
import { LockOpen } from "lucide-react";
import type { PdfPermissions } from "@/lib/jobs/pdf-permissions";
import { restrictedLabels } from "@/lib/jobs/pdf-permission-labels";
import { buttonVariants } from "@/components/ui/button";
import { ErrorNote, Spinner } from "./runner-kit";

/**
 * The password field under a refusal of an encrypted PDF — Grayscale PDF's
 * (`./grayscale-password`) and the owner-password field of Merge PDF,
 * Extract Pages, Delete Pages, Rotate PDF and Extract Images
 * (`./owner-password`). One form, so the promise both make about the
 * password is kept in one place:
 *
 * the password is held in this component's state only while it is typed,
 * CLEARED before the check returns, and handed to `check` once; it goes to
 * no storage, log or request (`owner-password-runners.test.tsx` checks).
 * `check` returns the problem to show, or null when the file opened (the
 * caller has moved on).
 *
 * `shown` is false once the field is gone: another file was chosen while the
 * password was being checked, and the old one must not open over it
 * (`late-password.dom.test.tsx`). Who opens the file asks, as the last thing
 * before it does. Merge PDF asks its list instead: there the field can be drawn
 * afresh for a file that is still wanted.
 */
export type FieldShown = Readonly<RefObject<boolean>>;

export function PasswordField({
  label,
  hint,
  button,
  check,
  marker,
}: {
  label: string;
  hint: string;
  /** The submit button's words. */
  button: string;
  check: (password: string, shown: FieldShown) => Promise<string | null>;
  /** The form's data attribute, e.g. "data-grayscale-password". */
  marker: `data-${string}`;
}) {
  const id = useId();
  const [password, setPassword] = useState("");
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password || checking) return;
    const typed = password;
    // Cleared before the check returns: the field never holds it after.
    setPassword("");
    setChecking(true);
    setProblem(null);
    try {
      setProblem(await check(typed, shown));
    } finally {
      setChecking(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      {...{ [marker]: "" }}
      className="border-line bg-panel rounded-panel flex flex-col gap-3 border px-4 py-3.5"
    >
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <label htmlFor={`${id}-pw`} className="text-fg text-sm font-medium">
            {label}
          </label>
          <input
            id={`${id}-pw`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              setProblem(null);
            }}
            aria-describedby={`${id}-hint`}
            aria-invalid={problem !== null || undefined}
            className="border-line bg-canvas text-fg rounded-ctl h-11 w-full border px-3 text-sm"
          />
        </div>
        <button
          type="submit"
          // aria-disabled, not disabled: the button stays in the focus order
          // while it checks (see `RunButton`).
          aria-disabled={!password || checking || undefined}
          className={buttonVariants({ variant: "secondary", size: "md" })}
        >
          {checking ? <Spinner /> : <LockOpen className="size-4" aria-hidden />}
          {checking ? "Checking…" : button}
        </button>
      </div>
      <p id={`${id}-hint`} className="text-muted text-xs">
        {hint}
      </p>
      {problem && <ErrorNote message={problem} />}
    </form>
  );
}

/**
 * "changing the document and adding comments" — the grants withheld. When
 * a label holds its own "and" or "or" ("copying text and images",
 * "inserting, rotating or deleting pages"), commas cannot tell its words
 * from the list's, so the items are split by semicolons and the last joined
 * by "; and" (review 2026-11-17: "filling in forms and inserting, rotating
 * or deleting pages" read as one item).
 */
export function withheldWords(permissions: PdfPermissions): string {
  const words = restrictedLabels(permissions).map(
    (label) => label.charAt(0).toLowerCase() + label.slice(1),
  );
  if (words.length <= 1) return words[0] ?? "";
  const last = words[words.length - 1]!;
  const rest = words.slice(0, -1);
  if (words.some((w) => / (?:and|or) /.test(w)))
    return `${rest.join("; ")}; and ${last}`;
  return `${rest.join(", ")} and ${last}`;
}
