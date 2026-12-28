import { describe, expect, it } from "vitest";
import {
  editorReducer,
  hasEdits,
  holdsWork,
  INITIAL_STATE,
  type EditorAction,
} from "./editor-state";

/**
 * "Change file" stands beside the open file's name (organize-6, 2026-12-28),
 * and asks first when work would be lost. In Sign PDF a signature that was
 * just made, and waits for the press that places it, was not work: No question
 * came, and the signature was gone.
 */
const after = (...actions: EditorAction[]) =>
  actions.reduce(editorReducer, INITIAL_STATE);
const made: EditorAction = {
  type: "pending",
  pending: { kind: "typed", text: "Ada", style: "script" as never },
};
const sign: EditorAction = { type: "tool", tool: "signature" };

describe("what a visitor would lose by leaving the file", () => {
  it("holds a signature that waits for its place, which is nothing to apply yet", () => {
    const ready = after(sign, made);
    expect(ready.pending).not.toBeNull();
    expect(holdsWork(ready, 0)).toBe(true);
    // The control: Apply & download still has nothing to do.
    expect(hasEdits(ready, 0)).toBe(false);
  });

  it("holds nothing in a file just opened, with the tool chosen, or once it is given up", () => {
    expect(holdsWork(INITIAL_STATE, 0)).toBe(false);
    expect(holdsWork(after(sign), 0)).toBe(false);
    expect(
      holdsWork(after(sign, made, { type: "tool", tool: "select" }), 0),
    ).toBe(false);
  });

  it("holds an answer typed into the file's own form", () => {
    const filled = after({ type: "fill", name: "town", value: "Leeds" });
    expect(holdsWork(filled, 0)).toBe(true);
  });
});
