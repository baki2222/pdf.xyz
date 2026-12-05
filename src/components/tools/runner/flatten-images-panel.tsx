"use client";

import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import {
  flattenToImages,
  type FlattenImagesResult,
} from "@/lib/pdf/flatten-images";
import {
  DEFAULT_FLATTEN_IMAGE_DPI,
  FLATTEN_IMAGE_DPIS,
  FLATTEN_METHODS,
  type FlattenImageDpi,
  type FlattenMethod,
} from "@/lib/pdf/flatten-images-options";
import { outputName } from "@/lib/pdf/files";
import { downloadBytes } from "@/lib/pdf/browser";
import { buttonVariants } from "@/components/ui/button";
import { formatBytes } from "@/lib/utils";
import {
  ResultPanel,
  RunnerSection,
  UndecodedImagesNotice,
  outputFile,
} from "./runner-kit";
import { SegmentedControl } from "./stamp-controls";
import type { LoadedPdf } from "./use-single-pdf";

/**
 * Flatten PDF's "Flatten to images" (audit flatten-pdf#4, 2026-11-29): the
 * method and resolution choice, the run, and the result panel, in their own
 * chunk so the tool page's first load does not carry them. The runner holds
 * only the chosen resolution (`null` for "Flatten form fields").
 */

export type ImagesOutcome = FlattenImagesResult & { images: true };

/** "Method" and, for pictures, "Picture resolution". */
export function FlattenMethodChoice({
  onChange,
}: {
  /** The chosen resolution, or `null` for "Flatten form fields". */
  onChange: (dpi: number | null) => void;
}) {
  const [method, setMethod] = useState<FlattenMethod>("fields");
  const [dpi, setDpi] = useState<FlattenImageDpi>(DEFAULT_FLATTEN_IMAGE_DPI);
  useEffect(() => {
    onChange(method === "images" ? dpi : null);
  }, [method, dpi, onChange]);
  return (
    <RunnerSection title="Method">
      <div className="flex flex-col gap-3">
        <SegmentedControl<FlattenMethod>
          label="Flatten method"
          value={method}
          onChange={setMethod}
          options={FLATTEN_METHODS.map((m) => ({
            value: m.id,
            label: m.label,
          }))}
        />
        {method === "images" && (
          <>
            <SegmentedControl<`${FlattenImageDpi}`>
              label="Picture resolution"
              value={`${dpi}`}
              onChange={(v) => setDpi(Number(v) as FlattenImageDpi)}
              options={FLATTEN_IMAGE_DPIS.map((d) => ({
                value: `${d}` as const,
                label: `${d} DPI`,
              }))}
            />
            <p className="text-muted max-w-2xl text-sm">
              Every page becomes one picture, with form answers and comments
              drawn as they show now. Nothing in the copy can be selected,
              copied, searched or edited, and links, bookmarks, attachments and
              document details are left out. A higher resolution keeps small
              print sharper and makes a larger file.
            </p>
          </>
        )}
      </div>
    </RunnerSection>
  );
}

/** Run "Flatten to images" at `dpi`. */
export async function runImages(
  bytes: Uint8Array,
  dpi: number,
): Promise<ImagesOutcome> {
  return { ...(await flattenToImages(bytes, { dpi })), images: true };
}

export function ImagesResult({
  result,
  pdf,
  signedWarning,
  onReset,
  onAdjust,
}: {
  result: ImagesOutcome;
  pdf: LoadedPdf;
  signedWarning: string;
  onReset: () => void;
  onAdjust: () => void;
}) {
  const name = outputName(pdf.file.name || "document", "flattened");
  const plural = result.pageCount === 1 ? "" : "s";
  const capped = result.cappedPages;
  return (
    <ResultPanel
      title="Pages flattened to images"
      tone="ok"
      summary={`${result.pageCount} page${plural} saved as pictures at ${result.dpi} DPI · ${formatBytes(result.bytes.byteLength)}`}
      onReset={onReset}
      output={outputFile(result.bytes, name)}
      onAdjust={onAdjust}
      expectedPages={pdf.pageCount}
    >
      <div className="flex flex-col gap-3">
        <p className="text-muted max-w-2xl text-sm">
          Each page is now one picture. Its text cannot be selected, copied or
          searched, and nothing on it can be filled in or edited. Links,
          bookmarks, attachments and the document details are not in the copy.
        </p>
        {capped.length > 0 && (
          <p className="text-warn max-w-2xl text-sm">
            {capped.length === 1 ? "Page" : "Pages"} {capped.join(", ")}{" "}
            {capped.length === 1 ? "is" : "are"} too large for {result.dpi} DPI
            in a browser, so {capped.length === 1 ? "it was" : "they were"}{" "}
            saved at a lower resolution.
          </p>
        )}
        {result.undecodedImages > 0 && (
          <UndecodedImagesNotice count={result.undecodedImages} />
        )}
        {result.signed && (
          <p className="text-warn max-w-2xl text-sm">{signedWarning}</p>
        )}
        <button
          type="button"
          onClick={() => downloadBytes(result.bytes, name)}
          className={buttonVariants({ variant: "primary", size: "lg" })}
        >
          <Download className="size-4" aria-hidden />
          Download flattened PDF
        </button>
      </div>
    </ResultPanel>
  );
}
