// @vitest-environment node
// @native-canvas
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { INDIC_FILES, INDIC_LINES, indicFile } from "@/tests/indic-lines";
import { pageOf, says } from "@/tests/named-letters-page";
import { legacyReader as legacy } from "@/tests/redact-page";
import { drawnSpaces, INDIC, level, type Glyph } from "./drawn-spaces";
import { namedLettersOf, SHAPED } from "./shaped-text";
import { findTextMatches, readRedactText } from "./redact-find";
import { extractPdfText, extractPdfTextItems } from "./text";

/**
 * Which spaces of a page in an Indian script are spaces.
 *
 * Until 2026-12-27 the text of these files had a space inside words like "কোন"
 * (Word) and none between "ও" and "রুটি" (Writer).
 */
const wordsOf = (text: string) =>
  text
    .normalize("NFC")
    .replace(/[\u200b-\u200f]/g, "")
    .split(/\s+/)
    .filter(Boolean);

describe("the words of a page as they were typed", () => {
  // How many are not in the text. Those that are left: conjuncts of Nirmala
  // that hang (word-reph, chrome-reph), a Telugu one, and cells that touch.
  const wrong: Record<keyof typeof INDIC_LINES, number> = {
    "word-telugu": 4,
    "word-sinhala": 0, // 1 before
    "word-bengali": 0, // 5
    "word-reph": 7, // 16
    "writer-bengali": 0, // 90
    "writer-tamil": 0,
    "chrome-reph": 4,
    "chrome-noto": 0,
    "chrome-south": 4,
    "word-south": 0, // 3
    "word-hindi": 0,
    "word-tamil": 0,
    "chrome-hindi": 0,
    "chrome-tamil": 0,
    "writer-hindi": 0,
    "writer-gujarati": 0,
    "writer-punjabi": 0,
    "writer-malayalam": 0,
    "excel-c4": 11, // 19
    "excel-narrow": 17, // 19
    "excel-tiny": 23, // 24
    "word-telugu-names": 1, // నివసిస్తున్నారు
    "chrome-telugu-names": 6, // నివసిస్తున్నారు, విద్యార్థులు
    "word-kannada-names": 1, // ಶ್ರೀನಿವಾಸ
    "word-brackets": 0,
    "word-table-hindi": 0,
    "word-table-sinhala": 0,
    "chrome-table-hindi": 0,
    "chrome-table-telugu": 0,
    "chrome-table-kannada": 0,
    "chrome-table-sinhala": 0,
  };
  it.each(INDIC_FILES)("%s", async (name) => {
    const { text } = await extractPdfText(indicFile(name), legacy);
    const typed = wordsOf(INDIC_LINES[name].join("\n"));
    expect(typed.length).toBeGreaterThan(10);
    const have = wordsOf(text);
    const missing = typed.filter((word) => {
      const at = have.indexOf(word);
      if (at >= 0) have.splice(at, 1);
      return at < 0;
    });
    expect(missing.length, missing.join(" ")).toBe(wrong[name]);
    // No word is made of what is on the page twice, or of nothing.
    expect(text).not.toContain("\0");
    if (wrong[name] === 0) expect(have).toEqual([]);
  });
});

/** A font with a width for each code, in ems. */
const fontOf = (widths: Record<number, number> = {}) =>
  ({ width: (code: number) => widths[code] ?? 0.5 }) as Glyph["show"]["font"];
const plain = fontOf();
type Spec = {
  /** Where it begins and how far the next one is, in ems. */
  x: number;
  tx?: number;
  y?: number;
  code?: number;
  font?: Glyph["show"]["font"];
  /** Drawn from the bottom of the page to the top. */
  up?: boolean;
};
const g = (
  unicode: string,
  { x, tx = 0.5, y = 0, code = 1, font = plain, up = false }: Spec,
) =>
  ({
    show: { font, fs: 10, th: 1, ctm: [1, 0, 0, 1, 0, 0] },
    glyph: {
      unicode,
      code,
      tx: tx * 10,
      tm: up ? [0, 1, -1, 0, -y * 10, x * 10] : [1, 0, 0, 1, x * 10, y * 10],
    },
  }) as unknown as Glyph;
