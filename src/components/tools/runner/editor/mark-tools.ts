import type { EditorObject } from "@/lib/pdf/editor/model";
import { markupOf, type TextMarkup } from "@/lib/pdf/editor/markup";
import type { EditorAction, Tool } from "./editor-state";

/** The text-markup tools, and the markup each places (`markup.ts`). */
export const TEXT_MARKUP_TOOLS: ReadonlyMap<Tool, TextMarkup> = new Map<
  Tool,
  TextMarkup
>([
  ["highlight", "highlight"],
  ["underline", "underline"],
  ["strikeout", "strikeout"],
]);

/**
 * What a finger that slides up or down a page does with `tool`. A mark goes
 * along the line, so there it scrolls the page, as it does with Select: the
 * tool stays on, and on a phone the page fills the screen (2026-12-28). With
 * any other tool it draws. Written out: Tailwind's own class for it brings
 * three custom properties into every page's stylesheet.
 */
export function touchOf(tool: Tool): string {
  return TEXT_MARKUP_TOOLS.has(tool) ? "[touch-action:pan-y]" : "touch-none";
}

/**
 * What follows when `tool` has put `id` on a page. A shape is picked up, and
 * the tool hands back to Select. A mark is one of many: the tool stays on for
 * the next, until another tool, Select or Escape, as the pens do.
 */
export function afterPlacing(tool: Tool, id: string): EditorAction[] {
  return TEXT_MARKUP_TOOLS.has(tool)
    ? [{ type: "select", ids: [] }]
    : [
        { type: "tool", tool: "select" },
        { type: "select", ids: [id] },
      ];
}

/**
 * The mark that a click at `p` with a markup tool is on, when it is of that
 * tool's own kind: it is picked, to change its colour or delete it. A second
 * one on the same words would only be darker.
 */
export function markPressed(
  tool: Tool,
  objects: readonly EditorObject[],
  page: number,
  p: { x: number; y: number },
): EditorObject | undefined {
  const markup = TEXT_MARKUP_TOOLS.get(tool);
  const under = objects.filter(
    (o) =>
      o.kind === "highlight" &&
      o.page === page &&
      markupOf(o) === markup &&
      (o.quads ?? [o]).some(
        (q) =>
          p.x >= q.x &&
          p.x <= q.x + q.width &&
          p.y >= q.y &&
          p.y <= q.y + q.height,
      ),
  );
  // The one on top.
  return under.at(-1);
}
