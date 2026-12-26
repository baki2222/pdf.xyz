import { describe, expect, it } from "vitest";
import { emptyCounts, type FieldProposal } from "../form-detect";
import type { DetectReport, PageOutcome } from "../form-detect-read";
import {
  addWords,
  foundWords,
  namesSignature,
  pagesWord,
  placedDrafts,
  rowWords,
  stillFree,
  suggestionsFrom,
  toFieldObjects,
  turnsOf,
} from "./found-fields";
import type { ExportFrame } from "./geometry";
import { DEFAULT_TEXT_STYLE, type EditorObject, type Rect } from "./model";
import { displayFrames, type PageRef } from "./pages";

/**
 * Edit PDF's Find fields, its arithmetic: from the finder's report (the
 * FILE's pages, y up) to rows and fields on the pages as displayed (y down).
 * What the finder finds is form-detect's; the chain through the export is
 * found-fields-chain.test.ts.
 */

const src = (i: number, rotate: PageRef["rotate"] = 0): PageRef => ({
  id: `s${i}`,
  source: i,
  rotate,
});
const BLANK: PageRef = {
  id: "b",
  source: null,
  rotate: 0,
  size: { width: 612, height: 792 },
};
const letter: ExportFrame = {
  box: { x: 0, y: 0, width: 612, height: 792 },
  rotation: 0,
  width: 612,
  height: 792,
};
const framesOf = (pages: PageRef[], n = 6) =>
  displayFrames(
    pages,
    Array.from({ length: n }, () => letter),
  );

const proposal = (over: Partial<FieldProposal>): FieldProposal => {
  const p = {
    page: 1,
    x: 100,
    y: 600,
    width: 200,
    height: 16,
    type: "text" as const,
    label: "Full name" as string | null,
    rule: "labelled-rule" as const,
    ...over,
  };
  return { key: `${p.page}:${p.rule}:${p.x}:${p.y}`, ...p };
};
const report = (
  pages: PageOutcome[],
  excluded: DetectReport["excluded"] = [],
): DetectReport => ({ pages, counts: emptyCounts(), excluded });
const foundOn = (page: number, ...proposals: FieldProposal[]): PageOutcome => ({
  page,
  outcome: "found",
  proposals: proposals.map((p) => ({ ...p, page })),
});

const boundsOf = (o: EditorObject): Rect =>
  o.kind === "ink"
    ? { x: 100, y: 176, width: 60, height: 14 }
    : (o as unknown as Rect);

describe("where a suggestion lands", () => {
  // Displayed: the file's page 3, a blank one, the file's page 1; page 2 is
  // deleted.
  const pages = [src(2), BLANK, src(0)];

  it("on the page its source is displayed as, measured from the top", () => {
    const list = suggestionsFrom(
      report([foundOn(1, proposal({})), foundOn(3, proposal({ y: 100 }))]),
      pages,
      framesOf(pages),
    );
    expect(list.map((f) => [f.page, f.rect])).toEqual([
      [0, { x: 100, y: 792 - 100 - 16, width: 200, height: 16 }],
      [2, { x: 100, y: 792 - 600 - 16, width: 200, height: 16 }],
    ]);
  });

  it("nowhere when its page was deleted, or when it does not fit the page", () => {
    const at = (p: FieldProposal, page: number) =>
      suggestionsFrom(report([foundOn(page, p)]), pages, framesOf(pages));
    expect(at(proposal({}), 2)).toEqual([]);
    expect(at(proposal({ x: 500 }), 1)).toEqual([]);
    expect(at(proposal({ y: 780 }), 1)).toEqual([]);
    expect(at(proposal({ y: -2 }), 1)).toEqual([]);
    // Control: a rounding step past the edge is still on the page.
    expect(at(proposal({ x: 412.3 }), 1)).toHaveLength(1);
  });

  // INVERTED 2026-12-26: a deleted page was "no turn", 0, so it was read all
  // the same and used up the search's limits. It is null now: not read.
  it("the finder is told each file page's turn, and null for one deleted", () => {
    const turn = turnsOf([src(2, 90), BLANK, src(0, 270)]);
    expect([1, 2, 3].map(turn)).toEqual([270, null, 90]);
  });

  it("a page reads from the top down, whatever order the rules ran in", () => {
    const list = suggestionsFrom(
      report([
        foundOn(
          1,
          proposal({ y: 300, label: "low" }),
          proposal({ y: 600, x: 320, label: "right" }),
          proposal({ y: 600, label: "left" }),
        ),
      ]),
      pages,
      framesOf(pages),
    );
    expect(list.map((f) => f.label)).toEqual(["left", "right", "low"]);
  });
});

