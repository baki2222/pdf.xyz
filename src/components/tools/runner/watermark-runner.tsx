"use client";

import dynamic from "next/dynamic";
import { RunReason } from "@/components/tools/runner/run-reason";
import { useState } from "react";
import { Download, ImageIcon, Stamp, X } from "lucide-react";
import {
  DEFAULT_IMAGE_ROTATION,
  DEFAULT_IMAGE_SCALE,
  DEFAULT_TEXT_ROTATION,
  TILE_FONT_SIZE,
  validateWatermarkText,
  WATERMARK_TILE_ROWS,
  WATERMARK_TILE_SPACINGS,
  watermarkImageProblem,
  watermarkPdf,
  watermarkedOutputName,
  type WatermarkLayer,
  type WatermarkOptions,
  type WatermarkPoint,
  type WatermarkReport,
  type WatermarkTileRows,
  type WatermarkTileSpacing,
} from "@/lib/pdf/watermark";
import {
  hexToRgb,
  rgbToHex,
  STAMP_FONT_FAMILIES,
  STAMP_FONT_LABELS,
  WATERMARK_INK,
  type RGB,
  type StampFontFamily,
  type StampPosition,
} from "@/lib/pdf/stamp";
import { watermarkShrinkNote } from "@/lib/tools/watermark-readability";
import { baseName, downloadBytes } from "@/lib/pdf/browser";
import { buttonVariants } from "@/components/ui/button";
import { recallOptions, rememberOptions } from "@/lib/intent/option-memory";
import { formatBytes } from "@/lib/utils";
import {
  Dropzone,
  ErrorNote,
  ResultPanel,
  RunButton,
  RunnerSection,
  outputFile,
  useAsyncRun,
} from "./runner-kit";
import { RunBar } from "./run-bar";
import {
  FileHeader,
  SinglePdfRunner,
  type SinglePdfBatch,
} from "./single-pdf-runner";
import {
  CheckboxField,
  ColorField,
  MoreOptions,
  PositionPicker,
  PrivacyLine,
  RangeField,
  SegmentedControl,
  TextField,
  TokenButtons,
} from "./stamp-controls";
import type { LoadedPdf } from "./use-single-pdf";
import { WatermarkPreview } from "./watermark-preview";
import { lazyPart } from "../lazy-part";

const COLORS: Record<"gray" | "red" | "blue", RGB> = {
  gray: WATERMARK_INK,
  red: { r: 0.78, g: 0.12, b: 0.12 },
  blue: { r: 0.16, g: 0.32, b: 0.7 },
};

type ColorChoice = keyof typeof COLORS | "custom";

interface PickedImage {
  name: string;
  bytes: Uint8Array;
}

/**
 * Two or more PDFs: the batch (batch plan P1), its own chunk, fetched only
 * when they arrive — never with a visit to this page.
 */
