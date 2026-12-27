// @native-canvas
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type PDFPage,
  type PDFRef,
  PDFString,
  rgb,
  StandardFonts,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  drawRaw,
  paragraphsOf,
  plainPage,
  rawForm,
  rawLines,
  runsOf,
  type PlainLine,
} from "@/tests/paragraph-pages";
import { pageOf } from "@/tests/named-letters-page";
import { useNodeFontSource } from "@/tests/unicode-fonts";
import { loadPdf } from "../engine";
import { loadPdfLib } from "../pdf-lib";
import { embedDrawingFont } from "../unicode-font";
import {
  findParagraphs,
  readPage,
  readParagraph,
  type NamedRun,
} from "./paragraphs";
import { breaksAsDrawn, ownWidth } from "./paragraph-layout";

const FIXTURES = "src/tests/fixtures";
const read = (file: string) =>
  new Uint8Array(readFileSync(join(FIXTURES, file)));
const squeeze = (s: string) => s.normalize("NFKC").replace(/\s+/g, "");

interface Block {
  kind: "text" | "heading" | "table" | "list";
  text?: string;
  align?: string;
  indent?: boolean;
  mixed?: boolean;
}
type Source = Record<string, { align: string; blocks: Block[] }>;
const SOURCE = JSON.parse(
  readFileSync(join(FIXTURES, "paragraphs/source.json"), "utf8"),
) as Source;
const words = (b: Block) =>
  squeeze(b.text!.replace(/\*\*|__/g, "").replace(/\[(.+?)\]\(.+?\)/g, "$1"));

/**
 * What the source of each file says is a paragraph of two lines or more, and
 * what the finder makes of it.
 */
async function measure(maker: string, name: string) {
  const [found] = await paragraphsOf(read(`paragraphs/${maker}-${name}.pdf`));
  // Down the page, as the source has them: one text may stand there twice.
  const entries = [
    ...found!.paragraphs.map((p) => ({
      runs: p.runs[0]!,
      text: p.text,
      result: "offered",
    })),
    ...found!.refused.map(({ runs, reason }) => ({
      runs,
      text: runs.map((r) => r.str).join(""),
      result: reason as string,
    })),
  ]
    .map((e) => ({ ...e, text: squeeze(e.text), y: e.runs[0]!.transform[5] }))
    .sort((a, b) => b.y - a.y);
  const { align, blocks } = SOURCE[name]!;
  const paragraphs = blocks.flatMap((b) => {
    if (b.kind !== "text") return [];
    const text = words(b);
    const from = entries.findIndex((e) => text.startsWith(e.text));
    if (from < 0) {
      // Two short lines of a letter, taken and refused as one.
      expect(
        entries.some((e) => e.text.includes(text)),
        text,
      ).toBe(true);
      return [];
    }
    let to = from;
    for (let got = ""; got !== text; to++) {
      got += entries[to]!.text;
      expect(text.startsWith(got), got).toBe(true);
    }
    const parts = entries.splice(from, to - from);
    const { result } = parts[0]!;
    if (parts.length === 1 && result === "one line") return [];
    const left = (b.align ?? align) === "left";
    return [{ left, plain: left && !b.indent && !b.mixed, result }];
  });
  return {
    paragraphs,
    strangers: entries.filter((e) => e.result === "offered"),
  };
}

const MAKERS = ["chrome", "word"] as const;