const space = (spec: Spec) => g(" ", { code: 9, ...spec });
/** What each glyph that is called a space is. */
const areSpaces = (...all: Glyph[]) => {
  const { isSpace } = drawnSpaces(all);
  return all.filter((it) => it.glyph.unicode === " ").map(isSpace);
};

describe("a glyph that is called a space", () => {
  const [ka, ta] = [g("ক", { x: 0 }), g("ত", { x: 1 })];

  it("is one between two letters", () => {
    expect(areSpaces(ka, space({ x: 0.5 }), ta)).toEqual([true]);
    // Drawn after both of them, or up the page, it is one too.
    expect(areSpaces(ka, ta, space({ x: 0.5 }))).toEqual([true]);
    expect(
      areSpaces(
        g("ক", { x: 0, up: true }),
        space({ x: 0.5, up: true }),
        g("ত", { x: 1, up: true }),
      ),
    ).toEqual([true]);
  });

  it("is a letter when a letter stands over it, or a sign follows it", () => {
    expect(areSpaces(g("ক", { x: 0, tx: 0.7 }), space({ x: 0.5 }), ta)).toEqual(
      [false],
    );
    // One that hangs a hair over it does not make it a letter.
    expect(
      areSpaces(g("ক", { x: 0, tx: 0.55 }), space({ x: 0.5 }), ta),
    ).toEqual([true]);
    expect(areSpaces(ka, space({ x: 0.5 }), g("া", { x: 1 }))).toEqual([false]);
    // "ে" is drawn before its letter: a word may begin with it.
    expect(areSpaces(ka, space({ x: 0.5 }), g("ে", { x: 1 }))).toEqual([true]);
    // The sign is what counts, though a letter stands on the same place.
    expect(
      areSpaces(
        ka,
        space({ x: 0.5 }),
        g("ত", { x: 0.99 }),
        g("া", { x: 1.02 }),
      ),
    ).toEqual([false]);
  });

  it("is a letter when nothing comes after it on its line", () => {
    expect(areSpaces(ka, space({ x: 0.5 }))).toEqual([false]);
    expect(areSpaces(ka, space({ x: 0.5 }), g("ত", { x: 1, y: -2 }))).toEqual([
      false,
    ]);
  });

  it("is a letter before a space of another shape", () => {
    expect(
      areSpaces(ka, space({ x: 0.5, code: 8 }), space({ x: 0.7 }), ta),
    ).toEqual([false, true]);
    // Two of the same shape are two spaces.
    expect(areSpaces(ka, space({ x: 0.5 }), space({ x: 0.7 }), ta)).toEqual([
      true,
      true,
    ]);
  });

  it("is what its shape is at any other place on the page", () => {
    const tight = space({ x: 0.5, y: 3 });
    const over = g("ক", { x: 0, y: 3, tx: 0.7 });
    const after = g("ত", { x: 1, y: 3 });
    expect(areSpaces(over, tight, after)).toEqual([false]);
    expect(areSpaces(over, tight, after, ka, space({ x: 0.5 }), ta)).toEqual([
      true,
      true,
    ]);
    // Not when the shape is another one, or of another font.
    for (const other of [{ code: 8 }, { font: fontOf() }])
      expect(
        areSpaces(over, tight, after, ka, space({ x: 0.5, ...other }), ta),
      ).toEqual([false, true]);
  });

  it("is the ink of a bracket that is drawn as a blank, and not the space after it", () => {
    // Codes 7 and 9 draw nothing.
    const font = {
      ...fontOf(),
      drawsNothing: (code: number) => code === 7 || code === 9,
    } as unknown as Glyph["show"]["font"];
    const open = g("(", { x: 0, code: 7, font });
    const ta2 = g("ত", { x: 1, font });
    expect(areSpaces(open, space({ x: 0.5, code: 8, font }), ta2)).toEqual([
      false,
    ]);
    expect(areSpaces(open, space({ x: 0.5, font }), ta2)).toEqual([true]);
  });

  it("is a space on a page without an Indic letter, whatever is round it", () => {
    expect(
      areSpaces(g("a", { x: 0, tx: 0.7 }), space({ x: 0.5 }), g("b", { x: 1 })),
    ).toEqual([true]);
  });
});

