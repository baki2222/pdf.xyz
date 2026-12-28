/**
 * Where the keyboard goes when the pages of the editor are what is worked on:
 * the page view, which Enter, Escape, the arrow keys and Delete act on.
 */

/**
 * A press on a page that picks or places an item takes the focus with it. A
 * tool's button that kept it had Enter; an answer of the form that kept it
 * had Backspace: the item on show was to go, and a letter of the answer went
 * (2026-12-28). An item of the page may keep it.
 */
export function focusPagesOf(view: HTMLElement | null): void {
  const active = document.activeElement;
  if (view?.contains(active) && !active?.closest("[data-file-field]")) return;
  view?.focus({ preventScroll: true });
}

/**
 * Out of a box on a page, back to the pages. Losing the focus is what finishes
 * the text; with only `done`, the focus went with the box, to the top of the
 * site, and the next Tab was lost for somebody who works by keyboard.
 */
export function leaveToPages(box: HTMLElement, done: () => void): void {
  const view = box.closest<HTMLElement>("[data-editor-viewport]");
  if (view) view.focus({ preventScroll: true });
  else done();
}
