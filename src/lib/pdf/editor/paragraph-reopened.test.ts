// @native-canvas
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  drawRaw,
  lineEdits,
  paragraphsOf,
  plainPage,
  rawForm,
  rawLines,
  retypeEdit,
  runsOf,
} from "@/tests/paragraph-pages";
import { loadPdf } from "../engine";
import { exportEditedPdf } from "../editor-export";
import { loadPdfLib } from "../pdf-lib";
import type { EditorObject } from "./model";
import { findParagraphs, readPage } from "./paragraphs";

/**
 * A page that was edited line by line, or by the paragraph, saved and opened
 * again. What is offered there as "a whole paragraph" must be all of one: half
 * of it, retyped and grown, is printed over its other half.
 *
 * Every case here offered such a half on 2026-12-26. The export draws a changed
 * line at the end of the page's content, and a line edited by itself keeps its
 * new length, so neither its place in the file nor its right end says where the
 * paragraph's text wraps.
 */

const read = (name: string) =>
  new Uint8Array(readFileSync(join("src/tests/fixtures/paragraphs", name)));
const save = async (bytes: Uint8Array, ...edits: EditorObject[]) =>
  (await exportEditedPdf(bytes.slice(), edits, { decodeJpeg: null })).bytes;
const offeredIn = async (bytes: Uint8Array) =>
  (await paragraphsOf(bytes))[0]!.paragraphs.map((p) => p.text);

type Changes = Parameters<typeof lineEdits>[1];
const byLine = async (bytes: Uint8Array, ...changes: Changes) =>
  save(bytes, ...(await lineEdits(bytes, changes)));

const swap = (from: string, to: string) => (text: string) =>
  text.replace(from, to);

const FOUR = [
  "The garden is open every day from the first of May until",
  "the end of September. Bring stout shoes, because some",
  "of the paths are steep and wet after rain, and ask at the",
  "gate whenever tea is served.",
];

describe("lines put back where they stand", () => {
  it("are one paragraph after two edits in one save, in either order", async () => {
    const bytes = read("word-letter.pdf");
    const [line] = await lineEdits(bytes, [
      ["Please have your plot", swap("have", "get")],
    ]);
    const { edit } = await retypeEdit(
      bytes,
      "The annual open day",
      swap("two teams", "three teams"),
    );
    const before = await offeredIn(bytes);
    for (const edits of [
      [line!, edit],
      [edit, line!],
    ]) {
      const offered = await offeredIn(await save(bytes, ...edits));
      expect(offered).toHaveLength(before.length);
      expect(offered.some((t) => t.startsWith("Please get your"))).toBe(true);
      expect(offered.filter((t) => /^\p{Ll}/u.test(t))).toEqual([]);
    }
  });

  it("are one paragraph whichever lines were edited, and in whichever save", async () => {
    const bytes = await plainPage(FOUR);
    const lines = [
      ["The garden", swap("open", "shut")],
      ["the end", swap("Bring", "Take")],
      ["of the paths", swap("steep", "muddy")],
      ["gate", swap("tea", "milk")],
    ] as const;
    const whole = (at: readonly number[]) =>
      FOUR.map((t, i) => (at.includes(i) ? lines[i]![1](t) : t)).join(" ");
    let cases = 0;
    for (let set = 1; set < 16; set++) {
      const at = [0, 1, 2, 3].filter((i) => set & (1 << i));
      for (const order of [at, [...at].reverse()]) {
        const changes = order.map((i) => lines[i]!);
        // All in one save, and each in a save of its own.
        expect(await offeredIn(await byLine(bytes, ...changes))).toEqual([
          whole(at),
        ]);
        let out = bytes;
        for (const change of changes) out = await byLine(out, change);
        expect(await offeredIn(out)).toEqual([whole(at)]);
        cases++;
      }
    }
    expect(cases).toBe(30);
  });

  it("leave an indented paragraph refused as it was", async () => {
    const indented = await plainPage(
      FOUR.map((text, i) => ({ text, x: i ? 60 : 82, y: 620 - 14 * i })),
    );
    const hanging = await plainPage(
      FOUR.map((text, i) => ({ text, x: i ? 82 : 60, y: 620 - 14 * i })),
    );
    for (const bytes of [indented, hanging]) {
      expect(await offeredIn(bytes)).toEqual([]);
      for (const change of [
        ["The garden", swap("open", "shut")],
        ["the end", swap("Bring", "Take")],
        ["gate", swap("tea", "milk")],
      ] as const)
        expect(await offeredIn(await byLine(bytes, change)), change[0]).toEqual(
          [],
        );
    }
    const shapes = read("chrome-shapes.pdf");
    const before = await offeredIn(shapes);
    expect(before).toHaveLength(1);
    const out = await byLine(shapes, [
      "The museum is closed",
      swap("closed", "open"),
    ]);
    expect(await offeredIn(out)).toEqual(before);
  });

  it("do not come between the lines of a column beside them", async () => {
    // The left line, made longer, reaches over the right column's lines.
    const left = [
      "The garden is open every day",
      "from the first of May until the end",
      "of September. Bring shoes.",
    ];
    const page = await plainPage([
      ...left.map((text, i) => ({ text, x: 40, y: 620 - 15 * i })),
      ...left.map((text, i) => ({ text, x: 260, y: 624 - 13 * i })),
    ]);
    expect(await offeredIn(page)).toHaveLength(2);
    const out = await byLine(page, [
      "of September",
      swap("shoes.", "shoes and a coat, as it rains."),
    ]);
    const offered = await offeredIn(out);
    // The right one is touched by the long line now. Whole or not at all.
    for (const text of offered) expect(text).toBe(left.join(" "));
    // Control: a short edit leaves both.
    const both = await offeredIn(
      await byLine(page, ["of September", swap("shoes", "boots")]),
    );
    expect(both).toHaveLength(2);
  });
});

