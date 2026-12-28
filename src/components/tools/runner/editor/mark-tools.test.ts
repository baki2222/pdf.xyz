// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { EditorObject } from "@/lib/pdf/editor/model";
import {
  editorReducer,
  initialEditorState,
  type EditorState,
  type Tool,
} from "./editor-state";
import {
  afterPlacing,
  markPressed,
  TEXT_MARKUP_TOOLS,
  touchOf,
} from "./mark-tools";

/**
 * A person who marks a contract marks many lines (found by using the tool,
 * 2026-12-28, editing-5). Until then every mark handed back to Select, as a
 * box does, and the next drag moved the page or picked the last mark up.
 */

const mark = (id: string, markup: "highlight" | "underline"): EditorObject =>
  ({
    id,
    kind: "highlight",
    markup,
    page: 0,
    x: 10,
    y: 10,
    width: 50,
    height: 12,
    color: "#facc15",
    opacity: 0.4,
  }) as EditorObject;

const placed = (tool: Tool): EditorState =>
  afterPlacing(tool, "new").reduce(
    editorReducer,
    editorReducer(initialEditorState({ tool, pageCount: 1 }), {
      type: "commit",
      command: {
        label: "Add",
        changes: [
          { id: "new", before: null, after: mark("new", "highlight"), at: 0 },
        ],
      },
      select: ["new"],
    }),
  );

describe("the markup tools", () => {
  it.each([...TEXT_MARKUP_TOOLS.keys()])("%s stays on after a mark", (tool) => {
    const state = placed(tool);
    expect(state.tool).toBe(tool);
    expect(state.selected).toEqual([]);
    expect(state.objects).toHaveLength(1);
  });

  it("control: a rectangle still hands back to Select, picked up", () => {
    const state = placed("rect");
    expect(state.tool).toBe("select");
    expect(state.selected).toEqual(["new"]);
  });

  it("are the three of them", () => {
    expect([...TEXT_MARKUP_TOOLS.keys()]).toEqual([
      "highlight",
      "underline",
      "strikeout",
    ]);
  });

  it("a finger up or down the page scrolls it with these on, and draws with the others", () => {
    for (const tool of TEXT_MARKUP_TOOLS.keys())
      expect(touchOf(tool)).toBe("[touch-action:pan-y]");
    for (const tool of ["ink", "rect", "redact"] as Tool[])
      expect(touchOf(tool)).toBe("touch-none");
  });

  it("a click on a mark of the same kind picks it, to change or delete it", () => {
    const at = { x: 30, y: 15 };
    const list = [mark("h", "highlight"), mark("u", "underline")];
    expect(markPressed("highlight", list, 0, at)?.id).toBe("h");
    expect(markPressed("underline", list, 0, at)?.id).toBe("u");
    // Another kind goes on top: a highlighted word can be struck out.
    expect(markPressed("strikeout", list, 0, at)).toBeUndefined();
    expect(markPressed("highlight", list, 1, at)).toBeUndefined();
    expect(
      markPressed("highlight", list, 0, { x: 200, y: 15 }),
    ).toBeUndefined();
  });
});
