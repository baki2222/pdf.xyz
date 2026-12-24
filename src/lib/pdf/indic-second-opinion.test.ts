import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FontkitGlyph } from "fontkit";
import {
  BENGALI_WORDS,
  HINDI_WORDS,
  REPH_AFTER_SHORT_I,
} from "@/tests/indic-words";
import { fontPack } from "./font-packs";
import { create } from "./fontkit-by-script";
import { readNotoTtf } from "./noto-source";

/**
 * Bengali and Hindi words against what CHROMIUM draws for them.
 *
 * `cluster-glyphs.test.ts` holds the saved file to the font package's own
 * offsets, so it cannot see the package being wrong. It was: a reph after a
 * short i was drawn on the letter before its own ("nirman" as "rniman",
 * 2026-12-23), and every test agreed with it. The glyphs in
 * `fixtures/chromium-indic-glyphs` come from another shaper, HarfBuzz.
 */

/** Records the fixture; run it again when a word is added. */
const MAKE = "src/tests/fixtures/chromium-indic-glyphs/make.mts";
const RECORDED = JSON.parse(
  readFileSync(
    path.resolve("src/tests/fixtures/chromium-indic-glyphs/glyphs.json"),
    "utf8",
  ),
) as Record<"bengali" | "latin", Record<string, string>>;

type Placed = [id: number, x: number, y: number];
interface Part {
  glyph: FontkitGlyph;
  dx: number;
  dy: number;
}

const fonts = {
  bengali: create!(readNotoTtf(fontPack("bengali"))),
  latin: create!(readNotoTtf(fontPack("latin"))),
};

/** Every glyph with ink that `text` is drawn with, and where it stands. */
function drawn(face: keyof typeof fonts, text: string) {
  const { glyphs, positions } = fonts[face].layout(text);
  const ink: Placed[] = [];
  let pen = 0;
  glyphs.forEach((glyph, i) => {
    const { xOffset, yOffset, xAdvance } = positions[i]!;
    const { parts } = glyph as FontkitGlyph & { parts?: Part[] };
    for (const { glyph: own, dx, dy } of parts ?? [{ glyph, dx: 0, dy: 0 }])
      if (own.path.commands.length > 0)
        ink.push([own.id, pen + xOffset + dx, yOffset + dy]);
    pen += xAdvance;
  });
  return { ink: inOrder(ink), width: pen };
}

/** By glyph, then place: the two shapers list marks in different orders. */
const inOrder = (ink: Placed[]) =>
  ink.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);

const recorded = (value: string) =>
  inOrder(value.split(" ").map((g) => g.split(/[@,]/).map(Number) as Placed));

/** The same glyphs, each within 2 thousandths of an em. */
const agree = (a: readonly Placed[], b: readonly Placed[]) =>
  a.length === b.length &&
  a.every(
    ([id, x, y], i) =>
      id === b[i]![0] &&
      Math.abs(x - b[i]![1]) <= 2 &&
      Math.abs(y - b[i]![2]) <= 2,
  );

const s = String.fromCodePoint;
/**
 * Where the two differ and the word is still the word. The first: a typed
 * joiner between two letters keeps them 74 units further apart here. The
 * second is no word: a browser puts a dotted circle before a stray vowel sign.
 */
const DIFFERENT = {
  bengali: [] as string[],
  latin: [s(0x915, 0x94d, 0x200d, 0x92f, 0x93e), s(0x905, 0x949)],
};

describe.each([
  ["bengali", BENGALI_WORDS],
  ["latin", HINDI_WORDS],
] as const)("the words in the %s face", (face, words) => {
  it("are the glyphs Chromium draws, where it draws them", () => {
    // Health: every word is recorded, with something to compare.
    expect(Object.keys(RECORDED[face]).sort(), MAKE).toEqual(
      [...new Set(words)].sort(),
    );
    expect(words.length).toBeGreaterThan(200);
    const wrong = words.filter(
      (word) => !agree(drawn(face, word).ink, recorded(RECORDED[face][word]!)),
    );
    expect(wrong).toEqual(DIFFERENT[face]);
  });
});

describe("a reph after a letter with the short i sign", () => {
  const letters = (base: number) =>
    Array.from({ length: 0x25 }, (_, i) => s(base + 0x15 + i)).filter((c) =>
      /\p{L}/u.test(c),
    );

  it.each([
    ["bengali", 0x980, 32],
    ["latin", 0x900, 37],
  ] as const)(
    "stands over its own letter, for every pair in the %s face",
    (face, base, many) => {
      const all = letters(base);
      expect(all).toHaveLength(many);
      const reph = s(base + 0x30, base + 0x4d);
      const wrong: string[] = [];
      for (const first of all) {
        const a = drawn(face, first + s(base + 0x3f));
        for (const second of all) {
          const b = drawn(face, reph + second);
          const both = drawn(face, first + s(base + 0x3f) + reph + second);
          const want = inOrder([
            ...a.ink,
            ...b.ink.map(([id, x, y]): Placed => [id, x + a.width, y]),
          ]);
          if (!agree(both.ink, want)) wrong.push(first + second);
        }
      }
      expect(wrong).toEqual([]);
    },
    30_000,
  );

  it("leaves two letters two glyphs, not one for most of the word", () => {
    // The wrong rule also tied the letters together: the glyph of the first
    // drew the ink of the second as well.
    for (const word of REPH_AFTER_SHORT_I) {
      const { glyphs } = fonts.bengali.layout(word);
      const most = Math.max(
        ...glyphs.map((g) => (g as { parts?: Part[] }).parts?.length ?? 1),
      );
      expect(most, word).toBeLessThanOrEqual(4);
    }
  });
});
