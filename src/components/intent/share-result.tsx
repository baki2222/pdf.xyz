"use client";

import { useState } from "react";
import { Share2 } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import {
  outputFiles,
  type OutputFile,
  type RunOutput,
} from "@/lib/intent/run-output";

/**
 * "Share": the made file handed to the device's own share sheet (mail,
 * WhatsApp, Files), beside Download. The browser gives the file to the app
 * the visitor picks; this page uploads nothing and makes no link.
 *
 * OFFERED ONLY WHERE A PRESS CAN WORK, and otherwise nothing is drawn:
 *  - on a touch screen. Desktop Chrome and Edge on Windows can share files
 *    too, but there Download already puts the file where every program opens
 *    it, and a second button would only push the others along;
 *  - where the browser says it can share this file (`canShare`);
 *  - and, on Chromium, where the file is one its share service takes.
 *    `canShare` does not ask that: Chrome 159 answered yes for a .docx and
 *    a .zip, then refused the press with "NotAllowedError: Permission
 *    denied" and no sheet (measured 2026-12-26). See {@link CHROMIUM}.
 *
 * It lives in the result-ending chunk, so no page's first load carries it.
 */

/**
 * What Chromium's share service takes: the kinds of file among those the
 * tools here make, at most this many, at most this much together. A file
 * outside it is refused only after the press.
 */
const CHROMIUM = {
  kinds: /\.(?:pdf|png|jpe?g|webp|gif|bmp|svg|tiff?|txt|csv|html?)$/i,
  files: 10,
  bytes: 50 * 1024 * 1024,
};

/** "text/plain;charset=utf-8" → "text/plain": apps are matched on the bare type. */
const bareType = (type: string) => type.split(";")[0]!.trim();

function canOffer(files: readonly OutputFile[]): boolean {
  if (files.length === 0 || typeof navigator.canShare !== "function")
    return false;
  if (!window.matchMedia?.("(pointer: coarse)").matches) return false;
  if (
    "userAgentData" in navigator &&
    (files.length > CHROMIUM.files ||
      files.some((f) => !CHROMIUM.kinds.test(f.name)) ||
      files.reduce((sum, f) => sum + f.size, 0) > CHROMIUM.bytes)
  )
    return false;
  // Asked with empty stand-ins of the same names and types: the real File is
  // a second copy of the bytes (`run-output.ts`), made only on a press. The
  // press asks again with the real ones.
  // This runs while the result is drawn, so a `canShare` that throws (an
  // app's own browser, an extension) must not take Download away with it.
  try {
    return navigator.canShare({
      files: files.map((f) => new File([], f.name, { type: bareType(f.type) })),
    });
  } catch {
    return false;
  }
}

/** The file to hand over: the output's own, under its bare type. */
function shareable(output: OutputFile): File {
  const file = output.file();
  const type = bareType(file.type);
  return type === file.type ? file : new File([file], file.name, { type });
}

export function ShareResult({ output }: { output: RunOutput }) {
  const files = outputFiles(output);
  // The output a share failed for: another result does not inherit it.
  const [failed, setFailed] = useState<OutputFile | null>(null);
  if (!canOffer(files)) return null;

  const press = async () => {
    setFailed(null);
    try {
      // Nothing is awaited before `share`: a browser opens the sheet only
      // for the press itself. The bytes are already in the page, a server
      // tool's too.
      const shared = files.map(shareable);
      if (!navigator.canShare({ files: shared })) throw new TypeError();
      await navigator.share({ files: shared });
    } catch (error) {
      // AbortError: the visitor closed the sheet. InvalidStateError: a
      // second press while the sheet is still open. Neither is a failure.
      const name = (error as Error | undefined)?.name;
      if (name !== "AbortError" && name !== "InvalidStateError")
        setFailed(files[0]!);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void press()}
        className={buttonVariants({
          variant: "outline",
          size: "lg",
          className: "w-full sm:w-auto sm:self-start",
        })}
      >
        <Share2 className="size-4" aria-hidden />
        {files.length > 1 ? `Share ${files.length} files` : "Share"}
      </button>
      {failed === files[0] && (
        <p role="alert" className="text-warn text-xs leading-5 sm:basis-full">
          Your device didn&apos;t share {files.length > 1 ? "these" : "this"}.
          Download{" "}
          {files.length > 1 ? "them, then send them" : "it, then send it"} from
          your device&apos;s files.
        </p>
      )}
    </>
  );
}
