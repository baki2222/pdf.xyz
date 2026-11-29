import type { PendingEntry } from "./time-bound-core";

/**
 * Measure-mode bounds that have no speed-independent witness yet.
 *
 * Measure mode records a timing and never fails on it. That is the right
 * start for a bound nobody has measured on CI (design 1.6) — and, unchecked,
 * a switch that turns a regression detector off (critic P6, CLAUDE.md rule
 * 2). So a measure-mode call must either name a `witness` — an assertion in
 * the SAME test on a count, a byte length or a shape, which catches the
 * defect whatever the runner's speed (#382's JPEG-encode count is the model)
 * — or be listed here with the reason it has none yet.
 *
 * The guard (`wall-clock-bounds.test.ts`) holds this list both ways: every
 * entry names a measure-mode call that exists and has no witness, and the
 * list never exceeds {@link PENDING_CAP}. The vitest reporter prints every
 * entry on every CI run.
 */
export const PENDING_CAP = 25;

export const WALL_CLOCK_PENDING: readonly PendingEntry[] = [
  {
    id: "xref-scan-per-hit",
    file: "src/tests/hostile/xref-duplicates.test.ts",
    reason:
      "a constant per-hit cost changes no count: a string built per hit read 14.37 against 6, green in measure mode (lane 2 review, 2026-11-22); flip to assert from CI harvests",
  },
  {
    id: "xref-scan-hits-linear",
    file: "src/tests/hostile/xref-duplicates.test.ts",
    reason:
      "the hit counts are the same for a linear and a quadratic record step; only time tells them apart (lane 2 review, 2026-11-22); flip to assert from CI harvests",
  },
  {
    id: "chain-columns-one-vs-chunked",
    file: "src/lib/workers/pdf-text/table-grid.test.ts",
    reason:
      "A copying push in chainColumns builds the same groups, so `spans` stays 2 while the call goes quadratic (witness audit 2026-11-22: 10.6 s against about 1 s). Only time sees it. Back to assert once 5 CI runs calibrate the id.",
  },
  {
    id: "S5 tables",
    file: "src/lib/pdf/form-detect-tables-cost.test.ts",
    reason:
      "The table rule's cost must stay linear in the page's tables. This ratio sees a quadratic read of each cell's words, but NOT any one of the three band lookups S5 added put back alone (each reads under the bound at 16x; all three together read over it), so those rest on review and the before-and-after readings. The test's health checks cover what the rule returns, not what it costs. Back to assert once 5 CI runs calibrate the id (readings in the test file).",
  },
  {
    id: "S6 combs and radio stacks",
    file: "src/lib/pdf/form-detect-combs-cost.test.ts",
    reason:
      "The comb and radio-stack rules' label paths (each stacked square's label, a stack's caption and the words over it, the squares' own labels, a comb's left label and what stands between, a scale's heads) must stay linear in the page's blocks, and only this ratio sees a quadratic step there: the test's health checks cover what the page returns, not what it costs. Back to assert once 5 CI runs calibrate the id (readings in the test file).",
  },
  {
    id: "continuation lines",
    file: "src/lib/pdf/form-detect-continuation-cost.test.ts",
    reason:
      "A multi-line field's continuation searches (text between it and the labelled line, a label of its own) must stay linear in the page's fields, and only this ratio sees a whole-page read per line: every label on the page is the same with or without it. Back to assert once 5 CI runs calibrate the id (readings in the test file).",
  },
];
