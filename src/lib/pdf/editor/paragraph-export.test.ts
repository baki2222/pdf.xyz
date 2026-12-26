// @native-canvas
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { degrees, PDFDocument, type PDFPage } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  drawRaw,
  paragraphsOf,
  plainPage,
  rawForm,
  rawLines,
  retypeEdit,
  runsOf,
} from "@/tests/paragraph-pages";
import { useNodeFontSource } from "@/tests/unicode-fonts";
import { loadPdf } from "../engine";
import { exportEditedPdf, readExportFrames } from "../editor-export";
import { loadPdfLib } from "../pdf-lib";
import type { EditorObject, TextEditObject } from "./model";
import { analyzePage } from "./page-content";
import { openRunStyles } from "./run-styles";
import { placeRuns, textEditFromRun } from "./runs";
import type { NamedRun } from "./paragraphs";

/**
 * A retyped paragraph, saved, and read back with pdf.js: the reader's view of
 * the file, not the exporter's.
 */

const read = (file: string) =>
  new Uint8Array(readFileSync(join("src/tests/fixtures", file)));
const save = async (bytes: Uint8Array, ...edits: EditorObject[]) =>
  (await exportEditedPdf(bytes, edits, { decodeJpeg: null })).bytes;

const REPORT = ["chrome", "word"].map((m) => `paragraphs/${m}-report.pdf`);
const SOURCES = [
  ...REPORT,
  "paragraphs/chrome-letter.pdf",
  "paragraphs/word-letter.pdf",
];

/** Lines of runs, down the page: what stands where. */
function linesOf(runs: readonly NamedRun[]) {
  const lines = new Map<string, NamedRun[]>();
  for (const r of runs) {
    const y = r.transform[5].toFixed(0);
    lines.set(y, [...(lines.get(y) ?? []), r]);
  }
  return [...lines.values()].map((line) => {
    const sorted = [...line].sort((a, b) => a.transform[4] - b.transform[4]);
    const last = sorted[sorted.length - 1]!;
    return {
      text: sorted
        .map((r) => r.str)
        .join("")
        .replace(/\s+/g, ""),
      x: sorted[0]!.transform[4],
      y: sorted[0]!.transform[5],
      end: last.transform[4] + last.width,
    };
  });
}
const squeeze = (s: string) => s.normalize("NFKC").replace(/\s+/g, "");

async function contentOf(bytes: Uint8Array, page = 0) {
  const doc = await loadPdf(bytes.slice());
  return analyzePage(await loadPdfLib(), doc.getPage(page));
}

const FIRST: Record<string, string> = {
  report: "The roof",
  letter: "We still",
};
const startIn = (file: string) => FIRST[/report|letter/.exec(file)![0]]!;

