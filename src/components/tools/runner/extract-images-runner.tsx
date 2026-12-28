"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Download,
  FileArchive,
  FileWarning,
  ImageDown,
  Images,
  Layers,
  ShieldCheck,
} from "lucide-react";
import type {
  ExtractImagesResult,
  ExtractedImage,
  SkippedImage,
} from "@/lib/pdf/extract-images";
import { downloadBytes, outputName } from "@/lib/pdf/browser";
import { buttonVariants } from "@/components/ui/button";
import { cn, formatBytes } from "@/lib/utils";
import {
  ErrorNote,
  ResultPanel,
  RunButton,
  RunnerSection,
  Spinner,
  useAsyncRun,
  useOutcomeFocus,
  NO_ADJUST,
  outputFile,
} from "./runner-kit";
import { RunBar } from "./run-bar";
import {
  FileHeader,
  SinglePdfRunner,
  type SinglePdfBatch,
} from "./single-pdf-runner";
import type { LoadedPdf } from "./use-single-pdf";
import type { ToolGrant } from "@/lib/pdf/security/open-with-password";
import { useZipDownload } from "./use-zip-download";
import {
  RestrictedGrantNote,
  RestrictedGrantRefusal,
  grantAllows,
} from "./restricted-grant";
import { lazyPart } from "../lazy-part";

/** Cap on how many image previews render in the grid; the ZIP still holds all. */
const PREVIEW_LIMIT = 24;

const MIME: Record<ExtractedImage["format"], string> = {
  jpg: "image/jpeg",
  png: "image/png",
};

/**
 * Two or more PDFs: the batch (batch plan P2), its own chunk, fetched only
 * when they arrive — never with a visit to this page.
 */
const ExtractImagesBatch = dynamic(
  lazyPart(() =>
    import("./batch/extract-images-batch").then((m) => m.ExtractImagesBatch),
  ),
  {
    loading: () => (
      <div
        aria-hidden
        className="border-line bg-wash rounded-panel h-40 w-full border"
      />
    ),
  },
);
const batch = (props: SinglePdfBatch) => <ExtractImagesBatch {...props} />;

/**
 * A PDF its author restricted opens here when the author allows copying its
 * content (/P bit 5, "copy or otherwise extract text and graphics"): the
 * images come out of the decrypted copy, and nothing is written back.
 * Withheld, the tool names the permission and the owner password
 * (`./restricted-grant`). Refused at upload until 2026-11-08. That is
 * the single-file editor; the batch refuses a restricted file on its row
 * (`./batch/images-batch-runner`).
 *
 * Withheld — or a file that needs a password to open — the refusal carries
 * the owner-password field (competitor-audit backlog #11): the owner
 * password lifts the grant here, in the browser, and the PDF itself is
 * still not changed. Nothing is lifted, so the password that only OPENS a
 * file serves when its author allows copying (`IMAGES_GRANT`).
 */
export function ExtractImagesRunner() {
  const [owned, setOwned] = useState<LoadedPdf | null>(null);
  if (owned)
    return (
      <OwnedPdf
        pdf={owned}
        tool="extract-images"
        toolName="Extract Images"
        writesPdf={false}
        onReset={() => setOwned(null)}
      >
        <ExtractImagesEditor pdf={owned} onReset={() => setOwned(null)} />
      </OwnedPdf>
    );
  return (
    <SinglePdfRunner
      hint="One or more PDFs · pulls out the images embedded in each, at their original resolution — all in your browser"
      batch={batch}
      handoffSlug="extract-images"
      toolName="Extract Images"
      writesPdf={false}
      openProtected
      errorAside={(error) =>
        error.kind === "encrypted" ? (
          <OwnerPdfRefusal
            error={error}
            tool="extract-images"
            grant={IMAGES_GRANT}
            onOpened={setOwned}
          />
        ) : null
      }
    >
      {(pdf, reset) =>
        pdf.protection && !grantAllows(pdf.protection, "copy") ? (
          <RestrictedGrantRefusal
            pdf={pdf}
            grant="copy"
            onReset={reset}
            onOpened={setOwned}
          />
        ) : (
          <ExtractImagesEditor pdf={pdf} onReset={reset} />
        )
      }
    </SinglePdfRunner>
  );
}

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
 * Reading the images changes nothing in the PDF, so the password that opens
 * a file serves when its author allows copying its content.
 */