describe("where a glyph ends", () => {
  const wide = fontOf({ 1: 0.9 });
  it("is by its own width, when the next one is pulled back over it", () => {
    const ka = g("ক", { x: 1, tx: 0.2, font: wide });
    expect(drawnSpaces([ka]).endOf(ka)).toBeCloseTo(9);
    expect(drawnSpaces([ka]).onLine(ka)).toMatchObject({ from: 10, to: 19 });
    // Set apart, it goes to the next one.
    const apart = g("ক", { x: 1, tx: 1.5, font: wide });
    expect(drawnSpaces([apart]).endOf(apart)).toBe(15);
  });
  it("is where the next one begins on a page without an Indic letter", () => {
    const a = g("a", { x: 1, tx: 0.2, font: wide });
    expect(drawnSpaces([a]).endOf(a)).toBe(2);
  });
});

describe("a space between two places on a line", () => {
  const all = [
    g("ক", { x: 0 }),
    g("ত", { x: 1 }),
    g("ক", { x: 2 }),
    space({ x: 1.5 }),
    space({ x: 0.5 }),
  ];
  const { between, onLine } = drawnSpaces(all);
  const next = (x: number, y = 0) => onLine(g("ত", { x, y }));

  it("is seen whenever it is drawn, and by its middle", () => {
    expect(between(5, next(1))).toBe(true); // 0.5 to 1
    expect(between(15, next(2))).toBe(true);
    expect(between(8, next(1))).toBe(false); // the middle is at 0.75
    expect(between(5, next(0.7))).toBe(false);
    expect(between(20, next(3))).toBe(false);
    expect(between(0, next(0.5))).toBe(false);
  });
  it("is on that line: a pixel up or down is, the next line is not", () => {
    expect(between(5, next(1, 0.08))).toBe(true);
    expect(between(5, next(1, -0.08))).toBe(true);
    expect(between(5, next(1, 1))).toBe(false);
  });
});

/** Helvetica at 20: k is 10 wide, t 5.6 and a space 5.6, or 0.28 em. */
const SHAPES = { y: "ু", s: " ", k: "ক", t: "ত" };
const at = (x: number, letters: string, y = 50) =>
  `1 0 0 1 ${x} ${y} Tm ${letters} `;
const page = (content: string) =>
  pageOf(`BT /F 20 Tf ${content} ET`, undefined, SHAPES);
const textOf = async (content: string) =>
  (await extractPdfText(await page(content), legacy)).text;

describe("one line", () => {
  const line = (turn: number, off = 0) => ({
    turn,
    off,
    from: 0,
    to: 9,
    em: 9,
  });
  it("is one when its direction is rounded up for a part of it", () => {
    expect(level(line(0), line(1))).toBe(true);
    expect(level(line(359), line(0))).toBe(true);
    expect(level(line(0), line(2))).toBe(false);
    expect(level(line(0), line(0, 9))).toBe(false);
  });
});

