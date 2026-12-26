// @native-canvas
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import printed from "@/tests/fixtures/named-letters/lines.json";
import {
  moved,
  pageOf,
  rewritten,
  says,
  withoutNames,
} from "@/tests/named-letters-page";
import { renderPdfPages, type RenderedPage } from "@/tests/pdf-render";
import type { RedactionRect } from "./redact-defaults";
import {
  detectPersonalData,
  findTextMatches,
  readRedactText,
} from "./redact-find";
import { redactPdfByRemoval } from "./redact-remove";
import { extractPdfText, type PdfTextReader } from "./text";

/**
 * Find and Detect on Bengali and Hindi from Chrome, judged by the ink.
 *
 * Until 2026-12-26 Find looked only at what pdf.js gives for each shape. A
 * joined letter gives nothing, and "মূল্য" had "No matches" while it stood on
 * the page. What the letters are is in the file, beside the shapes.
 */
const legacy = (() =>
  import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfTextReader;
const fixture = (name: string) =>
  new Uint8Array(readFileSync(`src/tests/fixtures/named-letters/${name}.pdf`));

const SCALE = 3;
type Rect = { x: number; y: number; width: number; height: number };
type Span = [number, number];

const draw = async (bytes: Uint8Array): Promise<RenderedPage> => {
  const { width, height } = (await PDFDocument.load(bytes))
    .getPage(0)
    .getSize();
  const side = Math.max(width, height) * SCALE;
  return (await renderPdfPages(bytes, side, { standardFonts: true }))[0]!;
};
const dark = (page: RenderedPage, x: number, y: number) =>
  page.data[(y * page.width + x) * 4]! < 160;

/** Runs of `size` places that have ink, with the widest `parts` - 1 gaps out. */
function spans(size: number, ink: (at: number) => boolean, parts: number) {
  const runs: Span[] = [];
  for (let at = 0; at < size; at++) {
    if (!ink(at)) continue;
    const last = runs.at(-1);
    if (last && last[1] === at) last[1]++;
    else runs.push([at, at + 1]);
  }
  const gaps = runs.slice(1).map((r, i) => r[0] - runs[i]![1]);
  const least = [...gaps].sort((a, b) => b - a)[parts - 2] ?? Infinity;
  const out: Span[] = [];
  runs.forEach((run, i) => {
    if (i === 0 || gaps[i - 1]! >= least) out.push([...run]);
    else out.at(-1)![1] = run[1];
  });
  return out;
}

interface Word {
  text: string;
  x: Span;
  y: Span;
}

/** Every word of `lines` and where its ink is, in pixels. */
function wordsOn(page: RenderedPage, lines: readonly string[]): Word[] {
  const { width, height } = page;
  const some = (n: number, is: (i: number) => boolean) => {
    for (let i = 0; i < n; i++) if (is(i)) return true;
    return false;
  };
  const rows = spans(
    height,
    (y) => some(width, (x) => dark(page, x, y)),
    lines.length,
  );
  expect(rows).toHaveLength(lines.length);
  return lines.flatMap((line, i) => {
    const [top, bottom] = rows[i]!;
    const texts = line.split(" ");
    const columns = spans(
      width,
      (x) => some(bottom - top, (y) => dark(page, x, top + y)),
      texts.length,
    );
    expect(columns, line).toHaveLength(texts.length);
    return texts.map((text, k) => ({ text, x: columns[k]!, y: rows[i]! }));
  });
}

/** Of a word's ink: how much there is, and how much of it `rects` cover. */
function covered(page: RenderedPage, { x, y }: Word, rects: readonly Rect[]) {
  let all = 0;
  let under = 0;
  for (let py = y[0]; py < y[1]; py++)
    for (let px = x[0]; px < x[1]; px++) {
      if (!dark(page, px, py)) continue;
      all++;
      const at = [
        (px + 0.5) / SCALE,
        (page.height - py - 0.5) / SCALE,
      ] as const;
      if (
        rects.some(
          (r) =>
            at[0] >= r.x &&
            at[0] <= r.x + r.width &&
            at[1] >= r.y &&
            at[1] <= r.y + r.height,
        )
      )
        under++;
    }
  return { all, under };
}

const EXACT = { matchCase: true, wholeWord: false };
/** A stroke may lean over the box by a hair: one pixel in fifty. */
const HAIR = 0.02;

describe.each(["bengali", "hindi"] as const)("%s from Chrome", (name) => {
  const lines = printed[name];

  it("every word is found, and its boxes cover all of it and nothing of the words beside it", async () => {
    const bytes = fixture(name);
    const page = await draw(bytes);
    const words = wordsOn(page, lines);
    expect(words.length).toBeGreaterThan(20);
    const index = await readRedactText(bytes, legacy);
    // What Find saw until now: many of these were not found at all.
    const before = {
      ...index,
      pages: index.pages.map((p) => ({ ...p, named: undefined })),
    };
    const missed = words.filter(
      ({ text }) => findTextMatches(before, text, EXACT).matches.length === 0,
    );
    expect(missed.length).toBeGreaterThan(words.length / 3);

    for (const [i, word] of words.entries()) {
      const { matches } = findTextMatches(index, word.text, EXACT);
      const places = words.filter(({ text }) => text.includes(word.text));
      expect(matches, word.text).toHaveLength(
        places.reduce((n, p) => n + p.text.split(word.text).length - 1, 0),
      );
      expect(
        matches.some((m) => m.wide),
        word.text,
      ).toBe(false);
      for (const m of matches) expect(m.text).toBe(word.text);
      const rects = matches.flatMap((m) => m.rects);
      const own = covered(page, word, rects);
      expect(own.all, word.text).toBeGreaterThan(20);
      expect(own.all - own.under, word.text).toBeLessThan(own.all * HAIR);
      for (const next of [words[i - 1], words[i + 1]])
        if (next && !next.text.includes(word.text)) {
          const onLine = rects.filter((r) => {
            const middle = page.height - (r.y + r.height / 2) * SCALE;
            return middle >= next.y[0] && middle <= next.y[1];
          });
          expect(covered(page, next, onLine).under, word.text).toBe(0);
          // From another line, the tip of a sign that comes into the room
          // between the two (none until the boxes took half of that room).
          const { all, under } = covered(page, next, rects);
          expect(under, word.text).toBeLessThanOrEqual(all * HAIR);
        }
    }
  }, 60_000);
});

describe("removing one", () => {
  it.each([
    ["bengali", "মূল্য:"],
    ["bengali", "পরীক্ষা"],
    ["bengali", "স্কুলে"],
    ["hindi", "किताब"],
    ["hindi", "राष्ट्रीय"],
  ] as const)(
    "%s: %s goes, all other ink stays",
    async (name, query) => {
      const bytes = fixture(name);
      const before = await draw(bytes);
      const words = wordsOn(before, printed[name]);
      const index = await readRedactText(bytes, legacy);
      const { matches } = findTextMatches(index, query, EXACT);
      expect(matches).toHaveLength(1);
      const out = await redactPdfByRemoval(
        bytes,
        {
          rects: matches[0]!.rects.map((r) => ({ ...r, fromText: true })),
          fill: "white",
          verify: matches,
          loadReader: legacy,
        },
        { decodeJpeg: null },
      );
      expect(out.verified).toBe(1);
      const after = await draw(out.bytes);
      for (const word of words) {
        const everywhere = [{ x: 0, y: 0, width: 9999, height: 9999 }];
        const had = covered(before, word, everywhere).under;
        const has = covered(after, word, everywhere).under;
        if (word.text === query)
          expect(has, word.text).toBeLessThan(had * HAIR);
        else expect(has, word.text).toBe(had);
      }
      // With the box somewhere else the word is still there, and nothing is
      // saved. (pdf.js's own text never had it.)
      expect(index.pages[0]!.text).not.toContain(query);
      await expect(
        redactPdfByRemoval(
          bytes,
          {
            rects: [{ page: 1, x: 1, y: 1, width: 3, height: 3 }],
            fill: "white",
            verify: matches,
            loadReader: legacy,
          },
          { decodeJpeg: null },
        ),
      ).rejects.toThrow(/still/);
      // Neither the shapes nor what the file says of them.
      const { text } = await extractPdfText(out.bytes, legacy);
      const left = printed[name].join(" ").split(" ").length - 1;
      expect(text.split(/\s+/).filter(Boolean)).toHaveLength(left);
      expect(text).not.toContain(query);
    },
    60_000,
  );
});

/** The page of `bytes` with only the match of `text` boxed, and saved again. */
async function removed(bytes: Uint8Array, text: string) {
  const { matches } = findTextMatches(
    await readRedactText(bytes, legacy),
    text,
    EXACT,
  );
  expect(matches, text).not.toHaveLength(0);
  const out = await redactPdfByRemoval(
    bytes,
    {
      rects: matches.flatMap((m) => m.rects),
      fill: "white",
      verify: matches,
      loadReader: legacy,
    },
    { decodeJpeg: null },
  );
  return out.bytes;
}

/**
 * "Flatten every page" hides only what a box covers. Until the review of
 * 2026-12-26 the boxes of a turned or slanted line did not meet, and had no
 * room for the signs above and below it.
 */
describe("the boxes cover the ink of a line that is not level", () => {
  const { width, height } = { width: 480, height: 495 };
  type Point = [number, number];
  it.each<[string, number[], Point, (x: number, y: number) => Point]>([
    [
      "turned by 90 degrees",
      [0, 1, -1, 0, height, 0],
      [height, width],
      (x, y) => [y, height - x],
    ],
    [
      "slanted, as Chrome does for a font without an italic",
      [1, 0, 0.2, 1, 0, 0],
      [width + 100, height],
      (x, y) => [x - 0.2 * y, y],
    ],
  ])(
    "%s",
    async (_, matrix, size, back) => {
      const plain = await draw(fixture("bengali"));
      expect([plain.width, plain.height].map((n) => n / SCALE)).toEqual([
        width,
        height,
      ]);
      const words = wordsOn(plain, printed.bengali);
      const bytes = await moved(fixture("bengali"), matrix, size);
      const page = await draw(bytes);
      const index = await readRedactText(bytes, legacy);
      for (const word of words) {
        const rects = findTextMatches(index, word.text, EXACT).matches.flatMap(
          (m) => m.rects,
        );
        let all = 0;
        let bare = 0;
        for (let py = 0; py < page.height; py++)
          for (let px = 0; px < page.width; px++) {
            if (!dark(page, px, py)) continue;
            const x = (px + 0.5) / SCALE;
            const y = (page.height - py - 0.5) / SCALE;
            const [ox, oy] = back(x, y);
            const on = [ox * SCALE, plain.height - oy * SCALE] as const;
            if (on[0] < word.x[0] || on[0] > word.x[1]) continue;
            if (on[1] < word.y[0] || on[1] > word.y[1]) continue;
            all++;
            const inside = rects.some(
              (r) =>
                x >= r.x &&
                x <= r.x + r.width &&
                y >= r.y &&
                y <= r.y + r.height,
            );
            if (!inside) bare++;
          }
        expect(all, word.text).toBeGreaterThan(20);
        expect(bare, word.text).toBeLessThan(all * HAIR);
      }
    },
    60_000,
  );

  it("a box takes in the signs above and below, and half the way to the next line", async () => {
    const box = async (content: string) => {
      const index = await readRedactText(await pageOf(content), legacy);
      const { matches } = findTextMatches(index, "মূল", EXACT);
      expect(matches).toHaveLength(1);
      const [rect] = matches[0]!.rects;
      return [rect!.y, rect!.y + rect!.height] as const;
    };
    const alone = await box("BT /F 20 Tf 20 50 Td (mul) Tj ET");
    const near = await box(
      "BT /F 20 Tf 20 50 Td (mul) Tj 0 -22 Td (lll) Tj ET",
    );
    // 0.3 em more on each side of a cell that is an em high (46 to 66).
    expect(alone[0]).toBeCloseTo(40, 0);
    expect(alone[1]).toBeCloseTo(72, 0);
    // The next line ends at 44: a point of room, but always the tail of "ূ".
    expect(near[0]).toBeCloseTo(43.6, 0);
    expect(near[1]).toBeCloseTo(72, 0);
    // Letters that have no such signs keep their box.
    const latin = await readRedactText(
      await pageOf("BT /F 20 Tf 20 50 Td (Report) Tj ET"),
      legacy,
    );
    const [rect] = findTextMatches(latin, "Report", EXACT).matches[0]!.rects;
    expect(rect!.height).toBeCloseTo(20, 0);
  });
});

/**
 * Words that stood on the page and had "No matches" in the review of
 * 2026-12-26, each for another reason.
 */
describe("a word that is found however the file writes it", () => {
  const line = (inside: string) => `BT /F 20 Tf 20 50 Td ${inside} ET`;
  const find = async (bytes: Uint8Array, query: string) =>
    findTextMatches(await readRedactText(bytes, legacy), query, EXACT).matches;
  const YA = ["\u09df", "\u09af\u09bc"] as const;

  it("with letters set so far apart that they read as two words", async () => {
    // The page has names, and no space is drawn there.
    const bytes = await pageOf(
      line(`(mu) Tj 34 0 Td ${says("ল্য")} (x) Tj EMC ( m) Tj`),
    );
    const index = await readRedactText(bytes, legacy);
    expect(index.pages[0]!.named!.text).toBe("মূ ল্য ম");
    const [match, ...more] = findTextMatches(index, "মূল্য", EXACT).matches;
    expect(more).toEqual([]);
    expect(match!.text).toBe("মূল্য");
    // The gap is covered too: a sign may hang over it.
    const [first, second] = match!.rects;
    expect(first!.x + first!.width).toBeCloseTo(second!.x, 1);
    // A space that is drawn there is one.
    const drawn = await pageOf(line(`(mu ) Tj ${says("ল্য")} (x) Tj EMC`));
    expect(await find(drawn, "মূল্য")).toEqual([]);
  });

  it("with a joiner or without, and it is gone from the page and the title", async () => {
    for (const [name, query] of [
      ["র\u200d্যাব", "র্যাব"],
      ["র্যাব", "র\u200d্যাব"],
      [`জ${YA[0]}`, `জ${YA[1]}`],
      [`জ${YA[1]}`, `জ${YA[0]}`],
    ] as const) {
      const doc = await PDFDocument.load(
        await pageOf(line(`(m) Tj ${says(name)} (xx) Tj EMC`)),
      );
      doc.setTitle(`About ${query}`);
      const out = await removed(await doc.save(), query);
      const { text } = await extractPdfText(out, legacy);
      expect(text).toBe("ম");
      const title = (await PDFDocument.load(out)).getTitle()!;
      expect(title).toMatch(/^About \S+$/);
      expect(title).not.toContain("র");
      expect(title).not.toContain("জ");
    }
  }, 30_000);

  it("in shapes that have codes of the font's own, when the file names them", async () => {
    const more = { p: "\ue123", q: "ł" };
    for (const shape of ["pp", "p", "q"]) {
      const bytes = await pageOf(
        line(`(m ) Tj ${says("ল্য")} (${shape}) Tj EMC`),
        undefined,
        more,
      );
      expect(await find(bytes, "ল্য"), shape).toHaveLength(1);
    }
  });

  it("in a line of Arabic, from whichever end it is written", async () => {
    const more = { a: "ا", b: "ب", s: "س", n: "ن" };
    // "باب سان", drawn from the left, with marks and without.
    for (const content of [
      "/ReversedChars BMC (nas) Tj EMC /ReversedChars BMC ( bab) Tj EMC",
      "(nas) Tj 60 0 Td (bab) Tj",
    ]) {
      const bytes = await pageOf(line(content), undefined, more);
      expect(await find(bytes, "باب سان"), content).toHaveLength(1);
      expect(await find(bytes, "باب"), content).toHaveLength(1);
    }
  });

  it("in the order it is drawn, when the file does not name its letters", async () => {
    const more = { k: "ক", b: "ব", r: "র" };
    const bytes = await pageOf(line("(kibr mul) Tj"), undefined, more);
    const [match, ...others] = await find(bytes, "কবির");
    expect(others).toEqual([]);
    expect(match!.text).toBe("কবির");
    const out = await removed(bytes, "কবির");
    expect((await extractPdfText(out, legacy)).text).toBe("মূল");
  });
});

/**
 * What the search for a sign before its letter, and the one of each line from
 * its other end, took with them until later on 2026-12-26.
 */
describe("a word that was not asked for stays", () => {
  const line = (inside: string) => `BT /F 20 Tf 20 50 Td ${inside} ET`;

  it("where the letters stand in the order they are read, as Word writes them", async () => {
    // "বিমল মিল নামি": "মিল" as it is drawn is "িমল", and "বিমল" has that.
    const more = { b: "ব", n: "ন", a: "া" };
    const bytes = await pageOf(line("(biml mil nami) Tj"), undefined, more);
    const index = await readRedactText(bytes, legacy);
    const { matches } = findTextMatches(index, "মিল", EXACT);
    expect(matches.map((m) => [m.before, m.text])).toEqual([["বিমল ", "মিল"]]);
    // With the last word gone nothing tells the order any more, and "বিমল"
    // must not pass for a "মিল" that stayed.
    const both = [...matches, ...findTextMatches(index, "নামি", EXACT).matches];
    const out = await redactPdfByRemoval(
      bytes,
      {
        rects: both.flatMap((m) =>
          m.rects.map((r) => ({ ...r, fromText: true })),
        ),
        fill: "white",
        verify: both,
        loadReader: legacy,
      },
      { decodeJpeg: null },
    );
    expect(out.verified).toBe(2);
    expect((await extractPdfText(out.bytes, legacy)).text).toBe("বিমল");
  });

  it("in the page that Word itself saved", async () => {
    const bytes = new Uint8Array(
      readFileSync("src/tests/fixtures/bengali-lines/word.pdf"),
    );
    const [page] = (await readRedactText(bytes, legacy)).pages;
    expect(page!.text).toContain("আমি");
    expect(page!.drawnOrder).toBe(false);
  });

  it("but a sign after a space that is not drawn, or one word that begins with one, is an order as drawn", async () => {
    const more = { k: "ক", b: "ব", r: "র" };
    for (const text of [
      // A gap after the sign, which is no end of a word.
      "(ki) Tj 20 0 Td (br mul) Tj",
      "(ki il kibr) Tj",
    ]) {
      const bytes = await pageOf(line(text), undefined, more);
      const [page] = (await readRedactText(bytes, legacy)).pages;
      expect(page!.drawnOrder, page!.text).toBe(true);
    }
  });

  it("in lines of Latin on a page that has a word of Hebrew", async () => {
    const more = { A: "א", B: "ב", C: "ג" };
    const words = (last: string) =>
      `BT /F 12 Tf 20 80 Td (Fred Doe) Tj 60 0 Td (says yes) Tj -60 -20 Td (they are) Tj 80 0 Td (Jane) Tj -80 -20 Td (${last}) Tj ET`;
    const bytes = await pageOf(words("ABC"), undefined, more);
    const index = await readRedactText(bytes, legacy);
    // Health: the page is searched from the other end as well.
    expect(index.pages[0]!.back).toBeDefined();
    expect(findTextMatches(index, "Doe Jane", EXACT).matches).toEqual([]);
    expect(findTextMatches(index, "yes they", EXACT).matches).toHaveLength(1);
  });
});

describe("a file that names something else than it draws", () => {
  // Every cluster of the page says "ক".
  const lying = () =>
    rewritten(
      fixture("bengali"),
      /\/ActualText\s*(<[0-9A-Fa-f]*>|\((?:\\[\s\S]|[^\\)])*\))/g,
      "/ActualText <FEFF0995>",
    );

  it("does not hide a word that is found by its shapes", async () => {
    const honest = await readRedactText(fixture("bengali"), legacy);
    const index = await readRedactText(await lying(), legacy);
    // Health: the page does read otherwise.
    expect(index.pages[0]!.named!.text).not.toBe(honest.pages[0]!.named!.text);
    expect(index.pages[0]!.text).toBe(honest.pages[0]!.text);
    const drawn = honest.pages[0]!.text.split(/\s+/).filter(
      (w) => w && !w.includes("\0"),
    );
    expect(drawn.length).toBeGreaterThan(10);
    for (const word of drawn) {
      const { matches } = findTextMatches(index, word, EXACT);
      expect(matches.length, word).toBeGreaterThan(0);
    }
  });

  it("and it is removed only when neither reading has it any more", async () => {
    const bytes = await lying();
    const index = await readRedactText(bytes, legacy);
    const { matches } = findTextMatches(index, "টাকা", EXACT);
    expect(matches).toHaveLength(1);
    const run = (rects: Rect[]) =>
      redactPdfByRemoval(
        bytes,
        {
          rects: rects.map((r) => ({ ...r, page: 1, fromText: true })),
          fill: "white",
          verify: matches,
          loadReader: legacy,
        },
        { decodeJpeg: null },
      );
    expect((await run(matches[0]!.rects)).verified).toBe(1);
    // A box somewhere else leaves it, and nothing is saved.
    await expect(run([{ x: 1, y: 1, width: 3, height: 3 }])).rejects.toThrow();
  }, 30_000);
});

