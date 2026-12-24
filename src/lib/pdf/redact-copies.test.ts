// @native-canvas
import { describe, expect, it } from "vitest";
import { renderPdfPages } from "@/tests/pdf-render";
import {
  findOn,
  hebrew,
  legacyReader,
  lettersOf,
  redactPage,
  removeFound,
} from "@/tests/redact-page";
import { readRedactText, type FoundText } from "./redact-find";

/**
 * Where Find puts its boxes when a line is drawn more than once, as programs do
 * for weight, for a shadow or for an outline: every copy of the found word is
 * under the box, and nothing of the words beside it.
 */

const LINE = "Bill 4111 Hill mmm Anna Will iii";
const at = (x: number, y: number, text = LINE, font = "F") =>
  `BT /${font} 12 Tf ${x} ${y} Td (${text}) Tj ET`;
const COPIES: Record<string, string> = {
  "in one text object": `BT /F 12 Tf 30 50 Td (${LINE}) Tj 0.3 0 Td (${LINE}) Tj ET`,
  "in two text objects": `${at(30, 50)} ${at(30.4, 50)}`,
  "at one place": `${at(30, 50)} ${at(30, 50)}`,
  "three times": `${at(30, 50)} ${at(30.3, 50)} ${at(30, 50.3)}`,
  "as a shadow": `${at(31, 49)} ${at(30, 50)}`,
  "as a shadow farther off": `${at(34, 47)} ${at(30, 50)}`,
  "in italics": `${at(30, 50, LINE, "I")} ${at(30.3, 50, LINE, "I")}`,
};

const SCALE = 4;
/** The page's pixels, in the font pdf.js brings: the same on every computer. */
const drawn = async (bytes: Uint8Array) =>
  (await renderPdfPages(bytes, 400 * SCALE, { standardFonts: true }))[0]!;

/**
 * Dark pixels of the page outside `matches`' boxes, by column in points: all
 * of them, or only those that `others` does not have.
 */
async function inkOutside(
  bytes: Uint8Array,
  matches: readonly FoundText[],
  others?: Uint8Array,
) {
  const { width, height, data } = await drawn(bytes);
  const expected = others && (await drawn(others)).data;
  const columns = new Map<number, number>();
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      if (data[at]! >= 160) continue;
      if (expected && expected[at]! <= data[at]! + 30) continue;
      const px = x / SCALE;
      const py = (height - y) / SCALE;
      const under = matches.some((m) =>
        m.rects.some(
          (r) =>
            px >= r.x - 0.4 &&
            px <= r.x + r.width + 0.4 &&
            py >= r.y - 0.4 &&
            py <= r.y + r.height + 0.4,
        ),
      );
      if (!under) columns.set(x, (columns.get(x) ?? 0) + 1);
    }
  return columns;
}

/** The same page with a gap where the word stood in each copy. */
async function without(query: string, content: string) {
  const { StandardFonts, PDFDocument } = await import("pdf-lib");
  const font = await (
    await PDFDocument.create()
  ).embedFont(
    content.includes("/I ")
      ? StandardFonts.TimesRomanItalic
      : StandardFonts.Helvetica,
  );
  const gap = [...query].reduce(
    (w, c) => w + font.widthOfTextAtSize(c, 1e3),
    0,
  );
  const [before, after] = LINE.split(query);
  return redactPage(
    content.replaceAll(`(${LINE}) Tj`, `[(${before}) ${-gap} (${after})] TJ`),
  );
}

describe.each(Object.keys(COPIES))("a line drawn more than once, %s", (how) => {
  it.each(["Bill", "4111", "Hill", "mmm", "Will", "iii"])(
    "Find %s boxes that word in every copy, and no other",
    async (query) => {
      const bytes = await redactPage(COPIES[how]!);
      const matches = await findOn(bytes, query);
      expect(matches).toHaveLength(how === "three times" ? 3 : 2);
      expect(matches.every((m) => !m.wide)).toBe(true);

      // What "Flatten every page" paints over: the ink of the word. What is
      // left is what the page has without it.
      const others = await without(query, COPIES[how]!);
      expect((await inkOutside(bytes, [], others)).size).toBeGreaterThan(10);
      expect([...(await inkOutside(bytes, matches, others)).keys()]).toEqual(
        [],
      );

      const out = await removeFound(bytes, matches);
      const copies = how === "three times" ? 3 : 2;
      expect(await lettersOf(out.bytes)).toBe(
        LINE.replace(query, "").replace(/ /g, "").repeat(copies),
      );
    },
    30_000,
  );

  it("Whole word finds a word at the end of one copy and at the start of the next", async () => {
    const bytes = await redactPage(COPIES[how]!);
    const n = how === "three times" ? 3 : 2;
    for (const query of ["Bill", "iii"])
      expect(await findOn(bytes, query, { wholeWord: true })).toHaveLength(n);
  });
});

