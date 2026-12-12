// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DEFAULT_TEXT_STYLE, type TextBoxObject } from "@/lib/pdf/editor/model";
import { editorReducer, initialEditorState } from "./editor-state";

/**
 * A text box kept on its page as it is typed in (audit editor (f),
 * 2026-12-12). The editor works out where the growing box must sit and
 * sends it with the text (`editText`'s `at`); the reducer must commit that
 * place with the words, as ONE step that one undo takes back. Production
 * before the fix: five lines typed near the bottom of a Letter page, three
 * in the downloaded file.
 */

const box: TextBoxObject = {
  ...DEFAULT_TEXT_STYLE,
  id: "t1",
  kind: "text",
  page: 0,
  x: 100,
  y: 740,
  width: 200,
  text: "",
};

const start = () =>
  editorReducer(initialEditorState({ tool: "text", pageCount: 1 }), {
    type: "startEdit",
    edit: { id: "t1", isNew: true, text: "", base: box },
  });

describe("a text box moved onto its page while typed in", () => {
  it("a new box is added where the editor fitted it", () => {
    let s = start();
    s = editorReducer(s, { type: "editText", text: "one" });
    s = editorReducer(s, {
      type: "editText",
      text: "one\ntwo\nthree",
      at: { x: 100, y: 700 },
    });
    s = editorReducer(s, { type: "endEdit" });
    const added = s.objects.find((o) => o.id === "t1") as TextBoxObject;
    expect(added.text).toBe("one\ntwo\nthree");
    expect([added.x, added.y]).toEqual([100, 700]);
    // One step: one undo removes the box (not just its move).
    const undone = editorReducer(s, { type: "undo" });
    expect(undone.objects.find((o) => o.id === "t1")).toBeUndefined();
  });

  it("a later edit without a fit keeps the fitted place", () => {
    let s = start();
    s = editorReducer(s, {
      type: "editText",
      text: "a\nb",
      at: { x: 100, y: 720 },
    });
    s = editorReducer(s, { type: "editText", text: "a" });
    s = editorReducer(s, { type: "endEdit" });
    const added = s.objects.find((o) => o.id === "t1") as TextBoxObject;
    expect(added.y).toBe(720);
  });

  it("an existing box that only MOVED is still a change, undone in one step", () => {
    let s = start();
    s = editorReducer(s, { type: "editText", text: "x" });
    s = editorReducer(s, { type: "endEdit" });
    s = editorReducer(s, {
      type: "startEdit",
      edit: {
        id: "t1",
        isNew: false,
        text: "x",
        base: s.objects[0] as TextBoxObject,
      },
    });
    s = editorReducer(s, {
      type: "editText",
      text: "x",
      at: { x: 100, y: 650 },
    });
    s = editorReducer(s, { type: "endEdit" });
    expect((s.objects[0] as TextBoxObject).y).toBe(650);
    const undone = editorReducer(s, { type: "undo" });
    expect((undone.objects[0] as TextBoxObject).y).toBe(740);
  });

  it("CONTROL: with no fit sent, the box stays where it was placed", () => {
    let s = start();
    s = editorReducer(s, { type: "editText", text: "one\ntwo" });
    s = editorReducer(s, { type: "endEdit" });
    expect((s.objects[0] as TextBoxObject).y).toBe(740);
  });
});
