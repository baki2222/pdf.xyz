"use client";

import dynamic from "next/dynamic";
import { RunReason } from "@/components/tools/runner/run-reason";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Download, PanelTop } from "lucide-react";
import {
  addHeaderFooter,
  DEFAULT_HEADER_FOOTER_SIZE,
  HEADER_FOOTER_MARGIN_LABELS,
  HEADER_FOOTER_MARGINS,
  HEADER_FOOTER_SIZES,
  headerFooterOutputName,
  headerFooterPlan,
  NO_PAGE_STAMPED,
  resolveStampDate,
  stampDateCandidates,
  type HeaderFooterMargin,
  type HeaderFooterZone,
} from "@/lib/pdf/header-footer";
import {
  hexToRgb,
  INK,
  rgbToHex,
  STAMP_FONT_FAMILIES,
  STAMP_FONT_LABELS,
  type HAlign,
  type StampFontFamily,
} from "@/lib/pdf/stamp";
import { downloadBytes } from "@/lib/pdf/browser";
import { buttonVariants } from "@/components/ui/button";
import { recallOptions, rememberOptions } from "@/lib/intent/option-memory";
import { formatBytes } from "@/lib/utils";
import {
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
  NumberField,
  PrivacyLine,
  RangeField,
  SegmentedControl,
  TextField,
  TokenButtons,
} from "./stamp-controls";
import type { LoadedPdf } from "./use-single-pdf";
import { lazyPart } from "../lazy-part";

/**
 * The three boxes each band offers, in order. Each box's name is its band and
 * this label ("Header left", "Footer center"); exported so the tool page and
 * option memory are pinned to the boxes the editor draws.
 */
export const ALIGN_OPTIONS: { value: HAlign; label: string }[] = [
  { value: "left", label: "Left" },
  { value: "center", label: "Center" },
  { value: "right", label: "Right" },
];

/** The token buttons — exported so the page's Fields fact is pinned to them. */
export const TOKENS = [
  { token: "{n}", label: "{n}" },
  { token: "{total}", label: "{total}" },
  { token: "{date}", label: "{date}" },
];

/**
 * Two or more PDFs: the batch (audit platform#1, 2026-11-22), its own chunk,
 * fetched only when they arrive — never with a visit to this page.
 */
