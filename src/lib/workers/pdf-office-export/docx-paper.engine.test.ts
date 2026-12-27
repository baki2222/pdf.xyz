// @vitest-environment node
// @native-canvas
/**
 * PDF to Word: no word is written in a colour that cannot be seen on what the
 * file puts behind it (2026-12-27). Through the whole engine, every file read
 * back; what is seen is worked out by `@/tests/docx-unseen` on its own.
 */
import { describe, expect, it } from "vitest";
import {
  drawnPdf,
  strokedGrid,
  words,
  type DrawnPage,
} from "@/tests/drawn-page";
import { unseenWords, wordsOnGrounds } from "@/tests/docx-unseen";
import { flowStandIn } from "@/tests/poppler-flow-standin";
import {
  docxPageTexts,
  docxStructureProblems,
  readDocxStructure,
  type DocxBodyBlock,
} from "./docx-structure";
import { PDF_TO_WORD_TOOL, runPdfOfficeExport } from "./engine";
import { scanPdfPages } from "./page-scan";

type Tbl = Extract<DocxBodyBlock, { kind: "tbl" }>;

async function word(content: string, page: Partial<DrawnPage> = {}) {
  const run = await runPdfOfficeExport(
    PDF_TO_WORD_TOOL,
    await drawnPdf({ ...page, content }),
    { extractFlow: flowStandIn, scanPages: scanPdfPages },
  );
  if (!run.ok) throw new Error(`${run.kind}: ${run.message}`);
  expect(await docxStructureProblems(run.output)).toEqual([]);
  const structure = await readDocxStructure(run.output);
  return {
    structure,
    unseen: unseenWords(structure),
    text: docxPageTexts(structure).join("\n"),
    paragraphs: structure.blocks.filter((b) => b.kind === "p"),
    table: structure.blocks.find((b): b is Tbl => b.kind === "tbl"),
    /** The colour and the ground of the run that holds `text`. */
    on: (text: string) => {
      const found = wordsOnGrounds(structure).find((w) =>
        w.text.includes(text),
      );
      return found && `${found.color ?? "auto"} on ${found.ground}`;
    },
  };
}

const NAVY = "0 .2 .4 rg";
const rect = (color: string, ...box: number[]) =>
  `${color} ${box.join(" ")} re f`;
const white = (...of: string[]) => `1 g ${of.join(" ")} 0 g`;
const XS = [100, 200, 300, 400];
const YS = [600, 630, 660, 690];
/** A heading row in white and two rows in black, figures in the last column. */
const TABLE_WORDS = [
  white(
    words(106, 672, "Name"),
    words(206, 672, "Town"),
    words(306, 672, "Wages"),
  ),
  words(106, 642, "Anna"),
  words(206, 642, "Hull"),
  words(306, 642, "1,200"),
  words(106, 612, "Boris"),
  words(206, 612, "York"),
  words(306, 612, "2,300"),
].join("\n");
const fills = (t: Tbl) => t.rows.map((r) => r.cells.map((c) => c.fill));