describe.each(SOURCES)("a retyped paragraph of %s", (file) => {
  const change = (text: string) => {
    const [first, second, ...rest] = text.split(". ");
    return [
      first,
      second,
      "The rest of it was put in new words here",
      ...rest,
    ].join(". ");
  };

  it("has its new lines where they belong and nothing else moved", async () => {
    const bytes = read(file);
    const { edit, p, set } = await retypeEdit(bytes, startIn(file), change);
    expect(set.font).toBe("own");
    expect(set.layout.kept).toBeGreaterThan(0);
    expect(set.layout.lines.length).toBeGreaterThan(p.lines.length - 1);
    const out = await save(bytes, edit);
    const before = linesOf((await runsOf(bytes))[0]!);
    const after = linesOf((await runsOf(out))[0]!);

    for (const [i, text] of set.layout.lines.entries()) {
      const line = after.find((l) => squeeze(l.text) === squeeze(text));
      expect(line, text).toBeDefined();
      const down = p.lines[i]?.down ?? p.lines.length * p.leading;
      expect(line!.x).toBeCloseTo(p.origin.x, 0);
      if (i < p.lines.length)
        expect(Math.abs(p.origin.y - down - line!.y)).toBeLessThan(0.05);
      // A point for the hair by which pdf.js and the page differ.
      expect(line!.end - p.origin.x).toBeLessThan(p.width + 1);
    }
    // As wide as the editor measured them, the kerning of each pair included.
    for (const { text, width } of set.layout.written) {
      const line = after.find((l) => squeeze(l.text) === squeeze(text))!;
      expect(Math.abs(line.end - p.origin.x - width), text).toBeLessThan(0.1);
    }
    // Every other line of the page, to the letter and the place.
    const mine = new Set(p.lines.map((l) => squeeze(l.text)));
    const others = before.filter((l) => !mine.has(squeeze(l.text)));
    expect(others.length).toBeGreaterThan(5);
    for (const line of others) expect(after).toContainEqual(line);
    // And the words that went are gone from the file's content.
    const gone = p.lines
      .slice(set.layout.kept)
      .filter((l) => !set.layout.lines.includes(l.text));
    expect(gone.length).toBeGreaterThan(0);
    for (const line of gone)
      expect(after.map((l) => squeeze(l.text))).not.toContain(
        squeeze(line.text),
      );
  });

  it("keeps the lines above byte for byte", async () => {
    const bytes = read(file);
    const { edit, p, set } = await retypeEdit(bytes, startIn(file), change);
    const old = await contentOf(bytes);
    const first = p.glyphs[set.layout.kept]![0]!.show.opIndex;
    const upTo = old.bytes.subarray(0, old.ops[first]!.start);
    const now = await contentOf(await save(bytes, edit));
    // The page is put between "q" and "Q" once by the export and once by the
    // rewrite, so the old bytes start a few further on.
    const text = Buffer.from(now.bytes).toString("latin1");
    const at = text.indexOf(Buffer.from(upTo).toString("latin1"));
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(20);
  });

  it("is drawn whole in another face for a letter the font lacks", async () => {
    const bytes = read(file);
    const { edit, p, set } = await retypeEdit(
      bytes,
      startIn(file),
      (text) => `${text.slice(0, -1)}, and that is ¥900 ÷ 2.`,
    );
    expect(set.font).not.toBe("own");
    const out = await save(bytes, edit);
    const texts = linesOf((await runsOf(out))[0]!);
    for (const text of set.layout.lines) {
      const line = texts.find((l) => squeeze(l.text) === squeeze(text));
      expect(line, text).toBeDefined();
      expect(line!.end - p.origin.x).toBeLessThan(p.width + 1);
    }
  });

  it("can be found and retyped again", async () => {
    const bytes = read(file);
    const { edit } = await retypeEdit(bytes, startIn(file), () => "");
    const gone = await save(bytes, edit);
    const all = (await runsOf(gone))[0]!.map((r) => r.str).join(" ");
    expect(all).not.toContain(startIn(file));
    expect((await paragraphsOf(gone))[0]!.paragraphs.length).toBe(
      (await paragraphsOf(bytes))[0]!.paragraphs.length - 1,
    );
  });
});

const TEXT = [
  "The garden is open every day from the first of May until",
  "the end of September. Bring stout shoes, because some",
  "of the paths are steep and wet after rain.",
];
const LONGER = (text: string) =>
  `${text} After a dry week they are easy for everyone, and there is a seat at the top of the hill.`;

