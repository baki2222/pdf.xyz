import { describe, expect, it } from "vitest";
import {
  canUndo,
  initHistory,
  organizeReducer,
  type OrganizeItem,
} from "./organize-history";
import {
  EMPTY_SELECTION,
  pruneSelection,
  selectAll,
  selectPage,
  selectedInOrder,
} from "./organize-selection";

/**
 * Organize Pages' multi-select (audit organize-pages#3): pick several pages
 * (click, Shift for a range, Ctrl/⌘ to add one, Select all) and rotate,
 * delete, duplicate or move them together — each bulk action ONE step of
 * the history, so one Undo puts every page back.
 */
const pages = (n: number): OrganizeItem[] =>
  Array.from({ length: n }, (_, i) => ({
    uid: `s${i}`,
    sourceIndex: i,
    rotation: 0,
  }));
const order = (items: OrganizeItem[]) => items.map((i) => i.sourceIndex + 1);

describe("selectPage", () => {
  const items = pages(6);

  it("a click selects one page; another click (or Ctrl/⌘) adds to it", () => {
    let sel = selectPage(EMPTY_SELECTION, items, "s1", "toggle");
    expect([...sel.uids]).toEqual(["s1"]);
    sel = selectPage(sel, items, "s4", "toggle");
    expect(selectedInOrder(sel, items)).toEqual(["s1", "s4"]);
    // Pressed again, it leaves the selection.
    sel = selectPage(sel, items, "s1", "toggle");
    expect(selectedInOrder(sel, items)).toEqual(["s4"]);
  });

  it("Shift selects the run from the last page pressed, either way", () => {
    let sel = selectPage(EMPTY_SELECTION, items, "s4", "toggle");
    sel = selectPage(sel, items, "s1", "range");
    expect(selectedInOrder(sel, items)).toEqual(["s1", "s2", "s3", "s4"]);
    // The anchor stays where it was: Shift again from it.
    sel = selectPage(sel, items, "s5", "range");
    expect(selectedInOrder(sel, items)).toEqual(["s1", "s2", "s3", "s4", "s5"]);
  });

  it("Shift with nothing pressed yet selects just that page", () => {
    const sel = selectPage(EMPTY_SELECTION, items, "s3", "range");
    expect(selectedInOrder(sel, items)).toEqual(["s3"]);
  });

  it("Select all, and pruning drops pages that are gone", () => {
    const all = selectAll(items);
    expect(selectedInOrder(all, items)).toHaveLength(6);
    const fewer = items.filter((i) => i.uid !== "s2");
    expect(selectedInOrder(pruneSelection(all, fewer), fewer)).not.toContain(
      "s2",
    );
  });
});

describe("bulk actions are one step each", () => {
  const start = () => initHistory(pages(6));

  it("rotates every selected page, and one Undo turns them all back", () => {
    let h = organizeReducer(start(), {
      type: "rotateMany",
      uids: ["s1", "s2", "s4"],
      delta: 90,
    });
    expect(h.present.map((i) => i.rotation)).toEqual([0, 90, 90, 0, 90, 0]);
    expect(h.past).toHaveLength(1);
    h = organizeReducer(h, { type: "undo" });
    expect(h.present.map((i) => i.rotation)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(canUndo(h)).toBe(false);
  });

  it("moves the selection to the start, keeping its own order", () => {
    const h = organizeReducer(start(), {
      type: "moveMany",
      uids: ["s4", "s1", "s2"],
      index: 0,
    });
    // Pages 2, 3 and 5, in page order, then the rest.
    expect(order(h.present)).toEqual([2, 3, 5, 1, 4, 6]);
    expect(h.past).toHaveLength(1);
  });

  it("moves the selection to the end, or to a position among the rest", () => {
    const end = organizeReducer(start(), {
      type: "moveMany",
      uids: ["s0", "s2"],
      index: Number.MAX_SAFE_INTEGER,
    });
    expect(order(end.present)).toEqual([2, 4, 5, 6, 1, 3]);
    const mid = organizeReducer(start(), {
      type: "moveMany",
      uids: ["s0", "s5"],
      index: 2,
    });
    expect(order(mid.present)).toEqual([2, 3, 1, 6, 4, 5]);
  });

  it("duplicates each selected page right after itself", () => {
    const h = organizeReducer(start(), {
      type: "duplicateMany",
      uids: ["s1", "s3"],
      newUids: { s1: "d1", s3: "d3" },
    });
    expect(order(h.present)).toEqual([1, 2, 2, 3, 4, 4, 5, 6]);
    expect(h.present[2]!.uid).toBe("d1");
    expect(h.past).toHaveLength(1);
  });

  it("deletes every selected page, and one Undo restores them", () => {
    let h = organizeReducer(start(), {
      type: "deleteMany",
      uids: ["s0", "s3", "s5"],
    });
    expect(order(h.present)).toEqual([2, 3, 5]);
    h = organizeReducer(h, { type: "undo" });
    expect(order(h.present)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("refuses to delete every page of the document", () => {
    const h = organizeReducer(start(), {
      type: "deleteMany",
      uids: ["s0", "s1", "s2", "s3", "s4", "s5"],
    });
    expect(order(h.present)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(h.past).toHaveLength(0);
  });

  it("an empty selection changes nothing and adds no step", () => {
    for (const action of [
      { type: "rotateMany", uids: [], delta: 90 },
      { type: "deleteMany", uids: [] },
      { type: "moveMany", uids: [], index: 0 },
      { type: "duplicateMany", uids: [], newUids: {} },
    ] as const) {
      expect(organizeReducer(start(), action).past).toHaveLength(0);
    }
  });
});