const WatermarkBatch = dynamic(
  lazyPart(() =>
    import("./batch/watermark-batch").then((m) => m.WatermarkBatch),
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
const batch = (props: SinglePdfBatch) => <WatermarkBatch {...props} />;

/**
 * One copy per name: the name list and its ZIP result, a chunk of their own
 * fetched when the box is ticked (audit watermark-pdf#3).
 */
const recipientsLoading = () => (
  <div
    aria-hidden
    className="border-line bg-wash rounded-panel h-40 w-full border"
  />
);
const WatermarkRecipientsField = dynamic(
  lazyPart(() =>
    import("./watermark-recipients").then((m) => m.WatermarkRecipientsField),
  ),
  { loading: recipientsLoading },
);
const WatermarkRecipientsResult = dynamic(
  lazyPart(() =>
    import("./watermark-recipients").then((m) => m.WatermarkRecipientsResult),
  ),
  { loading: recipientsLoading },
);

/** The field buttons beside the text; {name} only with a list of names. */
const FIELDS = ["{page}", "{total}", "{date}", "{file}"];

/**
 * The name list as its field read it. Typed here, not imported from the
 * field's chunk, so the editor's first load carries no code of that chunk.
 */
interface RecipientList {
  names: string[];
  problem: string | null;
}
const NO_RECIPIENTS: RecipientList = { names: [], problem: null };

/** A run's outcome: one PDF, or one copy per name. */
type WatermarkOutcome =
  | { kind: "one"; report: WatermarkReport }
  | { kind: "copies"; files: { name: string; bytes: Uint8Array }[] };

export function WatermarkRunner() {
  return (
    <SinglePdfRunner
      hint="One or more PDFs · watermark applied locally in your browser"
      batch={batch}
      handoffSlug="watermark-pdf"
      toolName="Add Watermark"
    >
      {(pdf, reset) => <WatermarkEditor pdf={pdf} onReset={reset} />}
    </SinglePdfRunner>
  );
}

export function WatermarkEditor({
  pdf,
  onReset,
}: {
  pdf: LoadedPdf;
  onReset: () => void;
}) {
  // The last opacity and angle chosen here, never the text (option memory).
  const [kept] = useState(() => recallOptions("watermark"));
  const [mode, setMode] = useState<"text" | "image">("text");
  const [text, setText] = useState("CONFIDENTIAL");
  const [image, setImage] = useState<PickedImage | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [imageScale, setImageScale] = useState(DEFAULT_IMAGE_SCALE);
  const [opacity, setOpacity] = useState(kept.opacity ?? 18);
  // Text and image marks each keep their own angle (audit watermark-pdf#6):
  // a diagonal word reads as a watermark, a tilted logo reads as a mistake.
  const [textRotation, setTextRotation] = useState(
    kept.rotation ?? DEFAULT_TEXT_ROTATION,
  );
  const [imageRotation, setImageRotation] = useState(
    kept.imageRotation ?? DEFAULT_IMAGE_ROTATION,
  );
  const rotation = mode === "image" ? imageRotation : textRotation;
  const setRotation = mode === "image" ? setImageRotation : setTextRotation;
  // Null until the slider is moved: Tile then starts smaller, so it draws
  // rows, and one mark goes back to its own size.
  const [chosenSize, setFontSize] = useState<number | null>(null);
  const [font, setFont] = useState<StampFontFamily>("helvetica");
  const [color, setColor] = useState<ColorChoice>("gray");
  const [customHex, setCustomHex] = useState(() => rgbToHex(WATERMARK_INK));
  const [position, setPosition] = useState<StampPosition>("middle-center");
  // A spot picked on the preview, in place of a cell; a cell clears it.
  const [point, setPoint] = useState<WatermarkPoint | null>(null);
  const [tile, setTile] = useState(false);
  const fontSize = chosenSize ?? (tile ? TILE_FONT_SIZE : 60);
  // How tiled copies repeat (audit watermark-pdf#4); Normal and Offset rows
  // are the layout Tile across the page always drew.
  const [tileSpacing, setTileSpacing] =
    useState<WatermarkTileSpacing>("normal");
  const [tileRows, setTileRows] = useState<WatermarkTileRows>("offset");
  const tiling = tile ? { spacing: tileSpacing, rows: tileRows } : undefined;
  const [moreOpen, setMoreOpen] = useState(false);
  const [pageMode, setPageMode] = useState<"all" | "some">("all");
  const [pageList, setPageList] = useState("");
  const [layer, setLayer] = useState<WatermarkLayer>("over");
  const [perName, setPerName] = useState(false);
  const [nameList, setNameList] = useState("");
  // What the name list's field (a lazy chunk) read from the list: the names,
  // and why a run of them on this file cannot go ahead (too many names, or
  // more copies of a file this size than a browser holds).
  const [recipients, setRecipients] = useState<RecipientList>(NO_RECIPIENTS);
  const {
    busy,
    error,
    result: outcome,
    run,
    reset,
  } = useAsyncRun<WatermarkOutcome>();
  const result = outcome?.kind === "one" ? outcome.report : null;

  const trimmed = text.trim();
  const copies = mode === "text" && perName;
  const names = copies ? recipients.names : [];
  // The fields the text holds, checked in the engine's own words before the
  // run: an unknown word in braces, or {name} without a list of names.
  let textProblem: string | null = null;
  if (mode === "text" && trimmed.length > 0) {
    try {
      validateWatermarkText(text, { names: copies });
    } catch (err) {
      textProblem = err instanceof Error ? err.message : String(err);
    }
  }
  const namesProblem =
    copies && names.length === 0
      ? "Type at least one name, one per line."
      : copies && !/\{name\}/i.test(text)
        ? "Put {name} in the text where each name should go."
        : copies
          ? recipients.problem
          : null;
  const fields = { file: baseName(pdf.file.name) };
  const ready =
    (mode === "text" ? trimmed.length > 0 : image !== null) &&
    (pageMode === "all" || pageList.trim().length > 0) &&
    textProblem === null &&
    namesProblem === null;

  const onImage = async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setImageError(null);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const problem = watermarkImageProblem(bytes);
    if (problem) {
      setImage(null);
      setImageError(problem);
      return;
    }
    setImage({ name: file.name, bytes });
  };

  const inkColor =
    color === "custom" ? (hexToRgb(customHex) ?? WATERMARK_INK) : COLORS[color];

  const onRun = () => {
    rememberOptions("watermark", {
      opacity,
      rotation: textRotation,
      imageRotation,
    });
    const options: WatermarkOptions = {
      opacity: opacity / 100,
      rotation,
      fontSize,
      color: inkColor,
      font,
      position: tile ? "tile" : (point ?? position),
      ...(tiling ? { tiling } : {}),
      pages: pageMode === "some" ? pageList : undefined,
      layer,
      ...(mode === "image" && image
        ? { image: { bytes: image.bytes, scale: imageScale } }
        : {}),
      fields,
    };
    const mark = mode === "text" ? text : "";
    const one = () => watermarkPdf(pdf.bytes, mark, options);
    return run(async (): Promise<WatermarkOutcome> =>
      copies
        ? {
            kind: "copies",
            // The run lives in the name list's chunk, already loaded by now.
            files: await (
              await import("./watermark-recipients")
            ).watermarkForRecipients(pdf.bytes, text, names, {
              ...options,
              sourceName: pdf.file.name,
            }),
          }
        : { kind: "one", report: await one() },
    );
  };

  if (outcome?.kind === "copies") {
    return (
      <WatermarkRecipientsResult
        files={outcome.files}
        sourceName={pdf.file.name}
        onReset={onReset}
        onAdjust={reset}
      />
    );
  }

  if (result) {
    const pages = result.pages;
    const plural = (n: number) => (n === 1 ? "" : "s");
    const where =
      pages === result.totalPages
        ? `Stamped on all ${pages} page${plural(pages)}`
        : `Stamped on ${pages} of ${result.totalPages} page${plural(result.totalPages)}`;
    const marks =
      result.placements > pages ? ` · ${result.placements} marks in all` : "";
    // The size is a ceiling: a page too small for it got the largest size that
    // fits. Say so, with the size actually drawn, and warn when that is too
    // small to read (audit watermark-pdf#5) — the reader otherwise finds a
    // smaller watermark than the slider showed and no reason why.
    const note = watermarkShrinkNote(result, mode);
    const shrunk = note.shrunk ? ` · ${note.shrunk}` : "";
    return (
      <ResultPanel
        title="Watermark added"
        summary={`${where}${marks}${shrunk} · ${formatBytes(result.bytes.byteLength)}`}
        onReset={onReset}
        output={outputFile(result.bytes, watermarkedOutputName(pdf.file.name))}
        onAdjust={reset}
        expectedPages={pdf.pageCount}
      >
        {note.warning && (
          <p
            role="note"
            className="border-warn/40 bg-warn/10 text-warn rounded-panel flex items-start gap-3 border px-4 py-3 text-xs"
          >
            {note.warning}
          </p>
        )}
        <button
          type="button"
          onClick={() =>
            downloadBytes(result.bytes, watermarkedOutputName(pdf.file.name))
          }
          className={buttonVariants({ variant: "primary", size: "lg" })}
        >
          <Download className="size-4" aria-hidden />
          Download watermarked PDF
        </button>
      </ResultPanel>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <FileHeader pdf={pdf} />

      <RunnerSection title="Watermark">
        <div className="flex flex-col gap-3">
          <SegmentedControl
            label="Watermark type"
            value={mode}
            onChange={setMode}
            options={[
              { value: "text", label: "Text" },
              { value: "image", label: "Image" },
            ]}
          />
          {mode === "text" ? (
            <>
              <TextField
                label="Text"
                value={text}
                onChange={setText}
                placeholder="e.g. CONFIDENTIAL, DRAFT, SAMPLE"
              />
              <TokenButtons
                tokens={[...FIELDS, ...(copies ? ["{name}"] : [])].map(
                  (token) => ({ token, label: token }),
                )}
                into="Text"
                onInsert={(token) => setText(`${text}${token}`)}
              />
              <p className="text-muted text-xs">
                {"{page}"} and {"{total}"} become each page&apos;s number and
                the page count, {"{date}"} today&apos;s date (year-month-day)
                and {"{file}"} this file&apos;s name.
              </p>
              {textProblem && <ErrorNote message={textProblem} />}
              <CheckboxField
                label="One copy per name"
                checked={perName}
                onChange={setPerName}
                hint="Makes a separate watermarked PDF for each name in a list, such as Prepared for {name}, and hands them over in one ZIP."
              />
              {perName && (
                <WatermarkRecipientsField
                  value={nameList}
                  inputBytes={pdf.bytes.byteLength}
                  onChange={(value, list) => {
                    setNameList(value);
                    setRecipients(list);
                  }}
                />
              )}
            </>
          ) : image ? (
            <div className="border-line bg-wash rounded-ctl flex items-center gap-2 border px-3 py-2 text-sm">
              <ImageIcon className="text-muted size-4 shrink-0" aria-hidden />
              <span className="text-fg min-w-0 flex-1 truncate">
                {image.name}
              </span>
              <span className="text-muted shrink-0 text-xs">
                {formatBytes(image.bytes.byteLength)}
              </span>
              <button
                type="button"
                onClick={() => setImage(null)}
                aria-label="Remove watermark image"
                className="text-muted hover:text-fg shrink-0 transition"
              >
                <X className="size-4" aria-hidden />
              </button>
            </div>
          ) : (
            <Dropzone
              onFiles={(files) => void onImage(files)}
              accept="image/png,image/jpeg"
              multiple={false}
              compact
              title="Drop a logo or image, or"
              hint="PNG or JPEG · placed locally, never uploaded"
            />
          )}
          {mode === "image" && imageError && <ErrorNote message={imageError} />}
        </div>
      </RunnerSection>

      <RunnerSection title="Preview">
        <WatermarkPreview
          bytes={pdf.bytes}
          pageCount={pdf.pageCount}
          mode={mode}
          text={text}
          fields={copies && names[0] ? { ...fields, name: names[0] } : fields}
          font={font}
          fontSize={fontSize}
          image={mode === "image" ? (image?.bytes ?? null) : null}
          imageScale={imageScale}
          opacity={opacity}
          rotation={rotation}
          colorHex={rgbToHex(inkColor)}
          position={tile ? "tile" : (point ?? position)}
          tiling={tiling}
          onPlace={setPoint}
        />
      </RunnerSection>

      <RunnerSection title="Appearance">
        <div className="grid gap-5 sm:grid-cols-2">
          <RangeField
            label="Opacity"
            value={opacity}
            min={5}
            max={100}
            onChange={setOpacity}
            format={(v) => `${v}%`}
          />
          <RangeField
            label="Rotation"
            value={rotation}
            min={-90}
            max={90}
            onChange={setRotation}
            format={(v) => `${v}°`}
          />
          {mode === "text" ? (
            <RangeField
              label="Max font size"
              value={fontSize}
              min={16}
              max={160}
              onChange={setFontSize}
              format={(v) => `${v} pt`}
            />
          ) : (
            <RangeField
              label="Image size"
              value={imageScale}
              min={5}
              max={100}
              onChange={setImageScale}
              format={(v) => `${v}% of page width`}
            />
          )}
          {mode === "text" && (
            <div className="flex flex-col gap-2">
              <span className="text-muted text-xs font-medium">Font</span>
              <SegmentedControl
                label="Watermark font"
                value={font}
                onChange={setFont}
                options={STAMP_FONT_FAMILIES.map((family) => ({
                  value: family,
                  label: STAMP_FONT_LABELS[family],
                }))}
              />
            </div>
          )}
          {mode === "text" && (
            <div className="flex flex-col gap-2 sm:col-span-2">
              <span className="text-muted text-xs font-medium">Color</span>
              <div className="flex flex-wrap items-center gap-3">
                <SegmentedControl
                  label="Watermark color"
                  value={color}
                  onChange={setColor}
                  options={[
                    { value: "gray", label: "Gray" },
                    { value: "red", label: "Red" },
                    { value: "blue", label: "Blue" },
                    { value: "custom", label: "Custom" },
                  ]}
                />
                {color === "custom" && (
                  <ColorField
                    label="Custom color"
                    value={customHex}
                    onChange={setCustomHex}
                  />
                )}
              </div>
            </div>
          )}
        </div>
      </RunnerSection>

      <RunnerSection title="Placement">
        <div className="flex flex-wrap items-start gap-6">
          <PositionPicker
            label="Watermark position"
            // A spot dragged on the preview is no cell: none is shown as
            // chosen until one is picked again.
            value={(point ? "" : position) as StampPosition}
            onChange={(cell) => {
              setPoint(null);
              setPosition(cell);
            }}
            disabled={tile}
          />
          <div className="flex min-w-52 flex-1 flex-col gap-3">
            {point && !tile && (
              <p className="text-muted text-xs">
                Placed where you put it on the preview. Pick a spot on the grid
                to snap it back.
              </p>
            )}
            <CheckboxField
              label="Tile across the page"
              checked={tile}
              onChange={setTile}
              hint="Repeats the mark in rows; only whole copies are drawn. A smaller size fits more."
            />
            {tile && (
              <>
                <div className="flex flex-col gap-2">
                  <span className="text-muted text-xs font-medium">
                    Tile spacing
                  </span>
                  <SegmentedControl
                    label="Tile spacing"
                    value={tileSpacing}
                    onChange={setTileSpacing}
                    options={WATERMARK_TILE_SPACINGS.map(
                      ({ value, label }) => ({
                        value,
                        label,
                      }),
                    )}
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <span className="text-muted text-xs font-medium">
                    Tile rows
                  </span>
                  <SegmentedControl
                    label="Tile rows"
                    value={tileRows}
                    onChange={setTileRows}
                    options={WATERMARK_TILE_ROWS.map(({ value, label }) => ({
                      value,
                      label,
                    }))}
                  />
                </div>
              </>
            )}
          </div>
        </div>
      </RunnerSection>

      <MoreOptions
        label="Pages and layer"
        open={moreOpen}
        onToggle={setMoreOpen}
      >
        <div className="flex flex-col gap-3">
          <span className="text-muted text-xs font-medium">Pages</span>
          <SegmentedControl
            label="Pages to watermark"
            value={pageMode}
            onChange={setPageMode}
            options={[
              { value: "all", label: "All pages" },
              { value: "some", label: "Selected pages" },
            ]}
          />
          {pageMode === "some" && (
            <TextField
              label={`Pages (1–${pdf.pageCount}), e.g. 1-3, 5`}
              value={pageList}
              onChange={setPageList}
              placeholder="1-3, 5"
            />
          )}
        </div>
        <div className="flex flex-col gap-3">
          <span className="text-muted text-xs font-medium">Layer</span>
          <SegmentedControl
            label="Watermark layer"
            value={layer}
            onChange={setLayer}
            options={[
              { value: "over", label: "Over content" },
              { value: "behind", label: "Behind content" },
            ]}
          />
          {layer === "behind" && (
            <p className="text-muted text-xs">
              Drawn underneath the page, so anything opaque on it — a scanned
              page, a filled background — hides the mark.
            </p>
          )}
        </div>
      </MoreOptions>

      <PrivacyLine>
        The watermark is drawn on your device — your PDF never leaves the
        browser.
      </PrivacyLine>

      {error && <ErrorNote message={error} />}

      <RunBar>
        <div className="flex justify-end">
          <RunReason
            reason={
              !ready
                ? mode === "text" && trimmed.length === 0
                  ? "Type the watermark text first."
                  : mode !== "text" && image === null
                    ? "Choose the watermark image first."
                    : textProblem
                      ? "Fix the watermark text first."
                      : namesProblem
                        ? namesProblem
                        : "Type which pages get the watermark first."
                : null
            }
          >
            {(describedBy) => (
              <RunButton
                onClick={onRun}
                busy={busy}
                describedBy={describedBy}
                disabled={!ready}
                busyLabel="Stamping…"
              >
                <Stamp className="size-4" aria-hidden />
                Add watermark
              </RunButton>
            )}
          </RunReason>
        </div>
      </RunBar>
    </div>
  );
}

export default WatermarkRunner;