describe("on small pages", () => {
  it("writes nothing for words that did not change", async () => {
    const bytes = await plainPage(TEXT);
    const { edit } = await retypeEdit(bytes, "The garden", (t) => t);
    expect(await runsOf(await save(bytes, edit))).toEqual(await runsOf(bytes));
  });

  it.each([
    [90, 300, 600, -14, 0],
    [180, 440, 200, 0, 14],
    [270, 200, 100, 14, 0],
  ])("follows text turned by %i degrees", async (turn, x, y, dx, dy) => {
    const bytes = await plainPage(
      TEXT.map((text, i) => ({ text, turn, x: x + dx * i, y: y + dy * i })),
    );
    const { edit, set } = await retypeEdit(bytes, "The garden", LONGER);
    const [runs] = await runsOf(await save(bytes, edit));
    expect(set.layout.lines.length).toBeGreaterThan(3);
    for (const [i, text] of set.layout.lines.entries()) {
      const run = runs!.find((r) => r.str === text);
      expect(run, text).toBeDefined();
      expect(run!.transform[4]).toBeCloseTo(x + dx * i, 1);
      expect(run!.transform[5]).toBeCloseTo(y + dy * i, 1);
    }
  });

  it.each([90, 180, 270])(
    "puts the box round the words of a page shown turned by %i",
    async (angle) => {
      const bytes = await plainPage(TEXT, (page) => {
        page.setRotation(degrees(angle));
        page.setCropBox(20, 300, 460, 380);
      });
      const { edit, set, p } = await retypeEdit(bytes, "The garden", LONGER);
      expect(((edit.angle % 360) + 360) % 360).toBe(angle);
      const [w, h] =
        angle === 180 ? [edit.width, edit.height] : [edit.height, edit.width];
      expect(w).toBeCloseTo(p.width, 0);
      expect(h).toBeGreaterThan(set.layout.lines.length * p.leading - 5);
      const out = await save(bytes, edit);
      const strs = (await runsOf(out))[0]!.map((r) => r.str);
      expect(strs).toEqual(expect.arrayContaining(set.layout.lines));
      // The box covers what is written: a redaction there is refused.
      await expect(
        save(bytes, edit, {
          id: "r",
          kind: "redact",
          page: 0,
          // Its corner alone was enough until 2026-12-26, when it was the free
          // room beside a short line.
          x: edit.x,
          y: edit.y,
          width: edit.width,
          height: edit.height,
          fill: "black",
        }),
      ).rejects.toThrow("sits under a redaction box");
    },
  );

  describe("under a redaction box", () => {
    const redact = (x: number, y: number, width: number) =>
      ({
        id: "r",
        kind: "redact",
        page: 0,
        // 700 is the height of the page; from the top of a line to its foot.
        ...{ x, y: 700 - y - 9, width, height: 11 },
        fill: "black",
      }) as const;
    const words = async (bytes: Uint8Array) =>
      (await runsOf(bytes))[0]!.map((r) => r.str).join(" ");

    it("a line that was not changed is redacted, and the rest is written", async () => {
      // Refused until 2026-12-26 with "Text you edited sits under a redaction
      // box", which that line was not.
      const bytes = await plainPage(TEXT);
      const { edit, set } = await retypeEdit(bytes, "The garden", LONGER);
      expect(set.layout.kept).toBeGreaterThan(0);
      const out = await save(bytes, edit, redact(60, 620, 60));
      const text = await words(out);
      expect(text).not.toContain("The garden");
      for (const line of set.layout.lines.slice(1))
        expect(text).toContain(line);
      // And its letters are in no stream of the file.
      const { bytes: content } = await contentOf(out);
      expect(Buffer.from(content).toString("latin1")).not.toContain(
        Buffer.from("The garden").toString("hex"),
      );
    });

    it("a line that went or that is new is refused, each by itself", async () => {
      const bytes = await plainPage(TEXT);
      const { edit, set, p } = await retypeEdit(bytes, "The garden", LONGER);
      const { kept, lines } = set.layout;
      expect(lines.length).toBeGreaterThan(p.lines.length);
      for (let i = kept; i < lines.length; i++)
        await expect(
          save(bytes, edit, redact(62, 620 - 14 * i, 4)),
          lines[i],
        ).rejects.toThrow("sits under a redaction box");
      const { edit: gone } = await retypeEdit(bytes, "The garden", () => "");
      for (const i of [0, 1, 2])
        await expect(
          save(bytes, gone, redact(62, 620 - 14 * i, 4)),
        ).rejects.toThrow("sits under a redaction box");
    });

    it("all of it counts while its lines are a guess", async () => {
      const bytes = await plainPage(TEXT);
      const { edit } = await retypeEdit(bytes, "The garden", LONGER);
      const guess: TextEditObject = {
        ...edit,
        paragraph: { ...edit.paragraph!, face: { kind: "asking", label: "" } },
      };
      await expect(save(bytes, guess, redact(60, 620, 60))).rejects.toThrow(
        "sits under a redaction box",
      );
    });
  });

  it("refuses new lines past the edge of the page", async () => {
    const low = TEXT.map((text, i) => ({ text, y: 40 - 14 * i }));
    const { edit } = await retypeEdit(
      await plainPage(low),
      "The garden",
      LONGER,
    );
    await expect(save(await plainPage(low), edit)).rejects.toThrow(
      "A paragraph on page 1 runs off the page. Make it shorter.",
    );
    // What a viewer cuts off counts as off the page.
    const cropped = await plainPage(TEXT, (page) =>
      page.setCropBox(0, 585, 500, 115),
    );
    const { edit: cut } = await retypeEdit(cropped, "The garden", LONGER);
    await expect(save(cropped, cut)).rejects.toThrow("runs off the page");
  });

  it("refuses lines the editor did not draw", async () => {
    const bytes = await plainPage(TEXT);
    const { edit } = await retypeEdit(bytes, "The garden", LONGER);
    const lines = [...edit.paragraph!.lines];
    lines[3] = { ...lines[3]!, text: `${lines[3]!.text} ` };
    const other: TextEditObject = {
      ...edit,
      paragraph: { ...edit.paragraph!, lines },
    };
    await expect(save(bytes, other)).rejects.toThrow("would break in other");
  });

  it("refuses runs that are no paragraph in the file it is given", async () => {
    const { edit } = await retypeEdit(
      await plainPage(TEXT),
      "The garden",
      LONGER,
    );
    const moved = TEXT.map((text, i) => ({
      text,
      x: i === 1 ? 61 : 60,
      y: 620 - 14 * i,
    }));
    await expect(save(await plainPage(moved), edit)).rejects.toThrow(
      "Edit it line by line instead",
    );
  });

  it("refuses a paragraph that is also edited by line, or twice", async () => {
    const bytes = await plainPage(TEXT);
    const { edit } = await retypeEdit(bytes, "The garden", LONGER);
    const frames = await readExportFrames(bytes);
    const styles = await openRunStyles(bytes);
    const items = (await runsOf(bytes))[0]!.map((r) => ({ ...r, height: 11 }));
    const [run] = placeRuns(0, items, frames[0]!);
    const line = textEditFromRun("l", run!, styles.style(0, run!), "New words");
    await expect(save(bytes, line, edit)).rejects.toThrow("edited twice");
    await expect(save(bytes, edit, line)).rejects.toThrow("edited twice");
    await expect(save(bytes, edit, { ...edit, id: "p2" })).rejects.toThrow(
      "edited twice",
    );
  });

  it("writes in a face that was fetched when no standard one can", async () => {
    useNodeFontSource();
    const bytes = await plainPage(TEXT);
    const { edit, set } = await retypeEdit(bytes, "The garden", (text) =>
      text.replace("steep", "крутые и длинные"),
    );
    expect(set.layout.kept).toBe(2);
    const strs = (await runsOf(await save(bytes, edit)))[0]!.map((r) => r.str);
    expect(strs.slice(0, 2)).toEqual(TEXT.slice(0, 2));
    expect(strs.join("")).toContain("крутые");
  });

  it("keeps the letter spacing of the page", async () => {
    useNodeFontSource();
    const spaced = (page: PDFPage) => {
      const ctx = page.doc.context;
      const font = page.node.newFontDictionary(
        "F",
        ctx.register(
          ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" }),
        ),
      );
      const [a, b, c] = TEXT;
      page.node.addContentStream(
        ctx.register(
          ctx.stream(
            `BT ${font} 11 Tf 0.9 Tc 60 620 Td (${a}) Tj 0 -14 Td (${b}) Tj 0 -14 Td (${c}) Tj ET`,
          ),
        ),
      );
    };
    const bytes = await plainPage([], spaced);
    for (const [word, own] of [
      ["dry", true],
      ["мокрые", false],
    ] as const) {
      const { edit, set } = await retypeEdit(bytes, "The garden", (t) =>
        t.replace("wet", word),
      );
      expect(set.font === "own").toBe(own);
      const { shows } = await contentOf(await save(bytes, edit));
      expect(shows[shows.length - 1]!.tc).toBeCloseTo(0.9, 2);
    }
  });
});

