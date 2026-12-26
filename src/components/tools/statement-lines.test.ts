// @vitest-environment node
/** What the result card says of a statement, from the job's record alone. */
import { expect, it } from "vitest";
import type {
  StatementResultMeta,
  TableExtractResultMeta,
} from "@/lib/jobs/table-extract-results";
import { statementLines, statementReadySentence } from "./statement-lines";

const FOUND: StatementResultMeta = {
  payments: 9,
  amountsAsText: 0,
  datesAsText: 0,
  balanceChecked: 9,
  balanceWrong: 0,
  balanceWrongRows: [],
  otherTables: 0,
  linesLeftOut: 0,
};
const lines = (change: Partial<StatementResultMeta>) =>
  statementLines({
    statement: { ...FOUND, ...change },
  } as TableExtractResultMeta);

it("a clean statement gets one line, and only when every payment was checked", () => {
  expect(lines({})).toEqual([
    "We added up the payments, and they match the balances the statement prints.",
  ]);
  expect(lines({ balanceChecked: 4 })).toEqual([
    "We added up 4 of the 9 payments, and they match the balances the statement prints.",
  ]);
  expect(lines({ balanceChecked: 0 })[0]).toContain("could not be checked");
});

it("wrong rows are named, and never beside a sentence that they match", () => {
  const many = lines({
    balanceChecked: 20,
    balanceWrong: 5,
    balanceWrongRows: [4, 7, 9],
  });
  expect(many).toHaveLength(1);
  expect(many[0]).toContain("in rows 4, 7, 9 and 2 more of the sheet");
  expect(lines({ balanceWrong: 1, balanceWrongRows: [4] })[0]).toContain(
    "in row 4 of the sheet",
  );
});

it("what is text or missing is counted, one or many", () => {
  const one = lines({
    amountsAsText: 1,
    datesAsText: 1,
    linesLeftOut: 1,
    otherTables: 1,
  }).slice(1);
  expect(one).toEqual([
    expect.stringMatching(/^The payments in the sheet match/),
    expect.stringMatching(/^1 amount stayed text.*A sum leaves it out\.$/),
    expect.stringMatching(/^1 date stayed text/),
    // INVERTED 2026-12-26: "1 table without payments". A table with no dates
    // can hold payments, and did.
    expect.stringMatching(
      /^1 table without a date beside each amount is on the sheet .* Look there/,
    ),
  ]);
  // First of all, what is missing.
  expect(lines({ linesLeftOut: 1 })[0]).toMatch(
    /^1 line with an amount is not in the sheet, .* Look for it/,
  );
  // With some of them checked, the match is said of those alone.
  expect(lines({ linesLeftOut: 1, balanceChecked: 4 })[1]).toBe(
    "We added up 4 of the 9 payments in the sheet, and they match the balances printed beside them.",
  );
  const two = lines({
    amountsAsText: 2,
    datesAsText: 2,
    linesLeftOut: 2,
    otherTables: 2,
  }).slice(1);
  expect(two.map((l) => l.slice(0, 3))).toEqual(["The", "2 a", "2 d", "2 t"]);
});

it("a record without the block claims nothing", () => {
  expect(statementLines(undefined)).toEqual([]);
  expect(statementReadySentence(undefined)).toBe("Your sheet is ready.");
  expect(statementReadySentence({ ...FOUND, payments: 1 })).toBe(
    "Your sheet is ready, with 1 payment.",
  );
});

it("a sheet that leaves a line out never says that THE payments match", () => {
  expect(lines({ linesLeftOut: 1 }).join(" ")).not.toContain(
    "We added up the payments, and they match",
  );
  // The control: with nothing left out it does.
  expect(lines({}).join(" ")).toContain("We added up the payments, and they");
});

it("most rows wrong is said as such, and a few are still named", () => {
  const most = lines({ balanceWrong: 7, balanceWrongRows: [2, 3, 4, 5] });
  expect(most[0]).toMatch(/^In most rows the printed balance does not follow/);
  expect(most[0]).toContain("another order");
  // INVERTED 2026-12-26: two wrong of three read "could not be checked".
  const few = lines({
    payments: 3,
    balanceChecked: 3,
    balanceWrong: 2,
    balanceWrongRows: [4, 5],
  });
  expect(few[0]).toContain("in rows 4 and 5 of the sheet");
});

it("a count of none is not said of a sheet that has rows", () => {
  expect(statementReadySentence({ ...FOUND, payments: 0 })).toBe(
    "Your sheet is ready.",
  );
});