const IMAGES_GRANT: ToolGrant = {
  key: "copy",
  allows: (pdf) => grantAllows(pdf, "copy"),
};

export interface Extraction extends ExtractImagesResult {
  /** Sum of extracted image bytes. */
  totalBytes: number;
}

export function ExtractImagesEditor({
  pdf,
  onReset,
}: {
  pdf: LoadedPdf;
  onReset: () => void;
}) {
  const { busy, error, result, run, reset } = useAsyncRun<Extraction>();

  const onRun = () => {
    void run(async () => {
      // The extractor (and pdf-lib under it) loads when the work starts.
      const { extractPdfImages } = await import("@/lib/pdf/extract-images");
      const extracted = await extractPdfImages(pdf.bytes);
      return {
        ...extracted,
        totalBytes: extracted.images.reduce(
          (sum, i) => sum + i.bytes.byteLength,
          0,
        ),
      } satisfies Extraction;
    });
  };

  if (result) {
    return (
      <ExtractionResult
        pdf={pdf}
        result={result}
        onReset={reset}
        onStartOver={onReset}
      />
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <FileHeader pdf={pdf} />
      {pdf.protection && !pdf.protection.unlocked && (
        <RestrictedGrantNote grant="copy" />
      )}

      <RunnerSection
        title="What gets extracted"
        aside={<span className="text-muted text-xs">Original resolution</span>}
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <InfoTile
            icon={ShieldCheck}
            title="Private"
            body="Images are pulled out locally in your browser — the PDF is never uploaded."
          />
          <InfoTile
            icon={Images}
            title="The real images"
            body="Embedded JPEGs are saved as-is. Other images, JPEG 2000 and fax-style scans included, become PNGs with their transparency. No page screenshots."
          />
          <InfoTile
            icon={Layers}
            title="Honest about limits"
            body="Images it can't read yet, such as stencil and inline ones, are listed as skipped, never faked. Print colours turned into RGB, or transparency a JPEG can't keep, are flagged."
          />
        </div>
      </RunnerSection>

      {error && <ErrorNote message={error} />}

      <RunBar>
        <div className="flex justify-end">
          <RunButton
            onClick={onRun}
            busy={busy}
            busyLabel="Scanning for images…"
          >
            <ImageDown className="size-4" aria-hidden />
            Extract images
          </RunButton>
        </div>
      </RunBar>
    </div>
  );
}

export function ExtractionResult({
  pdf,
  result,
  onReset,
  onStartOver,
}: {
  pdf: LoadedPdf;
  result: Extraction;
  onReset: () => void;
  onStartOver: () => void;
}) {
  const { images, skipped } = result;
  /**
   * A run that finished and found nothing is still a finished run. This surface
   * is amber rather than emerald and carries no download, so the shared card
   * does not fit and the class-fingerprint guard cannot see it — it is wired by
   * hand and stays amber, because turning a "nothing found" outcome green would
   * be its own small dishonesty.
   */
  const empty = useOutcomeFocus(
    images.length === 0,
    "No extractable images found in this PDF.",
  );

  if (images.length === 0) {
    return (
      <div
        {...empty}
        role="group"
        aria-label="No extractable images found"
        data-motion-ui=""
        className="border-warn/40 bg-warn/10 focus-visible:ring-warn/50 motion-safe:animate-rise rounded-panel flex flex-col gap-5 border p-6 outline-none focus-visible:ring-2"
      >
        <div className="flex items-start gap-3">
          <span className="bg-warn/10 text-warn rounded-panel grid size-10 shrink-0 place-items-center">
            <FileWarning className="size-5" aria-hidden />
          </span>
          <div className="flex flex-col gap-1">
            <h3 className="text-fg text-base font-semibold">
              No extractable images found
            </h3>
            <p className="text-muted text-sm">
              {skipped.length > 0 ? (
                "This PDF has images, but none of them could be extracted. The reasons are below."
              ) : (
                <>
                  No image objects were found in this PDF. Pictures drawn as
                  vector graphics aren&apos;t embedded images, so they
                  can&apos;t be extracted —{" "}
                  <Link
                    href="/tools/pdf-to-png"
                    className="text-fg underline underline-offset-2"
                  >
                    PDF to PNG
                  </Link>{" "}
                  captures each page as an image instead.
                </>
              )}
            </p>
          </div>
        </div>
        {skipped.length > 0 && <SkippedNote skipped={skipped} />}
        <div className="flex flex-wrap items-center gap-4">
          {/* A decoder that did not load may load now: the same file again. */}
          {skipped.some((s) => s.reason.includes("did not load")) && (
            <button
              type="button"
              onClick={onReset}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Scan again
            </button>
          )}
          <button
            type="button"
            onClick={onStartOver}
            className="text-muted hover:text-fg inline-flex items-center gap-1.5 text-xs font-medium transition"
          >
            Start over
          </button>
        </div>
      </div>
    );
  }

  const zip = images.length > 1;

  return (
    <ResultPanel
      title={`${images.length} image${images.length === 1 ? "" : "s"} extracted`}
      summary={
        <>
          Original resolution · {formatBytes(result.totalBytes)}
          {zip ? " · bundled as a ZIP" : ""}
          {skipped.length > 0 && <> · {skipped.length} skipped</>}
        </>
      }
      onReset={onStartOver}
      output={images.map((image) =>
        outputFile(image.bytes, image.name, MIME[image.format]),
      )}
      // Nothing to set: "Scan again" (beside Download) re-reads the same file.
      onAdjust={NO_ADJUST(
        "Extract Images has no settings to change; Scan again re-reads the same file",
      )}
    >
      <ExtractionActions
        pdf={pdf}
        images={images}
        skipped={skipped}
        zip={zip}
        onReset={onReset}
      />
    </ResultPanel>
  );
}

function ExtractionActions({
  pdf,
  images,
  skipped,
  zip,
  onReset,
}: {
  pdf: LoadedPdf;
  images: ExtractedImage[];
  skipped: SkippedImage[];
  zip: boolean;
  onReset: () => void;
}) {
  const { zipping, zipError, downloadZip } = useZipDownload();

  const downloadOne = (image: ExtractedImage) => {
    downloadBytes(image.bytes, image.name, MIME[image.format]);
  };

  const downloadAll = async () => {
    if (!zip) {
      if (images[0]) downloadOne(images[0]);
      return;
    }
    await downloadZip(
      images.map((image) => ({ name: image.name, bytes: image.bytes })),
      outputName(pdf.file.name, "images", "zip"),
      {
        // Our PNGs use uncompressed IDAT, so DEFLATE meaningfully shrinks them;
        // already-compressed JPEGs simply pass through near their stored size.
        compression: "DEFLATE",
        // Only images with a preview have their own button (PREVIEW_LIMIT).
        fallback:
          images.length <= PREVIEW_LIMIT
            ? "If it keeps failing, download the images one at a time below."
            : undefined,
      },
    );
  };

  return (
    <div className="flex w-full flex-col gap-5">
      {zipError && <ErrorNote message={zipError} />}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <button
          type="button"
          // `aria-disabled`, not `disabled`, so zipping does not blur the user
          // out of the button they just pressed. See `RunButton`.
          onClick={() => {
            if (zipping) return;
            void downloadAll();
          }}
          aria-disabled={zipping || undefined}
          aria-busy={zipping}
          className={buttonVariants({ variant: "primary", size: "lg" })}
        >
          {zipping ? (
            <>
              <Spinner />
              Preparing ZIP…
            </>
          ) : zip ? (
            <>
              <FileArchive className="size-4" aria-hidden />
              Download ZIP ({images.length} images)
            </>
          ) : (
            <>
              <Download className="size-4" aria-hidden />
              Download image
            </>
          )}
        </button>
        <button
          type="button"
          onClick={onReset}
          className={cn(buttonVariants({ variant: "secondary", size: "lg" }))}
        >
          Scan again
        </button>
      </div>

      <ImageGrid images={images} onDownload={downloadOne} />

      <ImageNotes images={images} />

      {skipped.length > 0 && <SkippedNote skipped={skipped} />}
    </div>
  );
}

function ImageGrid({
  images,
  onDownload,
}: {
  images: ExtractedImage[];
  onDownload: (image: ExtractedImage) => void;
}) {
  // Object URLs for the (capped) preview grid, created in a deferred microtask
  // and revoked on change/unmount so StrictMode's double-invoke can't leak them.
  const [previews, setPreviews] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    const created: string[] = [];
    queueMicrotask(() => {
      if (cancelled) return;
      for (const image of images.slice(0, PREVIEW_LIMIT)) {
        created.push(
          URL.createObjectURL(
            new Blob([bufferOf(image.bytes)], { type: MIME[image.format] }),
          ),
        );
      }
      setPreviews(created);
    });
    return () => {
      cancelled = true;
      for (const url of created) URL.revokeObjectURL(url);
    };
  }, [images]);

  const hiddenCount = images.length - previews.length;

  return (
    <div className="flex w-full flex-col gap-3">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {previews.map((url, i) => {
          const image = images[i];
          if (!image) return null;
          return (
            <div
              key={image.name}
              className="group border-line bg-wash rounded-panel overflow-hidden border"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={url}
                alt={image.name}
                className="bg-canvas h-40 w-full object-contain"
              />
              <div className="flex items-center justify-between gap-2 p-2.5">
                <span className="text-muted min-w-0 truncate text-xs">
                  {image.width}×{image.height} · {image.format.toUpperCase()}
                </span>
                <button
                  type="button"
                  onClick={() => onDownload(image)}
                  title={`Download ${image.name}`}
                  className="border-line bg-wash text-muted hover:bg-wash rounded-ctl inline-grid size-7 shrink-0 place-items-center border transition"
                >
                  <Download className="size-3.5" aria-hidden />
                </button>
              </div>
            </div>
          );
        })}
      </div>
      {hiddenCount > 0 && (
        <p className="text-muted text-xs">
          Showing the first {previews.length} previews — all {images.length}{" "}
          images are included in the ZIP.
        </p>
      )}
    </div>
  );
}

