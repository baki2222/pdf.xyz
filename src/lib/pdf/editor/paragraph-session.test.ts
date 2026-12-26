// @native-canvas
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  boxesInParagraph,
  editIsForRun,
  placeRuns,
} from "@/lib/pdf/editor/runs";
import { exportEditedPdf, readExportFrames } from "@/lib/pdf/editor-export";
import { useNodeFontSource } from "@/tests/unicode-fonts";
import { plainPage, runsOf } from "@/tests/paragraph-pages";
import type { TextEditObject } from "./model";
import { openParagraphs } from "./paragraph-session";
import { openRunStyles } from "./run-styles";

/**
 * What the editor draws of a retyped paragraph, against what the export
 * writes. `paragraph-export.test.ts` holds the export to the page; here the
 * session is held to the export, and to what it says before Apply.
 */

let restore: () => void;
beforeAll(() => {
  restore = useNodeFontSource();
});
afterAll(() => restore());

const TEXT = [
  "The garden gate is open on the first Sunday of the",
  "month, and the tea room is open with it. Dogs are",
  "welcome on a lead.",
];
const START = "The garden";

/** A session over `bytes`, its first paragraph, and `lay` for it. */
async function open(bytes: Uint8Array, start = START) {
  const styles = await openRunStyles(bytes.slice());
  const runs = (await runsOf(bytes))[0]!;
  const frame = (await readExportFrames(bytes.slice()))[0]!;
  let came = () => {};
  const session = openParagraphs(styles, () => came());
  const p = session.find(0, runs).find((q) => q.text.startsWith(start))!;
  expect(p).toBeDefined();
  const lay = (text: string, others: TextEditObject[] = [], of = p) =>
    session.lay(0, of, text, { id: "p1", page: 0, frame, others });
  return {
    session,
    p,
    runs,
    lay,
    /** `lay` again and again until every font has come. */
    async settled(text: string) {
      for (;;) {
        const face = new Promise<void>((resolve) => (came = resolve));
        const edit = lay(text);
        if (edit.paragraph!.face.kind !== "asking") return edit;
        await face;
      }
    },
  };
}

const wordsOf = (edit: TextEditObject) =>
  edit.paragraph!.lines.map((l) => l.text);

/** The lines of the page that hold any text, down the page. */
async function linesOf(bytes: Uint8Array): Promise<string[]> {
  const lines = new Map<number, string>();
  for (const { str, transform } of (await runsOf(bytes))[0]!) {
    const y = Math.round(transform[5]);
    lines.set(y, `${lines.get(y) ?? ""}${str}`);
  }
  return [...lines].sort(([a], [b]) => b - a).map(([, text]) => text);
}

describe("the lines on the screen are the lines of the file", () => {
  const cases: [string, (text: string) => string, string][] = [
    ["its own font", (t) => `${t} The gate is on a lead.`, "own"],
    ["a new line", (t) => t.replace("Dogs", "\nDogs"), "own"],
  ];
  it.each(cases)("%s", async (_, change, kind) => {
    const bytes = await plainPage(TEXT);
    const { p, settled } = await open(bytes);
    const edit = await settled(change(p.text));
    expect(edit.paragraph!.face.kind).toBe(kind);
    const { bytes: out } = await exportEditedPdf(bytes.slice(), [edit]);
    expect(await linesOf(out)).toEqual(wordsOf(edit));
    expect(wordsOf(edit)).not.toEqual(TEXT);
  });

  it("a substitute, under the lines that keep their own font", async () => {
    const bytes = new Uint8Array(
      readFileSync("src/tests/fixtures/paragraphs/chrome-letter.pdf"),
    );
    const { p, settled } = await open(bytes, "Please have");
    const edit = await settled(`${p.text} Zoë has the key: QX-7.`);
    const { face, kept } = edit.paragraph!;
    expect(face.kind).toBe("substituted");
    expect(kept).toBeGreaterThan(0);
    const { bytes: out } = await exportEditedPdf(bytes.slice(), [edit]);
    const lines = await linesOf(out);
    for (const text of wordsOf(edit)) expect(lines).toContain(text);
  });

  it("another alphabet waits for its font, and then agrees with the file", async () => {
    const bytes = await plainPage(TEXT);
    const { p, lay, settled } = await open(bytes);
    const text = `${p.text} Добро пожаловать в сад, он открыт и зимой.`;
    expect(lay(text).paragraph!.face.kind).toBe("asking");
    const edit = await settled(text);
    expect(edit.paragraph!.face).toMatchObject({ kind: "substituted" });
    const { bytes: out } = await exportEditedPdf(bytes.slice(), [edit]);
    expect(await linesOf(out)).toEqual(wordsOf(edit));
  });

  it("an alphabet no font has is refused here and there", async () => {
    const bytes = await plainPage(TEXT);
    const { p, settled } = await open(bytes);
    const edit = await settled(`${p.text} שלום`);
    expect(edit.paragraph!.face.kind).toBe("refused");
    await expect(exportEditedPdf(bytes.slice(), [edit])).rejects.toThrow();
  });
});

