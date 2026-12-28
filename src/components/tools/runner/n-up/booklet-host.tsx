"use client";

import { SinglePdfRunner } from "../single-pdf-runner";
import { OwnerPasswordDoor } from "../owner-password-door";
import { lazyPanel } from "../lazy-panel";

/**
 * PDF Booklet Maker's runner, mounted by `n-up-runner.tsx` for its slug.
 * Only this drop box is in the `n-up` kind's chunk; the editor
 * (`booklet-editor.tsx`, with `booklet.ts`) is fetched when a file opens,
 * beside its parse, so Multiple Pages per Sheet's page loads none of it
 * (`src/deploy/variant-panels.test.ts`).
 */
const booklet = lazyPanel(
  () => import("./booklet-editor").then(({ BookletEditor }) => BookletEditor),
  "Opening the booklet editor…",
);

export function BookletRunner() {
  booklet.useIntent();
  return (
    <OwnerPasswordDoor
      tool="booklet-pdf"
      toolName="PDF Booklet Maker"
      editor={(pdf, reset) => <booklet.Panel pdf={pdf} onReset={reset} />}
    >
      {(errorAside, editor) => (
        <SinglePdfRunner
          hint="One PDF · pages put in booklet order locally in your browser"
          handoffSlug="booklet-pdf"
          toolName="PDF Booklet Maker"
          prepare={booklet.prepare}
          errorAside={errorAside}
        >
          {editor}
        </SinglePdfRunner>
      )}
    </OwnerPasswordDoor>
  );
}