describe("what a suggestion becomes", () => {
  const pages = [src(0)];
  const from = (...p: FieldProposal[]) =>
    suggestionsFrom(report([foundOn(1, ...p)]), pages, framesOf(pages));
  let n = 0;
  const id = () => `n${++n}`;

  it("one choice in a column: a checkbox on each printed square, named by its choice", () => {
    const list = from(
      proposal({
        type: "radio",
        label: null,
        options: ["Red", "Green", "Blue"],
        x: 72,
        y: 500,
        width: 12,
        height: 12,
      }),
    );
    // The builder stacks a group's buttons 6 pt apart, the first on top.
    expect(list.map((f) => f.rect.y)).toEqual([280, 298, 316]);
    expect(new Set(list.map((f) => f.key)).size).toBe(3);
    expect(list.map(rowWords)).toEqual([
      "Checkbox, Red (one of several choices, added as separate checkboxes)",
      "Checkbox, Green (one of several choices, added as separate checkboxes)",
      "Checkbox, Blue (one of several choices, added as separate checkboxes)",
    ]);
    const fields = toFieldObjects(list, [], id);
    expect(fields.map((f) => f.fieldType)).toEqual(Array(3).fill("checkbox"));
    expect(new Set(fields.map((f) => f.name)).size).toBe(3);
  });

  it("a row of character boxes: one text field, which says it has no limit", () => {
    const [f] = from(proposal({ label: "Postcode", maxLength: 7 }));
    expect(rowWords(f!)).toBe("Text field, Postcode (no character limit)");
    expect(toFieldObjects([f!], [], id)[0]).not.toHaveProperty("maxLength");
  });

  it("says when no name could be read, and not otherwise", () => {
    const rows = from(
      proposal({ label: null, y: 600 }),
      proposal({ label: "নাম", y: 500 }),
      proposal({ label: "Full name", y: 400 }),
    );
    expect(rows.map(rowWords)).toEqual([
      "Text field, no label (no name was read)",
      "Text field, নাম (no name was read)",
      "Text field, Full name",
    ]);
  });

  it("no two fields share a name: not with the file's, nor with each other", () => {
    const list = from(proposal({ y: 600 }), proposal({ y: 500 }));
    const free = toFieldObjects(list, [], id).map((f) => f.name);
    const taken = toFieldObjects(list, [free[0]!], id).map((f) => f.name);
    expect(new Set(free).size).toBe(2);
    expect(taken).not.toContain(free[0]);
    expect(new Set(taken).size).toBe(2);
  });

  it("many lines stay many lines", () => {
    const list = from(proposal({ multiline: true, height: 80 }));
    expect(toFieldObjects(list, [], id)[0]!.multiline).toBe(true);
  });
});

describe("which labels ask for a signature", () => {
  // Wordings tried in the design of 2026-12-26. The last one of YES is wrong,
  // and known: an e-mail signature is not signed by hand.
  const YES = [
    "Signature:",
    "Signature of applicant",
    "Parent or guardian's signature",
    "Customer signature (required)",
    "Signature of parent or guardian",
    "Signed:",
    "Sign here",
    "Witness signature",
    "Signatures",
    "Email signature",
  ];
  const NO = [
    "Date of signature",
    "Place of signature",
    "Signature date",
    "Date signed",
    "Signed by",
    "Name of signatory",
    "Signed in the presence of",
    "Initials",
    "Print name under signature",
    "Signature and date",
    "Design signed off by",
    "Vital signs",
    "Sign in time",
    "",
  ];
  it.each(YES)("%s", (label) => expect(namesSignature(label)).toBe(true));
  it.each(NO)("not: %s", (label) => expect(namesSignature(label)).toBe(false));
  it("not: no label at all", () => expect(namesSignature(null)).toBe(false));
});

describe("what is placed already", () => {
  const pages = [src(1), src(0)];
  const box = { page: 1, x: 100, y: 176, width: 60, height: 14 };
  const make = (kind: string, more: object = {}) =>
    ({ id: kind, kind, ...box, ...more }) as unknown as EditorObject;
  const FILLS = [
    make("text", DEFAULT_TEXT_STYLE),
    make("textedit"),
    make("image"),
    make("signature"),
    make("mark"),
    make("field"),
    make("whiteout"),
    make("redact"),
    make("ink"),
  ];
  const OVER = [
    make("highlight"),
    make("link"),
    make("note"),
    make("line"),
    make("shape"),
    make("ink", { highlighter: true }),
  ];
  const drafts = (o: EditorObject) =>
    placedDrafts([o], pages, framesOf(pages), boundsOf);
  const here = suggestionsFrom(
    report([foundOn(1, proposal({}))]),
    pages,
    framesOf(pages),
  );

  it.each(FILLS.map((o) => [o.kind, o] as const))(
    "%s: the finder is told, in the file's own frame, and the row goes",
    (_, o) => {
      expect(drafts(o)).toEqual([
        { page: 1, x: 100, y: 792 - 176 - 14, width: 60, height: 14 },
      ]);
      expect(stillFree(here, [o], boundsOf)).toEqual([]);
      // Control: the same thing on another page hides nothing here.
      expect(stillFree(here, [{ ...o, page: 0 }], boundsOf)).toHaveLength(1);
    },
  );

  it.each(OVER.map((o) => [o.kind, o] as const))(
    "%s lies over a blank and does not fill it",
    (_, o) => {
      expect(drafts(o)).toEqual([]);
      expect(stillFree(here, [o], boundsOf)).toHaveLength(1);
    },
  );

  it("something on a blank page is no page of the file's", () => {
    expect(
      placedDrafts(
        [make("field", { page: 0 })],
        [BLANK],
        framesOf([BLANK]),
        boundsOf,
      ),
    ).toEqual([]);
  });
});

