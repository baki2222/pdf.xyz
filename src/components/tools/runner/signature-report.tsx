"use client";

import Link from "next/link";
import { lazy, Suspense, useId, type ReactNode } from "react";
import {
  CircleHelp,
  Download,
  FilePlus2,
  FileText,
  PenLine,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import type {
  Outcome,
  SignatureCheck,
  SignatureCheckResult,
  SignatureReport as Report,
} from "@/lib/pdf/signature-check/check";
import {
  CHECK_FAILED,
  CLAIM_NOTE,
  CLAIMED_TIME_NOTE,
  COMPARE_HINT,
  DETAILS_NOTE,
  MORE_SIGNATURES,
  NAME_NOTE,
  NAME_UNPROTECTED_NOTE,
  NOT_CHECKED_NOTE,
  OTHER_TOOLS_NOTE,
  NO_SIGNATURE_BODY,
  OUTCOME_LABEL,
  OUTSIDE_DATES_NOTE,
  PASSWORD_HINT,
  PASSWORD_LABEL,
  PASSWORD_UNSUPPORTED,
  READER_RIGHTS_NOTE,
  SAVE_SIGNED_VERSION_HINT,
  SELF_ISSUED_NOTE,
  SERVICE_NAME_NOTE,
  TOO_MUCH,
  UNREAD_BODY,
  UNREAD_MORE,
  WHO_STEPS,
  WHO_TITLE,
  WRONG_PASSWORD,
  cardNotes,
  cardText,
  coverageText,
  dayText,
  emptyFieldsNote,
  forKind,
  lastSignatureText,
  preparedNote,
  reportTitle,
  signedVersionName,
  signerName,
  timeText,
  timestampNote,
  timestampText,
} from "@/lib/pdf/signature-check/copy";
import { downloadBlob } from "@/lib/pdf/browser";
import { baseName } from "@/lib/pdf/files";
import { outputFile } from "@/lib/intent/run-output";
import { buttonVariants } from "@/components/ui/button";
import { cn, formatBytes } from "@/lib/utils";
import { lazyPart } from "../lazy-part";
import { PasswordField } from "./password-field";
import { ErrorNote, useOutcomeFocus } from "./runner-kit";

/** "Continue with", from the result-ending chunk every runner shares. */
const ContinueWith = lazy(
  lazyPart(() =>
    import("@/components/intent/result-ending").then((m) => ({
      default: m.ContinueWith,
    })),
  ),
);

/**
 * What Verify PDF Signatures found, one card per signature.
 *
 * THE LOOK SAYS NO MORE THAN THE WORDS. "Intact" is a statement about a
 * file and not about a person, so it gets no tick and no green: a plain
 * card, the same as the page around it. The name never stands without the
 * note that it is only what the certificate says.
 */

const LOOK: Record<
  Outcome,
  { icon: typeof FileText; card: string; ink: string }
> = {
  intact: { icon: FileText, card: "border-line bg-wash", ink: "text-fg" },
  added: {
    icon: FilePlus2,
    card: "border-line-strong bg-panel",
    ink: "text-fg",
  },
  changed: {
    icon: TriangleAlert,
    card: "border-warn/40 bg-warn/10",
    ink: "text-warn",
  },
  unchecked: {
    icon: CircleHelp,
    card: "border-line-strong bg-panel",
    ink: "text-fg",
  },
};

export function SignatureReport({
  file,
  result,
  onReset,
}: {
  file: File;
  result: SignatureCheckResult | "failed";
  onReset: () => void;
}) {
  const check =
    result !== "failed" && result.kind === "checked" && result.check;
  const title = check
    ? reportTitle(check)
    : result !== "failed" && result.kind === "limit"
      ? TOO_MUCH
      : CHECK_FAILED;
  const last = check ? lastSignatureText(check) : null;
  const outcome = useOutcomeFocus(true, title);
  const id = useId();
  return (
    <div
      {...outcome}
      role="group"
      aria-labelledby={`${id}-t`}
      data-signature-report=""
      className="focus-visible:ring-line-strong rounded-panel flex flex-col gap-4 outline-none focus-visible:ring-2"
    >
      <div className="flex flex-col gap-1">
        {check ? (
          <h3 id={`${id}-t`} className="text-fg text-base font-semibold">
            {title}
          </h3>
        ) : (
          <div id={`${id}-t`}>
            <ErrorNote message={title} />
          </div>
        )}
        {last && (
          <p
            data-last-signature=""
            className="text-fg text-sm [overflow-wrap:anywhere]"
          >
            <bdi>{last}</bdi>
          </p>
        )}
        <p className="text-muted text-sm [overflow-wrap:anywhere]">
          {file.name} · {formatBytes(file.size)}
        </p>
      </div>

      {check && check.signatures.length === 0 && (
        <div className="border-line bg-wash rounded-panel flex flex-col gap-3 border p-4 text-sm">
          <p className="text-fg">
            {[
              check.unread && UNREAD_BODY,
              emptyFieldsNote(check.emptyFields),
              preparedNote(check.prepared),
              check.readerRights && READER_RIGHTS_NOTE,
              NO_SIGNATURE_BODY,
            ]
              .filter(Boolean)
              .join(" ")}
          </p>
          <p className="text-muted">
            To put your own signature on a page, use{" "}
            <Link
              href="/tools/sign-pdf"
              className="text-fg font-medium underline underline-offset-2"
            >
              Sign PDF
            </Link>
            .
          </p>
        </div>
      )}

      {check && check.signatures.length > 0 && (
        <>
          <ol className="flex flex-col gap-4">
            {check.signatures.map((s) => (
              <li key={s.id}>
                <SignatureCard report={s} file={file} check={check} />
              </li>
            ))}
          </ol>
          {[
            check.more && MORE_SIGNATURES,
            check.unread && UNREAD_MORE,
            emptyFieldsNote(check.emptyFields),
            preparedNote(check.prepared),
            check.readerRights && READER_RIGHTS_NOTE,
          ].map(
            (note) =>
              note && (
                <p key={note} className="text-muted text-sm">
                  {note}
                </p>
              ),
          )}
          <section
            aria-labelledby={`${id}-who`}
            className="border-line bg-wash rounded-panel flex flex-col gap-2 border p-4 text-sm"
          >
            <h4 id={`${id}-who`} className="text-fg font-semibold">
              {WHO_TITLE}
            </h4>
            <ul className="text-fg flex list-disc flex-col gap-1 pl-5">
              {WHO_STEPS.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
            <p className="text-muted">{NOT_CHECKED_NOTE}</p>
          </section>
        </>
      )}

      <button
        type="button"
        onClick={onReset}
        className={cn(
          buttonVariants({ variant: "secondary", size: "md" }),
          "self-start",
        )}
      >
        <RefreshCw className="size-4" aria-hidden />
        Check another PDF
      </button>
      {check && check.signatures.length > 0 && (
        <p className="text-muted text-sm">{OTHER_TOOLS_NOTE}</p>
      )}
      {check && (
        <Suspense fallback={null}>
          <ContinueWith output={outputFile(file, file.name)} />
        </Suspense>
      )}
    </div>
  );
}

function SignatureCard({
  report: s,
  file,
  check,
}: {
  report: Report;
  file: File;
  check: SignatureCheck;
}) {
  const id = useId();
  const of = check.signatures.length;
  const look = LOOK[s.outcome];
  const stamp = s.kind === "timestamp";
  const holds = s.outcome === "intact" || s.outcome === "added";
  return (
    <article
      aria-labelledby={`${id}-n ${id}-o`}
      data-outcome={s.outcome}
      data-reason={s.reason.code}
      className={cn(
        "rounded-panel flex flex-col gap-4 border p-4 sm:p-5",
        look.card,
      )}
    >
      <div className="flex items-start gap-3">
        <look.icon
          className={cn("mt-0.5 size-5 shrink-0", look.ink)}
          aria-hidden
        />
        <div className="flex min-w-0 flex-col gap-1">
          <p id={`${id}-n`} className="text-muted text-xs">
            {stamp ? "Timestamp" : "Signature"} {s.id}
          </p>
          <h4
            id={`${id}-o`}
            className={cn("text-base font-semibold", look.ink)}
          >
            {forKind(OUTCOME_LABEL[s.outcome], s.kind)}
          </h4>
          <p className="text-fg text-sm leading-relaxed">
            {cardText(s, check)}
          </p>
          {cardNotes(s).map((note) => (
            <p key={note} className="text-fg text-sm leading-relaxed">
              {note}
            </p>
          ))}
        </div>
      </div>

      {s.outcome === "added" && (
        <div className="flex flex-col items-start gap-2">
          <button
            type="button"
            aria-label={
              of > 1
                ? `Save the signed version of ${s.kind} ${s.id}`
                : undefined
            }
            aria-describedby={`${id}-h`}
            onClick={() =>
              downloadBlob(
                file.slice(0, s.covered!, "application/pdf"),
                signedVersionName(baseName(file.name), s.id, of),
              )
            }
            className={buttonVariants({ variant: "primary", size: "md" })}
          >
            <Download className="size-4" aria-hidden />
            Save the signed version
          </button>
          <p id={`${id}-h`} className="text-muted text-sm">
            {forKind(SAVE_SIGNED_VERSION_HINT, s.kind)}{" "}
            <a
              href="/tools/compare-pdf"
              target="_blank"
              className="text-fg font-medium underline underline-offset-2"
            >
              Compare PDF
            </a>{" "}
            (opens in a new tab). {COMPARE_HINT}
          </p>
        </div>
      )}

      {!holds && (
        <p className="text-muted text-sm">{forKind(DETAILS_NOTE, s.kind)}</p>
      )}
      <dl className="border-line flex flex-col gap-3 border-t pt-4 text-sm">
        <Row
          label={
            stamp
              ? "Time service in the certificate"
              : "Name in the certificate"
          }
          note={
            s.signer
              ? [
                  stamp ? SERVICE_NAME_NOTE : NAME_NOTE,
                  holds &&
                    !s.signer.bound &&
                    forKind(NAME_UNPROTECTED_NOTE, s.kind),
                  s.signer.selfIssued && SELF_ISSUED_NOTE,
                ]
                  .filter(Boolean)
                  .join(" ")
              : undefined
          }
        >
          <strong className="font-semibold">{signerName(s.signer)}</strong>
        </Row>
        {s.signer?.email && s.signer.email !== s.signer.name && (
          <Row label="Email in the certificate" note={CLAIM_NOTE}>
            {s.signer.email}
          </Row>
        )}
        {s.signer && !s.signer.selfIssued && (
          <Row label="Issuer named in the certificate" note={CLAIM_NOTE}>
            {s.signer.issuer ?? "No name given"}
          </Row>
        )}
        {s.signer && (
          <Row label="Certificate dates" note={CLAIM_NOTE}>
            {dayText(s.signer.notBefore)} to {dayText(s.signer.notAfter)}
          </Row>
        )}
        {!stamp && (
          <Row
            label="Signing time"
            note={
              s.claimedAt === null
                ? undefined
                : `${CLAIMED_TIME_NOTE}${s.outsideDates ? ` ${OUTSIDE_DATES_NOTE}` : ""}`
            }
          >
            {s.claimedAt === null
              ? "Not given"
              : timeText(s.claimedAt, s.claimedZone)}
          </Row>
        )}
        {s.timestamp && (
          <Row
            label={stamp ? "Time" : "Timestamp"}
            note={
              s.timestamp.state === "mismatch"
                ? undefined
                : timestampNote(s.timestamp, s.kind)
            }
          >
            {timestampText(s.timestamp)}
          </Row>
        )}
        {s.why && <Row label="Reason written in the signature">{s.why}</Row>}
        {s.place && <Row label="Place written in the signature">{s.place}</Row>}
        {s.field && <Row label="Name of its box, from the file">{s.field}</Row>}
        <Row label="What it covers">
          {forKind(coverageText(s, file.size), s.kind)}
        </Row>
      </dl>
    </article>
  );
}

function Row({
  label,
  note,
  children,
}: {
  label: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-0.5 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)] sm:gap-4">
      <dt className="text-muted">{label}</dt>
      <dd className="text-fg min-w-0 [overflow-wrap:anywhere]">
        <bdi>{children}</bdi>
        {note && (
          <span className="text-muted mt-0.5 block text-xs">{note}</span>
        )}
      </dd>
    </div>
  );
}

/** Under the refusal of a PDF that needs a password to open. */
export function VerifyPassword({
  check,
}: {
  check: (password: string) => Promise<SignatureCheckResult["kind"]>;
}) {
  return (
    <>
      <p
        role="alert"
        className="border-info/40 bg-info/10 text-fg rounded-panel flex items-start gap-2 border px-4 py-3 text-sm"
      >
        <PenLine className="mt-0.5 size-4 shrink-0" aria-hidden />
        This PDF needs a password to open. Type it to check its signatures.
      </p>
      <PasswordField
        label={PASSWORD_LABEL}
        hint={PASSWORD_HINT}
        button="Open and check"
        marker="data-verify-password"
        check={async (typed) => {
          const kind = await check(typed).catch(() => "failed" as const);
          return kind === "checked"
            ? null
            : kind === "wrong-password"
              ? WRONG_PASSWORD
              : kind === "failed"
                ? CHECK_FAILED
                : kind === "limit"
                  ? TOO_MUCH
                  : PASSWORD_UNSUPPORTED;
        }}
      />
    </>
  );
}