describe("a line edited by itself", () => {
  it("does not say how wide its paragraph is", async () => {
    const bytes = read("chrome-letter.pdf");
    const before = await offeredIn(bytes);
    const plants = before.find((t) => t.startsWith("We still need"))!;
    expect(plants).toMatch(/last year: 50p for herbs/);
    const out = await byLine(bytes, [
      "We still need",
      swap("help", "a lot of help"),
    ]);
    const offered = await offeredIn(out);
    expect(offered.length).toBeGreaterThanOrEqual(before.length - 1);
    expect(offered.filter((t) => t.endsWith("last year:"))).toEqual([]);
  });

  it("does not end its paragraph by being shorter or longer", async () => {
    const texts = [
      "The garden is open every day from the first of May until",
      "the autumn. Bring stout shoes, because of the wet paths.",
      "Anna Carter serves tea at the gate from two until four, and",
      "Tom Hill sells plants there.",
    ];
    // Elsewhere two paragraphs with no space between them: such a page ends
    // its paragraphs by a short line, and looks for one.
    const others = [
      "Dogs are welcome on a lead.",
      "The gate on the north side of the garden is closed on",
      "Mondays and on Tuesdays.",
    ].map((text, i) => ({ text, y: 480 - 14 * i }));
    const page = await plainPage([...texts, ...others]);
    const own = (offered: readonly string[]) =>
      offered.filter((t) => /garden is open|Bring|Anna|Tom Hill/.test(t));
    for (const change of [
      ["the autumn", swap(", because of the wet paths.", ".")],
      ["the autumn", swap(" because of the wet paths.", "")],
      ["The garden", swap(" from the first of May until", "")],
      ["Anna Carter", swap("Anna Carter serves", "I serve")],
      ["Anna Carter", swap("and", "and so on, as in the last year")],
      ["Tom Hill", swap("Tom Hill sells", "I sell")],
    ] as Changes)
      for (const text of own(await offeredIn(await byLine(page, change)))) {
        expect(text).toMatch(/^The garden/);
        expect(text).toMatch(/there\.$/);
      }
  });

  it("ends no paragraph where a sentence ends with it", async () => {
    // Two lines edited, the lower one in a font that has its new letters.
    const bytes = read("chrome-letter.pdf");
    const before = await offeredIn(bytes);
    const out = await byLine(
      bytes,
      ["with the name of the plant", swap("the date it", "when it")],
      ["50p for herbs", swap("£1", "Zoë÷£1")],
    );
    const offered = await offeredIn(out);
    expect(offered).toEqual(before.filter((t) => !t.startsWith("We still")));
    expect(offered).toHaveLength(before.length - 1);
  });

  it("goes with the nearer line where one above it was edited in part", async () => {
    const page = read("chrome-report.pdf");
    const [found] = await paragraphsOf(page);
    const whole = found!.paragraphs.map((p) => p.text);
    const some = await byLine(page, [
      "replaced while the slates",
      swap("are", "are Zoë÷"),
    ]);
    const out = await byLine(some, ["A long-standing", swap("only", "one")]);
    const offered = await offeredIn(out);
    expect(offered.length).toBeGreaterThan(2);
    expect(whole.map(swap("only ladder", "one ladder"))).toEqual(
      expect.arrayContaining(offered),
    );
  });

  it("leaves the paragraphs beside it, spaced, as they were", async () => {
    const letter = read("word-letter.pdf");
    const before = await offeredIn(letter);
    const out = await byLine(letter, [
      "Please have your plot",
      swap("have your", "have all of your"),
    ]);
    const offered = await offeredIn(out);
    expect(before.length).toBeGreaterThan(3);
    for (const text of before.filter((t) => !t.startsWith("Please have")))
      expect(offered).toContain(text);
  });
});