describe("what it says", () => {
  const say = (pages: PageRef[], r: DetectReport) =>
    foundWords(r, pages, suggestionsFrom(r, pages, framesOf(pages))).join(" ");
  const box = { x: 0, y: 0, width: 1, height: 1 };

  it("names a page by the number it has now, and a deleted one not at all", () => {
    const r = report([
      foundOn(1, proposal({})),
      { page: 2, outcome: "no-text-layer" },
      { page: 3, outcome: "no-text-layer" },
    ]);
    const text = say([src(2), src(0)], r);
    expect(text).toContain("Page 1 is only a picture");
    expect(text).not.toMatch(/pages? [23]\b/i);
    expect(text).toContain("Found 1 possible field on 1 of 2 pages:");
  });

  it("counts what was passed over on the pages still there", () => {
    const r = report(
      [foundOn(1, proposal({})), { page: 2, outcome: "no-candidates" }],
      [
        { rule: "signature", page: 1, box },
        { rule: "signature", page: 2, box },
        { rule: "existing-draft", page: 2, box },
        { rule: "full-width-divider", page: 1, box },
      ],
    );
    expect(say([src(0)], r)).toContain("1 line that mentions signing was left");
    expect(say([src(0)], r)).not.toContain("already");
    const both = say([src(0), src(1)], r);
    expect(both).toContain("2 lines that mention signing were left out");
    expect(both).toContain("1 blank already has a field or something you");
  });

  it("a line that is suggested is not also said to be left out", () => {
    const r: DetectReport = {
      ...report(
        [{ page: 1, outcome: "no-candidates" }],
        [
          { rule: "signature", page: 1, box },
          { rule: "signature", page: 1, box },
        ],
      ),
      signatures: { offered: [proposal({ label: "Signature" })], taken: [] },
    };
    const text = say([src(0)], r);
    expect(text).toContain("Found 1 possible field:");
    expect(text).toContain("1 line that mentions signing was left out");
    expect(text).not.toContain("Nothing was suggested");

    // ...nor is one that has its signature field already.
    r.signatures = {
      offered: r.signatures!.offered,
      taken: [{ rule: "existing-draft", page: 1, box }],
    };
    expect(say([src(0)], r)).not.toContain("signing");
    expect(say([src(0)], r)).toContain("1 blank already has a field");
  });

  it("nothing found: says so once, and what to do", () => {
    const lines = foundWords(
      report([{ page: 1, outcome: "no-candidates" }]),
      [src(0)],
      [],
    );
    expect(lines).toEqual([
      "Found nothing to suggest, so add each field the form needs from Forms.",
    ]);
  });

  it("a reason for every page that was not searched", () => {
    const outcomes: PageOutcome[] = [
      { page: 1, outcome: "nothing-drawn" },
      { page: 2, outcome: "turned-content" },
      { page: 3, outcome: "unread", reason: "x" },
      { page: 4, outcome: "skipped", reason: "too-complex" },
      { page: 5, outcome: "skipped", reason: "page-cap" },
      { page: 6, outcome: "capped", leftOut: 1 },
    ];
    const text = say(
      [0, 1, 2, 3, 4, 5].map((i) => src(i)),
      report(outcomes),
    );
    for (const part of [
      "read on page 1",
      "writing on page 2 shows sideways",
      "Page 3 could not be read",
      "Page 4 has too many drawn lines",
      "page 5 was not",
      "left out on page 6",
    ])
      expect(text).toContain(part);
  });

  it("lists of pages, and the button", () => {
    expect(pagesWord([3])).toBe("page 3");
    expect(pagesWord([4, 3])).toBe("pages 3 and 4");
    expect(pagesWord([12, 5, 6, 7, 8, 9, 2])).toBe("pages 2, 5 to 9 and 12");
    expect([0, 1, 14].map(addWords)).toEqual([
      "Add 0 fields",
      "Add 1 field",
      "Add 14 fields",
    ]);
  });
});
