"use client";

import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  Fragment,
  type ReactNode,
} from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type {
  CompareSummary,
  CompareVerdict,
  ComparablePdfText,
  DiffLine,
  PdfCompareResult,
} from "@/lib/pdf/compare-pdf";
import type { Op } from "@/lib/pdf/compare/diff";
import {
  linesFromTheRight,
  type LineSides,
} from "@/lib/pdf/compare/line-direction";
import { diffWithFurnitureSteps } from "@/lib/pdf/compare/furniture";
import { drain, PAUSE, type Steps } from "@/lib/pdf/compare/steps";
import { buildHunks, hunkHeader, type Hunk } from "@/lib/pdf/compare/hunks";
import {
  comparableLinesSteps,
  foldCase,
  type CompareOptions,
} from "@/lib/pdf/compare/lines";
import {
  markWordsSteps,
  pairChangedLinesSteps,
  type WordToken,
} from "@/lib/pdf/compare/words";
import type { ExtractedTextPage } from "@/lib/pdf/text";
import type { ViewerPdf } from "@/lib/pdf/viewer";
import { cn } from "@/lib/utils";
import { ErrorNote, Spinner, errorMessage } from "../runner-kit";
import { scrollWithin } from "../viewer/scroll-within";
import { acquireComparePdf, releaseComparePdf } from "./compare-docs";
import {
  buildReport,
  fallbackSentence,
  ignoringSummary,
  noDifferencesSentence,
  setAsideSentence,
  spokenLine,
} from "./report";

/** The runner's summary line names what an option set aside (`report.ts`). */
export { ignoringSummary };

/**
 * Compare PDF's result: the comparison itself and the view of its changes.
 * The runner's ONE lazy chunk (`import("./compare/compare-result")`), fetched
 * beside the two text extractions, or as the second file lands — so the
 * compare page's first load carries no diff engine, and every other page's
 * webpack runtime one chunk-map entry. `lazy-chunks.test.ts` holds it off
 * every page's first load by {@link COMPARE_RESULT_CHUNK}, which only the view
 * renders, so the marker survives minification only where it is drawn.
 */
export const COMPARE_RESULT_CHUNK = "pdfxyz:lazy:compare-result";

/**
 * Rows drawn at first, and drawn more by each press: Show more changes adds
 * hunks until about this many rows, Show more of this change this many rows
 * of one hunk, and a hunk Next moves to is drawn with its first this many.
 * A budget of ROWS, not hunks: changes four or fewer lines apart merge into
 * one hunk, so a hunk has no size of its own. Until 2026-11-14 the budget
 * was 200 hunks, and 10,000 small edits made one hunk of 30,000 rows, every
 * one drawn (about a second of main thread on a desktop; compare-result
 * .test.tsx, "draws a bounded number of rows"). LOWERED from 1,500 the same
 * day (second review): 1,500 rows of word marks took 150-176 ms to draw,
 * past main's whole view on the same files.
 */
export const ROWS_SHOWN = 400;

/** Compare PDF's page view: its own lazy chunk, fetched only when asked for. */
type CompareViewerModule = typeof import("./compare-viewer");

let viewerChunk: Promise<CompareViewerModule> | null = null;

/**
 * Fetch the page view's chunk once, whoever asks first: a pointer or focus
 * reaching Show changes on the pages, or its press. A failed fetch is
 * forgotten, so the next press tries again and shows that one's error.
 */
export function loadCompareViewer(): Promise<CompareViewerModule> {
  viewerChunk ??= import("./compare-viewer").catch((err: unknown) => {
    viewerChunk = null;
    throw err;
  });
  return viewerChunk;
}

/**
 * Where the page view finds its chunk: an object, so a test can hold the
 * fetch and see that both documents' opens start beside it, not after it
 * (no `vi.mock`). Nothing else writes it.
 */
export const compareViewerChunk = { load: loadCompareViewer };

/** Compare PDF's Overlay: its own lazy chunk, fetched only when asked for. */
type CompareOverlayModule = typeof import("./compare-overlay");

let overlayChunk: Promise<CompareOverlayModule> | null = null;

/**
 * Fetch the Overlay's chunk once, whoever asks first: a pointer or focus
 * reaching Overlay pages or Compare pages visually, or its press. A failed
 * fetch is forgotten, so the next press tries again and shows that one's
 * error.
 */
export function loadCompareOverlay(): Promise<CompareOverlayModule> {
  overlayChunk ??= import("./compare-overlay").catch((err: unknown) => {
    overlayChunk = null;
    throw err;
  });
  return overlayChunk;
}

/** Where the Overlay finds its chunk: an object, so a test can hold the fetch. */
export const compareOverlayChunk = { load: loadCompareOverlay };

/** Compare PDF's HTML redline (S4): its own lazy chunk, fetched only when asked for. */
type CompareRedlineModule = typeof import("./redline-html");

let redlineChunk: Promise<CompareRedlineModule> | null = null;

/**
 * Fetch the redline's chunk once, whoever asks first: a pointer or focus
 * reaching Download redline (HTML), or its press. The runner reaches it only
 * through the comparison's module (`done.mod`), so it has no import edge of
 * its own. A failed fetch is forgotten, so the next press tries again.
 */
export function loadCompareRedline(): Promise<CompareRedlineModule> {
  redlineChunk ??= import("./redline-html").catch((err: unknown) => {
    redlineChunk = null;
    throw err;
  });
  return redlineChunk;
}