describe("a space that is only a gap", () => {
  // The gap was counted as the kerning of the two letters beside it, by the
  // editor and the export alike, so only the saved file shows it (2026-12-26).
  it("does not come back inside a word", async () => {
    const gaps = await plainPage([], (page) =>
      drawRaw(
        page,
        rawLines([
          TEXT[0]!,
          TEXT[1]!,
          "[(of the paths) -278 (are steep and wet after rain.)]",
        ]),
      ),
    );
    const { edit, set, p } = await retypeEdit(gaps, "The garden", (t) =>
      t.replace(
        "Bring stout shoes, because",
        "All the sad messages say that it is safe and the same, because",
      ),
    );
    expect(p.text).toBe(TEXT.join(" "));
    expect(set.font).toBe("own");
    const strs = (await runsOf(await save(gaps, edit)))[0]!.map((r) => r.str);
    expect(strs).toEqual(expect.arrayContaining(set.layout.lines));
    expect(set.layout.lines.join(" ")).toContain("sad messages say");
  });

  it("does not come back in a page from LibreOffice", async () => {
    const bytes = read("legit-corpus/lo-writer-long.pdf");
    const { edit, set } = await retypeEdit(bytes, "Line 1 of", (t) =>
      t.replace("written", "other notes as far as several others"),
    );
    const [runs] = await runsOf(await save(bytes, edit));
    const all = runs!.map((r) => r.str).join(" ");
    expect(set.layout.written.length).toBeGreaterThan(0);
    for (const { text } of set.layout.written) expect(all).toContain(text);
    expect(set.layout.lines.join(" ")).toContain("as far as several");
  });
});