describe("the text of a page", () => {
  // On another line the same shape is a space like any other.
  const real =
    at(200, "(k) Tj", 20) + at(210, "( ) Tj", 20) + at(215.6, "(ty) Tj", 20);
  /** "ক", then "ত" at `x`, then a space at `blank`. */
  const late = (x: number, blank: number) =>
    at(60, "(k) Tj") + at(x, "(t) Tj") + at(blank, "( ) Tj") + real;

  it("keeps a narrow space that is drawn after both words, on a page with names", async () => {
    // 0.12 em is less than what is a space where words are named.
    const named = at(20, `${says("ল্য")} (x) Tj EMC`);
    expect(await textOf(named + late(72.4, 67.4))).toBe("ল্য ক ত\nক তু");
  });

  it("has none where the letters are as near as in a word", async () => {
    expect(await textOf(late(70.4, 67.2))).toBe("কত\nক তু");
  });

  it("takes the name of a shape that no table has, when that is Indic", async () => {
    const shape = (name: string) =>
      textOf(at(20, `(k) Tj ${says(name)} (\\201) Tj EMC (t) Tj`));
    expect(await shape("কো")).toBe("ককোত");
    expect(await shape("ok")).toBe("ক•ত"); // As pdf.js reads that code.
  });
});

describe("a letter that is called a space", () => {
  const unsaidOf = async (content: string) =>
    (await extractPdfTextItems(await page(content), legacy)).pages[0]!.named
      ?.unsaid;

  it("is told of, also when no letter of the page changes", async () => {
    const [box, ...more] = (await unsaidOf(at(20, "(ks) Tj")))!;
    expect(more).toEqual([]);
    expect([box!.box.x0, box!.box.x1].map(Math.round)).toEqual([30, 40]);
  });

  it("is not told of twice when the file says what its cluster is", async () => {
    expect(
      await unsaidOf(at(20, `(k) Tj ${says("কো")} (xs) Tj EMC (yk) Tj`)),
    ).toEqual([]);
  });

  /** From where to where the boxes of a found word go, without a gap. */
  const coveredBy = async (content: string, query: string) => {
    const index = await readRedactText(await page(content), legacy);
    const { matches } = findTextMatches(index, query, {
      matchCase: true,
      wholeWord: false,
    });
    expect(matches).toHaveLength(1);
    const rects = matches[0]!.rects
      .map((r) => ({ from: r.x, to: r.x + r.width, y: r.y + r.height / 2 }))
      .sort((a, b) => a.from - b.from);
    for (const { y } of rects) expect(Math.abs(y - 50)).toBeLessThan(15);
    rects
      .slice(1)
      .forEach((r, i) =>
        expect(r.from).toBeLessThanOrEqual(
          Math.max(...rects.slice(0, i + 1).map((o) => o.to)) + 0.01,
        ),
      );
    return [rects[0]!.from, Math.max(...rects.map((r) => r.to))].map(
      Math.round,
    );
  };

  it("is covered with the word that it ends, and not that of the next line", async () => {
    expect(
      await coveredBy(at(20, "(ks) Tj") + at(20, "(ts) Tj", 26), "ক"),
    ).toEqual([20, 40]);
  });

  it("is covered with room for a sign, and is itself what is taken out", async () => {
    const index = await readRedactText(await page(at(20, "(ks) Tj")), legacy);
    const { matches } = findTextMatches(index, "ক", {
      matchCase: true,
      wholeWord: false,
    });
    const last = matches[0]!.rects.at(-1)!;
    expect([last.exact!.x0, last.exact!.x1].map(Math.round)).toEqual([30, 40]);
    // A quarter of an em more than the letter, and as much as over the others.
    expect(last.height).toBeGreaterThan(last.exact!.y1 - last.exact!.y0 + 5);
    expect(last.height).toBeCloseTo(matches[0]!.rects[0]!.height, 1);
  });

  it("is covered when one of a line a little lower touches it", async () => {
    // The two stand as one, and each is on the line of its own word.
    const content =
      at(20, "(ks) Tj") + at(30, "(s) Tj", 56) + at(24, "(t) Tj", 57);
    expect(await coveredBy(content, "ত")).toEqual([24, 40]);
  });

  it("is covered in a word that is spaced out, with the gaps beside it", async () => {
    // Marks as Word has them make each letter a piece of text by itself.
    const marked = (letter: string) => `/Span BMC (${letter}) Tj EMC`;
    const word =
      at(20, marked("k")) +
      at(38, "(s) Tj") +
      at(56, marked("y")) +
      at(66, "(t) Tj");
    expect(await coveredBy(word, "কুত")).toEqual([20, 72]);
  });
});

