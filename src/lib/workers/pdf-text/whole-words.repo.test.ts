// @native-canvas
/**
 * Every PDF among this repository's test files, found by walking the folder:
 * only a page with an Indian script comes out changed (2026-12-27).
 *
 * Nobody recorded poppler's answer to most of them, so its cuts are made here
 * from the glyphs (`popplerCuts`). The first test is how far that is true.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  type BoxedWord,
  cutWordsPages,
  popplerCuts,
  wordsOf,
} from "@/tests/cut-words";
import { readDrawnGlyphs } from "./drawn-glyphs";
import { wholeWords } from "./whole-words";

const FIXTURES = "src/tests/fixtures";
const INDIC = /[\u0900-\u0dff]/u;

/** The part of `some` that start where one of `others` does. */
const found = (some: readonly BoxedWord[], others: readonly BoxedWord[]) =>
  some.filter((w) =>
    others.some(
      (o) => Math.abs(w.x0 - o.x0) < 0.6 && Math.abs(w.y0 - o.y0) < 8,
    ),
  ).length / some.length;

describe("the PDFs of this repository", () => {
  it("HEALTH: the stand-in cuts where the recorded poppler did", async () => {
    const pages = cutWordsPages().filter(
      (p) => p.name !== "library-one-object",
    );
    expect(pages.length).toBeGreaterThanOrEqual(10);
    for (const { name, bytes, xhtml } of pages) {
      const recorded = wordsOf(xhtml);
      const made = wordsOf(await popplerCuts(bytes));
      // Nearly every one of its words, and few that it did not have.
      expect(found(recorded, made), name).toBeGreaterThan(0.95);
      expect(found(made, recorded), name).toBeGreaterThan(0.6);
    }
  });

  const changed: string[] = [];
  const without: string[] = [];
  const files = (readdirSync(FIXTURES, { recursive: true }) as string[])
    .filter((name) => name.endsWith(".pdf"))
    .sort();
  // In parts: all of them together are too long for one test on a busy machine.
  const PARTS = [0, 1, 2, 3, 4, 5];
  it.each(PARTS)(
    "change only where a page has an Indian script, and lose no letter (part %i)",
    async (part) => {
      for (const name of files.filter((_, i) => i % PARTS.length === part)) {
        const bytes = new Uint8Array(readFileSync(path.join(FIXTURES, name)));
        // One that needs a password never gets this far: poppler refuses it.
        const xhtml = await popplerCuts(bytes).catch(() => null);
        if (xhtml === null) continue;
        const answer = await wholeWords(xhtml, bytes, {
          deadline: Date.now() + 60_000,
          read: readDrawnGlyphs,
        });
        const before = wordsOf(xhtml).map((w) => w.text);
        const after = wordsOf(answer.xhtml).map((w) => w.text);
        if (!before.some((w) => INDIC.test(w))) {
          expect(answer.xhtml, name).toBe(xhtml);
          without.push(name);
          continue;
        }
        if (answer.xhtml !== xhtml) changed.push(name);
        expect([...after.join("")].sort(), name).toEqual(
          [...before.join("")].sort(),
        );
        // No word without such a letter is made of two.
        for (const word of after.filter((w) => !INDIC.test(w)))
          expect(before, name).toContain(word);
      }
    },
    60_000,
  );

  it("HEALTH: most have no such page, and many change", () => {
    // 50 of 188 changed when this was written.
    expect(without.length).toBeGreaterThanOrEqual(100);
    expect(changed.length).toBeGreaterThanOrEqual(40);
    const named = changed.map((name) => name.split(path.sep).join("/"));
    for (const file of [
      "bangla-text/chromium-noto-bengali.pdf",
      "bengali-lines/chrome-words.pdf",
      "bengali-lines/chrome.pdf",
      "named-letters/bengali.pdf",
      "named-letters/hindi.pdf",
    ])
      expect(named).toContain(file);
  });
});
