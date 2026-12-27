// @native-canvas
import { describe, expect, it } from "vitest";
import {
  cellsOf,
  INDIC_LINES,
  indicFile,
  type IndicFile,
} from "@/tests/indic-lines";
import { draw, dark, SCALE, wordsOn, type Rect } from "@/tests/ink-words";
import { moved, rewritten } from "@/tests/named-letters-page";
import { legacyReader, removeFound } from "@/tests/redact-page";
import { findTextMatches, readRedactText } from "./redact-find";
import { extractPdfText } from "./text";

/**
 * The last letters of a word, and the letters beside a gap in it. Shapes of
 * Telugu and Kannada without a width hang over the end of their cell by up to
 * 0.6 em, so the ink of a word can end far behind its last glyph.
 */
const EXACT = { matchCase: true, wholeWord: false };
const LEAN = 0.333;
/** The edge of a drawn letter is a pixel wide. */
const E = 1 / SCALE;

/** The page with each line leaning, as Word draws italic in Nirmala UI. */
const leaning = (bytes: Uint8Array) =>
  rewritten(bytes, /\b1 0 0 1 ([\d.]+ [\d.]+) Tm/g, `1 0 ${LEAN} 1 $1 Tm`);

const [COS, SIN] = [Math.cos(Math.PI / 15), Math.sin(Math.PI / 15)];
/** The page turned by 12 degrees, on one that has room for it. */
const turnOf = (height: number) =>
  [COS, SIN, -SIN, COS, height * SIN, 0] as const;
const turned = (bytes: Uint8Array, height: number) =>
  moved(bytes, turnOf(height), [height * 1.2, height * 1.2]);

/** Where the lines of the page stand, from the top. */
const baselines = async (bytes: Uint8Array) => {
  const { pages } = await readRedactText(bytes, legacyReader);
  const all = pages[0]!.runs.map((run) => run.transform[5]!);
  return [...new Set(all)].sort((a, b) => b - a);
};

describe.each<[IndicFile, "upright" | "leaning" | "turned", number]>([
  ["word-telugu-names", "upright", 13],
  ["word-kannada-names", "upright", 14],
  ["word-brackets", "upright", 30],
  ["chrome-telugu-names", "upright", 39],
  ["chrome-telugu-names", "turned", 39],
  ["word-kannada-names", "turned", 14],
  ["word-telugu-names", "leaning", 13],
  ["word-kannada-names", "leaning", 14],
  ["word-brackets", "leaning", 30],
])("%s, %s", (name, how, least) => {
  it("all the ink of every word that is found is covered, and no other", async () => {
    const plain = indicFile(name);
    const page = await draw(plain);
    const words = wordsOn(page, INDIC_LINES[name]);
    const at = await baselines(plain);
    const lean = how === "leaning" ? LEAN : 0;
    // Told from the upright page, on which no word stands over the next one.
    const inked = words.map((word) => {
      const middle = (page.height - (word.y[0] + word.y[1]) / 2) / SCALE;
      const base = at.reduce((a, b) =>
        Math.abs(b - middle) < Math.abs(a - middle) ? b : a,
      );
      const out: [number, number][] = [];
      for (let y = word.y[0]; y < word.y[1]; y++)
        for (let x = word.x[0]; x < word.x[1]; x++) {
          if (!dark(page, x, y)) continue;
          const v = (page.height - y - 0.5) / SCALE;
          const u = (x + 0.5) / SCALE + lean * (v - base);
          const [a, b, c, d, e, f] = turnOf(page.height / SCALE);
          out.push(
            how === "turned" ? [a * u + c * v + e, b * u + d * v + f] : [u, v],
          );
        }
      return out;
    });
    const outside = (i: number, rects: readonly Rect[]) =>
      inked[i]!.filter(
        ([x, y]) =>
          !rects.some(
            (r) =>
              x >= r.x - E &&
              x <= r.x + r.width + E &&
              y >= r.y - E &&
              y <= r.y + r.height + E,
          ),
      ).length;

    const change = { upright: null, leaning, turned }[how];
    const bytes = change ? await change(plain, page.height / SCALE) : plain;
    const index = await readRedactText(bytes, legacyReader);
    const bare: string[] = [];
    const over: string[] = [];
    let found = 0;
    for (const [i, { text }] of words.entries()) {
      const { matches } = findTextMatches(index, text, EXACT);
      if (matches.length === 0) continue;
      found++;
      const rects = matches.flatMap((m) => m.rects);
      expect(inked[i]!.length, text).toBeGreaterThan(5);
      if (outside(i, rects) > 3) bare.push(`${text}: ${outside(i, rects)}`);
      for (const k of [i - 1, i + 1]) {
        const next = words[k];
        if (!next || next.y !== words[i]!.y || next.text.includes(text))
          continue;
        const all = inked[k]!.length;
        // An upright box over such a word has its neighbour's corner in it;
        // and in "(কোন) [দোকান]" the first ")" is as near to the "[" as a letter.
        const near = name === "word-brackets";
        const some = change ? (near ? 0.2 : 0.13) : near ? 0.1 : 0.03;
        if (all - outside(k, rects) > all * some)
          over.push(
            `${text} on ${next.text}: ${all - outside(k, rects)}/${all}`,
          );
      }
    }
    expect(found).toBeGreaterThanOrEqual(least);
    expect({ bare, over }).toEqual({ bare: [], over: [] });
  }, 60_000);
});