describe("PDF to Word, words in a colour nobody sees on white", () => {
  it("reads a table with white lines between dark and tinted cells", async () => {
    const lines = `1 G 1 w ${strokedGrid(XS, YS)}`;
    const { table, unseen, on } = await word(
      [
        rect(NAVY, 100, 660, 300, 30),
        rect(".9 .95 1 rg", 100, 600, 300, 60),
        lines,
        TABLE_WORDS,
      ].join("\n"),
    );
    expect(unseen).toEqual([]);
    expect(on("Name")).toBe("FFFFFF on 003366");
    expect(fills(table!)).toEqual([
      ["003366", "003366", "003366"],
      ["E6F2FF", "E6F2FF", "E6F2FF"],
      ["E6F2FF", "E6F2FF", "E6F2FF"],
    ]);
    // The table as drawn, its rows as high and its lines white.
    expect(table!.gridCols).toEqual([2000, 2000, 2000]);
    expect(JSON.stringify(table!.borders)).toContain("FFFFFF");
  });

  it("shades the heading of a table without upright lines", async () => {
    const { table, unseen, on } = await word(
      [
        rect(NAVY, 100, 660, 300, 30),
        "0 G 1 w 100 630 m 400 630 l S 100 600 m 400 600 l S",
        TABLE_WORDS,
      ].join("\n"),
    );
    expect(unseen).toEqual([]);
    expect(on("Wages")).toBe("FFFFFF on 003366");
    expect(on("Anna")).toBe("auto on FFFFFF");
    expect(fills(table!)[0]).toEqual(["003366", "003366", "003366"]);
    expect(fills(table!)[1]).toEqual([undefined, undefined, undefined]);
  });

  it("shades the paragraph on a band across the page, in whole", async () => {
    const { paragraphs, unseen, on } = await word(
      [
        rect(NAVY, 60, 640, 480, 60),
        white(
          words(72, 670, "White words on a band"),
          "1 .8 0 rg",
          words(72, 610, "x"),
        ),
        words(72, 560, "Black words under the band"),
      ].join("\n"),
    );
    expect(unseen).toEqual([]);
    const band = paragraphs.find((p) => p.runs[0]?.text.startsWith("White"));
    expect(band!.shade).toBe("003366");
    expect(band!.runs[0]!.shade).toBeUndefined();
    expect(on("Black")).toBe("auto on FFFFFF");
  });

  it("shades a label alone, and leaves the words around it", async () => {
    const { paragraphs, unseen, on } = await word(
      [
        words(72, 700, "The state is"),
        rect(".7 0 .1 rg", 130, 695, 40, 16),
        white(words(134, 700, "LATE")),
        words(176, 700, "as of today"),
      ].join("\n"),
    );
    expect(unseen).toEqual([]);
    expect(on("LATE")).toBe("FFFFFF on B2001A");
    expect(on("today")).toBe("auto on FFFFFF");
    expect(paragraphs.every((p) => p.shade === undefined)).toBe(true);
  });

  it("asks a shape by its outline and not by its box", async () => {
    // A triangle: the words stand in its box, and outside of it.
    const { unseen, on } = await word(
      `${NAVY} 60 640 m 540 640 l 540 760 l f ${white(words(72, 740, "Beside the shape"))}`,
    );
    expect(unseen).toEqual([]);
    expect(on("Beside")).toBe("auto on FFFFFF");
  });

  it("looks at what was painted before the words, and not after", async () => {
    const { on } = await word(
      `${white(words(72, 640, "Painted first"))} ${rect(NAVY, 60, 600, 480, 60)} ${white(words(72, 610, "Painted last"))}`,
    );
    expect(on("Painted last")).toBe("FFFFFF on 003366");
    expect(on("Painted first")).toBe("auto on FFFFFF");
  });

  it("shades a box of its own words alone, not the paragraph", async () => {
    const { paragraphs } = await word(
      `${rect("0 g", 60, 600, 90, 24)} 1 1 0 rg ${words(66, 608, "Yellow words")}`,
    );
    expect(paragraphs.map((p) => p.shade)).toEqual([undefined]);
    expect(paragraphs[0]!.runs.map((r) => [r.color, r.shade])).toEqual([
      ["FFFF00", "000000"],
    ]);
  });

  it("keeps every value in its cell where white lines are drawn in part", async () => {
    // One upright line, and beside the middle rows only: some table styles
    // leave the others to the seam between two fills.
    const rows = [
      ["Name", "Town", "Wages"],
      ["Anna", "Hull", "1,200"],
      ["Boris", "York", "2,300"],
      ["Clara", "Bath", "1,900"],
      ["Total", "Three", "5,400"],
    ];
    const { table, unseen } = await word(
      [
        rect(NAVY, 100, 550, 300, 150),
        "1 G 1 w",
        ...[550, 580, 610, 640, 670, 700].map((y) => `100 ${y} m 400 ${y} l S`),
        "100 550 m 100 700 l S 400 550 m 400 700 l S",
        "200 580 m 200 670 l S",
        "1 g",
        ...rows.flatMap((cells, r) =>
          cells.map((cell, c) => words(XS[c]! + 6, 682 - 30 * r, cell)),
        ),
      ].join("\n"),
    );
    expect(unseen).toEqual([]);
    expect(
      table!.rows.map((r) =>
        r.cells.map((c) =>
          c.blocks
            .flatMap((b) => (b.kind === "p" ? b.runs.map((x) => x.text) : []))
            .join(""),
        ),
      ),
    ).toEqual(rows);
    expect(fills(table!).flat()).toEqual(Array(15).fill("003366"));
  });

  it("mixes a ground that is seen through", async () => {
    const { on } = await word(
      `/G20 gs ${rect("0 0 0 rg", 60, 600, 480, 60)} /G100 gs ${white(words(72, 620, "On a light grey"))}`,
    );
    expect(on("On a light")).toBe("FFFFFF on CCCCCC");
  });

  it("writes them in Word's own colour where the ground has no one colour", async () => {
    // A blend, as a picture and a gradient are; and a word half off its band.
    const { unseen, on } = await word(
      [
        `/Multiply gs ${rect(NAVY, 60, 600, 480, 60)}`,
        white(words(72, 620, "On a blend")),
        rect(NAVY, 60, 500, 40, 60),
        white(words(72, 520, "Halfacrosstheedge")),
      ].join("\n"),
    );
    expect(unseen).toEqual([]);
    expect(on("On a blend")).toBe("auto on FFFFFF");
    expect(on("Halfacross")).toBe("auto on FFFFFF");
  });

  it("writes them in Word's own colour on a page that is dark all over", async () => {
    const { unseen, on, paragraphs } = await word(
      [
        rect(NAVY, 0, 0, 612, 792),
        white(words(72, 700, "A slide in white")),
        rect(".5 .1 .1 rg", 60, 600, 480, 40),
        white(words(72, 615, "A warning on it")),
      ].join("\n"),
    );
    expect(unseen).toEqual([]);
    expect(on("A slide")).toBe("auto on FFFFFF");
    expect(on("A warning")).toBe("FFFFFF on 801A1A");
    expect(paragraphs).toHaveLength(2);
  });

  it("writes words that are white on white where they can be seen", async () => {
    const { unseen, on, text } = await word(
      `${words(72, 700, "Seen words")} ${white(words(72, 660, "Words in white"))}`,
    );
    expect(unseen).toEqual([]);
    expect(on("Words in white")).toBe("auto on FFFFFF");
    expect(text).toContain("Words in white");
  });

  it("keeps a pale grey that can be seen, and every other colour", async () => {
    const { structure, on } = await word(
      `.85 g ${words(72, 700, "Pale small print")} 1 0 0 rg ${words(72, 660, "Red words")} 0 g`,
    );
    expect(on("Pale")).toBe("D9D9D9 on FFFFFF");
    expect(on("Red")).toBe("FF0000 on FFFFFF");
    expect(JSON.stringify(structure)).not.toContain('"shade"');
  });

  it("adds nothing to a page whose words can all be seen", async () => {
    // Black on a yellow band: read as ever, on white.
    const { structure, on } = await word(
      `${rect("1 .9 .3 rg", 60, 600, 480, 60)} 0 g ${words(72, 620, "Black on a band")}`,
    );
    expect(on("Black")).toBe("auto on FFFFFF");
    expect(JSON.stringify(structure)).not.toContain('"shade"');
  });

  // Grey words on a dark page or band are easy to read there and hard to read
  // on white (since later that day; a limit on white alone let them through).
  it("writes pale words of a dark page in Word's own colour", async () => {
    const { on, structure } = await word(
      [
        rect("0 g", 0, 0, 612, 792),
        `.88 g ${words(72, 700, "Grey words of a night page")}`,
        `.5 g ${words(72, 660, "Middle grey words")}`,
      ].join("\n"),
    );
    expect(on("Grey words")).toBe("auto on FFFFFF");
    expect(on("Middle grey")).toBe("808080 on FFFFFF");
    expect(JSON.stringify(structure)).not.toContain('"shade"');
  });

  it("keeps pale words in the cells of a table on a dark page", async () => {
    const { on } = await word(
      [
        rect("0 g", 0, 0, 612, 792),
        `.5 G 1 w ${strokedGrid(XS, YS)}`,
        `.85 g ${words(106, 672, "Name")} ${words(206, 642, "Hull")} ${words(306, 612, "2,300")}`,
        words(72, 500, "Under the table"),
      ].join("\n"),
    );
    expect(on("Name")).toBe("D9D9D9 on 000000");
    expect(on("Under")).toBe("auto on FFFFFF");
  });

  it("keeps pale words that were as hard to read on a pale page", async () => {
    // The words in white make it look at the page at all.
    const { on } = await word(
      `${rect("1 .95 .8 rg", 0, 0, 612, 792)} .8 g ${words(72, 700, "Grey on cream")} ${white(words(72, 660, "White on cream"))}`,
    );
    expect(on("Grey on")).toBe("CCCCCC on FFFFFF");
    expect(on("White on")).toBe("auto on FFFFFF");
  });

  it("shades pale words that were read on a dark band", async () => {
    const { on, paragraphs } = await word(
      [
        rect(NAVY, 60, 640, 480, 60),
        `.8 g ${words(72, 670, "Grey words on a band")}`,
        `.8 g ${words(72, 560, "Grey words on white")}`,
      ].join("\n"),
    );
    expect(on("Grey words on a band")).toBe("CCCCCC on 003366");
    expect(on("Grey words on white")).toBe("CCCCCC on FFFFFF");
    expect(paragraphs.map((p) => p.shade)).toEqual(["003366", undefined]);
  });

  it("writes the label of dark words in a dark cell", async () => {
    const { on, table } = await word(
      [
        rect("0 g", 100, 660, 300, 30),
        rect("1 .9 .3 rg", 205, 669, 24, 11),
        strokedGrid(XS, YS),
        TABLE_WORDS.replace(words(206, 672, "Town"), ""),
        `.2 g ${words(206, 672, "Wait")}`,
      ].join("\n"),
    );
    expect(fills(table!)[0]).toEqual(["000000", "000000", "000000"]);
    expect(on("Wait")).toBe("333333 on FFE64C");
  });

  it("takes a page's colour painted in two layers for the page's own", async () => {
    const { on, structure } = await word(
      `${rect(NAVY, 0, 0, 612, 792)} ${rect(NAVY, 30, 500, 550, 260)} ${white(words(72, 700, "A slide in white"))}`,
    );
    expect(on("A slide")).toBe("auto on FFFFFF");
    expect(JSON.stringify(structure)).not.toContain('"shade"');
  });

  it("leaves no patches where most words stand on many colours", async () => {
    // Some programs draw a gradient as narrow strips, each in its own colour.
    const strips = Array.from({ length: 120 }, (_, k) =>
      rect(`0 ${(k / 200).toFixed(3)} .4 rg`, 60 + 4 * k, 600, 4.2, 100),
    );
    const { unseen, paragraphs } = await word(
      `${strips.join("\n")} ${white(words(72, 650, "Many words with a short one here and a last"))}`,
    );
    expect(unseen).toEqual([]);
    expect(paragraphs).toHaveLength(1);
    expect(paragraphs[0]!.runs.map((r) => [r.color, r.shade])).toEqual([
      [undefined, undefined],
    ]);
  });

  it("finds the ground on a turned page and on a cropped one", async () => {
    const content = `${rect(NAVY, 60, 600, 480, 60)} ${white(words(72, 620, "White on navy"))} ${words(72, 500, "Black")}`;
    for (const page of [
      { cropBox: [30, 100, 600, 780] as const },
      { mediaBox: [0, 0, 700, 800] as const },
    ])
      expect((await word(content, page)).on("White")).toBe("FFFFFF on 003366");
    expect((await word(content, { rotate: 90 })).unseen).toEqual([]);
  });
});