describe("text that is seen through", () => {
  const page = (inForm: boolean) =>
    plainPage([], (p) => {
      const { context } = p.doc;
      const state = context.register(context.obj({ ca: 0.4 }));
      const half = context.register(context.obj({ ca: 0.5 }));
      if (!inForm)
        return drawRaw(p, rawLines(TEXT, { before: "/Pale gs" }), {
          ExtGState: { Pale: state },
        });
      // A group half opaque, and pale text in it: 0.2 in all.
      const form = rawForm(p, rawLines(TEXT, { before: "/Pale gs" }), {
        Group: { S: "Transparency" },
        ExtGState: { Pale: state },
      });
      drawRaw(p, "q /Half gs /Group Do Q", {
        ExtGState: { Half: half },
        XObject: { Group: form },
      });
    });
  /** How opaque each piece of text is that the saved page draws. */
  const alphas = async (bytes: Uint8Array) => {
    const { shows, forms } = await contentOf(bytes);
    return [...shows, ...forms.flatMap((f) => f.analysis!.shows)]
      .filter((s) => s.glyphs.length > 0)
      .map((s) => s.alpha);
  };

  it.each([
    [false, 0.4],
    [true, 0.2],
  ])("stays so in new lines (in a form: %s)", async (inForm, alpha) => {
    const bytes = await page(inForm);
    expect(await alphas(bytes)).toEqual([alpha, alpha, alpha]);
    const { edit, set } = await retypeEdit(bytes, "The garden", LONGER);
    expect(set.layout.kept).toBeGreaterThan(0);
    const after = await alphas(await save(bytes, edit));
    expect(after).toHaveLength(set.layout.lines.length);
    expect(new Set(after)).toEqual(new Set([alpha]));
  });

  it("stays so in a line edited by itself", async () => {
    const bytes = await page(false);
    const frames = await readExportFrames(bytes);
    const styles = await openRunStyles(bytes);
    const items = (await runsOf(bytes))[0]!.map((r) => ({ ...r, height: 11 }));
    const [run] = placeRuns(0, items, frames[0]!);
    const line = textEditFromRun("l", run!, styles.style(0, run!), "New words");
    // What the editor draws it with, so that the page looks as the file will.
    expect(line.opacity).toBe(0.4);
    expect(await alphas(await save(bytes, line))).toEqual([0.4, 0.4, 0.4]);
  });

  it("is not offered by the line where nothing of it is seen", async () => {
    // New words were drawn black on the page and written as clear as the old.
    const styleOf = async (ca: number) => {
      const bytes = await plainPage([], (p) => {
        const { context } = p.doc;
        drawRaw(p, rawLines(TEXT, { before: "/Clear gs" }), {
          ExtGState: { Clear: context.register(context.obj({ ca })) },
        });
      });
      const frames = await readExportFrames(bytes);
      const [run] = placeRuns(0, (await runsOf(bytes))[0]!, frames[0]!);
      return (await openRunStyles(bytes)).style(0, run!);
    };
    const clear = await styleOf(0);
    expect(clear.invisible).toBe(true);
    expect(clear.refusal).toMatch(/fully transparent/);
    const pale = await styleOf(0.1);
    expect([pale.invisible, pale.refusal, pale.opacity]).toEqual([
      false,
      null,
      0.1,
    ]);
  });
});

