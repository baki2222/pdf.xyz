import type { OrganizeItem } from "./organize-history";

/**
 * Organize Pages' multi-select (audit organize-pages#3, 2026-11-29): which
 * pages are picked, as a set of tile uids plus the ANCHOR — the page last
 * pressed without Shift, from which a Shift press selects a run. Pure data,
 * no React, so the selection rules are unit-tested (`organize-selection.
 * test.ts`); the bulk edits themselves are history actions
 * (`organize-history.ts`: rotateMany, deleteMany, duplicateMany, moveMany),
 * one undo step each.
 *
 * Selected by uid, not by position, so a selection survives a reorder: the
 * pages stay picked wherever they move.
 */
export interface OrganizeSelection {
  uids: ReadonlySet<string>;
  anchor: string | null;
}

export const EMPTY_SELECTION: OrganizeSelection = {
  uids: new Set(),
  anchor: null,
};

/**
 * A press on a page's select box. "toggle" (a click, or Ctrl/⌘-click, or
 * Space) adds or removes that page and makes it the anchor; "range" (Shift)
 * selects every page from the anchor to this one, in the current order, and
 * keeps the anchor. A range with no anchor yet is a toggle.
 */
export function selectPage(
  selection: OrganizeSelection,
  items: readonly OrganizeItem[],
  uid: string,
  mode: "toggle" | "range",
): OrganizeSelection {
  const at = items.findIndex((item) => item.uid === uid);
  if (at < 0) return selection;
  const from =
    selection.anchor === null
      ? -1
      : items.findIndex((item) => item.uid === selection.anchor);
  if (mode === "range" && from >= 0) {
    const uids = new Set(selection.uids);
    const [lo, hi] = from <= at ? [from, at] : [at, from];
    for (let i = lo; i <= hi; i++) uids.add(items[i]!.uid);
    return { uids, anchor: selection.anchor };
  }
  const uids = new Set(selection.uids);
  if (uids.has(uid)) uids.delete(uid);
  else uids.add(uid);
  return { uids, anchor: uid };
}

export function selectAll(items: readonly OrganizeItem[]): OrganizeSelection {
  return {
    uids: new Set(items.map((item) => item.uid)),
    anchor: items[0]?.uid ?? null,
  };
}

/** The selection less any page no longer in the list (after an undo, say). */
export function pruneSelection(
  selection: OrganizeSelection,
  items: readonly OrganizeItem[],
): OrganizeSelection {
  const live = new Set(items.map((item) => item.uid));
  const uids = new Set([...selection.uids].filter((uid) => live.has(uid)));
  if (
    uids.size === selection.uids.size &&
    (selection.anchor === null || live.has(selection.anchor))
  )
    return selection;
  return {
    uids,
    anchor:
      selection.anchor !== null && live.has(selection.anchor)
        ? selection.anchor
        : null,
  };
}

/** The selected uids in the list's current order. */
export function selectedInOrder(
  selection: OrganizeSelection,
  items: readonly OrganizeItem[],
): string[] {
  return items
    .filter((item) => selection.uids.has(item.uid))
    .map((item) => item.uid);
}
