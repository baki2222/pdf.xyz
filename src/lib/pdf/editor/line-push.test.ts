// @vitest-environment node
// @native-canvas
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFString,
  StandardFonts,
  degrees,
  type PDFFont,
} from "pdf-lib";
import { awaitPdfjsDocument } from "../pdfjs";
import { PDFJS_DOCUMENT_DEFAULTS } from "../wasm-assets";
import { exportEditedPdf, readExportFrames } from "../editor-export";
import type { EditorObject, TextEditObject } from "./model";
import { pushLines, restOfLine, writtenWidth } from "./line-push";
import { openRunStyles } from "./run-styles";
import {
  placeRuns,
  textEditFromRun,
  type PdfjsTextItem,
  type TextRun,
} from "./runs";
import { createStandardMeasure } from "./text";

/**
 * A longer name in the middle of a line (found by using Edit PDF, 2026-12-28,
 * editing-4): it was printed over the words after it, and nothing said so.
 * Proved on the saved file as pdf.js reads it, and on what the editor says
 * before the file is made.
 */

const SIZE = 12;
const OLD = "Harbour Lane Ltd";
const LONG = "Harbour Lane International Holdings Ltd";

type Piece = { s: string; bold?: boolean; gap?: number };

/** A page with `pieces` one after another on a line at y 700, from x 72. */
async function page(
  pieces: readonly Piece[],
  { rotate = 0, link = "" }: { rotate?: number; link?: string } = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p = doc.addPage([595, 842]);
  const plain = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const wide = (f: PDFFont, s: string) =>
    [...s].reduce((n, ch) => n + f.widthOfTextAtSize(ch, SIZE), 0);
  let x = 72;
  for (const { s, bold: heavy, gap = 0 } of pieces) {
    const font = heavy ? bold : plain;
    x += gap;
    p.drawText(s, { x, y: 700, size: SIZE, font });
    if (s === link)
      p.node.addAnnot(
        doc.context.register(
          doc.context.obj({
            Type: "Annot",
            Subtype: "Link",
            Rect: [x, 697, x + wide(font, s), 710],
            A: { S: "URI", URI: PDFString.of("https://example.org/") },
          }),
        ),
      );
    x += wide(font, s);
  }
  p.drawText("The line under it stays.", {
    x: 72,
    y: 680,
    size: SIZE,
    font: plain,
  });
  if (rotate) p.setRotation(degrees(rotate));
  return doc.save({ useObjectStreams: false });
}

const SENTENCE: Piece[] = [
  { s: "The tenant" },
  { s: OLD, bold: true, gap: 3.3 },
  { s: "shall pay", gap: 3.3 },
  { s: "monthly", bold: true, gap: 3.3 },
  { s: "in advance.", gap: 3.3 },
];

async function itemsOf(bytes: Uint8Array): Promise<PdfjsTextItem[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const require = createRequire(join(process.cwd(), "package.json"));
  const dir = dirname(require.resolve("pdfjs-dist/package.json"))
    .split("\\")
    .join("/");
  const task = pdfjs.getDocument({
    ...PDFJS_DOCUMENT_DEFAULTS,
    wasmUrl: `${dir}/wasm/`,
    cMapUrl: `${dir}/cmaps/`,
    data: bytes.slice(),
    useWorkerFetch: false,
    disableFontFace: true,
  });
  try {
    const doc = await awaitPdfjsDocument(task);
    const content = await (await doc.getPage(1)).getTextContent();
    return content.items.flatMap((i) =>
      "str" in i
        ? [{ str: i.str, transform: i.transform as number[], width: i.width }]
        : [],
    );
  } finally {
    await task.destroy();
  }
}

/** The editor's edits of `bytes`: [words of the run, its new words]. */
async function edits(
  bytes: Uint8Array,
  changes: readonly [string, string][],
): Promise<TextEditObject[]> {
  const [frame] = await readExportFrames(bytes);
  const runs = placeRuns(0, await itemsOf(bytes), frame!);
  const styles = await openRunStyles(bytes);
  const styleOf = (r: TextRun) => styles.style(0, r);
  return changes.map(([was, now], i) => {
    const run = runs.find((r) => r.str.trim() === was);
    if (!run) throw new Error(`no "${was}" in ${runs.map((r) => r.str)}`);
    return textEditFromRun(
      `e${i}`,
      run,
      styleOf(run),
      now,
      restOfLine(run, runs, styleOf, frame!),
    );
  });
}