describe("what is said before Apply", () => {
  const LONG = " Bring a chair and a friend, and stay for the music.".repeat(3);

  it("the text below is run over, or there is room", async () => {
    const room = await open(await plainPage(TEXT));
    expect(room.lay(room.p.text + LONG).paragraph!.warning).toBeNull();
    const tight = await open(
      await plainPage([...TEXT, { text: "Parking", size: 16, y: 556 }]),
    );
    expect(tight.lay(tight.p.text + LONG).paragraph!.warning).toBe("over text");
    // One more line has room above it.
    expect(tight.lay(`${tight.p.text} Do come.`).paragraph!.warning).toBeNull();
  });

  it("text that another edit takes away is not run over", async () => {
    const below = TEXT.map((text, i) => ({
      text: text.replace("garden", "back"),
      y: 562 - 14 * i,
    }));
    const { session, p, runs, lay } = await open(
      await plainPage([...TEXT, ...below]),
    );
    const other = session
      .find(0, runs)
      .find((q) => q.text.startsWith("The back"))!;
    expect(lay(p.text + LONG).paragraph!.warning).toBe("over text");
    const over = (text: string) =>
      lay(p.text + LONG, [lay(text, [], other)]).paragraph!.warning;
    expect(over("")).toBeNull();
    // Shorter, its first line is still there. And unchanged, all of it.
    expect(over("The back gate is shut.")).toBe("over text");
    expect(over(other.text)).toBe("over text");
    // A line deleted by itself is gone too; one retyped is not.
    const lines = (text: string) =>
      runs.slice(3).map((run): TextEditObject => {
        const { paragraph: _, ...line } = lay(other.text, [], other);
        return { ...line, run, original: run.str, text };
      });
    expect(lay(p.text + LONG, lines("")).paragraph!.warning).toBeNull();
    expect(lay(p.text + LONG, lines("New")).paragraph!.warning).toBe(
      "over text",
    );
  });

  it("off the page is said exactly when Apply refuses", async () => {
    const low = TEXT.map((text, i) => ({ text, y: 60 - i * 14 }));
    const bytes = await plainPage(low);
    const { p, lay } = await open(bytes);
    const over = lay(p.text + LONG);
    expect(over.paragraph!.warning).toBe("off the page");
    await expect(exportEditedPdf(bytes.slice(), [over])).rejects.toThrow(
      /page/,
    );
    const fits = lay(`${p.text} Do come.`);
    expect(fits.paragraph!.warning).toBeNull();
    await exportEditedPdf(bytes.slice(), [fits]);
  });
});

describe("an edited paragraph among the runs of the page", () => {
  it("is the edit of each of its runs, and of no other", async () => {
    const bytes = await plainPage([...TEXT, { text: "Parking", y: 500 }]);
    const { p, runs, lay } = await open(bytes);
    const edit = lay(`${p.text} Do come.`);
    const placed = placeRuns(
      0,
      runs,
      (await readExportFrames(bytes.slice()))[0]!,
    );
    expect(
      placed.filter((run) => editIsForRun(edit, run)).map((run) => run.str),
    ).toEqual(TEXT);
  });

  it("takes in the lines that were edited by themselves", async () => {
    const { session, p, runs } = await open(await plainPage(TEXT));
    const second = runs.find((r) => r.str === TEXT[1])!;
    expect(
      session.withLineEdits(p, (r) =>
        r.str === second.str ? "month. Dogs are" : null,
      ),
    ).toBe(p.text.replace(", and the tea room is open with it", ""));
    expect(session.withLineEdits(p, () => null)).toBe(p.text);
  });

  it("a match in it is boxed on the lines it is on", async () => {
    const { p, lay } = await open(await plainPage(TEXT));
    const edit = lay(`${p.text} Do come.`);
    const paragraph = edit.paragraph!;
    const [first, second] = wordsOf(edit);
    // The last word of one line and the first of the next.
    const start = first!.length - 3;
    const boxes = boxesInParagraph(
      { ...edit, paragraph },
      { start, end: first!.length + 1 + 5 },
    );
    expect(boxes).toHaveLength(2);
    expect(boxes[0]!.x + boxes[0]!.width).toBeCloseTo(
      edit.baseX + paragraph.lines[0]!.width,
    );
    expect(boxes[1]!.x).toBeCloseTo(edit.baseX);
    expect(boxes[1]!.y - boxes[0]!.y).toBeCloseTo(14);
    expect(second!.startsWith("month")).toBe(true);
    // Turned a quarter, the box stands up.
    const [turned] = boxesInParagraph(
      { ...edit, paragraph, angle: 90 },
      { start: 0, end: first!.length },
    );
    expect(turned!.height).toBeCloseTo(paragraph.lines[0]!.width);
    expect(turned!.y).toBeCloseTo(edit.baseY);
  });
});