describe("a word of shapes that have no letters at all", () => {
  it("is found, and is not called removed while it stands there", async () => {
    const bytes = await pageOf(
      `BT /F 20 Tf 20 50 Td (m ) Tj ${says("মূল্য")} (xx) Tj EMC ET`,
    );
    const index = await readRedactText(bytes, legacy);
    // The shapes alone say nothing, before and after.
    expect(index.pages[0]!.text).toBe("ম \0\0");
    const { matches } = findTextMatches(index, "মূল্য", EXACT);
    expect(matches).toHaveLength(1);
    expect(matches[0]!.wide).toBeFalsy();
    const run = (rects: RedactionRect[]) =>
      redactPdfByRemoval(
        bytes,
        { rects, fill: "white", verify: matches, loadReader: legacy },
        { decodeJpeg: null },
      );
    await expect(
      run([{ page: 1, x: 200, y: 5, width: 9, height: 9 }]),
    ).rejects.toThrow(/still in the text of page 1/);
    const { bytes: out } = await run(matches[0]!.rects);
    expect((await extractPdfText(out, legacy)).text).toBe("ম");
  }, 30_000);
});

describe("one match for one place", () => {
  it("a word of joined letters is not said to cover more of its line", async () => {
    const dir = "src/tests/fixtures/bangla-text";
    const bytes = new Uint8Array(
      readFileSync(`${dir}/chromium-noto-bengali.pdf`),
    );
    const index = await readRedactText(bytes, legacy);
    const words = (
      JSON.parse(readFileSync(`${dir}/lines.json`, "utf8")) as string[]
    ).flatMap((line) => line.split(" "));
    const matches = words.map(
      (word) => findTextMatches(index, word, EXACT).matches,
    );
    expect(words.filter((_, i) => matches[i]!.length === 0)).toEqual([]);
    expect(matches.flat().filter((match) => match.wide)).toEqual([]);
  });

  it("a word that is drawn again beside itself is still a word by itself", async () => {
    const word = `(mu) Tj ${says("ল্য")} (x) Tj EMC`;
    const bytes = await pageOf(
      `BT /F 20 Tf 1 0 0 1 20 50 Tm ${word} 1 0 0 1 20.3 50 Tm ${word} ET`,
    );
    const index = await readRedactText(bytes, legacy);
    const whole = { matchCase: true, wholeWord: true };
    const { matches } = findTextMatches(index, "মূল্য", whole);
    expect(matches.length).toBeGreaterThan(0);
  });

  it("a page that is drawn twice, to look heavier, is one page", async () => {
    const twice = await rewritten(fixture("bengali"), /^[\s\S]*$/, "q $& Q $&");
    const index = await readRedactText(twice, legacy);
    const once = await readRedactText(fixture("bengali"), legacy);
    for (const word of ["মূল্য:", "রক্তচাপ", "শুক্রবার"]) {
      const look = (at: typeof index) =>
        findTextMatches(at, word, { matchCase: true, wholeWord: true }).matches;
      expect(look(once), word).toHaveLength(1);
      expect(look(index).length, word).toBeGreaterThan(0);
    }
  });

  it("a word that both readings have is listed once, with the whole cluster", async () => {
    const index = await readRedactText(fixture("bengali"), legacy);
    // No reordered or joined letter in it: both readings say "আমি" or part.
    for (const word of ["Dhaka", "University", "নম্বর", "টাকা"]) {
      const { matches } = findTextMatches(index, word, EXACT);
      expect(matches, word).toHaveLength(1);
    }
    const [cluster] = findTextMatches(index, "ক্ষ", EXACT).matches;
    const [word] = findTextMatches(index, "পরীক্ষা", EXACT).matches;
    const right = (m: typeof word) =>
      Math.max(...m!.rects.map((r) => r.x + r.width));
    // "ক্ষা" is one cluster, and half of it cannot be covered.
    expect(right(cluster)).toBeCloseTo(right(word), 0);
  });

  it("the lists come in steps, and each match in one of them", async () => {
    const index = await readRedactText(fixture("bengali"), legacy);
    const all = findTextMatches(index, "র", EXACT).matches;
    expect(all.length).toBeGreaterThan(5);
    expect(new Set(all.map((m) => m.key)).size).toBe(all.length);
    const starts = all.map((m) => Number(m.key.split(":")[1]));
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    // Going on from the third gives the third and those after it.
    const from = { page: 1, offset: starts[2]! };
    expect(
      findTextMatches(index, "র", EXACT, from).matches.map((m) => m.key),
    ).toEqual(all.slice(2).map((m) => m.key));
  });

  it("Detect lists an address on such a page once", async () => {
    const index = await readRedactText(fixture("bengali"), legacy);
    const { matches } = detectPersonalData(index, ["email"]);
    expect(matches.map((m) => [m.text, m.before])).toEqual([
      ["rahim@example.test", expect.stringContaining("যোগাযোগ করুন:")],
    ]);
  });
});