describe("a cluster that pdf.js leaves out", () => {
  // Writer gave the "ছ" of "গাছগুলো" the code of white space in its font.
  it("is an item of its own where it is drawn, and no part of another", async () => {
    const read = await extractPdfTextItems(indicFile("writer-bengali"), legacy);
    const { drawn, named } = read.pages[0]!;
    const own = named!.drawn.filter((item) => item.str === "\0");
    expect(own).toHaveLength(3);
    expect(named!.drawn).toHaveLength(drawn.length + 3);
    const placeOf = (item: { transform?: unknown }) =>
      item.transform as number[];
    const styles = new Set(drawn.map((item) => item.fontName));
    for (const item of own) {
      const k = named!.drawn.indexOf(item);
      expect(named!.items[named!.from.indexOf(k)]!.str).toBe("ছ");
      expect(styles).toContain(item.fontName);
      // After "গা", as wide as it is, and "গুলো" begins where it ends.
      const [before, after] = [named!.drawn[k - 1]!, named!.drawn[k + 1]!];
      const x = placeOf(item)[4]!;
      expect(placeOf(before)[4]! + Number(before.width)).toBeCloseTo(x, 0);
      expect(placeOf(after)[4]).toBeCloseTo(x + Number(item.width), 0);
      expect(placeOf(item)[5]).toBe(placeOf(before)[5]);
    }
  });
});

describe("the PDFs in this repository", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? walk(`${dir}/${e.name}`)
        : e.name.endsWith(".pdf")
          ? [`${dir}/${e.name}`]
          : [],
    );

  it("a page without an Indic letter keeps every space that pdf.js gives it", async () => {
    const { getDocument } = await legacy();
    const seen = { files: 0, other: 0, indic: 0, unsaid: 0 };
    for (const file of ["src", "e2e", "docs", "public"].flatMap(walk)) {
      const bytes = new Uint8Array(readFileSync(file));
      let doc;
      try {
        doc = await getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
      } catch {
        continue; // Locked or damaged on purpose.
      }
      seen.files++;
      const read = namedLettersOf(bytes, { everyPage: true });
      for (let n = 1; n <= doc.numPages; n++) {
        const pdfPage = await doc.getPage(n);
        const { items } = (await pdfPage.getTextContent()) as {
          items: { str?: string }[];
        };
        const named = await read(pdfPage as never, n, items as never);
        if (items.some((i) => INDIC.test(i.str ?? ""))) {
          seen.indic++;
          seen.unsaid += named?.unsaid.length ?? 0;
          continue;
        }
        if (!items.some((i) => SHAPED.test(i.str ?? ""))) continue;
        seen.other++;
        if (!named) continue; // Nothing is changed.
        expect(named.unsaid, file).toEqual([]);
        expect(
          named.drawn.map((i) => String(i.str).replace(/\n/g, "")),
          file,
        ).toEqual(items.map((i) => i.str));
      }
    }
    expect(seen.files).toBeGreaterThan(110);
    expect(seen.other).toBeGreaterThan(0); // Hebrew
    expect(seen.indic).toBeGreaterThan(15);
    expect(seen.unsaid).toBeGreaterThan(10);
  }, 120_000);
});

