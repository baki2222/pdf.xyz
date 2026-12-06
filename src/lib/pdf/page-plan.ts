/**
 * Which pages of a file a stamp goes on, and the number each one shows — pure
 * arithmetic, shared by Add Page Numbers and Header & Footer (engines,
 * previews and summaries), so no two of them can disagree about what Start on
 * page, First number, a blank cover or skipped last pages mean. Kept in its
 * own module so neither tool's chunk carries the other's engine.
 */

export interface PagePlanOptions {
  /** 1-based physical page stamping begins on (skips earlier pages). Default 1. */
  startPage?: number;
  /** The number the first counted page shows. Defaults to 1. */
  startAt?: number;
  /**
   * Leave the first page of the file unstamped while still counting it, so
   * page 2 shows the number after First number. Default false.
   */
  skipCover?: boolean;
  /**
   * Leave this many pages at the end unstamped. They are not counted, so
   * {total} is still the last number printed. Default 0.
   */
  skipLast?: number;
  /**
   * The first this-many pages of the file are front matter: a run of their
   * own counting 1, 2, 3 from page 1 (Add Page Numbers prints them in their
   * own style, i, ii, iii), and the main run starts after them, on Start on
   * page or the page after the front matter, whichever is later. Absent or 0
   * means one run, exactly as before (audit page-numbers#1, 2026-11-29).
   */
  frontMatter?: number;
  /**
   * Only these pages (0-based) carry a stamp; the others are counted as
   * before but left blank, so a listed page shows the number it would have
   * had (audit page-numbers#5, 2026-11-06). {total} is then the last number
   * printed on a listed page. Absent means every counted page, as before.
   */
  pages?: readonly number[];
}

export interface NumberingPlan {
  /**
   * Pages that get a stamp: 0-based index and the number it shows; `front`
   * marks a front-matter page, whose number counts in the front run.
   */
  stamps: { index: number; n: number; front?: true }[];
  /** The last number printed — what {total} becomes. */
  total: number;
  /** The front run's last number (its {total}); 0 without front matter. */
  frontTotal: number;
}

/**
 * Counted pages run from Start on page to the last page before the skipped
 * tail; the cover (page 1 of the file) is counted but not stamped when
 * `skipCover` is set. Front matter, when given, takes pages 1..F of the file
 * (never the skipped tail) and the main run begins after it.
 */
export function numberingPlan(
  pageCount: number,
  options: PagePlanOptions = {},
): NumberingPlan {
  const startPage = Math.max(1, Math.floor(options.startPage ?? 1) || 1);
  const startAt = Math.floor(options.startAt ?? 1);
  const tail = Math.floor(options.skipLast ?? 0);
  const skipLast = Number.isNaN(tail)
    ? 0
    : Math.min(pageCount, Math.max(0, tail));
  const lastPage = pageCount - skipLast;
  const front = Math.min(
    Math.max(0, Math.floor(options.frontMatter ?? 0) || 0),
    lastPage,
  );
  const mainStart = Math.max(startPage - 1, front);
  const counted = Math.max(0, lastPage - mainStart);
  const total = startAt + counted - 1;
  const stamps: NumberingPlan["stamps"] = [];
  for (let index = 0; index < front; index += 1) {
    if (options.skipCover && index === 0) continue;
    stamps.push({ index, n: index + 1, front: true });
  }
  for (let index = mainStart; index < lastPage; index += 1) {
    if (options.skipCover && index === 0) continue;
    stamps.push({ index, n: startAt + (index - mainStart) });
  }
  if (!options.pages) return { stamps, total, frontTotal: front };
  const listed = new Set(options.pages);
  const kept = stamps.filter((s) => listed.has(s.index));
  const main = kept.filter((s) => !s.front);
  return {
    stamps: kept,
    total: main.length > 0 ? main[main.length - 1]!.n : total,
    frontTotal: front,
  };
}