describe("over pages from Chrome and Word", () => {
  it("offers the plain paragraphs and says why not the others", async () => {
    const table: Record<string, Record<string, number>> = {};
    let left = 0;
    let offeredLeft = 0;
    for (const maker of MAKERS)
      for (const name of Object.keys(SOURCE)) {
        const { paragraphs, strangers } = await measure(maker, name);
        // Nothing is offered that the source does not have as one paragraph.
        expect(strangers).toEqual([]);
        const row: Record<string, number> = {};
        for (const p of paragraphs) {
          row[p.result] = (row[p.result] ?? 0) + 1;
          if (p.left) left++;
          if (p.left && p.result === "offered") offeredLeft++;
          expect(p.result === "offered").toBe(p.plain);
        }
        table[`${maker}-${name}`] = row;
      }
    process.stdout.write(
      `Paragraphs of two lines or more: ${offeredLeft} of ${left} left-aligned ones offered\n` +
        Object.entries(table)
          .map(([file, row]) => `  ${file}: ${JSON.stringify(row)}\n`)
          .join(""),
    );
    expect(table).toEqual({
      "chrome-letter": { offered: 5 },
      "chrome-report": { offered: 5, "mixed styles": 2 },
      "chrome-minutes": { justified: 3 },
      "chrome-shapes": {
        offered: 1,
        "not from one left edge": 3,
        "a drawing on it": 1,
      },
      "word-letter": { offered: 5 },
      "word-report": { offered: 5, "mixed styles": 2 },
      "word-minutes": { justified: 3 },
      "word-shapes": {
        offered: 1,
        "not from one left edge": 3,
        "a drawing on it": 1,
      },
    });
    // The bound this feature was started under.
    expect(offeredLeft / left).toBeGreaterThan(0.5);
  });

  it("knows an older Word and LibreOffice, and refuses justified text", async () => {
    const count = async (file: string) => {
      const pages = await paragraphsOf(read(file));
      return [
        pages.reduce((n, p) => n + p.paragraphs.length, 0),
        [...new Set(pages.flatMap((p) => p.refused.map((r) => r.reason)))],
      ];
    };
    // One paragraph and nothing else on the page, with a full line that ends a
    // sentence. Until 2026-12-26 it was offered; but so were two paragraphs
    // with no space between them, and such a page does not tell the two apart.
    for (const file of ["aptos-left", "cambria-left-tagged"])
      expect(await count(`word-export/${file}.pdf`)).toEqual([
        0,
        ["may be two"],
      ]);
    for (const file of ["calibri-justified", "times-justified-tagged"])
      expect(await count(`word-export/${file}.pdf`)).toEqual([
        0,
        ["justified"],
      ]);
    expect(await count("legit-corpus/lo-writer-long.pdf")).toEqual([400, []]);
  }, 60_000);

  it("reads the words as they were written", async () => {
    const pages = await Promise.all(
      MAKERS.map(async (m) => paragraphsOf(read(`paragraphs/${m}-report.pdf`))),
    );
    for (const [page] of pages) {
      const texts = page!.paragraphs.map((p) => p.text);
      const roof = texts.find((t) => t.startsWith("The roof"))!;
      expect(SOURCE.report!.blocks.map((b) => b.text)).toContain(roof);
    }
  });

  it("measures every line within a point of what is drawn", async () => {
    let lines = 0;
    for (const maker of MAKERS)
      for (const p of (
        await paragraphsOf(read(`paragraphs/${maker}-letter.pdf`))
      )[0]!.paragraphs) {
        expect(breaksAsDrawn(p)).toBe(true);
        const widthOf = ownWidth(p);
        for (const line of p.lines) {
          expect(Math.abs(widthOf(line.text) - line.width)).toBeLessThan(1);
          lines++;
        }
      }
    expect(lines).toBeGreaterThan(20);
  });
});

/* ------------------------------ small pages ------------------------------ */

const TEXT = [
  "The garden is open every day from the first of May until",
  "the end of September. Bring stout shoes, because some",
  "of the paths are steep and wet after rain.",
];

async function verdict(
  lines: readonly (string | PlainLine)[],
  more?: Parameters<typeof plainPage>[1],
) {
  const [page] = await paragraphsOf(await plainPage(lines, more));
  return {
    offered: page!.paragraphs.map((p) => p.text),
    why: page!.refused.map((r) => r.reason),
  };
}
const offered = { offered: [TEXT.join(" ")], why: [] };
const at = (texts: readonly string[], x: number, y = 620): PlainLine[] =>
  texts.map((text, i) => ({ text, x, y: y - 14 * i }));

