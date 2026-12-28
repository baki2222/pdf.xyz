"use client";

import dynamic from "next/dynamic";
import { useState, type ReactNode } from "react";
import type { OwnerPasswordTool } from "@/lib/pdf/owner-password-copy";
import type { LoadedPdf, SinglePdfError } from "./use-single-pdf";
import { lazyPart } from "../lazy-part";

/**
 * The owner-password field for a single-file runner whose output is a new
 * file (2026-12-28, finding organize-4), in one place: Split PDF, Organize
 * Pages, Multiple Pages per Sheet and PDF Booklet Maker. It is the wiring
 * Extract Pages and Delete Pages carry in their own runner.
 *
 * The rule is `openForCopy`, with no grant: the owner password opens the
 * file, and so does the password that opens a file whose author restricts
 * nothing. The open password of a restricted file does not.
 *
 * The field, its refusal and the note on the opened file load only once an
 * encrypted file has been refused (`./owner-password-pdf`).
 */
const OwnerPdfRefusal = dynamic(
  lazyPart(() => import("./owner-password-pdf").then((m) => m.OwnerPdfRefusal)),
  { loading: () => null },
);
const OwnedPdf = dynamic(
  lazyPart(() => import("./owner-password-pdf").then((m) => m.OwnedPdf)),
  { loading: () => null },
);

export function OwnerPasswordDoor({
  tool,
  toolName,
  editor,
  children,
}: {
  tool: OwnerPasswordTool;
  toolName: string;
  /** The tool on a file: one that opened by itself, or by its password. */
  editor: (pdf: LoadedPdf, reset: () => void) => ReactNode;
  /** The runner's `SinglePdfRunner`, given what to draw under a refusal. */
  children: (
    errorAside: (error: SinglePdfError) => ReactNode,
    editor: (pdf: LoadedPdf, reset: () => void) => ReactNode,
  ) => ReactNode;
}) {
  const [owned, setOwned] = useState<LoadedPdf | null>(null);
  if (owned)
    return (
      <OwnedPdf
        pdf={owned}
        tool={tool}
        toolName={toolName}
        onReset={() => setOwned(null)}
      >
        {editor(owned, () => setOwned(null))}
      </OwnedPdf>
    );
  return children(
    (error) =>
      error.kind === "encrypted" ? (
        <OwnerPdfRefusal error={error} tool={tool} onOpened={setOwned} />
      ) : null,
    editor,
  );
}
