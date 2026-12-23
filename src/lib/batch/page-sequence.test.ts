// @vitest-environment node
import { describe, expect, it } from "vitest";
import { numberingPlan } from "@/lib/pdf/page-numbers";
import {
  nextSequenceNumber,
  planPageSequence,
  rangeText,
  sequenceNotices,
  type SequenceRow,
} from "./page-sequence";

/**
 * One sequence across several files (audit page-numbers#4). The plan is what
 * the list shows before the run, so it is held to the engine's own plan: for
 * every file, the numbers `numberingPlan` prints from the span's start are
 * the span's first and last, and no number is given twice or dropped.
 */

const label = (n: number) => `A-${n}`;
const row = (
  name: string,
  span: SequenceRow["span"],
  outcome: SequenceRow["outcome"],
  held = false,
): SequenceRow => ({ name, span, outcome, held });

describe("planPageSequence", () => {
  it.each([
    { pages: [3, 2, 4], startAt: 1, cover: false },
    { pages: [1, 1, 1], startAt: 0, cover: false },
    { pages: [5, 1, 2], startAt: 118, cover: true },
  ])(
    "$pages from $startAt (cover blank: $cover) is the engine's plan, end to end",
    ({ pages, startAt, cover }) => {
      const plan = planPageSequence(pages, startAt, cover);
      const counted: number[] = [];
      plan.spans.forEach((span, i) => {
        const engine = numberingPlan(pages[i]!, {
          startAt: span!.start,
          skipCover: cover,
        });
        const printed = engine.stamps.map((s) => s.n);
        expect(span!.first).toBe(printed[0] ?? null);
        expect(span!.end).toBe(engine.total);
        for (let n = span!.start; n <= span!.end; n += 1) counted.push(n);
      });
      const all = pages.reduce((a, b) => a + b, 0);
      // Every number once, in order, none missing between files.
      expect(counted).toEqual(
        Array.from({ length: all }, (_, i) => startAt + i),
      );
      expect(plan.last).toBe(startAt + all - 1);
      expect(plan.next).toBe(startAt + all);
    },
  );

  it("a file that takes no numbers leaves no gap", () => {
    const { spans, next } = planPageSequence([3, null, 2], 1);
    expect(spans.map((s) => s && [s.start, s.end])).toEqual([
      [1, 3],
      null,
      [4, 5],
    ]);
    expect(next).toBe(6);
  });
});

describe("what the page says about a gap", () => {
  const { spans } = planPageSequence([3, 2, null, 1], 1);

  it("says nothing when every file was numbered (control)", () => {
    expect(
      sequenceNotices(
        [row("a.pdf", spans[0]!, "done"), row("b.pdf", spans[1]!, "done")],
        label,
      ),
    ).toEqual([]);
  });

  it("names a file passed over, a failed file's numbers, one never reached and one held back", () => {
    const said = sequenceNotices(
      [
        row("a.pdf", spans[0]!, "done", true),
        row("b.pdf", spans[1]!, "error"),
        row("locked.pdf", null, "error"),
        row("d.pdf", spans[3]!, "canceled"),
      ],
      label,
    );
    expect(said).toHaveLength(4);
    expect(said[0]).toMatch(/^locked\.pdf can’t be numbered, so it takes no/);
    expect(said[1]).toMatch(/^a\.pdf holds A-1 to A-3\..*left out/);
    expect(said[2]).toMatch(/^b\.pdf failed: A-4 to A-5 are in no file\./);
    expect(said[3]).toBe("d.pdf was not numbered: A-6 is in no file.");
  });
});

describe("the next sequence's first number", () => {
  const { spans } = planPageSequence([3, 2, 4], 1);
  const rows = (...outcomes: SequenceRow["outcome"][]) =>
    outcomes.map((o, i) => row(`${i}.pdf`, spans[i]!, o));

  it("follows everything used, and keeps a failed file's numbers for its retry", () => {
    expect(nextSequenceNumber(rows("done", "done", "done"))).toBe(10);
    expect(nextSequenceNumber(rows("done", "done", "error"))).toBe(10);
    expect(nextSequenceNumber(rows("done", "canceled", "canceled"))).toBe(4);
  });

  it("is not offered when no file came out", () => {
    expect(nextSequenceNumber(rows("error", "canceled", "canceled"))).toBe(
      null,
    );
  });
});

it("a one-page range is one number", () => {
  expect(rangeText(4, 4, label)).toBe("A-4");
  expect(rangeText(4, 6, label)).toBe("A-4 to A-6");
});