describe("letters that nothing names", () => {
  it("are counted by page, and so are words in the order they are drawn", async () => {
    // The same page from a program that says nothing beside its shapes.
    const mute = await withoutNames(fixture("bengali"));
    const { unread, pages } = await readRedactText(mute, legacy);
    const nuls = pages[0]!.text.split("\0").length - 1;
    expect(nuls).toBeGreaterThan(5);
    expect(unread.unnamed).toEqual({ count: nuls, pages: [1] });
    expect(unread.misplaced.count).toBeGreaterThan(0);
    expect(unread.misplaced.pages).toEqual([1]);
  });

  it("also when the name is no letter, or the shapes have codes of the font's own", async () => {
    const count = async (inside: string) => {
      const bytes = await pageOf(
        `BT /F 20 Tf 20 50 Td (m ) Tj ${inside} ET`,
        undefined,
        { p: "\ue123" },
      );
      return (await readRedactText(bytes, legacy)).unread.unnamed.count;
    };
    for (const name of [".", "\u200b", " "])
      expect(await count(`${says(name)} (xx) Tj EMC`), name).toBe(2);
    expect(await count("(pp) Tj")).toBe(2);
    expect(await count(`${says("ল্য")} (pp) Tj EMC`)).toBe(0);
    // A bullet or an icon by itself is no letter.
    expect(await count("( p mul) Tj")).toBe(0);
  });

  it("no correct word is called one with its vowel sign before its letter", async () => {
    const words =
      "স্ত্রী কিছু ড়েফ হৃদয়ে किताब ज़िला फ़िर ਕਿਤਾਬ ਸ਼ਿਵ કિતાબ ଓଡ଼ିଆ ତେଲ தமிழ் கொண்டு ചൈന കേരളം පේනවා කොළඹ ရေ ကျေးဇူး ကြွေ ပြေ ខ្មែរ ប៉េង ស៊េរី ប៉ែត ស្រី เปิด แต่ ไทย";
    const typed = [...new Set(words)].filter((ch) => ch !== " ");
    // Each letter as a shape of its own, its codes from "!" on.
    const code = (i: number) => String.fromCharCode(0x21 + i);
    expect(typed.length).toBeLessThan(0xff - 0x21);
    const more = Object.fromEntries(typed.map((ch, i) => [code(i), ch]));
    const text = [...words].map((ch) =>
      ch === " " ? " " : code(typed.indexOf(ch)),
    );
    const hexed = text
      .map((ch) => ch.charCodeAt(0).toString(16).padStart(2, "0"))
      .join("");
    const count = async (hex: string) => {
      const bytes = await pageOf(
        `BT /F 1 Tf 5 50 Td <${hex}> Tj ET`,
        undefined,
        more,
      );
      return (await readRedactText(bytes, legacy)).unread.misplaced.count;
    };
    expect(await count(hexed)).toBe(0);
    // Control: the sign of "কিছু" first.
    const at = (ch: string) => (0x21 + typed.indexOf(ch)).toString(16);
    expect(await count(`${at("ি")}${at("ছ")}`)).toBe(1);
  });

  it.each(["bengali", "hindi"])("%s has none", async (name) => {
    const { unread } = await readRedactText(fixture(name), legacy);
    expect(unread.unnamed.count + unread.misplaced.count).toBe(0);
  });
});