/** Where each piece is in the saved file: its words, from and to. */
async function placed(bytes: Uint8Array, y = 700) {
  return (await itemsOf(bytes))
    .filter((i) => i.str.trim() && Math.abs(i.transform[5]! - y) < 1)
    .map((i) => ({
      str: i.str.trim(),
      from: i.transform[4]!,
      to: i.transform[4]! + i.width,
    }))
    .sort((a, b) => a.from - b.from);
}

function apart(list: Awaited<ReturnType<typeof placed>>) {
  return list.slice(1).map((p, i) => p.from - list[i]!.to);
}

/** What the editor says of the edits, with the widths it draws in. */
async function said(list: readonly TextEditObject[]) {
  const measure = await createStandardMeasure();
  return pushLines(list, (e) =>
    writtenWidth(e as TextEditObject, e.text, (face, text, size) =>
      measure(face)(text, size),
    ),
  );
}

describe("a longer name in the middle of a line", () => {
  it("control: without the rest of its line, the new name is over the words after it", async () => {
    const bytes = await page(SENTENCE);
    const [edit] = await edits(bytes, [[OLD, LONG]]);
    const { line: _, ...alone } = edit!;
    const out = await exportEditedPdf(bytes, [alone as EditorObject]);
    const [, name, next] = await placed(out.bytes);
    expect(name!.str).toBe(LONG);
    expect(name!.to).toBeGreaterThan(next!.from + 50);
  });

  it("moves the rest of the line along, and every space stays as it was", async () => {
    const bytes = await page(SENTENCE);
    const was = await placed(bytes);
    const list = await edits(bytes, [[OLD, LONG]]);
    const out = await exportEditedPdf(bytes, list);
    const now = await placed(out.bytes);
    expect(now.map((p) => p.str)).toEqual([
      "The tenant",
      LONG,
      "shall pay",
      "monthly",
      "in advance.",
    ]);
    const [a, b] = [apart(was), apart(now)];
    for (const i of a.keys()) expect(b[i]).toBeCloseTo(a[i]!, 0);
    expect(now[2]!.from - was[2]!.from).toBeGreaterThan(80);
    expect(now[0]).toEqual(was[0]);
    // The words that moved are the page's own, and the line under is still.
    expect(await placed(out.bytes, 680)).toEqual(await placed(bytes, 680));
    // The editor says the same before Apply.
    const screen = await said(list);
    expect(screen.over.size).toBe(0);
    expect(screen.mates.map((m) => m.mate.str.trim())).toEqual([
      "shall pay",
      "monthly",
      "in advance.",
    ]);
    for (const [i, m] of screen.mates.entries())
      expect(m.by).toBeCloseTo(now[i + 2]!.from - was[i + 2]!.from, 0);
  });

  it("two longer words on one line, as Replace all makes them, both have room", async () => {
    const bytes = await page(SENTENCE);
    const list = await edits(bytes, [
      ["monthly", "each month"],
      [OLD, LONG],
    ]);
    const now = await placed((await exportEditedPdf(bytes, list)).bytes);
    expect(now.map((p) => p.str)).toEqual([
      "The tenant",
      LONG,
      "shall pay",
      "each month",
      "in advance.",
    ]);
    for (const gap of apart(now)) expect(gap).toBeGreaterThan(2.5);
    expect((await said(list)).over.size).toBe(0);
  });

  it("a shorter name moves nothing", async () => {
    const bytes = await page(SENTENCE);
    const list = await edits(bytes, [[OLD, "Harbour"]]);
    const now = await placed((await exportEditedPdf(bytes, list)).bytes);
    expect(now.slice(2)).toEqual((await placed(bytes)).slice(2));
  });

  it("with no room, nothing moves, and the editor says that it runs over", async () => {
    const bytes = await page([
      ...SENTENCE,
      { s: "and in full to the landlord's bank account", gap: 3.3 },
    ]);
    const list = await edits(bytes, [[OLD, LONG]]);
    expect([...(await said(list)).over]).toEqual([["e0", "words"]]);
    const now = await placed((await exportEditedPdf(bytes, list)).bytes);
    expect(now.at(-1)).toEqual((await placed(bytes)).at(-1));
  });

  it("the next column stays where it is, and is where the room ends", async () => {
    const row: Piece[] = [
      { s: "Rent", bold: true },
      { s: "for March", gap: 3.3 },
      { s: "1,200.00", gap: 120 },
    ];
    const bytes = await page(row);
    const short = await edits(bytes, [["Rent", "Rent and heating"]]);
    const now = await placed((await exportEditedPdf(bytes, short)).bytes);
    expect(now.at(-1)).toEqual((await placed(bytes)).at(-1));
    expect(now[1]!.from).toBeGreaterThan(now[0]!.to);
    expect((await said(short)).over.size).toBe(0);
    const long = await edits(bytes, [
      ["Rent", "Rent, heating, water and the parking place"],
    ]);
    expect([...(await said(long)).over.values()]).toEqual(["words"]);
  });

  it("a full cell of a table does not move the next one, which is near it", async () => {
    // Word leaves 10.8 points between two cells: less than a wide space.
    const doc = await PDFDocument.create();
    const p = doc.addPage([595, 842]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const next = 72 + font.widthOfTextAtSize(OLD, SIZE) + 10.8;
    for (const [i, row] of [
      [OLD, "London", "1,200.00"],
      ["Contoso GmbH", "Berlin", "900.00"],
    ].entries()) {
      const y = 700 - i * 20;
      p.drawText(row[0]!, { x: 72, y, size: SIZE, font });
      p.drawText(row[1]!, { x: next, y, size: SIZE, font });
      p.drawText(row[2]!, {
        x: next + 95 - font.widthOfTextAtSize(row[2]!, SIZE),
        y,
        size: SIZE,
        font,
      });
    }
    const bytes = await doc.save({ useObjectStreams: false });
    const list = await edits(bytes, [[OLD, "Harbour Lane Holdings Ltd"]]);
    const now = await placed((await exportEditedPdf(bytes, list)).bytes);
    expect(now.slice(1)).toEqual((await placed(bytes)).slice(1));
    expect(now).toHaveLength(3);
    expect([...(await said(list)).over.values()]).toEqual(["words"]);
    // A cell whose right end is the column's, as numbers are set.
    const [city] = await edits(bytes, [["London", "London"]]);
    expect(city!.line!.words).toBe(true);
  });

  it("the last words of a line that leave the page are said to", async () => {
    const bytes = await page(SENTENCE);
    const list = await edits(bytes, [
      ["in advance.", "in advance. ".repeat(9)],
    ]);
    expect([...(await said(list)).over.values()]).toEqual(["page"]);
    const fits = await edits(bytes, [["in advance.", "in advance, in full."]]);
    expect((await said(fits)).over.size).toBe(0);
  });

  it.each([90, 180, 270])("on a page turned by %i", async (rotate) => {
    const bytes = await page(SENTENCE, { rotate });
    const list = await edits(bytes, [[OLD, LONG]]);
    expect(list[0]!.line!.edge).toBeCloseTo(
      595 - 72 - (list[0]!.run.transform[4] - 72),
      0,
    );
    const now = await placed((await exportEditedPdf(bytes, list)).bytes);
    for (const gap of apart(now)) expect(gap).toBeGreaterThan(2.5);
  });

  it("a link on the words that move goes with them", async () => {
    const bytes = await page(SENTENCE, { link: "shall pay" });
    const linkOf = async (b: Uint8Array) => {
      const doc = await PDFDocument.load(b);
      const annots = doc.getPage(0).node.Annots()!;
      const rect = annots
        .lookup(0, PDFDict)
        .lookup(PDFName.of("Rect"), PDFArray);
      return rect.asArray().map((n) => (n as PDFNumber).asNumber());
    };
    const was = await linkOf(bytes);
    const out = await exportEditedPdf(bytes, await edits(bytes, [[OLD, LONG]]));
    const now = await linkOf(out.bytes);
    const words = (await placed(out.bytes)).find((p) => p.str === "shall pay")!;
    expect(now[0]).toBeCloseTo(words.from, 0);
    expect(now[2]! - now[0]!).toBeCloseTo(was[2]! - was[0]!, 3);
    expect(now[1]).toBe(was[1]);
  });

  it("nothing is moved under a redaction box, and new words that end under one are refused", async () => {
    const bytes = await page(SENTENCE);
    const box = (x: number): EditorObject => ({
      id: "r",
      kind: "redact",
      page: 0,
      x,
      y: 842 - 712,
      width: 60,
      height: 16,
      fill: "black",
    });
    const list = await edits(bytes, [[OLD, LONG]]);
    // Past the end of the line: the words would be pushed under it.
    const now = await placed(
      (await exportEditedPdf(bytes, [...list, box(400)])).bytes,
    );
    expect(now.at(-1)).toEqual((await placed(bytes)).at(-1));
    const last = await edits(bytes, [
      ["in advance.", "in advance, and in full."],
    ]);
    await expect(exportEditedPdf(bytes, [...last, box(380)])).rejects.toThrow(
      /under a redaction box/,
    );
  });
});
