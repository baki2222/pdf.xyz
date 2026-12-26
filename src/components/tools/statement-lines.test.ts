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
  const many = lines({ balanceWrong: 5, balanceWrongRows: [4, 7, 9] });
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
    expect.stringMatching(/^1 amount stayed text.*A sum leaves it out\.$/),
    expect.stringMatching(/^1 date stayed text/),
    expect.stringMatching(/^1 line .* is not in the sheet\. Look for it/),
    expect.stringMatching(/^1 table without payments is on the sheet/),
  ]);
  const two = lines({
    amountsAsText: 2,
    datesAsText: 2,
    linesLeftOut: 2,
    otherTables: 2,
  }).slice(1);
  expect(two.map((l) => l.slice(0, 3))).toEqual(["2 a", "2 d", "2 l", "2 t"]);
});

it("a record without the block claims nothing", () => {
  expect(statementLines(undefined)).toEqual([]);
  expect(statementReadySentence(undefined)).toBe("Your sheet is ready.");
  expect(statementReadySentence({ ...FOUND, payments: 1 })).toBe(
    "Your sheet is ready, with 1 payment.",
  );
});