const HeaderFooterBatch = dynamic(
  lazyPart(() =>
    import("./batch/header-footer-batch").then((m) => m.HeaderFooterBatch),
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
const batch = (props: SinglePdfBatch) => <HeaderFooterBatch {...props} />;

/**
 * The page preview (audit header-footer#6): its own chunk, fetched with the
 * editor, so a visit that never brings a file never downloads it.
 */
const HeaderFooterPreview = dynamic(
  lazyPart(() =>
    import("./header-footer-preview").then((m) => m.HeaderFooterPreview),
  ),
  {
    // Nothing while it loads: PreviewRoom below keeps its room.
    loading: () => null,
  },
);

/**
 * The room the lazy page preview takes, kept from the moment the editor
 * opens, so the preview's arrival moves nothing below it: the square its
 * sheet is fitted into, its caption's room, and the status box under it
 * with its gap (`stamp-preview-frame.tsx`).
 * Copied here, not imported: a module shared by the three editors re-cut
 * their first-load chunks. `e2e/page-stamp-preview.spec.ts` ("the
 * preview's arrival moves nothing below it") holds the copies equal.
 */
function PreviewRoom({
  pages,
  children,
}: {
  pages: number;
  children: ReactNode;
}) {
  return (
    <div className="grid">
      <div
        aria-hidden
        className="flex flex-col items-center gap-2"
        style={{ gridArea: "1 / 1", visibility: "hidden" }}
      >
        <div
          className="w-full"
          style={{ aspectRatio: "1 / 1", maxWidth: 320 }}
        />
        <div
          style={{
            minHeight: (pages > 1 ? 4 * 19.5 + 74 : 4 * 19.5) + 12 + 126,
          }}
        />
      </div>
      <div style={{ gridArea: "1 / 1", minWidth: 0 }}>{children}</div>
    </div>
  );
}

export function HeaderFooterRunner() {
  return (
    <SinglePdfRunner
      hint="One or more PDFs · header & footer applied locally in your browser"
      batch={batch}
      handoffSlug="header-footer"
      toolName="PDF Header & Footer"
    >
      {(pdf, reset) => <HeaderFooterEditor pdf={pdf} onReset={reset} />}
    </SinglePdfRunner>
  );
}

/** The default ink as a colour-input value; any other value is a choice. */
const DEFAULT_INK_HEX = rgbToHex(INK);

/** One band's text per box. */
type BandText = Record<HAlign, string>;

const EMPTY_BAND: BandText = { left: "", center: "", right: "" };

/** The footer a new document starts with, in the box it was last used in. */
const DEFAULT_FOOTER = "Page {n} of {total}";

/** What `band`'s boxes send the engine: only the ones holding text. */
function zoneOf(band: BandText): HeaderFooterZone | undefined {
  const zone: HeaderFooterZone = {};
  for (const { value } of ALIGN_OPTIONS)
    if (band[value].trim()) zone[value] = band[value];
  return Object.keys(zone).length > 0 ? zone : undefined;
}

/**
 * A band's three boxes and its field buttons. The buttons add to the box last
 * typed in or clicked in this band, which `target` holds; the Insert line
 * names it so the reader knows where the field will land.
 */
function BandFields({
  band,
  text,
  onChange,
  placeholders,
}: {
  band: "Header" | "Footer";
  text: BandText;
  onChange: (next: BandText) => void;
  placeholders: Partial<Record<HAlign, string>>;
}) {
  const [target, setTarget] = useState<HAlign>(
    () =>
      ALIGN_OPTIONS.find(({ value }) => text[value].trim())?.value ?? "center",
  );
  const targetLabel = ALIGN_OPTIONS.find((o) => o.value === target)!.label;
  // Each box's wrapper, to read its input's caret: an input keeps its
  // selection after it loses focus to the field button.
  const boxes = useRef<Partial<Record<HAlign, HTMLDivElement | null>>>({});
  // Where the caret goes once the inserted text has rendered: placed in the
  // commit whose input shows that text, then forgotten. Until then it is
  // kept: an effect left over from an earlier render could run first, see
  // the old text, and place the caret in it (the race organize-runner's
  // focus return lost, review of lane w1a, 2026-11-28).
  const caret = useRef<{ box: HAlign; at: number; value: string } | null>(null);
  useLayoutEffect(() => {
    const want = caret.current;
    if (!want) return;
    const input = boxes.current[want.box]?.querySelector("input");
    if (!input || input.value !== want.value) return;
    caret.current = null;
    input.focus();
    input.setSelectionRange(want.at, want.at);
  });
  // A field goes in at the caret of the box it fills, over any selection,
  // and the caret lands after it (audit header-footer#7: it was appended to
  // the end of the box, wherever the caret was).
  const insert = (token: string) => {
    const current = text[target];
    const input = boxes.current[target]?.querySelector("input");
    const start = input?.selectionStart ?? current.length;
    const end = input?.selectionEnd ?? start;
    const value = current.slice(0, start) + token + current.slice(end);
    onChange({ ...text, [target]: value });
    caret.current = { box: target, at: start + token.length, value };
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-3">
        {ALIGN_OPTIONS.map(({ value, label }) => (
          <div
            key={value}
            ref={(el) => {
              boxes.current[value] = el;
            }}
            onFocus={() => setTarget(value)}
          >
            <TextField
              label={`${band} ${label.toLowerCase()}`}
              value={text[value]}
              onChange={(next) => onChange({ ...text, [value]: next })}
              placeholder={placeholders[value]}
            />
          </div>
        ))}
      </div>
      <TokenButtons
        tokens={TOKENS}
        into={`${band} ${targetLabel.toLowerCase()}`}
        onInsert={insert}
      />
    </div>
  );
}

export function HeaderFooterEditor({
  pdf,
  onReset,
}: {
  pdf: LoadedPdf;
  onReset: () => void;
}) {
  // The box the footer's single line was in last time, never the words
  // (option memory): the default footer starts there.
  const [kept] = useState(() => recallOptions("header-footer"));
  const [header, setHeader] = useState<BandText>(EMPTY_BAND);
  const [footer, setFooter] = useState<BandText>(() => ({
    ...EMPTY_BAND,
    [kept.footerAlign ?? "center"]: DEFAULT_FOOTER,
  }));
  // Every template the user wrote, for the {date} resolver and the gate.
  const templates = useMemo(
    () => [
      ...ALIGN_OPTIONS.map(({ value }) => header[value]),
      ...ALIGN_OPTIONS.map(({ value }) => footer[value]),
    ],
    [header, footer],
  );
  // Which pages get the bands. Like Page Numbers' Start on page and First
  // number, these belong to ONE document and are never remembered (audit #28).
  const [pagesOpen, setPagesOpen] = useState(false);
  const [startPage, setStartPage] = useState(1);
  const [startAt, setStartAt] = useState(1);
  const [skipCover, setSkipCover] = useState(false);
  const [skipLast, setSkipLast] = useState(0);
  // How the lines look. Untouched, a run draws exactly what it always did:
  // Helvetica, 10 pt, slate ink, 32 pt from the edge.
  const [styleOpen, setStyleOpen] = useState(false);
  const [fontSize, setFontSize] = useState(DEFAULT_HEADER_FOOTER_SIZE);
  const [margin, setMargin] = useState<HeaderFooterMargin>("medium");
  const [font, setFont] = useState<StampFontFamily>("helvetica");
  const [inkHex, setInkHex] = useState(DEFAULT_INK_HEX);
  const { busy, error, result, run, reset } = useAsyncRun<Uint8Array>();

  // The engine's own arithmetic, so the preview, the summary and the Run gate
  // cannot disagree with what is drawn.
  const plan = useMemo(
    () =>
      headerFooterPlan(pdf.pageCount, {
        startPage,
        startAt,
        skipCover,
        skipLast,
      }),
    [pdf.pageCount, startPage, startAt, skipCover, skipLast],
  );
  const stampedCount = plan.stamps.length;

  // `{date}` in the reader's own locale format when a face we ship can draw it
  // beside what they typed, else the same day in Latin digits, else ISO. The
  // preview shows the value Run will stamp — it used to show an Arabic-Indic
  // date that Run then refused (see resolveStampDate).
  const [date, setDate] = useState(() => stampDateCandidates()[0] ?? "");
  useEffect(() => {
    let live = true;
    resolveStampDate(templates)
      .then((resolved) => {
        if (live) setDate(resolved);
      })
      .catch(() => {
        // Coverage tables failed to load: keep the current value; Run resolves
        // again and reports any real failure through the engine's own error.
      });
    return () => {
      live = false;
    };
  }, [templates]);

  const hasContent = templates.some((t) => t.trim().length > 0);

  const onRun = () => {
    // A footer in exactly one box is remembered by that box; otherwise the
    // last choice stands.
    const footerBoxes = ALIGN_OPTIONS.filter(({ value }) =>
      footer[value].trim(),
    );
    if (footerBoxes.length === 1)
      rememberOptions("header-footer", { footerAlign: footerBoxes[0]!.value });
    return run(async () =>
      addHeaderFooter(pdf.bytes, {
        header: zoneOf(header),
        footer: zoneOf(footer),
        startPage,
        startAt,
        skipCover,
        skipLast,
        fontSize,
        margin: HEADER_FOOTER_MARGINS[margin],
        font,
        // The default ink is passed as nothing at all, so an untouched run
        // draws exactly the colour it always did.
        ...(inkHex !== DEFAULT_INK_HEX && hexToRgb(inkHex)
          ? { color: hexToRgb(inkHex)! }
          : {}),
        date: await resolveStampDate(templates),
      }),
    );
  };

  if (result) {
    return (
      <ResultPanel
        title="Header & footer added"
        summary={`${
          stampedCount === pdf.pageCount
            ? `Applied to all ${pdf.pageCount} page${pdf.pageCount === 1 ? "" : "s"}`
            : `Applied to ${stampedCount} of ${pdf.pageCount} pages`
        } · ${formatBytes(result.byteLength)}`}
        onReset={onReset}
        output={outputFile(result, headerFooterOutputName(pdf.file.name))}
        onAdjust={reset}
        expectedPages={pdf.pageCount}
      >
        <button
          type="button"
          onClick={() =>
            downloadBytes(result, headerFooterOutputName(pdf.file.name))
          }
          className={buttonVariants({ variant: "primary", size: "lg" })}
        >
          <Download className="size-4" aria-hidden />
          Download PDF
        </button>
      </ResultPanel>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <FileHeader pdf={pdf} />

      <RunnerSection title="Header">
        <BandFields
          band="Header"
          text={header}
          onChange={setHeader}
          placeholders={{ left: "e.g. Acme Ltd", right: "e.g. {date}" }}
        />
      </RunnerSection>

      <RunnerSection title="Footer">
        <BandFields
          band="Footer"
          text={footer}
          onChange={setFooter}
          placeholders={{
            left: "e.g. Confidential",
            right: "e.g. {n} / {total}",
          }}
        />
      </RunnerSection>

      <RunnerSection title="Preview">
        <PreviewRoom pages={pdf.pageCount}>
          <HeaderFooterPreview
            bytes={pdf.bytes}
            pageCount={pdf.pageCount}
            firstPage={(plan.stamps[0]?.index ?? 0) + 1}
            colorHex={inkHex}
            options={{
              header: zoneOf(header),
              footer: zoneOf(footer),
              startPage,
              startAt,
              skipCover,
              skipLast,
              fontSize,
              margin: HEADER_FOOTER_MARGINS[margin],
              font,
              date,
            }}
          />
        </PreviewRoom>
      </RunnerSection>

      <MoreOptions label="Pages" open={pagesOpen} onToggle={setPagesOpen}>
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3">
            <NumberField
              label="Start on page"
              value={startPage}
              min={1}
              max={Math.max(1, pdf.pageCount)}
              onChange={setStartPage}
            />
            <NumberField
              label="First number"
              value={startAt}
              min={0}
              max={99999}
              onChange={setStartAt}
            />
          </div>
          <CheckboxField
            label="Leave the cover page blank"
            checked={skipCover}
            onChange={setSkipCover}
            hint="Page 1 gets no header or footer but still counts as First number, so page 2 shows the number after it. It has no effect when Start on page is later than 1."
          />
          <div className="max-w-52">
            <NumberField
              label="Skip last pages"
              value={skipLast}
              min={0}
              max={Math.max(0, pdf.pageCount - 1)}
              onChange={setSkipLast}
            />
          </div>
        </div>
      </MoreOptions>

      <MoreOptions
        label="Size, margin, font and color"
        open={styleOpen}
        onToggle={setStyleOpen}
      >
        <RangeField
          label="Font size"
          value={fontSize}
          min={HEADER_FOOTER_SIZES.min}
          max={HEADER_FOOTER_SIZES.max}
          onChange={setFontSize}
          format={(v) => `${v} pt`}
        />
        <div className="flex flex-col gap-2">
          <span className="text-muted text-xs font-medium">Margin</span>
          <SegmentedControl
            label="Margin from the page edge"
            value={margin}
            onChange={setMargin}
            options={(
              Object.keys(HEADER_FOOTER_MARGINS) as HeaderFooterMargin[]
            ).map((key) => ({
              value: key,
              label: HEADER_FOOTER_MARGIN_LABELS[key],
            }))}
          />
        </div>
        <div className="flex flex-col gap-2">
          <span className="text-muted text-xs font-medium">Font</span>
          <SegmentedControl
            label="Header and footer font"
            value={font}
            onChange={setFont}
            options={STAMP_FONT_FAMILIES.map((family) => ({
              value: family,
              label: STAMP_FONT_LABELS[family],
            }))}
          />
        </div>
        <ColorField label="Color" value={inkHex} onChange={setInkHex} />
      </MoreOptions>

      <PrivacyLine>
        Headers and footers are drawn on your device — nothing is uploaded.
      </PrivacyLine>

      {error && <ErrorNote message={error} />}

      <RunBar>
        <div className="flex justify-end">
          <RunReason
            reason={
              !hasContent
                ? "Type a header or a footer first."
                : stampedCount === 0
                  ? NO_PAGE_STAMPED
                  : null
            }
          >
            {(describedBy) => (
              <RunButton
                onClick={onRun}
                busy={busy}
                describedBy={describedBy}
                disabled={!hasContent || stampedCount === 0}
                busyLabel="Applying…"
              >
                <PanelTop className="size-4" aria-hidden />
                Add header &amp; footer
              </RunButton>
            )}
          </RunReason>
        </div>
      </RunBar>
    </div>
  );
}

export default HeaderFooterRunner;