/**
 * Images that WERE extracted but differ from how the PDF stores or shows them:
 * saved without their transparency, CMYK turned into RGB, cut to 8 bits. Kept apart from `SkippedNote`, which
 * counts images that were not extracted at all, so nothing is counted twice.
 */
function ImageNotes({ images }: { images: ExtractedImage[] }) {
  const groups = new Map<string, string[]>();
  for (const image of images) {
    if (!image.note) continue;
    groups.set(image.note, [...(groups.get(image.note) ?? []), image.name]);
  }
  if (groups.size === 0) return null;
  const noted = [...groups.values()].reduce((n, names) => n + names.length, 0);
  const rows = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);

  return (
    <div className="border-line bg-wash rounded-panel border p-4">
      <div className="text-fg mb-2 flex items-center gap-2 text-sm font-semibold">
        <FileWarning className="text-warn size-4" aria-hidden />
        {noted} image{noted === 1 ? "" : "s"} saved with a caveat
      </div>
      <ul className="text-muted flex flex-col gap-2 text-xs leading-relaxed">
        {rows.map(([note, names]) => (
          <li key={note} className="flex flex-col gap-0.5">
            <span>{note}.</span>
            <span className="text-muted break-all">
              {names.slice(0, NOTE_NAME_LIMIT).join(", ")}
              {names.length > NOTE_NAME_LIMIT &&
                ` and ${names.length - NOTE_NAME_LIMIT} more`}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** How many file names a caveat lists before summarising the rest. */
const NOTE_NAME_LIMIT = 6;

/** Honest disclosure of the images we found but did not extract, with reasons. */
function SkippedNote({ skipped }: { skipped: SkippedImage[] }) {
  const groups = new Map<string, number>();
  for (const s of skipped)
    groups.set(s.reason, (groups.get(s.reason) ?? 0) + 1);
  const rows = [...groups.entries()].sort((a, b) => b[1] - a[1]);

  return (
    <div className="border-line bg-wash rounded-panel border p-4">
      <div className="text-fg mb-2 flex items-center gap-2 text-sm font-semibold">
        <FileWarning className="text-warn size-4" aria-hidden />
        {skipped.length} image{skipped.length === 1 ? "" : "s"} skipped
      </div>
      <ul className="text-muted flex flex-col gap-1 text-xs leading-relaxed">
        {rows.map(([reason, count]) => (
          <li key={reason} className="flex gap-2">
            <span className="text-muted tnum shrink-0">{count}×</span>
            <span>{reason}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function InfoTile({
  icon: Icon,
  title,
  body,
}: {
  icon: typeof ShieldCheck;
  title: string;
  body: string;
}) {
  return (
    <div className="border-line bg-wash rounded-panel border p-4">
      <div className="text-fg mb-2 flex items-center gap-2 text-sm font-semibold">
        <Icon className="text-accent size-4" aria-hidden />
        {title}
      </div>
      <p className="text-muted text-xs leading-relaxed">{body}</p>
    </div>
  );
}

/** Copy image bytes into a standalone ArrayBuffer for a Blob part. */
function bufferOf(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

export default ExtractImagesRunner;