/** What the page view needs from the run: each file's bytes and pages. */
interface CompareFile {
  bytes: Uint8Array;
  extracted: {
    pages: readonly Pick<ExtractedTextPage, "text" | "pageNumber">[];
  };
}
export interface ComparePages {
  left: CompareFile;
  right: CompareFile;
}

function verdictOf(
  leftHasText: boolean,
  rightHasText: boolean,
  sameText: boolean,
): CompareVerdict {
  if (!leftHasText && !rightHasText) return "no-text";
  if (!leftHasText) return "left-no-text";
  if (!rightHasText) return "right-no-text";
  return sameText ? "identical" : "different";
}

function summarize(ops: readonly Op[]): CompareSummary {
  let addedLines = 0;
  let removedLines = 0;
  let unchangedLines = 0;
  for (const op of ops) {
    if (op.k === "added") addedLines += 1;
    else if (op.k === "removed") removedLines += 1;
    else unchangedLines += 1;
  }
  return {
    addedLines,
    removedLines,
    unchangedLines,
    changedLines: addedLines + removedLines,
  };
}

/**
 * Compare the selectable text of two PDFs. The verdict and the hunks are
 * read from the SAME edit script — identical exactly when it lists no
 * change — so "identical" and "no changes listed" cannot disagree under any
 * option (`engine.test.ts` enumerates them). With no option set, that is the
 * old verdict (the two normalised texts joined and compared), because a line
 * never holds "\n".
 */
export function compareExtractedPdfText(
  left: ComparablePdfText,
  right: ComparablePdfText,
  options: CompareOptions = {},
): PdfCompareResult {
  return drain(compareSteps(left, right, options));
}

/** The longest stretch {@link compareInSteps} runs before it lets the page in. */
export const STEP_SLICE_MS = 12;

/**
 * {@link compareExtractedPdfText} for the page: the same steps, with a
 * pause whenever a slice of {@link STEP_SLICE_MS} is used up, so the
 * browser paints and takes input between them. Each diff is still one
 * piece (main's comparison was one task holding the same diff); the word
 * marks, the pairing and the report around it are no longer added to it.
 */
export async function compareInSteps(
  left: ComparablePdfText,
  right: ComparablePdfText,
  options: CompareOptions = {},
): Promise<PdfCompareResult> {
  const steps = compareSteps(left, right, options);
  let start = performance.now();
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
    if (next.value === PAUSE || performance.now() - start >= STEP_SLICE_MS) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      start = performance.now();
    }
  }
}

export function* compareSteps(
  left: ComparablePdfText,
  right: ComparablePdfText,
  options: CompareOptions,
): Steps<PdfCompareResult> {
  const leftHasText = left.extracted.hasText;
  const rightHasText = right.extracted.hasText;
  // BOTH, not either: diffing a scan against the file it was printed from
  // reports every line of the other file as changed.
  const hasComparableText = leftHasText && rightHasText;
  const allA = yield* comparableLinesSteps(left.extracted, options);
  const allB = yield* comparableLinesSteps(right.extracted, options);
  for (const [side, doc] of [
    [left, allA],
    [right, allB],
  ] as const) {
    // `hasText` and the pages come from one extraction; text with no lines
    // means a caller built them separately, and every verdict would lie.
    if (side.extracted.hasText && doc.lines.length === 0)
      throw new Error(
        `${side.name}: its text and its pages disagree; compare cannot read it.`,
      );
  }

  // The furniture a comparison sets aside is decided against both files
  // (furniture.ts), so the lines below are what was KEPT, renumbered.
  yield PAUSE;
  const furniture = hasComparableText
    ? yield* diffWithFurnitureSteps(
        allA.lines,
        allB.lines,
        Boolean(options.ignoreFurniture),
      )
    : null;
  yield;
  const ops = furniture?.ops ?? [];
  const a = {
    lines: furniture
      ? furniture.keptLeft.map((i) => allA.lines[i]!)
      : allA.lines,
    pagesWithoutText: allA.pagesWithoutText,
  };
  const b = {
    lines: furniture
      ? furniture.keptRight.map((j) => allB.lines[j]!)
      : allB.lines,
    pagesWithoutText: allB.pagesWithoutText,
  };
  const dropped = furniture?.dropped ?? { left: 0, right: 0 };
  // Identical exactly when the script lists no change. With no option set
  // that is the old verdict (the two normalised texts joined and compared):
  // an LCS with no change is the same sequence on both sides.
  const verdict = verdictOf(
    leftHasText,
    rightHasText,
    ops.every((op) => op.k === "same"),
  );

  const diff: DiffLine[] = ops.map((op) =>
    op.k === "same"
      ? { kind: "same", text: a.lines[op.a]!.text, left: op.a, right: op.b }
      : op.k === "removed"
        ? { kind: "removed", text: a.lines[op.a]!.text, left: op.a }
        : { kind: "added", text: b.lines[op.b]!.text, right: op.b },
  );
  const leftTexts = a.lines.map((l) => l.text);
  const rightTexts = b.lines.map((l) => l.text);
  const tokenKey = options.ignoreCase ? foldCase : undefined;
  const pairs = yield* pairChangedLinesSteps(
    ops,
    leftTexts,
    rightTexts,
    tokenKey,
  );
  const words = yield* markWordsSteps(pairs, leftTexts, rightTexts, tokenKey);
  yield;
  const hunks = buildHunks(
    ops,
    (i) => a.lines[i]!.page,
    (j) => b.lines[j]!.page,
    words.pairs,
  );

  const base = {
    leftName: left.name,
    rightName: right.name,
    leftPageCount: left.extracted.pageCount,
    rightPageCount: right.extracted.pageCount,
    pageDelta: right.extracted.pageCount - left.extracted.pageCount,
    leftSize: left.size,
    rightSize: right.size,
    sizeDelta: right.size - left.size,
    leftHasText,
    rightHasText,
    hasComparableText,
    identicalText: verdict === "identical",
    verdict,
    summary: summarize(ops),
    diff,
    hunks,
    lines: { left: a.lines, right: b.lines },
    options: { ...options },
    dropped,
    pagesWithoutText: {
      left: a.pagesWithoutText,
      right: b.pagesWithoutText,
    },
    wordFallbacks: words.fallbacks,
  };
  yield;
  return { ...base, report: buildReport(base) };
}

