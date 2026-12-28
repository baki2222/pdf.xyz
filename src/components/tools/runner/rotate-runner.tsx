"use client";

import dynamic from "next/dynamic";
import { RunReason } from "@/components/tools/runner/run-reason";
import { useMemo, useRef, useState } from "react";
import {
  Download,
  FlipHorizontal2,
  RefreshCw,
  RotateCcw,
  RotateCw,
} from "lucide-react";
import { normalizeAngle, setPageRotations } from "@/lib/pdf/engine";
import { downloadBytes } from "@/lib/pdf/browser";
import { outputName } from "@/lib/pdf/files";
import type { Rotation } from "@/lib/pdf/types";
import { buttonVariants } from "@/components/ui/button";
import { formatBytes } from "@/lib/utils";
import {
  ChipButton,
  ErrorNote,
  PreviewStatus,
  ResultPanel,
  RunButton,
  RunnerSection,
  outputFile,
  useAsyncRun,
} from "./runner-kit";
import { RunBar } from "./run-bar";
import {
  allIndices,
  evenPages,
  invertSelection,
  oddPages,
  selectRange,
  toggleIndex,
} from "./selection";
import { PageTile, TileAction } from "./page-tile";
import { LazyPageZoomDialog, ZoomButton } from "./page-zoom-lazy";
import {
  FileHeader,
  SinglePdfRunner,
  type SinglePdfBatch,
} from "./single-pdf-runner";
import { usePdfThumbnails } from "./use-pdf-thumbnails";
import type { LoadedPdf } from "./use-single-pdf";
import type { ToolGrant } from "@/lib/pdf/security/open-with-password";
import {
  RestrictedGrantNote,
  RestrictedGrantRefusal,
  grantAllows,
} from "./restricted-grant";
import { lazyPart } from "../lazy-part";

/**
 * Two or more PDFs: the batch (batch plan P1), its own chunk, fetched only
 * when they arrive — never with a visit to this page.
 */
const RotateBatch = dynamic(
  lazyPart(() => import("./batch/rotate-batch").then((m) => m.RotateBatch)),
  {
    loading: () => (
      <div
        aria-hidden
        className="border-line bg-wash rounded-panel h-40 w-full border"
      />
    ),
  },
);
const batch = (props: SinglePdfBatch) => <RotateBatch {...props} />;

/**
 * The owner-password field, its refusal and the opened file's note
 * (`./owner-password-pdf`, over `./owner-password`), fetched only when a
 * refusal draws or the field has opened a file.
 */
const OwnerPdfRefusal = dynamic(
  lazyPart(() => import("./owner-password-pdf").then((m) => m.OwnerPdfRefusal)),
  { loading: () => null },
);
const OwnedPdf = dynamic(
  lazyPart(() => import("./owner-password-pdf").then((m) => m.OwnedPdf)),
  { loading: () => null },
);

/**
 * Rotation lifts nothing — it is written under the author's encryption —
 * so the password that opens a file serves when its author grants it.
 */
const ROTATE_GRANT: ToolGrant = {
  key: "assemble",
  allows: (pdf) => grantAllows(pdf, "assemble"),
};

/**
 * A PDF its author restricted opens here when the author grants page
 * assembly (/P bit 11, which names rotation): the rotation is saved under
 * the author's own encryption. Withheld, the tool says which permission and
 * that the owner password lifts it (`./restricted-grant`). Refused at
 * upload, with the editing-restrictions message, until 2026-11-08. That is
 * the single-file editor; the batch refuses a restricted file on its row.
 *
 * Withheld — or a file that needs a password to open — the refusal carries
 * the owner-password field (competitor-audit backlog #11). The owner
 * password unlocks the file's `protection`, and the rotation is STILL
 * written under the author's encryption (`ProtectedPdf.saveChanges`): the
 * rotated copy keeps the author's passwords, permissions and encryption.
 * Since nothing is lifted, the password that only OPENS a file serves too
 * when its author grants rotation (`ROTATE_GRANT`, the same `grantAllows`
 * gate as below); otherwise it is refused naming that one permission.
 */