it("takes away what a tagged file says about the words that went", async () => {
  const lib = await loadPdfLib();
  const { PDFName, PDFDict, PDFHexString } = lib;
  // Give every element with content of the page a sentence that says it.
  const doc = await PDFDocument.load(read(REPORT[1]!));
  const said = (d: PDFDocument) =>
    d.context
      .enumerateIndirectObjects()
      .flatMap(([, o]) =>
        o instanceof PDFDict &&
        o.lookup(PDFName.of("ActualText")) instanceof PDFHexString
          ? [
              (
                o.lookup(PDFName.of("ActualText")) as InstanceType<
                  typeof PDFHexString
                >
              ).decodeText(),
            ]
          : [],
      );
  let n = 0;
  for (const [, o] of doc.context.enumerateIndirectObjects())
    if (
      o instanceof PDFDict &&
      o.has(PDFName.of("S")) &&
      o.has(PDFName.of("K"))
    )
      if (/^\/(P|H1|H2)$/.test(String(o.get(PDFName.of("S")))))
        o.set(PDFName.of("ActualText"), PDFHexString.fromText(`said ${++n}`));
  const bytes = await doc.save();
  const { edit } = await retypeEdit(bytes, "The roof", LONGER);
  const before = said(await PDFDocument.load(bytes));
  const after = said(await PDFDocument.load(await save(bytes, edit)));
  expect(before.length).toBe(n);
  // Of the one element whose words changed, and of no other.
  expect(after.length).toBe(n - 1);
});

it("writes a line edited by itself as it always has", async () => {
  const bytes = read("paragraphs/word-letter.pdf");
  const frames = await readExportFrames(bytes);
  const styles = await openRunStyles(bytes);
  const items = (await runsOf(bytes))[0]!.map((r) => ({ ...r, height: 11 }));
  const run = placeRuns(0, items, frames[0]!).find((r) =>
    r.str.startsWith("Dear"),
  )!;
  const edit = textEditFromRun("l", run, styles.style(0, run), "Dear people,");
  const { bytes: content } = await contentOf(await save(bytes, edit));
  const text = Buffer.from(content).toString("latin1").trimEnd();
  // The number in the font's name is drawn anew for every save.
  const drawn = text.slice(text.lastIndexOf("\nq ") + 1);
  expect(drawn.replace(/(EditF-)\d+/, "$1N")).toBe(
    "q 1 0 0 1 0 0 cm 0 g BT /EditF-N 11.04 Tf 100 Tz 0 Tc 0 Tw 0 Ts 0 Tr 1 0 0 1 72.024 662.38 Tm <0017000b0004001300060012000b000200120008000b001a> Tj ET Q",
  );
});