/* ------------------------------------------------------------------ *
 *  The view
 * ------------------------------------------------------------------ */

/**
 * Rows per memoised block. Show more, Next and the live line re-render only
 * the blocks whose rows change: until 2026-11-14 every press re-rendered
 * every row drawn so far, and each one got slower as rows were added — 922
 * ms for one Show more at 27,000 rows (second review of audit
 * compare-pdf#4; compare-result.test.tsx, "a press draws only new rows").
 */
export const BLOCK_ROWS = 100;

interface HunkMarks {
  /** A paired line's tokens, or null when a bound skipped the pair. */
  byLeft: Map<number, WordToken[] | null>;
  byRight: Map<number, WordToken[] | null>;
}

/** Each hunk's word marks by line, built once per hunk, when it is drawn. */
const marksCache = new WeakMap<Hunk, HunkMarks>();
function marksOf(hunk: Hunk): HunkMarks {
  let marks = marksCache.get(hunk);
  if (!marks) {
    marks = {
      byLeft: new Map(hunk.pairs.map((p) => [p.left, p.tokens])),
      byRight: new Map(hunk.pairs.map((p) => [p.right, p.tokens])),
    };
    marksCache.set(hunk, marks);
  }
  return marks;
}

/**
 * One side of a changed line. Word-marked: only the differing runs are in
 * <del>/<ins>. Unpaired (no version of it on the other side): the whole
 * line is the change, in one mark. Paired but skipped by a word-mark bound:
 * no mark at all, because marking the whole line would mark its unchanged
 * words too; the row's − or + and its "Removed:"/"Added:" still say it
 * changed, and the view and the report count such lines.
 *
 * Nothing else is in the line: what a screen reader is told of the marks is
 * beside it ({@link SAID_CSS}).
 */
function sideText(
  tokens: readonly WordToken[] | null | undefined,
  side: "removed" | "added",
  text: string,
): ReactNode {
  const Mark = side === "removed" ? "del" : "ins";
  if (tokens === null) return text;
  if (tokens === undefined) return <Mark className="decoration-2">{text}</Mark>;
  return tokens.map((t, i) =>
    t.k === "same" ? (
      <Fragment key={i}>
        {side === "added" ? (t.right ?? t.text) : t.text}
      </Fragment>
    ) : t.k === side ? (
      <Mark key={i} className="decoration-2">
        {t.text}
      </Mark>
    ) : null,
  );
}

/**
 * What is said and not seen is the content of a hidden element's `::before`:
 * a screen reader reads it, and a copy of the line, or the browser's Find,
 * has the words of the line alone. Here, not in the site's stylesheet.
 *
 * Laid out from left to right letter by letter, whatever it says: a browser
 * gives such words to a screen reader in the order they are laid out, not in
 * the order of the attribute, and Arabic came with its parts turned round.
 */
const SAID_CSS =
  "[data-said]::before{content:attr(data-said);white-space:pre;direction:ltr;unicode-bidi:bidi-override}";
/**
 * The line through a removed number is as high as its minus and hid it, so
 * "-500" to "500" read as "500" to "500". The line lets the letters through.
 */
const STRIKE_CSS =
  "[data-kind] del{text-decoration-color:color-mix(in srgb,currentColor 50%,transparent)}";
/** In a table whose first column is the right one. */
const FROM_THE_RIGHT = { paddingRight: 0, paddingLeft: "0.5rem" };