describe("a word that is taken out of a leaning line", () => {
  it("is gone, and the words beside it are not", async () => {
    const bytes = await leaning(indicFile("word-telugu-names"));
    const index = await readRedactText(bytes, legacyReader);
    const [match] = findTextMatches(index, "లక్ష్మి", EXACT).matches;
    const out = await removeFound(bytes, [match!]);
    const { text } = await extractPdfText(out.bytes, legacyReader);
    expect(text).not.toContain("లక్ష్మి");
    for (const word of ["పేరు", "వయస్సు", "ముప్పై"])
      expect(text).toContain(word);
  }, 60_000);
});

/**
 * What fills the gaps between the boxes of such a word is upright, as every
 * box is, and has corners over the words beside it. It is only painted.
 */
describe("a word that is taken out of a line that leans by 30 or 45 degrees", () => {
  const lettersLeft = async (bytes: Uint8Array, word: string) => {
    const index = await readRedactText(bytes, legacyReader);
    const { matches } = findTextMatches(index, word, EXACT);
    expect(matches, word).toHaveLength(1);
    return (await cellsOf((await removeFound(bytes, matches)).bytes)).length;
  };

  it.each<[IndicFile, number, string]>([
    ["chrome-noto", 30, "স্বাস্থ্য"],
    ["chrome-noto", 30, "ব্রহ্মাণ্ড"],
    ["chrome-noto", 45, "স্বাস্থ্য"],
    ["chrome-table-kannada", 30, "ಮೈಸೂರು"],
  ])(
    "%s, %d degrees: without %s as many letters are left as on a level line",
    async (name, degrees, word) => {
      const plain = indicFile(name);
      const angle = (degrees * Math.PI) / 180;
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      const steep = await moved(
        plain,
        [cos, sin, -sin, cos, 842 * sin, 0],
        [1500, 1500],
      );
      const level = await lettersLeft(plain, word);
      expect(level).toBeLessThan((await cellsOf(plain)).length);
      expect(await lettersLeft(steep, word)).toBe(level);
    },
    60_000,
  );
});

it("a search does not go over every letter of the page for each match", async () => {
  const index = await readRedactText(
    indicFile("chrome-telugu-names"),
    legacyReader,
  );
  const page = index.pages[0]!;
  let looks = 0;
  const runs = page.runs.map(
    (run) =>
      new Proxy(run, {
        get(target, key, self) {
          if (key === "charBoxes") looks++;
          return Reflect.get(target, key, self) as unknown;
        },
      }),
  );
  const watched = { ...index, pages: [{ ...page, runs }] };
  const { matches } = findTextMatches(watched, "రు", EXACT);
  expect(runs.length).toBeGreaterThan(50);
  expect(matches.length).toBeGreaterThan(3);
  // Once for the page, and a few times for each match.
  expect(looks).toBeGreaterThanOrEqual(runs.length);
  expect(looks).toBeLessThan(runs.length + matches.length * 12);
});