export function RotateRunner() {
  const [owned, setOwned] = useState<LoadedPdf | null>(null);
  if (owned)
    return (
      <OwnedPdf
        pdf={owned}
        tool="rotate-pdf"
        toolName="Rotate PDF"
        onReset={() => setOwned(null)}
      >
        <RotateEditor pdf={owned} onReset={() => setOwned(null)} />
      </OwnedPdf>
    );
  return (
    <SinglePdfRunner
      hint="One or more PDFs · rotate any or all pages"
      batch={batch}
      handoffSlug="rotate-pdf"
      toolName="Rotate PDF"
      openProtected
      errorAside={(error) =>
        error.kind === "encrypted" ? (
          <OwnerPdfRefusal
            error={error}
            tool="rotate-pdf"
            grant={ROTATE_GRANT}
            onOpened={setOwned}
          />
        ) : null
      }
    >
      {(pdf, reset) =>
        pdf.protection && !grantAllows(pdf.protection, "assemble") ? (
          <RestrictedGrantRefusal
            pdf={pdf}
            grant="assemble"
            onReset={reset}
            onOpened={setOwned}
          />
        ) : (
          <RotateEditor pdf={pdf} onReset={reset} />
        )
      }
    </SinglePdfRunner>
  );
}

function RotateEditor({
  pdf,
  onReset,
}: {
  pdf: LoadedPdf;
  onReset: () => void;
}) {
  const [rotations, setRotations] = useState<Rotation[]>(pdf.rotations);
  const [selected, setSelected] = useState<Set<number>>(() =>
    allIndices(pdf.pageCount),
  );
  const anchorRef = useRef<number | null>(null);
  const { busy, error, result, run, reset } = useAsyncRun<Uint8Array>();
  const { thumbs, rendered, status, capped, eagerCount, requestPage, retry } =
    usePdfThumbnails(pdf.bytes, pdf.pageCount);
  // The enlarged page is turned as its tile is: as it will come out.
  const [zoom, setZoom] = useState<number | null>(null);

  const changedCount = useMemo(
    () =>
      rotations.reduce<number>(
        (n, rot, i) => (rot !== pdf.rotations[i] ? n + 1 : n),
        0,
      ),
    [rotations, pdf],
  );

  const onSelectPage = (index: number, shiftKey: boolean) => {
    setSelected((prev) =>
      shiftKey && anchorRef.current !== null
        ? selectRange(prev, anchorRef.current, index, pdf.pageCount)
        : toggleIndex(prev, index),
    );
    anchorRef.current = index;
  };

  const rotateBy = (delta: number, only?: number | "all") => {
    const targets =
      only === "all"
        ? allIndices(pdf.pageCount)
        : only !== undefined
          ? new Set([only])
          : selected.size > 0
            ? selected
            : allIndices(pdf.pageCount);
    setRotations((prev) =>
      prev.map((rot, i) =>
        targets.has(i) ? normalizeAngle(rot + delta) : rot,
      ),
    );
  };

  // In place, never a rebuild: see `setPageRotations` for what a rebuild
  // deleted from every file this tool touched. A restricted file's bytes are
  // its decrypted copy; the rotation goes back onto the ORIGINAL as an
  // incremental update under the author's encryption, which refuses any
  // change to a page beyond its /Rotate.
  const protection = pdf.protection;
  const onRun = () =>
    run(async () => {
      const rotated = await setPageRotations(pdf.bytes, rotations);
      return protection
        ? (await protection.saveChanges(rotated)).bytes
        : rotated;
    });

  if (result) {
    return (
      <ResultPanel
        title="PDF rotated"
        summary={`${changedCount} page${changedCount === 1 ? "" : "s"} rotated${protection ? " · author's protection kept" : ""} · ${formatBytes(result.byteLength)}`}
        onReset={onReset}
        output={outputFile(result, outputName(pdf.file.name, "rotated"))}
        onAdjust={reset}
        expectedPages={pdf.pageCount}
      >
        <button
          type="button"
          onClick={() =>
            downloadBytes(result, outputName(pdf.file.name, "rotated"))
          }
          className={buttonVariants({ variant: "primary", size: "lg" })}
        >
          <Download className="size-4" aria-hidden />
          Download rotated PDF
        </button>
      </ResultPanel>
    );
  }

  const scope = selected.size > 0 ? `${selected.size} selected` : "all pages";

  return (
    <div className="flex flex-col gap-5">
      <FileHeader pdf={pdf} />
      {protection && !protection.unlocked && (
        <RestrictedGrantNote grant="assemble" />
      )}

      <RunnerSection
        title="Rotate"
        aside={<span className="text-muted text-xs">Applies to {scope}</span>}
      >
        <div className="flex flex-wrap items-center gap-2">
          <ChipButton onClick={() => rotateBy(-90)}>
            <RotateCcw className="size-3.5" aria-hidden />
            Left
          </ChipButton>
          <ChipButton onClick={() => rotateBy(90)}>
            <RotateCw className="size-3.5" aria-hidden />
            Right
          </ChipButton>
          <ChipButton onClick={() => rotateBy(180)}>
            <FlipHorizontal2 className="size-3.5" aria-hidden />
            180°
          </ChipButton>
          <ChipButton
            onClick={() => rotateBy(180, "all")}
            title="Turn every page upside down, whatever is selected"
          >
            <FlipHorizontal2 className="size-3.5" aria-hidden />
            Rotate all 180°
          </ChipButton>
          <span className="bg-wash mx-1 h-4 w-px" aria-hidden />
          <ChipButton onClick={() => setSelected(allIndices(pdf.pageCount))}>
            Select all
          </ChipButton>
          <ChipButton onClick={() => setSelected(oddPages(pdf.pageCount))}>
            Odd pages
          </ChipButton>
          <ChipButton
            onClick={() => setSelected(evenPages(pdf.pageCount))}
            disabled={pdf.pageCount < 2}
          >
            Even pages
          </ChipButton>
          <ChipButton
            onClick={() => setSelected(new Set())}
            disabled={selected.size === 0}
          >
            Clear
          </ChipButton>
          <ChipButton
            onClick={() =>
              setSelected((prev) => invertSelection(prev, pdf.pageCount))
            }
          >
            Invert
          </ChipButton>
          <ChipButton
            onClick={() => setRotations(pdf.rotations)}
            disabled={changedCount === 0}
          >
            <RefreshCw className="size-3.5" aria-hidden />
            Reset
          </ChipButton>
        </div>
      </RunnerSection>

      <PreviewStatus
        rendered={rendered}
        total={pdf.pageCount}
        status={status}
        capped={capped}
        eager={eagerCount}
        onRetry={retry}
      />

      <div
        role="group"
        aria-label="Pages — select the ones to rotate. Shift-click to select a range."
        className="border-line bg-wash rounded-panel grid max-h-[58vh] grid-cols-2 gap-3 overflow-auto border p-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8"
      >
        {rotations.map((rotation, i) => (
          // The page's own buttons (rotate, enlarge) sit beside the tile, not
          // inside it: the tile is itself a button, and a button may not hold
          // another. Inside it, Enter or Space on "Rotate page 1 right" was
          // taken by the tile and toggled the page's selection instead.
          // PageTile's props now refuse `actions` on a selectable tile.
          <div key={i} className="relative">
            <PageTile
              label={`Page ${i + 1}`}
              ariaLabel={`Page ${i + 1}`}
              rotation={rotation}
              thumbnail={thumbs[i]}
              loading={status === "rendering"}
              onEnterView={capped ? () => requestPage(i) : undefined}
              selectable
              selected={selected.has(i)}
              onSelect={(shiftKey) => onSelectPage(i, shiftKey)}
              reserveActionRow
              className="h-full"
            />
            {/* Laid over the tile's reserved row: the same border and padding
                as the tile, so the buttons land where they were drawn inside
                it. Clicks beside them fall through to the tile. */}
            <div className="pointer-events-none absolute inset-0 z-10 flex items-end justify-center border border-transparent p-3">
              <div className="pointer-events-auto flex items-center gap-1">
                <TileAction
                  title={`Rotate page ${i + 1} left`}
                  onClick={() => rotateBy(-90, i)}
                >
                  <RotateCcw className="size-3.5" aria-hidden />
                </TileAction>
                <TileAction
                  title={`Rotate page ${i + 1} right`}
                  onClick={() => rotateBy(90, i)}
                >
                  <RotateCw className="size-3.5" aria-hidden />
                </TileAction>
              </div>
            </div>
            <span className="absolute top-2 right-2 z-10">
              <ZoomButton pageNumber={i + 1} onClick={() => setZoom(i)} />
            </span>
          </div>
        ))}
      </div>

      {zoom !== null && (
        <LazyPageZoomDialog
          bytes={pdf.bytes}
          pageCount={pdf.pageCount}
          rotations={rotations}
          index={zoom}
          onIndex={setZoom}
          onClose={() => setZoom(null)}
        />
      )}

      {error && <ErrorNote message={error} />}

      <RunBar>
        <div className="flex justify-end">
          <RunReason
            reason={
              changedCount === 0 ? "Rotate at least one page first." : null
            }
          >
            {(describedBy) => (
              <RunButton
                onClick={onRun}
                busy={busy}
                describedBy={describedBy}
                disabled={changedCount === 0}
                busyLabel="Rotating…"
              >
                <RotateCw className="size-4" aria-hidden />
                Apply rotation
              </RunButton>
            )}
          </RunReason>
        </div>
      </RunBar>
    </div>
  );
}

export default RotateRunner;