/** Rows `from` to `to` of a hunk. Memoised: its props are a range. */
const RowBlock = memo(function RowBlock({
  hunk,
  n,
  from,
  to,
  leftText,
  rightText,
  sides,
}: {
  hunk: Hunk;
  n: number;
  from: number;
  to: number;
  leftText: Map<number, string>;
  rightText: Map<number, string>;
  sides: LineSides;
}) {
  // Each line in its own direction; most have their table's, and say nothing.
  const dirOf = (text: string) => {
    const right = sides.starts(text);
    return right === sides.mostly ? undefined : right ? "rtl" : "ltr";
  };
  const pad = sides.mostly ? FROM_THE_RIGHT : undefined;
  const { byLeft, byRight } = marksOf(hunk);
  const rows: ReactNode[] = [];
  for (let i = from; i < to; i += 1) {
    const op = hunk.ops[i]!;
    // The first row of a block can take focus when Show more reveals it.
    const mark = i === from ? `${n}:${i}` : undefined;
    if (op.k === "same") {
      const same = leftText.get(op.a) ?? "";
      rows.push(
        <tr key={i} data-row={mark} className="text-muted">
          <td aria-hidden className="w-6 px-2 select-none" />
          <td
            dir={dirOf(same)}
            style={pad}
            className="py-0.5 pr-2 wrap-anywhere whitespace-pre-wrap"
          >
            {same}
          </td>
        </tr>,
      );
      continue;
    }
    const removed = op.k === "removed";
    const text = removed ? leftText.get(op.a)! : rightText.get(op.b)!;
    const tokens = removed ? byLeft.get(op.a) : byRight.get(op.b);
    const side = removed ? "removed" : "added";
    const line = sideText(tokens, side, text);
    rows.push(
      <tr
        key={i}
        data-row={mark}
        data-kind={op.k}
        className={cn("text-fg", removed ? "bg-err/10" : "bg-ok/10")}
      >
        <td
          aria-hidden
          className={cn(
            "w-6 px-2 font-semibold select-none",
            removed ? "text-err" : "text-ok",
          )}
        >
          {removed ? "−" : "+"}
        </td>
        <td
          dir={dirOf(text)}
          style={pad}
          className="py-0.5 pr-2 wrap-anywhere whitespace-pre-wrap"
        >
          <span
            className="sr-only"
            data-said={`${removed ? "Removed: " : "Added: "}${tokens ? spokenLine(tokens, side) : ""}`}
          />
          {tokens ? <span aria-hidden>{line}</span> : line}
        </td>
      </tr>,
    );
  }
  // Each block is its own fixed-layout table, laid out only when it nears
  // the screen: one table of every row re-laid itself out on each Show
  // more, which grew with the rows drawn (295 ms at 15,200 rows, past
  // main's whole view of the same files). Inline styles: no new CSS.
  return (
    <div
      style={{
        contentVisibility: "auto",
        containIntrinsicSize: `auto ${(to - from) * 24}px`,
      }}
    >
      <table
        dir={sides.mostly ? "rtl" : undefined}
        className="w-full font-mono text-xs leading-5"
        style={{ tableLayout: "fixed", borderCollapse: "collapse" }}
      >
        {/* Cells inherit the row group's vertical-align (UA sheet). */}
        <tbody style={{ verticalAlign: "top" }}>{rows}</tbody>
      </table>
    </div>
  );
});

/** One hunk: its heading, its drawn rows, and its own Show more. */
const HunkSection = memo(function HunkSection({
  hunk,
  n,
  rows,
  isCurrent,
  idBase,
  onHeading,
  onMore,
  leftText,
  rightText,
  sides,
}: {
  hunk: Hunk;
  n: number;
  /** How many of the hunk's rows to draw. */
  rows: number;
  isCurrent: boolean;
  idBase: string;
  onHeading: (n: number, el: HTMLHeadingElement | null) => void;
  onMore: (n: number) => void;
  leftText: Map<number, string>;
  rightText: Map<number, string>;
  sides: LineSides;
}) {
  const blocks: ReactNode[] = [];
  for (let from = 0; from < rows; from += BLOCK_ROWS)
    blocks.push(
      <RowBlock
        key={from}
        hunk={hunk}
        n={n}
        from={from}
        to={Math.min(rows, from + BLOCK_ROWS)}
        leftText={leftText}
        rightText={rightText}
        sides={sides}
      />,
    );
  const rest = hunk.ops.length - rows;
  return (
    <section aria-labelledby={`${idBase}-h${n}`}>
      <h3
        id={`${idBase}-h${n}`}
        ref={(el) => onHeading(n, el)}
        tabIndex={-1}
        className={cn(
          "mb-1 text-sm font-semibold",
          isCurrent ? "text-accent" : "text-fg",
        )}
      >
        {hunkHeader(hunk, "→")}
      </h3>
      {blocks}
      {rest > 0 && (
        <button
          type="button"
          onClick={() => onMore(n)}
          className="border-line text-fg hover:bg-wash rounded-ctl mt-1 min-h-11 border px-4 text-sm sm:min-h-9"
        >
          {`Show more of this change (${rest.toLocaleString("en-US")} more lines)`}
        </button>
      )}
    </section>
  );
});

/**
 * What the view draws: the first `hunks` hunks, each with `rows[n]` of its
 * rows (default {@link ROWS_SHOWN}). The first draw, each Show more changes
 * and each Show more of this change add about {@link ROWS_SHOWN} rows, and
 * Next adds at most one hunk's first {@link ROWS_SHOWN}, so no press draws
 * more than that at once. Until 2026-11-14 the budget was one run of rows
 * across hunks, and Next to the change after a 30,000-line hunk drew all of
 * it in one go.
 */
interface Drawn {
  hunks: number;
  rows: Record<number, number>;
}

function rowsOf(drawn: Drawn, hunks: readonly Hunk[], n: number): number {
  return Math.min(hunks[n]!.ops.length, drawn.rows[n] ?? 0);
}

/** `drawn` with more hunks, each at its default rows, until `budget` rows. */
function withMoreHunks(
  drawn: Drawn,
  hunks: readonly Hunk[],
  budget: number,
  atLeast = 0,
): Drawn {
  const rows = { ...drawn.rows };
  let n = drawn.hunks;
  let added = 0;
  while (n < hunks.length && (added < budget || n < atLeast)) {
    rows[n] = budget;
    added += Math.min(hunks[n]!.ops.length, budget);
    n += 1;
  }
  return { hunks: n, rows };
}

/**
 * The changes, one section per hunk, with Previous/Next change, a live
 * "Change 3 of 12" line and the two ignore options. Keys inside the region,
 * never in a field: n or j for the next change, Shift+n or k for the one
 * before.
 */
