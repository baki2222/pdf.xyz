"use client";

import { useLayoutEffect, useState } from "react";

/**
 * Keeps what a visitor typed, chose or ticked before React took the page.
 *
 * The server sends every tool's fields, so on a slow line they can be used
 * seconds before the page's scripts arrive. React leaves the text standing and
 * does not know of it, and the form's next change writes the old value over
 * it: measured on the live site 2026-12-24, 56 fields on 17 pages lost the web
 * address, the password or the ticked box, and the /tools search kept the
 * words and never ran. Text to PDF and Markdown to PDF alone had a cure, for
 * their one box each; this is that cure for every field of the page it stands
 * on.
 *
 * The page's fields are read DURING the first client render. Each is given
 * back through its own events as soon as React has it, so that its form hears
 * of it as if it was done now. A field nobody touched is left to the page,
 * which may have set it itself (the paper size of the visitor's region).
 *
 * HISTORY: the first version gave them back after 50 ms. A visitor who was
 * still typing lost all of it: React had emptied the box by then, and the next
 * key was taken for the latest text.
 *
 * Files have their own way in (`useDropBox`).
 */
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type Held = string | boolean;

// The tools' own: a field that a browser extension adds never becomes React's.
const FIELDS = "main :is(input:not([type=file],[type=hidden]),textarea,select)";

const ticks = (el: Field): el is HTMLInputElement =>
  el.type === "checkbox" || el.type === "radio";
const held = (el: Field): Held => (ticks(el) ? el.checked : el.value);

type Fiber = { return: Fiber | null; flags: number };
const kept = <T,>(el: Field, name: string): T | undefined => {
  const key = Object.keys(el).find((k) => k.startsWith(name));
  return key === undefined ? undefined : (el as never)[key];
};

/** What the form has in this field; undefined when it is not React's yet. */
function known(el: Field): Held | undefined {
  const props = kept<{ value?: unknown; checked?: boolean }>(
    el,
    "__reactProps$",
  );
  if (!props) return undefined;
  // React marks a field on its way through the page, and until it is done with
  // that part it lets the field's events pass by. This is its own test for it
  // (`getNearestMountedFiber`; 4096 is "Hydrating").
  let node = kept<Fiber | null>(el, "__reactFiber$");
  for (; node; node = node.return) if (node.flags & 4096) return undefined;
  const { value, checked } = props;
  if (ticks(el)) return checked ?? el.checked;
  return value === undefined ? el.value : String(value);
}

/** Does the field hold something else than the server sent it with? */
function used(el: Field): boolean {
  if (el instanceof HTMLSelectElement)
    return !el.selectedOptions[0]?.defaultSelected;
  return ticks(el)
    ? el.checked !== el.defaultChecked
    : el.value !== el.defaultValue;
}

/** The field that has the caret, and where it stood. */
type Caret = [el: Element, start: number | null, end: number | null];

/** Make React hear `want` from the field. */
function tell(el: Field, want: Held, caret?: Caret): void {
  // React passes a change on only when the field holds something else than it
  // saw there last.
  if (ticks(el)) {
    el.checked = !want;
    el.click();
    return;
  }
  // Written only where React has emptied it: a write moves the caret, and
  // breaks off a word that is being put together (Japanese, Chinese).
  if (el.value !== want) {
    el.value = want as string;
    // Null in a field that does not tell, such as a number.
    if (caret?.[0] === el && caret[1] !== null)
      (el as HTMLTextAreaElement).setSelectionRange(caret[1], caret[2]);
  }
  (el as { _valueTracker?: { setValue(v: string): void } })._valueTracker //
    ?.setValue(`${want}+`);
  el.dispatchEvent(
    new Event(el instanceof HTMLSelectElement ? "change" : "input", {
      bubbles: true,
    }),
  );
}

/** Reads the page's fields now, and gives each back when React has it. */
function keeper() {
  const early = new Map<Field, Held>();
  let caret: Caret | undefined;
  /** Only while the text is there: it stands at 0 in an emptied field. */
  const mark = () => {
    const el = document.activeElement as HTMLInputElement | null;
    if (el && early.get(el) === el.value)
      caret = [el, el.selectionStart ?? null, el.selectionEnd];
  };
  if (typeof document !== "undefined") {
    // After Back the browser fills the fields of the page it left, by their
    // order: with a file added there were more of them, and a tick can land on
    // another box. A long text is worth having back; the rest is left alone.
    const back = performance
      .getEntriesByType?.("navigation")
      .some((e) => (e as PerformanceNavigationTiming).type === "back_forward");
    for (const el of document.querySelectorAll<Field>(
      back ? "main textarea" : FIELDS,
    ))
      if (known(el) === undefined && used(el)) early.set(el, held(el));
    mark();
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const giveBack = () => {
    clearTimeout(timer);
    for (const [el, want] of [...early]) {
      const now = known(el);
      // A part of the page that React has not reached yet.
      if (now === undefined && el.isConnected) continue;
      early.delete(el);
      if (now !== undefined && now !== want) tell(el, want, caret);
    }
    if (early.size > 0) timer = setTimeout(giveBack, 50);
  };
  return {
    giveBack,
    heard({ target }: Event) {
      if (!(target instanceof Element) || !target.matches(FIELDS)) return;
      const el = target as Field;
      // React hears this one itself.
      if (known(el) !== undefined) return void early.delete(el);
      early.set(el, held(el));
      mark();
      giveBack();
    },
    mark,
    stop: () => clearTimeout(timer),
  };
}

export function EarlyFields() {
  const [{ giveBack, heard, mark, stop }] = useState(keeper);
  useLayoutEffect(() => {
    // On the way down, because React stops an event for a part of the page
    // that it has not reached yet.
    window.addEventListener("input", heard, true);
    // Such a part is looked for every 50 ms. A key does not wait for that.
    window.addEventListener("beforeinput", giveBack, true);
    document.addEventListener("selectionchange", mark, true);
    // Once React is done with this work and before anything else: what a field
    // tells it from here, it takes back.
    queueMicrotask(giveBack);
    return () => {
      window.removeEventListener("input", heard, true);
      window.removeEventListener("beforeinput", giveBack, true);
      document.removeEventListener("selectionchange", mark, true);
      stop();
    };
  }, [giveBack, heard, mark, stop]);
  return null;
}