describe("on small pages", () => {
  it("offers three plain lines", async () => {
    expect(await verdict(TEXT)).toEqual(offered);
  });

  it("offers them turned a quarter, half and three quarters", async () => {
    for (const [turn, x, y, dx, dy] of [
      [90, 300, 600, -14, 0],
      [180, 440, 200, 0, 14],
      [270, 200, 100, 14, 0],
    ] as const)
      expect(
        await verdict(
          TEXT.map((text, i) => ({
            text,
            turn,
            x: x + dx * i,
            y: y + dy * i,
          })),
        ),
      ).toEqual(offered);
    const slope = (10 * Math.PI) / 180;
    const slanted = await verdict(
      TEXT.map((text, i) => ({
        text,
        turn: 10,
        x: 60 - 14 * i * Math.sin(slope),
        y: 620 - 14 * i * Math.cos(slope),
      })),
    );
    expect(slanted.offered).toEqual([]);
    expect(slanted.why).toContain("turned");
  });

  it("finds two with no space between them", async () => {
    const two = await verdict([
      ...TEXT,
      "Dogs are welcome on a lead. The gate on the north side",
      "of the garden is closed on Mondays.",
    ]);
    expect(two.offered).toHaveLength(2);
    expect(two.offered[0]).toBe(TEXT.join(" "));
  });

  it("leaves out what does not start at one left edge", async () => {
    for (const x of [
      [80, 60, 60],
      [60, 80, 80],
      [60, 66, 92],
    ]) {
      const { offered: some } = await verdict(
        TEXT.map((text, i) => ({ text, x: x[i]!, y: 620 - 14 * i })),
      );
      expect(some).toEqual([]);
    }
  });

  it("leaves out items, addresses, menus and poems", async () => {
    for (const lines of [
      ["1. The garden is open every day from the first of May", TEXT[1]!],
      ["- The garden is open every day from the first of May", TEXT[1]!],
      ["Rowan Allotment Society", "12 Mill Lane", "Oakham LE15 6AB", "England"],
      ["Tomato soup with bread", "Baked cod with peas", "Apple tart"],
      ["Red paint for the gate,", "white paint for the wall,", "two brushes"],
      ["Opening hours ............ 4", "Prices and tickets ........ 6"],
    ])
      expect((await verdict(lines)).offered).toEqual([]);
    const item = ["1. The garden is open every day from the first of May"];
    expect(
      (await verdict([...item, "until the end of September."])).why,
    ).toEqual(["a list"]);
  });

  it("leaves out a list whose marks stand apart", async () => {
    const mark = { text: "4.", x: 40, y: 620 };
    expect((await verdict([mark, ...at(TEXT, 60)])).offered).toEqual([]);
    const dot = await verdict(TEXT, (page) =>
      page.drawEllipse({ x: 48, y: 624, xScale: 2, yScale: 2 }),
    );
    expect(dot.why).toEqual(["a list"]);
  });

  it("leaves out text with other words beside it, but not columns", async () => {
    const beside = at(["12.50", "14.00", "9.75"], 346);
    expect((await verdict([...at(TEXT, 60), ...beside])).offered).toEqual([]);
    const short = [
      "The garden is open every day",
      "from the first of May until the end",
      "of September. Bring shoes.",
    ];
    const columns = await verdict([...at(short, 40), ...at(short, 260)]);
    expect(columns.offered).toEqual([short.join(" "), short.join(" ")]);
  });

  it("leaves out a bold word and another colour", async () => {
    const { offered: some, why } = await verdict(
      [TEXT[0]!, TEXT[1]!],
      async (page, doc) => {
        const bold = await doc.embedFont(StandardFonts.HelveticaBold);
        page.drawText(TEXT[2]!, { x: 60, y: 592, size: 11, font: bold });
      },
    );
    expect([some, why.includes("goes on above or below")]).toEqual([[], true]);
    const red = await verdict([], async (page, doc) => {
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const draw = (text: string, x: number, y: number, color = rgb(0, 0, 0)) =>
        page.drawText(text, { x, y, size: 11, font, color });
      draw("The garden is", 60, 620);
      const x = 60 + font.widthOfTextAtSize("The garden is ", 11);
      draw("open every day from the first of May until", x, 620, rgb(1, 0, 0));
      draw(TEXT[1]!, 60, 606);
      draw(TEXT[2]!, 60, 592);
    });
    expect(red).toEqual({ offered: [], why: ["mixed styles"] });
  });

  it("leaves out a link and an underline, not a background", async () => {
    const link = await verdict(TEXT, (page, doc) => {
      const action = {
        Type: "Action",
        S: "URI",
        URI: PDFString.of("https://example.com"),
      };
      page.node.addAnnot(
        doc.context.register(
          doc.context.obj({
            Type: "Annot",
            Subtype: "Link",
            Rect: [80, 604, 160, 616],
            A: action,
          }),
        ),
      );
    });
    expect(link.why).toEqual(["a link"]);
    const line = await verdict(TEXT, (page) =>
      page.drawLine({
        start: { x: 80, y: 618.5 },
        end: { x: 140, y: 618.5 },
        thickness: 0.6,
      }),
    );
    expect(line.why).toEqual(["a drawing on it"]);
    const back = await verdict(TEXT, (page) =>
      page.drawRectangle({
        x: 40,
        y: 570,
        width: 420,
        height: 80,
        opacity: 0.2,
      }),
    );
    expect(back).toEqual(offered);
  });

  it("does not take the line under a paragraph that goes on", async () => {
    const heading = await verdict([
      { text: "Visiting the garden", size: 16, y: 640 },
      ...TEXT.map((text, i) => ({ text, y: 620 - 14 * i })),
    ]);
    expect(heading.offered).toEqual(offered.offered);
  });

  it("leaves out what no sentence starts or ends in", async () => {
    const cells = [
      "red shoes and blue trousers that go so well with the",
      "white shirts and the long coats that are in the window",
      "of the shop on the corner of the road",
    ];
    expect(await verdict(cells)).toEqual({
      offered: [],
      why: ["not running text"],
    });
    // The control: the same words as a sentence.
    const text = [`R${cells[0]!.slice(1)}`, cells[1]!, `${cells[2]!}.`];
    expect((await verdict(text)).offered).toEqual([text.join(" ")]);
  });

  it("leaves out a word cut at a hyphen that may be the program's", async () => {
    useNodeFontSource();
    // Offered until 2026-12-26, joined with the hyphen. Word writes the hyphen
    // of "wait-ing" the same way, and that was printed inside a line.
    for (const [first, second] of [
      ["by a long-", "standing group of friends who meet there every week."],
      ["by a long\u2010", "standing group of friends who meet there weekly."],
      ["by a LONG-", "STANDING group of friends who meet there weekly."],
    ] as const) {
      const lines = [
        `The garden on the hill has been looked after ${first}`,
        second,
      ];
      const page = await verdict([], async (p, doc) => {
        const font = await embedDrawingFont(doc, lines, "sans");
        lines.forEach((text, i) =>
          p.drawText(text, { x: 60, y: 620 - 14 * i, size: 11, font }),
        );
      });
      expect(page).toEqual({ offered: [], why: ["hyphenated"] });
    }
    // No program puts these there.
    for (const [first, second] of [
      ["by an Anglo-", "American group of friends who meet there weekly."],
      ["with the T-", "shaped spade of the friends who meet there weekly."],
    ] as const) {
      const lines = [
        `The garden on the hill has been looked after ${first}`,
        second,
      ];
      expect((await verdict(lines)).offered).toEqual([lines.join("")]);
    }
  });

  it("does not join two words at a hyphen", async () => {
    const two = [
      "The garden on the hill needs help from people, both short-",
      "and long-term, who can come to it every week.",
    ];
    expect((await verdict(two)).offered).toEqual([two.join(" ")]);
  });

  it("takes a line that starts with a number or an initial as neither", async () => {
    // The first lines were offered as a whole paragraph (2026-12-26), and the
    // words added to them were printed over the rest of it.
    for (const lines of [
      [
        "In 2024 the club had 128 members, and 96 of them paid",
        "by the end of March. By 2025 that number had grown to",
        "143. The fee stays at 24 pounds a year.",
      ],
      [
        "The committee spoke about the water supply with Ms.",
        "A. B. Carter, who will write to the council, and will let",
        "all of the members know what it says.",
      ],
    ])
      expect(await verdict(lines)).toEqual({ offered: [], why: ["a list"] });
    // The same in another font is not one of the lines, but it goes on too.
    const [a, b, c] = [
      "The committee met in June. It spoke about the well with",
      "all of the people in the street, and then also with the",
      "Anna Karenina Reading Circle.",
    ];
    expect((await verdict([a, b])).offered).toEqual([`${a} ${b}`]);
    const other = await verdict([a, b], async (page, doc) => {
      const font = await doc.embedFont(StandardFonts.HelveticaBold);
      page.drawText(c, { x: 60, y: 592, size: 11, font });
    });
    expect(other.offered).toEqual([]);
    expect(other.why).toContain("goes on above or below");
    const and = [
      "The committee asked for a price, and a letter from Smith",
      "& Jones arrived before the end of the month, and it was",
      "read to everyone.",
    ];
    expect((await verdict(and)).offered).toEqual([and.join(" ")]);
  });

  it("does not take two paragraphs with no space between for one", async () => {
    const full = [
      "The committee will offer the free places there to the",
      "families who have been the longest on the waiting list.",
      "The kitchen was repaired in June, and a new tap that",
      "was fitted there works.",
    ];
    expect(await verdict(full)).toEqual({ offered: [], why: ["may be two"] });
    // A page that parts its paragraphs by a space says that this is one.
    const more = at(["Dogs are welcome on a lead.", "The gate is"], 60, 554);
    const spaced = [...at(full, 60), ...more];
    expect((await verdict(spaced)).offered).toEqual([full.join(" ")]);
    // Unless it has two with none as well.
    const both = [...spaced, ...at([TEXT[1]!, TEXT[2]!, TEXT[0]!], 60, 480)];
    const { offered: some, why } = await verdict(both);
    expect(some).not.toContain(full.join(" "));
    expect(why).toContain("may be two");
  });

  it("offers lines set at double spacing, and not lines that stand alone", async () => {
    // Word's double spacing: 2.3 ems in Arial, more in Calibri.
    for (const step of [25.3, 26.9, 29.5]) {
      const wide = (texts: readonly string[]) =>
        texts.map((text, i) => ({ text, y: 620 - step * i }));
      expect(await verdict(wide(TEXT))).toEqual(offered);
      for (const lines of [
        // Paragraphs or headings of one line, as long as the column is wide.
        [
          "The garden is open to everyone every day from May to September",
          "Dogs are welcome on a short lead in all parts of the garden too",
          "Bring stout shoes because the paths may be wet after the rain.",
        ],
        [
          "The garden is open every day from May to September.",
          "Dogs are welcome on a lead in all parts of the garden.",
          "Bring stout shoes because the paths may be wet there.",
        ],
        ["Rowan Allotment Society", "Mill Lane", "Oakham", "England."],
      ])
        expect((await verdict(wide(lines))).offered).toEqual([]);
      // The same lines under a paragraph that is set closer.
      const lower = wide(TEXT).map((l) => ({ ...l, y: l.y - 90 }));
      expect((await verdict([...TEXT, ...lower])).offered).toEqual([
        TEXT.join(" "),
      ]);
    }
  });

  it("leaves out text in two ways to see through, or in no plain one", async () => {
    const page = (...states: Record<string, unknown>[]) =>
      verdict([], (p) => {
        const refs = Object.fromEntries(
          states.map((s, i): [string, PDFRef] => [
            `G${i}`,
            p.doc.context.register(p.doc.context.obj(s as never)),
          ]),
        );
        drawRaw(
          p,
          TEXT.map((text, i) =>
            rawLines([text], {
              y: 620 - 14 * i,
              before: `/G${Math.min(i, states.length - 1)} gs`,
            }),
          ).join(""),
          { ExtGState: refs },
        );
      });
    expect(await page({ ca: 0.4 })).toEqual(offered);
    expect(await page({ BM: "Normal", SMask: "None" })).toEqual(offered);
    expect((await page({ ca: 1 }, { ca: 0.4 })).offered).toEqual([]);
    for (const special of [{ ca: 0 }, { BM: "Multiply" }, { SMask: {} }])
      expect(await page(special)).toEqual({
        offered: [],
        why: ["hidden or special text"],
      });
  });

  it("leaves out text under an object that it did not read", async () => {
    // A form in a form: the shadow of the words may be in there.
    const under = (box: number[]) =>
      verdict(TEXT, (page) => {
        const deep = rawForm(page, rawLines(TEXT, { x: 61, y: 619 }), {
          BBox: box,
        });
        const form = rawForm(page, "/Deep Do", { XObject: { Deep: deep } });
        drawRaw(page, "/Outer Do", { XObject: { Outer: form } });
      });
    for (const box of [[0, 0, 500, 700], []]) {
      const { offered: some, why } = await under(box);
      expect(some).toEqual([]);
      expect(why).toContain("an object over it");
    }
    expect((await under([0, 0, 500, 300])).offered).toContain(TEXT.join(" "));
  });

  it("leaves out what is hidden, in two inks, or drawn on from a form", async () => {
    const raw = (
      before: readonly string[],
      after = "",
      make: (page: PDFPage) => Record<string, PDFRef> = () => ({}),
    ) =>
      verdict([], (page) =>
        drawRaw(
          page,
          TEXT.map((text, i) =>
            rawLines([text], { y: 620 - 14 * i, before: before[i] }),
          ).join("") + after,
          { XObject: make(page) },
        ),
      );
    expect(await raw(["0 g", "0 g", "0 g"])).toEqual(offered);
    // An OCR layer, which paints nothing.
    expect(await raw(["3 Tr", "3 Tr", "3 Tr"])).toEqual({
      offered: [],
      why: ["hidden or special text"],
    });
    // Two spot colours: neither has a value on screen, and they differ.
    const ink = (name: string) => `/${name} cs 1 scn`;
    expect(await raw([ink("A"), ink("A"), ink("A")])).toEqual(offered);
    const two = await raw([ink("A"), ink("B"), ink("B")]);
    expect(two.offered).toEqual([]);
    const line = (page: PDFPage) => ({
      Line: rawForm(page, "80 618 60 0.6 re f"),
    });
    expect((await raw([], "/Line Do", line)).why).toEqual(["a drawing on it"]);
    const picture = (page: PDFPage) => ({
      Pic: page.doc.context.register(
        page.doc.context.stream(new Uint8Array([128]), {
          Type: "XObject",
          Subtype: "Image",
          Width: 1,
          Height: 1,
          ColorSpace: "DeviceGray",
          BitsPerComponent: 8,
        }),
      ),
    });
    const drawn = (y: number) => `q 40 0 0 10 80 ${y} cm /Pic Do Q`;
    expect((await raw([], drawn(618), picture)).why).toEqual([
      "a drawing on it",
    ]);
    expect(await raw([], drawn(300), picture)).toEqual(offered);
  });

  it("asks of the page only what is near each paragraph", async () => {
    // Every glyph of the page was looked at for every paragraph: 8.6 seconds
    // for 2000 paragraphs, where reading the page took 0.3.
    const texts = Array.from({ length: 40 }, (_, i) =>
      at(["The garden is open every day", "until the end of May."], 40, 4000)
        .map((l) => ({ ...l, x: 40 + 220 * (i % 2) }))
        .map((l) => ({ ...l, y: l.y! - 45 * (i >> 1) })),
    ).flat();
    const bytes = await plainPage(texts, (page) => {
      page.setSize(500, 4100);
      for (let i = 0; i < 400; i++)
        page.drawRectangle({ x: 480, y: 10 * i, width: 2, height: 2 });
    });
    const doc = await loadPdf(bytes.slice());
    const page = readPage(await loadPdfLib(), doc.getPage(0));
    let handed = 0;
    const count =
      <T>(ask: (box: Parameters<typeof page.glyphsNear>[0]) => T[]) =>
      (box: Parameters<typeof page.glyphsNear>[0]) => {
        const got = ask(box);
        handed += got.length;
        return got;
      };
    const { paragraphs } = findParagraphs(
      {
        ...page,
        glyphsNear: count(page.glyphsNear),
        paintedNear: count(page.paintedNear),
      },
      (await runsOf(bytes))[0]!,
    );
    expect(paragraphs).toHaveLength(40);
    // Its own 50 letters, those of its neighbours, and a few of the drawings.
    // All of the page would be 2400 for each.
    expect(handed).toBeGreaterThan(40 * 50);
    expect(handed).toBeLessThan(40 * 400);
  });

  it("leaves out a script that is not written like Latin", async () => {
    useNodeFontSource();
    const text = "বাগানটি প্রতিদিন খোলা থাকে।";
    const page = await verdict([], async (p, doc) => {
      const font = await embedDrawingFont(doc, [text], "sans");
      for (const y of [620, 602])
        p.drawText(text, { x: 60, y, size: 12, font });
    });
    expect(page.offered).toEqual([]);
  });
});