describe("a small file cannot make it do much work", () => {
  /** How often the width of a glyph is asked for, or a list is walked. */
  const work = (all: Glyph[], ask = false) => {
    let items = 0;
    const walks = ["some", "map", "filter", "forEach", "slice"] as const;
    const spies = walks.map((name) => {
      const walk = Array.prototype[name] as (...a: unknown[]) => unknown;
      return vi
        .spyOn(Array.prototype, name as "map")
        .mockImplementation(function (this: unknown[], ...args: unknown[]) {
          items += this.length;
          return walk.apply(this, args) as never;
        });
    });
    try {
      const spaces = drawnSpaces(all);
      if (ask)
        for (const it of all)
          spaces.between(spaces.onLine(it).from - 5, spaces.onLine(it));
      return items;
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  };
  const many = (n: number) =>
    Array.from({ length: n }, () => [
      g("ক", { x: 0 }),
      space({ x: 0.5 }),
      g("ত", { x: 1 }),
    ]).flat();

  it("letters and spaces that are drawn over and over at one place", () => {
    const few = work(many(200), true);
    expect(few).toBeGreaterThan(600);
    const ratio = work(many(1600), true) / few;
    expect(ratio).toBeGreaterThan(6);
    expect(ratio).toBeLessThan(12);
  });

  it("a page full of words with a letter that is called a space", async () => {
    // 200 matches on the left of the page, and more or less of others.
    const calls = async (others: number) => {
      const words = (n: number, left: number, letters: string) =>
        Array.from({ length: n }, (_, i) =>
          at(left + (i % 20) * 6, letters, 20 + Math.floor(i / 20) / 2),
        );
      const content = [
        ...words(200, 20, "(ksy) Tj"),
        ...words(others, 160, "(tsy) Tj"),
      ];
      const bytes = await pageOf(
        `BT /F 2 Tf ${content.join(" ")} ET`,
        undefined,
        SHAPES,
      );
      const index = await readRedactText(bytes, legacy);
      expect(index.pages[0]!.unsaid.length).toBeGreaterThan(others / 10);
      const least = vi.spyOn(Math, "min");
      try {
        const options = { matchCase: true, wholeWord: false };
        const { matches } = findTextMatches(index, "ক", options);
        expect(matches).toHaveLength(200);
        return least.mock.calls.length;
      } finally {
        least.mockRestore();
      }
    };
    const few = await calls(20);
    expect(few).toBeGreaterThan(200);
    // Ten times the letters on the page, and the same work for the matches.
    expect((await calls(2000)) / few).toBeLessThan(1.5);
  });

  it("a pile of words with such a letter at one place", async () => {
    const looks = async (n: number) => {
      const bytes = await page(at(20, "(ksy) Tj ").repeat(n));
      const index = await readRedactText(bytes, legacy);
      let seen = 0;
      const [first] = index.pages;
      const unsaid = new Proxy(first!.unsaid, {
        get(list, key) {
          if (/^\d+$/.test(String(key))) seen++;
          return Reflect.get(list, key) as unknown;
        },
      });
      const { matches } = findTextMatches(
        { ...index, pages: [{ ...first!, unsaid }] },
        "ক",
        { matchCase: true, wholeWord: false },
      );
      expect(matches.length).toBeGreaterThan(0);
      return seen;
    };
    const few = await looks(20);
    expect(few).toBeGreaterThan(0);
    expect((await looks(160)) / few).toBeLessThan(12);
  });

  it("a page of nothing but spaces, each of them looked at for a neighbour", () => {
    // Every one reads at most a fixed number of glyphs beside it.
    let read = 0;
    const counted = (n: number) => {
      read = 0;
      const all = Array.from({ length: n }, (_, i) => {
        const it = space({ x: i / 1000 });
        const { tm } = it.glyph;
        Object.defineProperty(it.glyph, "tm", {
          get: () => (read++, tm),
        });
        return it;
      });
      drawnSpaces([...all, g("ক", { x: -5 })]);
      return read;
    };
    const few = counted(200);
    expect(few).toBeGreaterThanOrEqual(200);
    expect(counted(1600) / few).toBeLessThan(12);
  });
});
