// @vitest-environment node
// @native-canvas
import { afterEach, describe, expect, it, vi } from "vitest";
import { CONTROL } from "@/tests/hostile/conversion-out.fixtures";
import { openEditorPdf } from "./editor/page-render";
import { createThumbnailRenderer } from "./render";

/**
 * A preview that is cancelled while pdf.js reads the page must not be drawn.
 * Both of these asked before that wait and not after it, so each page the
 * reader had scrolled past was drawn all the same (2026-12-24).
 */
const openers = {
  "a thumbnail": async () => {
    const pdf = await createThumbnailRenderer(CONTROL());
    return {
      draw: (signal: AbortSignal) => pdf.renderPage(0, { signal }),
      close: () => pdf.destroy(),
    };
  },
  "a page in the editor": async () => {
    const pdf = await openEditorPdf(CONTROL());
    return {
      draw: (signal: AbortSignal) => pdf.render(0, 1, 1, signal),
      close: () => pdf.destroy(),
    };
  },
};

afterEach(() => vi.unstubAllGlobals());

describe.each(Object.entries(openers))("%s", (_, open) => {
  it.each([true, false])(
    "cancelled while its page is read: %s",
    async (stop) => {
      // Drawing starts with a canvas. This one cannot be drawn on, and both
      // paths then answer null.
      const createElement = vi.fn(() => ({ width: 0, height: 0 }));
      vi.stubGlobal("document", { createElement });
      const { draw, close } = await open();
      try {
        const cancel = new AbortController();
        const drawn = draw(cancel.signal);
        expect(createElement).not.toHaveBeenCalled();
        if (stop) cancel.abort();
        expect(await drawn).toBeNull();
        expect(createElement.mock.calls.length > 0).toBe(!stop);
      } finally {
        await close();
      }
    },
  );
});
