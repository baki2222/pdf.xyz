// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { focusPagesOf, leaveToPages } from "./page-focus";

/** That the editor calls these is `e2e/editor-form-answers.spec.ts`'s business. */

afterEach(() => document.body.replaceChildren());

function editor() {
  document.body.innerHTML = `
    <button id="tool">Highlight</button>
    <div id="view" data-editor-viewport tabindex="0">
      <span id="item" tabindex="0"></span>
      <input id="answer" data-file-field="town" />
      <input id="box" />
    </div>`;
  const get = (id: string) => document.getElementById(id)!;
  return { view: get("view"), get };
}

describe("a press on a page that picks or places an item", () => {
  it.each([
    ["tool", "view"],
    // Its Backspace took a letter of the answer, not the item just picked.
    ["answer", "view"],
    // The control: an item with the focus is what the keys are for already.
    ["item", "item"],
  ])("with the focus on the %s, leaves it on the %s", (from, to) => {
    const { view, get } = editor();
    get(from).focus();
    expect(document.activeElement?.id).toBe(from);
    focusPagesOf(view);
    expect(document.activeElement?.id).toBe(to);
  });
});

describe("Escape and Enter in a box on a page", () => {
  it("leave the focus on the pages, and the box is told that it lost it", () => {
    const { view, get } = editor();
    const lost = vi.fn();
    const done = vi.fn();
    get("box").addEventListener("blur", lost);
    get("box").focus();
    leaveToPages(get("box"), done);
    expect(document.activeElement).toBe(view);
    expect(lost).toHaveBeenCalledTimes(1);
    // The blur finishes the text; asked twice, it would be finished twice.
    expect(done).not.toHaveBeenCalled();
  });

  it("finish a box that is outside the pages themselves", () => {
    const { get } = editor();
    const done = vi.fn();
    leaveToPages(get("tool"), done);
    expect(done).toHaveBeenCalledTimes(1);
  });
});
