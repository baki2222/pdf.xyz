import { describe, expect, it } from "vitest";
import type { TextEditObject } from "@/lib/pdf/editor/model";
import {
  editorReducer,
  initialEditorState,
  type EditorAction,
  type EditorState,
} from "./editor-state";

/** Finishing a retyped paragraph: one undo step, whatever it took the place of. */

const line = (id: string, text: string): TextEditObject => ({
  id,
  kind: "textedit",
  page: 0,
  x: 0,
  y: 0,
  width: 100,
  height: 12,
  run: { transform: [10, 0, 0, 10, 20, 300], width: 100 },
  original: "Old words",
  text,
  size: 10,
  color: "#000000",
  font: "helvetica",
  bold: false,
  italic: false,
  ownChars: "",
  fontName: "Helvetica",
  baseX: 20,
  baseY: 20,
  angle: 0,
});

const paragraph = (
  text: string,
  more: Partial<NonNullable<TextEditObject["paragraph"]>> = {},
): TextEditObject => ({
  ...line("p", text),
  paragraph: {
    runs: [],
    lines: [{ text, width: 90, down: 0 }],
    face: { kind: "own", label: "Helvetica" },
    kept: 0,
    gone: [{ width: 100, down: 0 }],
    width: 100,
    leading: 12,
    warning: null,
    opacity: 1,
    ...more,
  },
});

const run = (state: EditorState, ...actions: EditorAction[]) =>
  actions.reduce(editorReducer, state);

const start = run(
  initialEditorState({ tool: "edittext", pageCount: 1, locale: "en" }),
  {
    type: "startEdit",
    edit: { id: "a", isNew: true, text: "Old words", base: line("a", "x") },
  },
  { type: "editText", text: "First" },
  { type: "endEdit" },
);

const typed = (laid: TextEditObject, replaces: string[] = []) =>
  run(
    start,
    {
      type: "startEdit",
      edit: {
        id: "p",
        isNew: true,
        text: "Old words",
        base: paragraph("Old words"),
        replaces,
      },
    },
    { type: "editText", text: laid.text, laid },
    { type: "endEdit" },
  );

describe("a retyped paragraph", () => {
  it("takes the place of the line edits in it, and one undo brings them back", () => {
    expect(start.objects.map((o) => o.id)).toEqual(["a"]);
    const done = typed(paragraph("New words"), ["a"]);
    expect(done.objects).toEqual([paragraph("New words")]);
    expect(done.selected).toEqual(["p"]);
    const undone = run(done, { type: "undo" });
    expect(undone.objects).toEqual(start.objects);
    expect(run(undone, { type: "redo" }).objects).toEqual(done.objects);
  });

  it("left as it was, it changes nothing and leaves the line edits alone", () => {
    const done = typed(paragraph("Old words"), ["a"]);
    expect(done.objects).toBe(start.objects);
    expect(done.history).toBe(start.history);
  });

  it("typed back to the page's words, it is gone, in one step", () => {
    const done = typed(paragraph("New words"));
    const back = run(
      done,
      {
        type: "startEdit",
        edit: {
          id: "p",
          isNew: false,
          text: "New words",
          base: paragraph("New words"),
        },
      },
      { type: "editText", text: "Old words", laid: paragraph("Old words") },
      { type: "endEdit" },
    );
    expect(back.objects.map((o) => o.id)).toEqual(["a"]);
    expect(back.said.message).toBe("Original paragraph restored");
    expect(run(back, { type: "undo" }).objects).toEqual(done.objects);
  });

  it("says what is wrong with it when it is finished", () => {
    expect(typed(paragraph("New words")).said.message).toBe(
      "Paragraph edited.",
    );
    expect(
      typed(paragraph("New words", { warning: "over text" })).said.message,
    ).toMatch(/runs over the text below/);
    expect(
      typed(paragraph("New words", { warning: "off the page" })).said.message,
    ).toMatch(/off the page.*shorter/);
    expect(typed(paragraph("")).said.message).toBe("Paragraph deleted");
  });

  it("laid out again when its font comes, it is no undo step", () => {
    const done = typed(
      paragraph("New words", { face: { kind: "asking", label: "" } }),
    );
    const laid = paragraph("New words", { kept: 0, width: 80 });
    const again = run(done, { type: "relaid", edits: [laid] });
    expect(again.objects).toContain(laid);
    expect(again.history).toBe(done.history);
    expect(run(again, { type: "undo" }).objects).toEqual(start.objects);
  });
});