export function CompareChanges({
  result,
  options,
  onOptions,
  rowsShown = ROWS_SHOWN,
  pages,
}: {
  result: PdfCompareResult;
  options: CompareOptions;
  onOptions: (options: CompareOptions) => void;
  /** The row budget; a test sets it to make a few hunks overflow it. */
  rowsShown?: number;
  /** Both files, for the page view; without them only the list is offered. */
  pages?: ComparePages;
}) {
  const hunks = result.hunks;
  const fresh = () => withMoreHunks({ hunks: 0, rows: {} }, hunks, rowsShown);
  const [currentState, setCurrent] = useState(0);
  const [drawnState, setDrawn] = useState<Drawn>(fresh);
  const headings = useRef<(HTMLHeadingElement | null)[]>([]);
  const scroller = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  /** What to focus after the next render: a heading, a row, or nothing. */
  const focusNext = useRef<
    | { heading: number }
    | { row: string }
    | { list: true }
    | { pages: true; keepFocus?: true }
    | null
  >(null);
  const id = useId();
  /** The list, or both PDFs' pages with the changes marked on them. */
  const [view, setView] = useState<"list" | "pages" | "overlay">("list");
  /** The page pair the Overlay opens at (0-based). */
  const [overlayAt, setOverlayAt] = useState(0);
  /** Bumped by each move while the pages are shown: both files go to it. */
  const [navToken, setNavToken] = useState(1);
  const pagesSlot = useRef<HTMLDivElement>(null);
  const showPages = view === "pages" && pages !== undefined && hunks.length > 0;
  // The Overlay needs no change in the text: it is offered in every verdict.
  const showOverlay = view === "overlay" && pages !== undefined;

  // A new result (an option toggled) starts from its first change. The
  // reset is a state update during render, and the rest of THIS render runs
  // before it lands: until 2026-11-14 it read the old index, past the end of
  // a result with fewer changes, and the view crashed into the error
  // boundary (compare-result.test.tsx, "survives a re-compare with fewer
  // changes"). So this render reads the reset values directly.
  const [forResult, setForResult] = useState(result);
  const resetting = forResult !== result;
  let drawn = drawnState;
  if (resetting) {
    drawn = fresh();
    setForResult(result);
    setCurrent(0);
    setDrawn(drawn);
    // The page view, if open, goes to the new first change too.
    setNavToken((t) => t + 1);
  }
  const current = resetting ? 0 : currentState;

  const onHeading = useCallback((n: number, el: HTMLHeadingElement | null) => {
    headings.current[n] = el;
  }, []);
  const onMore = useCallback(
    (n: number) => {
      setDrawn((d) => {
        const before = rowsOf(d, hunks, n);
        // The button goes once the hunk is whole: focus the first row it
        // revealed, not <body> (second review of audit compare-pdf#4).
        if (before + rowsShown >= hunks[n]!.ops.length)
          focusNext.current = { row: `${n}:${before}` };
        return { ...d, rows: { ...d.rows, [n]: before + rowsShown } };
      });
    },
    [hunks, rowsShown],
  );

  useEffect(() => {
    const want = focusNext.current;
    if (!want) return;
    focusNext.current = null;
    const box = scroller.current;
    if ("row" in want) {
      const row = box?.querySelector<HTMLElement>(`[data-row="${want.row}"]`);
      if (row) {
        row.tabIndex = -1;
        row.focus({ preventScroll: true });
      }
      return;
    }
    if ("list" in want) {
      box?.focus({ preventScroll: true });
      return;
    }
    if ("pages" in want) {
      const slot = pagesSlot.current;
      // A move keeps focus where it was. If that is in the bar, it stays in
      // the window too: on a phone the bar scrolls with the page, and
      // revealing the pages alone put the focused Next 245 px above the
      // screen (review of #406).
      const active = document.activeElement;
      const keep =
        want.keepFocus &&
        active instanceof HTMLElement &&
        bar.current?.contains(active)
          ? active
          : null;
      if (slot) revealInWindow(slot, bar.current, keep);
      return;
    }
    const heading = headings.current[want.heading];
    if (!heading) return;
    // The heading goes to the TOP of the list, so the change's rows are
    // below it in view: "nearest" left it on the list's bottom edge with
    // every row hidden (second review of audit compare-pdf#4).
    if (box) scrollWithin(box, heading, "start");
    heading.focus({ preventScroll: true });
    revealInWindow(heading, bar.current);
    // `view` and `navToken`: Show the list hands focus back to the list, and
    // a move in the page view brings the pages into the window. Until
    // 2026-11-15 the `{ list: true }` target was declared and never set, and
    // a view switch alone would not have run this effect.
  }, [current, drawn, view, navToken]);

  const go = (to: number) => {
    if (hunks.length === 0) return;
    const next = Math.min(hunks.length - 1, Math.max(0, to));
    // At either end there is nowhere to go. Leaving focus pending here
    // moved focus to a heading on the NEXT change of `current` — the reset a
    // ticked box causes — taking it off the box (WCAG 3.2.2).
    if (next === current) return;
    if (next >= drawn.hunks)
      setDrawn(withMoreHunks(drawn, hunks, rowsShown, next + 1));
    if (showPages) {
      // The pages move instead of the list: no hidden heading takes focus,
      // and on a phone (the bar is not pinned) the pages come into view as
      // far as keeps the focused control in view too.
      focusNext.current = { pages: true, keepFocus: true };
      setNavToken((t) => t + 1);
    } else {
      focusNext.current = { heading: next };
    }
    setCurrent(next);
  };

  const showList = () => {
    focusNext.current = { list: true };
    setView("list");
  };
  const warmPages = () => {
    void compareViewerChunk.load().catch(() => {});
  };
  const warmOverlay = () => {
    void compareOverlayChunk.load().catch(() => {});
  };
  const showOverlayAt = (at: number) => {
    setOverlayAt(at);
    setView("overlay");
  };
  const partly = pages ? partlyScanned(result, pages) : null;

  const showMoreChanges = () => {
    const next = withMoreHunks(drawn, hunks, rowsShown);
    // The button goes with the last hunk: focus the first one it drew.
    if (next.hunks >= hunks.length)
      focusNext.current = { heading: drawn.hunks };
    setDrawn(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The Overlay has keys of its own (its differences), inside this region.
    if (view === "overlay") return;
    const target = e.target as HTMLElement;
    if (
      target.tagName === "INPUT" ||
      target.tagName === "SELECT" ||
      target.tagName === "TEXTAREA" ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey
    )
      return;
    const key = e.key.toLowerCase();
    if ((key === "n" && !e.shiftKey) || key === "j") {
      e.preventDefault();
      go(current + 1);
    } else if ((key === "n" && e.shiftKey) || key === "k") {
      e.preventDefault();
      go(current - 1);
    }
  };

  const [leftText, rightText] = useMemo(() => {
    const l = new Map<number, string>();
    const r = new Map<number, string>();
    for (const line of result.diff) {
      if (line.left !== undefined) l.set(line.left, line.text);
      if (line.right !== undefined) r.set(line.right, line.text);
    }
    return [l, r];
  }, [result.diff]);
  const sides = useMemo(
    () => linesFromTheRight(result.diff.map((line) => line.text)),
    [result.diff],
  );

  const ignoring = ignoringSummary(result);
  const status =
    hunks.length === 0
      ? ignoring
        ? `No changes: identical (${ignoring})`
        : "No changes"
      : `Change ${current + 1} of ${hunks.length} · ${hunkHeader(
          hunks[current]!,
          "→",
        ).replace(/^P/, "p")}`;
  const rest = hunks
    .slice(drawn.hunks)
    .reduce((sum, h) => sum + h.ops.length, 0);
  const navButton =
    "border-line text-fg hover:bg-wash rounded-ctl inline-flex size-11 shrink-0 items-center justify-center gap-1.5 border text-sm aria-disabled:opacity-40 sm:size-auto sm:h-9 sm:px-3";
  const viewButton =
    "border-line text-fg hover:bg-wash rounded-ctl inline-flex min-h-11 items-center border px-4 text-sm aria-pressed:bg-accent/15 aria-pressed:text-accent";
  const toggle =
    "text-fg inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm sm:min-h-9";

  return (
    <div
      role="region"
      aria-labelledby={`${id}-title`}
      data-chunk={COMPARE_RESULT_CHUNK}
      onKeyDown={onKeyDown}
      className="border-line bg-canvas rounded-panel flex flex-col border"
    >
      {/* Pinned BELOW the site header, which is itself sticky at top-0 and
          z-50: at top-0 this bar slid under it and hid the steps and the
          live line. On a phone it is not pinned at all (two rows of boxes
          would hold a fifth of the screen), and the region fits the screen.
          `top` and `z-index` are inline (both inert while the bar is static,
          below sm): the shipped stylesheet is paid on every page and sat at
          15.03 KB of its 15.0 KB ceiling with them as utilities. */}
      <div
        ref={bar}
        className="border-line bg-panel rounded-t-panel flex flex-col gap-2 border-b p-3 sm:sticky"
        style={{ top: "calc(var(--sf-header-h) + 1px)", zIndex: 10 }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${id}-title`} className="sr-only">
            Changes
          </h2>
          {!showOverlay && (
            <>
              <button
                type="button"
                aria-label="Previous change"
                aria-disabled={current <= 0 || hunks.length === 0 || undefined}
                onClick={() => go(current - 1)}
                className={navButton}
              >
                <ChevronUp className="size-4" aria-hidden />
                <span className="max-sm:hidden">Previous change</span>
              </button>
              <button
                type="button"
                aria-label="Next change"
                aria-disabled={current >= hunks.length - 1 || undefined}
                onClick={() => go(current + 1)}
                className={navButton}
              >
                <ChevronDown className="size-4" aria-hidden />
                <span className="max-sm:hidden">Next change</span>
              </button>
            </>
          )}
          <p
            role="status"
            aria-live="polite"
            className="text-muted min-w-0 flex-1 text-sm"
          >
            {status}
          </p>
          {pages && (
            <div className="flex flex-wrap gap-2">
              {hunks.length > 0 && (
                <button
                  type="button"
                  aria-pressed={view === "pages"}
                  onPointerEnter={warmPages}
                  onFocus={warmPages}
                  onClick={() => {
                    // The page view takes focus when it mounts, without
                    // scrolling (compare-viewer.tsx). On a phone the bar is
                    // not pinned, and the pages opened below the screen:
                    // focus went where nobody could see it (review of #404,
                    // keyboard Enter at 375 x 812, the group's top at 839).
                    // Bring them into the window, as Next and Previous do.
                    focusNext.current = { pages: true };
                    setView("pages");
                    setNavToken((t) => t + 1);
                  }}
                  className={viewButton}
                >
                  Show changes on the pages
                </button>
              )}
              <button
                type="button"
                aria-pressed={view === "overlay"}
                onPointerEnter={warmOverlay}
                onFocus={warmOverlay}
                onClick={() => showOverlayAt(0)}
                className={viewButton}
              >
                Overlay pages
              </button>
              <button
                type="button"
                aria-pressed={view === "list"}
                onClick={showList}
                className={viewButton}
              >
                Show the list
              </button>
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-x-5">
          <label className={toggle}>
            <input
              type="checkbox"
              className="accent-accent size-4"
              checked={Boolean(options.ignoreCase)}
              onChange={(e) =>
                onOptions({ ...options, ignoreCase: e.target.checked })
              }
            />
            Ignore case
          </label>
          <label className={toggle}>
            <input
              type="checkbox"
              className="accent-accent size-4"
              checked={Boolean(options.ignoreFurniture)}
              onChange={(e) =>
                onOptions({ ...options, ignoreFurniture: e.target.checked })
              }
            />
            Ignore page headers and numbers
          </label>
        </div>
        {partly && (
          <p className="text-muted flex flex-wrap items-center gap-2 text-xs">
            <span>{partly.sentence}</span>
            {partly.first !== null && (
              <button
                type="button"
                onPointerEnter={warmOverlay}
                onFocus={warmOverlay}
                onClick={() => showOverlayAt(partly.first!)}
                className={viewButton}
              >
                Compare pages visually
              </button>
            )}
          </p>
        )}
        {(result.options.ignoreFurniture || result.wordFallbacks > 0) && (
          <ul className="text-muted flex flex-col gap-0.5 text-xs">
            {result.options.ignoreFurniture && (
              <li>{setAsideSentence(result.dropped)}</li>
            )}
            {result.wordFallbacks > 0 && (
              <li>{fallbackSentence(result.wordFallbacks)}</li>
            )}
          </ul>
        )}
      </div>
      {showPages && (
        <div ref={pagesSlot}>
          <ComparePagesHost
            pages={pages}
            result={result}
            current={current}
            navToken={navToken}
          />
        </div>
      )}
      {showOverlay && (
        <CompareOverlayHost key={overlayAt} pages={pages} startAt={overlayAt} />
      )}
      {/* Focusable, so a keyboard can scroll it (axe: scrollable-region-
          focusable, seen on the result in e2e/compare-pdf.mobile.spec.ts).
          Not rendered while the pages or the Overlay are shown; its drawn
          rows are state here, and survive. */}
      {!showPages && !showOverlay && (
        <div
          ref={scroller}
          role="group"
          aria-label="List of changes"
          tabIndex={0}
          className="overflow-y-auto p-3"
          style={{ maxHeight: "32rem" }}
        >
          {hunks.length === 0 ? (
            <p className="text-muted text-sm">
              {noDifferencesSentence(result)}
            </p>
          ) : (
            <div className="flex flex-col gap-4">
              <style>{SAID_CSS + STRIKE_CSS}</style>
              {hunks.slice(0, drawn.hunks).map((hunk, n) => (
                <HunkSection
                  key={n}
                  hunk={hunk}
                  n={n}
                  rows={rowsOf(drawn, hunks, n)}
                  isCurrent={n === current}
                  idBase={id}
                  onHeading={onHeading}
                  onMore={onMore}
                  leftText={leftText}
                  rightText={rightText}
                  sides={sides}
                />
              ))}
              {drawn.hunks < hunks.length && (
                <button
                  type="button"
                  onClick={showMoreChanges}
                  className="border-line text-fg hover:bg-wash rounded-ctl min-h-11 self-start border px-4 text-sm"
                >
                  {`Show more changes (${(hunks.length - drawn.hunks).toLocaleString("en-US")} more, ${rest.toLocaleString("en-US")} lines)`}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The bar's line for pages with no selectable text in a comparison that
 * did have text, and the first such page both files have, for Compare
 * pages visually. Blank pages count too, so the line does not call them
 * scans.
 */
function partlyScanned(
  result: PdfCompareResult,
  pages: ComparePages,
): { sentence: string; first: number | null } | null {
  const { left, right } = result.pagesWithoutText;
  if (left.length === 0 && right.length === 0) return null;
  return {
    sentence: partlyScannedSentence(left.length, right.length),
    first: firstPairWithoutText(left, right, pages),
  };
}

function partlyScannedSentence(left: number, right: number): string {
  const part = (n: number, file: string) =>
    `${n.toLocaleString("en-US")} ${n === 1 ? "page" : "pages"} of ${file}`;
  const who =
    left > 0 && right > 0
      ? `${part(left, "PDF 1")} and ${part(right, "PDF 2")}`
      : left > 0
        ? part(left, "PDF 1")
        : part(right, "PDF 2");
  const one = left + right === 1;
  return `${who} ${one ? "has" : "have"} no selectable text, so ${one ? "its" : "their"} text was not compared.`;
}

/** The first page (0-based) without text that both files have, or null. */
function firstPairWithoutText(
  left: readonly number[],
  right: readonly number[],
  pages: ComparePages,
): number | null {
  const paired = Math.min(
    pages.left.extracted.pages.length,
    pages.right.extracted.pages.length,
  );
  const inRange = [...left, ...right].filter((p) => p >= 1 && p <= paired);
  return inRange.length > 0 ? Math.min(...inRange) - 1 : null;
}

type OverlayLoaded = { mod: CompareOverlayModule } | { error: unknown };

/** The Overlay's host: fetches its chunk, then draws it. */
function CompareOverlayHost({
  pages,
  startAt = 0,
}: {
  pages: ComparePages;
  startAt?: number;
}) {
  const [loaded, setLoaded] = useState<OverlayLoaded | null>(null);
  useEffect(() => {
    let live = true;
    compareOverlayChunk.load().then(
      (mod) => {
        if (live) setLoaded({ mod });
      },
      (err: unknown) => {
        if (live)
          setLoaded({ error: err ?? new Error("The overlay could not load.") });
      },
    );
    return () => {
      live = false;
    };
  }, []);
  if (!loaded)
    return (
      <div
        aria-busy="true"
        className="text-muted flex items-center justify-center gap-2 text-sm"
        style={{ minHeight: "11rem" }}
      >
        <Spinner />
        Loading the overlay…
      </div>
    );
  if ("error" in loaded)
    return (
      <div className="p-3">
        <ErrorNote message={errorMessage(loaded.error)} />
      </div>
    );
  const { CompareOverlay } = loaded.mod;
  return <CompareOverlay pages={pages} startAt={startAt} />;
}

/**
 * Compare pages visually, for a run whose TEXT could not be compared (one
 * file or both have none): a button, then the Overlay. Lives here, in the
 * comparison's chunk, because the runner reaches only this module.
 */
export function CompareVisualRoute({ pages }: { pages: ComparePages }) {
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const warm = () => {
    void compareOverlayChunk.load().catch(() => {});
  };
  // The button is replaced by the Overlay: focus goes to it, never <body>
  // (review r1, 2026-11-15).
  useEffect(() => {
    if (open) host.current?.focus();
  }, [open]);
  if (open)
    return (
      <div
        ref={host}
        tabIndex={-1}
        role="region"
        aria-label="Visual comparison"
        className="border-line bg-canvas rounded-panel border"
      >
        <CompareOverlayHost pages={pages} />
      </div>
    );
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted text-sm">
        Their pages can still be laid over each other, to see where the ink
        differs.
      </p>
      <button
        type="button"
        onPointerEnter={warm}
        onFocus={warm}
        onClick={() => setOpen(true)}
        className="border-line text-fg hover:bg-wash rounded-ctl inline-flex min-h-11 items-center self-start border px-4 text-sm"
      >
        Compare pages visually
      </button>
    </div>
  );
}

type Opened =
  | { mod: CompareViewerModule; left: ViewerPdf; right: ViewerPdf }
  | { error: unknown };

/**
 * The page view's host: fetches its chunk and opens both documents in ONE
 * go (three requests side by side, never one after another), and lets both
 * documents go when it unmounts — Show the list, Start over, a change of
 * files and a new run all unmount it (`compare-docs.ts` destroys each after
 * its last holder).
 */
function ComparePagesHost({
  pages,
  result,
  current,
  navToken,
}: {
  pages: ComparePages;
  result: PdfCompareResult;
  current: number;
  navToken: number;
}) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const left = pages.left.bytes;
  const right = pages.right.bytes;
  useEffect(() => {
    let live = true;
    Promise.all([
      compareViewerChunk.load(),
      acquireComparePdf(left),
      acquireComparePdf(right),
    ]).then(
      ([mod, a, b]) => {
        if (live) setOpened({ mod, left: a, right: b });
      },
      (err: unknown) => {
        if (live)
          setOpened({
            error: err ?? new Error("The PDFs could not be opened."),
          });
      },
    );
    return () => {
      live = false;
      releaseComparePdf(left);
      releaseComparePdf(right);
    };
  }, [left, right]);
  if (!opened)
    return (
      <div
        aria-busy="true"
        className="text-muted flex items-center justify-center gap-2 text-sm"
        // Inline, not a new min-height utility class (none ships), so the
        // site's stylesheet (paid on every page) gains nothing (review r1).
        style={{ minHeight: "11rem" }}
      >
        <Spinner />
        Opening both files…
      </div>
    );
  if ("error" in opened)
    return (
      <div className="p-3">
        <ErrorNote message={errorMessage(opened.error)} />
      </div>
    );
  const { CompareViewer } = opened.mod;
  return (
    <CompareViewer
      left={opened.left}
      right={opened.right}
      result={result}
      leftPages={pages.left.extracted.pages}
      rightPages={pages.right.extracted.pages}
      current={current}
      navToken={navToken}
    />
  );
}

/**
 * Bring a heading Next moved to into the WINDOW too, under the pinned bar
 * (or the site header on a phone, where the bar is not pinned): the list
 * scrolls inside itself, and at 375 px the list itself sat below the screen,
 * so focus and the change were both out of sight (second review of audit
 * compare-pdf#4).
 *
 * `keep`, an element above `el` that must stay in the window as well (the
 * focused Next or Previous): when the bar is not pinned the window scrolls
 * no further than puts it at the top, so `el` comes up as far as that
 * allows. A pinned bar is always in view, and `keep` changes nothing.
 */
function revealInWindow(
  el: HTMLElement,
  bar: HTMLElement | null,
  keep: HTMLElement | null = null,
): void {
  // The site header's height, `--sf-header-h`, is in rem (3.5rem): read as
  // a bare number it was 3.5 px, and the heading landed under the header.
  const root = getComputedStyle(document.documentElement);
  const raw = root.getPropertyValue("--sf-header-h").trim();
  const header =
    (Number.parseFloat(raw) || 0) *
    (raw.endsWith("rem") ? Number.parseFloat(root.fontSize) || 16 : 1);
  const pinned = bar && getComputedStyle(bar).position === "sticky";
  const top = Math.max(
    header,
    pinned ? bar.getBoundingClientRect().bottom : header,
  );
  const r = el.getBoundingClientRect();
  // Room for the heading and a few of its rows below it.
  const room = Math.min(160, window.innerHeight - top);
  if (r.top < top || r.top + room > window.innerHeight) {
    let by = r.top - top - 8;
    if (keep && !pinned)
      by = Math.min(by, keep.getBoundingClientRect().top - top - 8);
    window.scrollBy({ top: by });
  }
}
