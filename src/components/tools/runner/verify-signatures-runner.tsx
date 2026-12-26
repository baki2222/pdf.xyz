"use client";

import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { readFileBytes } from "@/lib/pdf/browser";
import type { SignatureCheckResult } from "@/lib/pdf/signature-check/check";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ErrorNote, Spinner } from "./runner-kit";
import { SinglePdfRunner } from "./single-pdf-runner";
import { lazyPart } from "../lazy-part";

/** The report and its sentences come with the first file, not the page. */
const SignatureReport = lazy(
  lazyPart(() =>
    import("./signature-report").then((m) => ({ default: m.SignatureReport })),
  ),
);
const VerifyPassword = lazy(
  lazyPart(() =>
    import("./signature-report").then((m) => ({ default: m.VerifyPassword })),
  ),
);

/**
 * Verify PDF Signatures: open a signed PDF and read, for each signature,
 * whose name is in it, when, and whether the document changed after
 * (`@/lib/pdf/signature-check/check`). There is nothing to set, so it runs as the
 * file opens. Nothing is written (`writesPdf={false}`) and nothing is sent.
 *
 * pdf.js opens the file (`reader="pdfjs"`), so one whose author restricted
 * editing opens as in any viewer; one that needs a password gets the field
 * under the refusal, and the password goes to the checker alone.
 */
export function VerifySignaturesRunner() {
  const [unlocked, setUnlocked] = useState<{
    file: File;
    result: SignatureCheckResult;
  } | null>(null);
  if (unlocked)
    return (
      <Suspense fallback={CHECKING}>
        <SignatureReport
          file={unlocked.file}
          result={unlocked.result}
          onReset={() => setUnlocked(null)}
        />
      </Suspense>
    );
  return (
    <SinglePdfRunner
      hint="One signed PDF, checked in your browser: nothing is uploaded"
      handoffSlug="verify-pdf-signatures"
      toolName="Verify PDF Signatures"
      writesPdf={false}
      reader="pdfjs"
      errorAside={(error) =>
        error.kind === "encrypted" ? (
          <PasswordHost
            key={`${error.file.name}:${error.file.size}:${error.file.lastModified}`}
            file={error.file}
            message={error.message}
            onChecked={(result) => setUnlocked({ file: error.file, result })}
          />
        ) : null
      }
    >
      {(pdf, reset) => <CheckHost pdf={pdf} onReset={reset} />}
    </SinglePdfRunner>
  );
}

/**
 * The password field of one file. An answer that comes after another file was
 * chosen, or after the field is gone, is an answer about a file that is no
 * longer the visitor's, and is dropped.
 */
function PasswordHost({
  file,
  message,
  onChecked,
}: {
  file: File;
  /** The refusal, while the field is on its way. */
  message: string;
  onChecked: (result: SignatureCheckResult) => void;
}) {
  const shown = useRef<File | null>(null);
  useEffect(() => {
    shown.current = file;
    return () => {
      shown.current = null;
    };
  }, [file]);
  return (
    <Suspense fallback={<ErrorNote message={message} />}>
      <VerifyPassword
        check={async (password) => {
          const result = await checkFile(await readFileBytes(file), password);
          if (result.kind === "checked" && shown.current === file)
            onChecked(result);
          return result.kind;
        }}
      />
    </Suspense>
  );
}

const CHECKING = (
  <div
    aria-busy="true"
    className="border-line bg-wash text-muted rounded-panel flex items-center justify-center gap-2 border px-6 py-12 text-sm"
  >
    <Spinner />
    Checking the signatures
  </div>
);

/** The checker, in its own chunk. */
async function checkFile(
  bytes: Uint8Array,
  password = "",
): Promise<SignatureCheckResult> {
  const { checkSignatures } = await import("@/lib/pdf/signature-check/check");
  return checkSignatures(bytes, password);
}

function CheckHost({
  pdf,
  onReset,
}: {
  pdf: { file: File; bytes: Uint8Array };
  onReset: () => void;
}) {
  // The bytes stand beside their answer: two files can have the same name,
  // size and date, and this is kept from one to the other then.
  const [done, setDone] = useState<{
    bytes: Uint8Array;
    result: SignatureCheckResult | "failed";
  } | null>(null);
  // One check per file: React mounts an effect twice in development.
  const started = useRef<{
    bytes: Uint8Array;
    answer: Promise<SignatureCheckResult>;
  } | null>(null);
  useEffect(() => {
    let live = true;
    // Started beside the report's chunk, not after it.
    if (started.current?.bytes !== pdf.bytes)
      started.current = { bytes: pdf.bytes, answer: checkFile(pdf.bytes) };
    started.current.answer.then(
      (result) => live && setDone({ bytes: pdf.bytes, result }),
      () => live && setDone({ bytes: pdf.bytes, result: "failed" }),
    );
    return () => {
      live = false;
    };
  }, [pdf.bytes]);
  const result = done?.bytes === pdf.bytes ? done.result : null;
  const waiting = (
    <div className="flex flex-col gap-4">
      {CHECKING}
      <button
        type="button"
        onClick={onReset}
        className={cn(
          buttonVariants({ variant: "secondary", size: "md" }),
          "self-start",
        )}
      >
        Check another PDF
      </button>
    </div>
  );
  return (
    <Suspense fallback={waiting}>
      {result ? (
        <SignatureReport file={pdf.file} result={result} onReset={onReset} />
      ) : (
        waiting
      )}
    </Suspense>
  );
}

export default VerifySignaturesRunner;
