"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { downloadBytes } from "@/lib/pdf/browser";
import {
  DownloadCta,
  ResultPanel,
  outputFile,
  useAsyncRun,
} from "./runner-kit";
import { SignaturePanel, type MadeSignature } from "./editor/signature-panel";

/**
 * Signature Maker (audit catalogue-missing-tools#11, 2026-12-26): a signature
 * as a picture, with no PDF opened first. It is Sign PDF's own signature panel
 * (`editor/signature-panel.tsx`), so the two make the same signature and share
 * the ones kept in this browser.
 *
 * The panel stays mounted under the result: "Back to adjust" finds the
 * drawing, the name and the photo as they were. Nothing is sent anywhere.
 */
export function SignatureMakerRunner() {
  const { busy, error, result, run, reset } = useAsyncRun<MadeSignature>();
  // Start over: a new panel, with nothing on its pad.
  const [round, setRound] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  // The panel is hidden and not taken away, so the button that was pressed
  // still has the focus when the result comes, and loses it a moment later to
  // nothing. Let it go first: then the result takes it (`useOutcomeFocus`).
  const make = (task: () => Promise<MadeSignature>) =>
    void run(async () => {
      const made = await task();
      const at = document.activeElement;
      if (at instanceof HTMLElement && panel.current?.contains(at)) at.blur();
      return made;
    });
  return (
    <>
      <div ref={panel} hidden={result !== null}>
        <SignaturePanel key={round} maker={{ busy, error, make }} />
      </div>
      {result && (
        <Made
          made={result}
          onAdjust={reset}
          onReset={() => {
            setRound((n) => n + 1);
            reset();
            // The button that was pressed goes with the result: the focus
            // goes to the new panel, not to nothing.
            requestAnimationFrame(() =>
              panel.current
                ?.querySelector<HTMLElement>(
                  '[role="tab"][aria-selected="true"]',
                )
                ?.focus(),
            );
          }}
        />
      )}
    </>
  );
}

function Made({
  made,
  onAdjust,
  onReset,
}: {
  made: MadeSignature;
  onAdjust: () => void;
  onReset: () => void;
}) {
  const { bytes, format } = made.picture;
  const name = `signature.${format}`;
  const type = format === "png" ? "image/png" : "image/jpeg";
  const file = outputFile(bytes, name, type);
  // A data URL: nothing to release when the panel goes.
  const src = useMemo(() => {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return `data:${type};base64,${btoa(binary)}`;
  }, [bytes, type]);
  return (
    <ResultPanel
      title="Signature downloaded"
      summary={`${name} · ${
        made.size ? `${made.size.width} × ${made.size.height} pixels · ` : ""
      }${format === "png" ? "transparent background" : "with its paper"}`}
      output={file}
      onAdjust={onAdjust}
      onReset={onReset}
    >
      {/* On white in both colour schemes: a dark ink is not seen on a dark
          page. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt="Your signature"
        width={made.size?.width}
        height={made.size?.height}
        className="border-line rounded-ctl max-w-full border object-contain p-2"
        style={{ backgroundColor: "#ffffff", height: "6rem", width: "auto" }}
      />
      {/* Above the buttons, so Share comes right after Download. */}
      {made.notice && (
        <p role="status" className="text-warn text-sm sm:basis-full">
          {made.notice}
        </p>
      )}
      <p className="text-muted text-sm sm:basis-full">
        To put it on a PDF, open{" "}
        <Link
          href="/tools/sign-pdf"
          className="text-fg font-medium underline underline-offset-2"
        >
          Sign PDF
        </Link>
        {made.kept
          ? ". The signature is there under Saved on this device."
          : `, choose Upload and pick ${name}.`}
      </p>
      <DownloadCta onClick={() => downloadBytes(bytes, name, type)}>
        Download again
      </DownloadCta>
    </ResultPanel>
  );
}

export default SignatureMakerRunner;