/**
 * The export leaves the kept lines where they are in the content and draws the
 * new ones at its end. Until 2026-12-26 the finder read the lines in that order
 * only, so the saved paragraph came back in two, and one part was outlined as
 * "a whole paragraph" (5 of 5 files, whenever its first line was kept).
 */
describe("the saved file, opened again", () => {
  /** `text` with one more word in each of its lines in turn. */
  const inEachLine = (lines: readonly { text: string }[]) =>
    lines.map((_, at) =>
      lines
        .map(({ text }, i) =>
          i === at ? text.replace(/ (?=\S+$)/, " it ") : text,
        )
        .join(" "),
    );
  const offeredIn = async (bytes: Uint8Array) =>
    (await paragraphsOf(bytes))[0]!.paragraphs.map((p) => squeeze(p.text));
  /** The offered paragraphs that are only a part of `text`. */
  const partsOf = (text: string, offered: readonly string[]) =>
    offered.filter((t) => t !== squeeze(text) && squeeze(text).includes(t));

  it.each(SOURCES)(
    "%s: is one paragraph, whichever line changed",
    async (file) => {
      const bytes = read(file);
      const before = await offeredIn(bytes);
      const { p } = await retypeEdit(bytes, startIn(file), (t) => t);
      const texts = inEachLine(p.lines);
      expect(texts.length).toBeGreaterThan(2);
      for (const text of texts) {
        const { edit, set } = await retypeEdit(
          bytes,
          startIn(file),
          () => text,
        );
        expect(set.font).toBe("own");
        const out = await save(bytes, edit);
        const offered = await offeredIn(out);
        expect(offered, text).toContain(squeeze(text));
        expect(partsOf(text, offered)).toEqual([]);
        expect(offered).toHaveLength(before.length);
        // And it can be retyped as one, with nothing left under the new lines.
        const again = await retypeEdit(
          out,
          startIn(file),
          (t) => `${t} It is.`,
        );
        const twice = await save(out, again.edit);
        expect(await offeredIn(twice)).toContain(squeeze(`${text} It is.`));
      }
    },
    60_000,
  );

  it.each(SOURCES)(
    "%s: is not offered in part where its lines are in two fonts",
    async (file) => {
      const bytes = read(file);
      const { p } = await retypeEdit(bytes, startIn(file), (t) => t);
      let mixed = 0;
      for (const text of inEachLine(p.lines)) {
        const { edit, set } = await retypeEdit(bytes, startIn(file), () =>
          text.replace(" it ", " \u00a5\u00f7\u00a7 "),
        );
        expect(set.font).not.toBe("own");
        if (set.layout.kept > 0) mixed++;
        const offered = await offeredIn(await save(bytes, edit));
        // The others are offered as before.
        expect(offered.length).toBeGreaterThan(2);
        expect(partsOf(edit.text, offered)).toEqual([]);
      }
      expect(mixed).toBeGreaterThan(1);
    },
    60_000,
  );

  it("is one paragraph after a line in it was edited by itself", async () => {
    const bytes = await plainPage(TEXT);
    const styles = await openRunStyles(bytes);
    const frames = await readExportFrames(bytes);
    const items = (await runsOf(bytes))[0]!.map((r) => ({ ...r, height: 11 }));
    const runs = placeRuns(0, items, frames[0]!);
    expect(runs).toHaveLength(3);
    for (const [i, run] of runs.entries()) {
      const text = run.str.replace("the ", "a ").replace("steep", "damp");
      const edit = textEditFromRun("l", run, styles.style(0, run), text);
      const out = await save(bytes, edit);
      expect((await runsOf(out))[0]!.at(-1)!.str).toBe(text);
      const all = TEXT.map((t, k) => (k === i ? text : t)).join(" ");
      expect(await offeredIn(out)).toEqual([squeeze(all)]);
    }
  });
});