describe("a paragraph retyped as a whole", () => {
  const UPPER = [
    "The gate on the north side of the garden is closed on",
    "Mondays and on Tuesdays in the winter, and also when",
    "it rains hard.",
  ];
  it("is not offered without a last line that came near the text below", async () => {
    const upper = UPPER.map((text, i) => ({ text, y: 620 - 14 * i }));
    // The next one stands less than a line's step under the new last line, and
    // its first line, a sentence of its own, is cut off from it as well.
    const texts = [
      "The garden is open on every day of the week until May.",
      "Bring stout shoes, because some of the paths are steep",
      "and wet after rain, and ask at the gate for the tea.",
    ];
    const lower = texts.map((text, i) => ({ text, y: 567 - 14 * i }));
    const bytes = await plainPage([...upper, ...lower]);
    expect(await offeredIn(bytes)).toEqual([UPPER.join(" "), texts.join(" ")]);
    const { edit, set } = await retypeEdit(
      bytes,
      "The gate",
      (t) =>
        `${t.replace("hard.", "hard or snows in the night before a new day.")} Tea is served then.`,
    );
    expect(set.layout.lines).toHaveLength(4);
    expect(set.layout.lines[2]).toMatch(/\.$/);
    const offered = await offeredIn(await save(bytes, edit));
    const whole = [edit.text, texts.join(" ")];
    for (const text of offered) expect(whole).toContain(text);
  });

  it("is not offered in part where the text above it was edited too", async () => {
    // The last piece of a printed line, edited, was taken for the line above
    // the next paragraph, and that one was put in before the first piece. The
    // paragraph after it was cut there, and its first two lines offered.
    const bytes = read("chrome-letter.pdf");
    const first = await retypeEdit(bytes, "Parking", (t) => `But ${t}`);
    const some = await save(bytes, first.edit);
    const [name, piece] = await lineEdits(some, [
      ["The committee", (t) => `The ${t}`],
      ["ower.", (t) => `${t} ${t}`],
    ]);
    const { edit: grown, set } = await retypeEdit(some, "Thank you", (t) =>
      t.replace("the work", "the good work").replace("made", "made there"),
    );
    expect(set.layout.lines).toHaveLength(3);
    const offered = await offeredIn(await save(some, name!, grown, piece!));
    expect(offered).toContain(first.edit.text);
    for (const text of offered.filter((t) => t.startsWith("Thank you")))
      expect(text).toBe(grown.text);
  });

  it("is whole where its new last line all but touches the next text", async () => {
    // Nearer to it than two lines of a text are: they are not neighbours.
    const bytes = await plainPage([
      ...UPPER.map((text, i) => ({ text, y: 620 - 14 * i })),
      { text: "With best wishes, the committee", y: 570 },
    ]);
    const { edit, set } = await retypeEdit(
      bytes,
      "The gate",
      (t) => `${t} Then we open the gate on the south side of it.`,
    );
    expect(set.layout.lines).toHaveLength(4);
    expect(await offeredIn(await save(bytes, edit))).toEqual([edit.text]);
  });

  it("is found again where no space parts it from the next", async () => {
    // Its lines are laid out by the editor, so their ends do say something.
    const page = await plainPage([...UPPER, ...FOUR]);
    expect(await offeredIn(page)).toEqual([UPPER.join(" "), FOUR.join(" ")]);
    const { edit } = await retypeEdit(page, "The gate", swap("hard", "a lot"));
    expect(await offeredIn(await save(page, edit))).toEqual([
      edit.text,
      FOUR.join(" "),
    ]);
  });

  it("is left to its lines when it was drawn from a form", async () => {
    // The lines that were kept are in the form and the new ones on the page.
    const bytes = await plainPage([], (page) =>
      drawRaw(page, "/Text Do", {
        XObject: { Text: rawForm(page, rawLines(FOUR)) },
      }),
    );
    expect(await offeredIn(bytes)).toEqual([FOUR.join(" ")]);
    for (const [from, to] of [
      ["steep", "muddy"],
      ["tea", "milk"],
    ] as const) {
      const { edit, set } = await retypeEdit(
        bytes,
        "The garden",
        swap(from, to),
      );
      expect(set.layout.kept).toBeGreaterThan(0);
      expect(await offeredIn(await save(bytes, edit))).toEqual([]);
    }
  });
});

it("looks at the neighbours of a retyped line, not at all of the page", async () => {
  // 4,000 lines that begin as an edited line does took three times as long as
  // twice 2,000 of them.
  const looks = async (count: number) => {
    const height = 14 * count + 40;
    const bytes = await plainPage([], (page) => {
      page.setSize(500, height);
      drawRaw(
        page,
        Array.from(
          { length: count },
          (_, i) =>
            `BT /F 11 Tf 100 Tz 0 Tw 0 Ts 0 Tr 1 0 0 1 60 ${height - 20 - 14 * i} Tm (Line ${i} of it) Tj ET\n`,
        ).join(""),
      );
    });
    const doc = await loadPdf(bytes.slice());
    const page = readPage(await loadPdfLib(), doc.getPage(0));
    const [runs] = await runsOf(bytes);
    let asked = 0;
    // Every pair of lines that is looked at is measured with it.
    const abs = Math.abs;
    const spy = vi.spyOn(Math, "abs").mockImplementation((x) => {
      asked++;
      return abs(x);
    });
    try {
      findParagraphs(page, runs!);
    } finally {
      spy.mockRestore();
    }
    return asked;
  };
  const [some, twice] = [await looks(150), await looks(300)];
  expect(some).toBeGreaterThan(150);
  expect(twice / some).toBeLessThan(2.5);
});