describe("a line drawn twice word by word", () => {
  it.each(["Bill Hill", "Bill", "Hill"])(
    "%s is boxed in every copy",
    async (query) => {
      const bytes = await redactPage(
        "BT /F 12 Tf 30 50 Td (Bill) Tj 2 0 Td (Bill) Tj " +
          "30 0 Td (Hill) Tj 2 0 Td (Hill) Tj 40 0 Td (end) Tj ET",
      );
      const matches = await findOn(bytes, query);
      if (query === "Bill Hill")
        for (const x of (await inkOutside(bytes, matches)).keys())
          expect(x / SCALE).toBeGreaterThan(100);
      const out = await removeFound(bytes, matches);
      const rest = ["Bill", "Hill"].filter((word) => !query.includes(word));
      expect(await lettersOf(out.bytes)).toBe(
        `${rest.map((word) => word.repeat(2)).join("")}end`,
      );
    },
  );
});

describe("a line of which only a part is drawn again", () => {
  it("is still boxed letter by letter", async () => {
    const bytes = await redactPage(
      "BT /F 12 Tf 30 50 Td (1) Tj 0.2 0 Td (111 card 1111 end) Tj -0.2 0 Td (z) Tj ET",
    );
    const matches = await findOn(bytes, "card");
    expect(matches).toHaveLength(1);
    expect(matches[0]!.wide).toBeUndefined();
    const out = await removeFound(bytes, matches);
    expect(await lettersOf(out.bytes)).toBe("11111111endz");
  });
});

describe("a line drawn hundreds of times", () => {
  const from = (x: number, step: number, count = 300) =>
    Array.from({ length: count }, (_, i) => x + i * step);
  const lines = (xs: readonly number[]) => xs.map((x) => at(x, 50)).join(" ");
  const many = (step: number) => lines(from(30, step)) + at(30, 20, "below");

  it.each([
    ["at one place", 0],
    ["a hair farther each time", 0.003],
    ["a little farther each time", 0.015],
  ])("%s, gets one box for all of it", async (_, step) => {
    const bytes = await redactPage(many(step));
    const matches = await findOn(bytes, "4111");
    expect(matches).toHaveLength(300);
    for (const m of matches) {
      expect(m.rects).toHaveLength(1);
      expect(m.wide).toBe(true);
    }
    // One match is enough: what is drawn over it goes with it.
    expect((await inkOutside(bytes, [matches[0]!])).size).toBe(
      (await inkOutside(await redactPage(at(30, 20, "below")), [])).size,
    );
    const out = await removeFound(bytes, [matches[150]!]);
    expect(await lettersOf(out.bytes)).toBe("below");
  });

  it.each([
    ["close together", from(30, 0.003)],
    ["over a letter", from(30, 0.05)],
    ["over many letters", from(30, 0.2)],
    [
      "in two places and then between them",
      [
        ...from(30, 0.001, 100),
        ...from(36.5, 0.06, 100),
        ...from(33, 0.01, 100),
      ],
    ],
  ])(
    "a copy knows every other within half a letter, drawn %s",
    async (_, xs) => {
      const { pages } = await readRedactText(
        await redactPage(lines(xs), { size: [900, 100] }),
        legacyReader,
      );
      const runs = pages[0]!.runs.filter((run) => run.str === LINE);
      expect(runs).toHaveLength(300);
      let near = 0;
      for (const run of runs) {
        const known = new Set([run, ...(run.pile ?? []), ...run.copies]);
        for (const other of runs) {
          const apart = Math.abs(other.transform[4] - run.transform[4]);
          if (apart >= 5.99) continue;
          near++;
          if (!known.has(other)) expect.fail(`${apart} points away`);
        }
      }
      expect(near).toBeGreaterThan(300 * 50);
    },
  );

  it("keeps one list of its copies, not one for each", async () => {
    for (const step of [0, 0.003, 0.015]) {
      const index = await readRedactText(
        await redactPage(many(step)),
        legacyReader,
      );
      const runs = index.pages[0]!.runs;
      expect(runs).toHaveLength(301);
      const lists = new Set(runs.map((run) => run.pile).filter(Boolean));
      expect(lists.size).toBe(step === 0 ? 0 : 1);
      if (step === 0) expect(new Set(runs).size).toBe(2);
      for (const run of runs) expect(run.copies.length).toBeLessThan(100);
    }
  });
});

describe("a line whose letters cannot be placed one by one", () => {
  it("is boxed whole, and the match says so", async () => {
    const bytes = await redactPage("BT /H 12 Tf 30 50 Td (abcd) Tj ET", {
      resources: hebrew,
    });
    const matches = await findOn(bytes, String.fromCodePoint(0x5d1));
    expect(matches).toHaveLength(1);
    expect(matches[0]!.wide).toBe(true);
    expect([...(await inkOutside(bytes, matches)).keys()]).toEqual([]);
  });
});

describe("a match on a line of a script that is boxed whole", () => {
  it("takes no letter of the line above", async () => {
    // Two lines set close together; the lower one runs to the left.
    const bytes = await redactPage(
      "BT /F 12 Tf 30 60 Td (Above it) Tj ET BT /H 12 Tf 30 51 Td (abcd) Tj ET",
      { resources: hebrew },
    );
    const matches = await findOn(bytes, String.fromCodePoint(0x5d1));
    expect(matches).toHaveLength(1);
    const out = await removeFound(bytes, matches);
    expect(await lettersOf(out.bytes)).toBe("Aboveit");
  });
});