/** What the export asks: are these runs, together, one paragraph? */
describe("runs that are named", () => {
  const ask = async (
    lines: readonly (string | PlainLine)[],
    change: (runs: NamedRun[]) => NamedRun[] = (runs) => runs,
    more?: Parameters<typeof plainPage>[1],
  ) => {
    const bytes = await plainPage(lines, more);
    const doc = await loadPdf(bytes.slice());
    const [runs] = await runsOf(bytes);
    const p = readParagraph(
      readPage(await loadPdfLib(), doc.getPage(0)),
      change(runs!),
    );
    return typeof p === "string" ? p : p.text;
  };

  it("are read as they are offered", async () => {
    expect(await ask(TEXT)).toBe(TEXT.join(" "));
    expect(await ask(TEXT, (runs) => runs.slice(0, 1))).toBe("one line");
  });

  it("are refused where the editor would not have offered them", async () => {
    const [a, b, c] = TEXT as [string, string, string];
    expect(await ask([a, { text: b, x: 70, y: 606 }, c])).toBe(
      "not from one left edge",
    );
    expect(await ask([a, b, { text: c, y: 580 }])).toBe(
      "not from one left edge",
    );
    // Ended by hand: "the" would have fitted.
    expect(await ask(["The garden is open", a, b])).toBe("breaks elsewhere");
    expect(await ask(["The garden", "is open."])).toBe("too narrow");
    expect(await ask([a, "Price ........ 4 and more"])).toBe(
      "not running text",
    );
  });

  it("are refused when the page says other words", async () => {
    const other = (runs: NamedRun[]) =>
      runs.map((r, i) => (i === 1 ? { ...r, str: `${r.str}s` } : r));
    expect(await ask(TEXT, other)).toBe("letters it cannot write");
  });

  it("are refused in a script that is not written like Latin", async () => {
    useNodeFontSource();
    const text = "বাগানটি প্রতিদিন খোলা থাকে।";
    expect(
      await ask([], undefined, async (p, doc) => {
        const font = await embedDrawingFont(doc, [text], "sans");
        for (const y of [620, 602])
          p.drawText(text, { x: 60, y, size: 12, font });
      }),
    ).toBe("script");
  });

  it("are not offered with a shape that has no letter", async () => {
    // In this font "x" is a shape without a letter; "z" has its own.
    const own = Object.fromEntries([..."muli"].map((c) => [c, c]));
    const page = (letter: string) =>
      pageOf(
        `BT /F 5 Tf 20 80 Td ${TEXT.map(
          (text, i) => `(${i === 1 ? text.replace("p", letter) : text}) Tj`,
        ).join(" 0 -6 Td ")} ET`,
        undefined,
        own,
      );
    const found = async (letter: string) =>
      (await paragraphsOf(await page(letter)))[0]!.paragraphs.length;
    expect(await found("z")).toBe(1);
    expect(await found("x")).toBe(0);
  });

  it("are refused where a letter is drawn left of the one before", async () => {
    const back = (gap: number) => (page: PDFPage) => {
      const font = page.node.newFontDictionary(
        "F",
        page.doc.context.register(
          page.doc.context.obj({
            Type: "Font",
            Subtype: "Type1",
            BaseFont: "Helvetica",
          }),
        ),
      );
      const text =
        `BT ${font} 11 Tf 60 620 Td (${TEXT[0]}) Tj ` +
        `0 -14 Td [(${TEXT[1]!.slice(0, 20)}) ${gap} (${TEXT[1]!.slice(20)})] TJ ` +
        `0 -14 Td (${TEXT[2]}) Tj ET`;
      page.node.addContentStream(
        page.doc.context.register(page.doc.context.stream(text)),
      );
    };
    expect(await ask([], undefined, back(0))).toBe(TEXT.join(" "));
    expect(await ask([], undefined, back(460))).toBe("letters it cannot write");
  });
});
